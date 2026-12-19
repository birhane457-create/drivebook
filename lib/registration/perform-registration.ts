import { prisma } from '@/lib/prisma'
import bcrypt from 'bcryptjs'
import crypto from 'crypto'
import { emailService } from '@/lib/services/email'
import { normalizeEmail } from '@/lib/auth-email'
import { loadTemplateConfig, createBusinessFromTemplate } from '@/lib/presets/loader'
import {
  deriveRegistrationFields,
  RegistrationValidationError,
} from '@/lib/registration/derive-registration-fields'
import type { MarketplaceRegistrationInput, TradieRegistrationInput } from '@/lib/registration/schema'

/**
 * Shared registration pipeline — extracted verbatim (behaviour parity) from the
 * previous app/api/register/route.ts body.
 *
 * Contract boundaries:
 *  - NO rate limiting here. Both routes call lib/registration/rate-limit.ts
 *    (shared bucket) BEFORE parsing; this function starts at validated input.
 *  - NO request parsing here. Callers parse with the shared zod schemas.
 *  - Server-selected business model: opts.forceBusinessModel ('SAAS' for the
 *    tradie endpoint) replaces any client-supplied model BEFORE derivation.
 *    Nothing downstream reads a client model value in the forced path.
 *
 * Preserved protections (in order): duplicate-email pre-write check, bcrypt
 * hashing, 32-byte verification token (24h), template existence gate,
 * deriveRegistrationFields validation/terms enforcement (pre-write 400s),
 * 30s transaction (User → Provider → link → trial with webhook-race sync),
 * non-fatal business-template creation, non-fatal welcome/admin/onboarding
 * emails, 201 response contract, ZodError/500 error mapping performed by the
 * routes (they own transport concerns).
 */
export type RegistrationPayload =
  | (Omit<MarketplaceRegistrationInput, 'businessModel' | 'termsAccepted'> & {
      businessModel?: 'MARKETPLACE' | 'SAAS'
      termsAccepted?: boolean
    })
  | TradieRegistrationInput

export interface PerformRegistrationOptions {
  forceBusinessModel?: 'SAAS'
}

export type RegistrationOutcome =
  | { ok: true; status: 201; body: Record<string, unknown> }
  | { ok: false; status: 400; code?: string; body: Record<string, unknown> }

/**
 * Concurrent-duplicate race translator — EMAIL-UNIQUE-ONLY classification.
 *
 * The pre-write duplicate check cannot guarantee uniqueness under parallel
 * submissions; the User.email unique constraint is the final authority. A
 * transaction failure is treated as a duplicate EMAIL only when the Prisma
 * error positively identifies that specific constraint (constraint name
 * User_email_key / users_email_key, or a User-model email field target).
 * Any other unique-constraint failure — e.g. Provider or trial-subscription
 * uniqueness inside the same transaction — is a genuine error: it is logged
 * and rethrown so the route maps it to a 500, never misreported as
 * 'Email already registered'.
 */
function isDuplicateEmailRace(error: unknown): boolean {
  const e = error as {
    code?: string
    message?: string
    meta?: { target?: string | string[]; modelName?: string; constraint?: string }
  }
  if (!e) return false
  if (e.code !== 'P2002') return false

  const target = e.meta?.target
  const targetString = Array.isArray(target) ? target.join('.') : String(target ?? '')
  const constraint = String(e.meta?.constraint ?? '')
  const message = String(e.message ?? '')
  const descriptors = `${constraint} ${targetString} ${message}`

  // Positive identification of the User.email uniqueness constraint only.
  if (/user_email_key|users_email_key/i.test(descriptors)) return true
  if (Array.isArray(target) && target.includes('email') && e.meta?.modelName === 'User') return true
  if (/unique constraint/i.test(message) && /\buser\b/i.test(message) && /email/i.test(message)) return true
  return false
}

export async function performRegistration(
  data: RegistrationPayload,
  opts: PerformRegistrationOptions = {}
): Promise<RegistrationOutcome> {
  const normalizedEmail = normalizeEmail(data.email)

  const existingUser = await prisma.user.findUnique({
    where: { email: normalizedEmail },
  })
  if (existingUser) {
    return { ok: false, status: 400, body: { error: 'Email already registered' } }
  }

  const hashedPassword = await bcrypt.hash(data.password, 10)
  const verificationToken = crypto.randomBytes(32).toString('hex')
  const verificationTokenExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000)

  const templateConfig = await loadTemplateConfig(data.businessType)
  if (!templateConfig) {
    return {
      ok: false,
      status: 400,
      body: { error: `Template not found for business type: ${data.businessType}` },
    }
  }

  let derived: ReturnType<typeof deriveRegistrationFields>
  try {
    derived = deriveRegistrationFields({
      businessType: data.businessType,
      businessModel: opts.forceBusinessModel ?? (data as { businessModel?: 'MARKETPLACE' | 'SAAS' }).businessModel,
      organisationType: (data as { organisationType?: string }).organisationType,
      termsAccepted: (data as { termsAccepted?: boolean }).termsAccepted,
      saasTermsAccepted: data.saasTermsAccepted,
    })
  } catch (err) {
    if (err instanceof RegistrationValidationError) {
      return { ok: false, status: 400, code: err.code, body: { error: err.message, code: err.code } }
    }
    throw err
  }

  const {
    businessModel,
    paymentMode,
    organisationType,
    commercialAgreementType,
    commercialAgreementStatus,
    commercialAgreementVersion,
    commercialAgreementAcceptedAt,
    privacyPolicyVersion,
    privacyPolicyAcceptedAt,
    userTermsAcceptedAt,
    userTermsVersion,
  } = derived

  let result: { user: any; provider: any }
  try {
    result = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        email: normalizedEmail,
        password: hashedPassword,
        role: 'provider',
        emailVerified: false,
        verificationToken,
        verificationTokenExpiry,
        ...(userTermsAcceptedAt && {
          termsAcceptedAt: userTermsAcceptedAt,
          termsVersion: userTermsVersion ?? undefined,
        }),
      },
    })

    const provider = await tx.provider.create({
      data: {
        user: { connect: { id: user.id } },
        name: data.name,
        phone: data.phone,
        businessModel,
        paymentMode,
        industry: data.businessType,
        organisationType,
        accountType: 'INDIVIDUAL',
        commercialAgreementType,
        commercialAgreementStatus,
        commercialAgreementVersion,
        ...(commercialAgreementAcceptedAt && { commercialAgreementAcceptedAt }),
        privacyPolicyVersion,
        privacyPolicyAcceptedAt,
        hourlyRate: (data as { hourlyRate?: number }).hourlyRate ?? 65,
        baseAddress: (data as { baseAddress?: string }).baseAddress ?? '',
        serviceRadiusKm: (data as { serviceRadiusKm?: number }).serviceRadiusKm ?? 20,
        languages: 'English',
        approvalStatus: 'PENDING',
        isActive: false,
      },
    })

    await tx.user.update({
      where: { id: user.id },
      data: { providerId: provider.id },
    })

    const { createOrReuseTrialSubscription } = await import('@/lib/services/subscription-lifecycle')
    const subscription = await createOrReuseTrialSubscription(tx, provider.id)
    await tx.provider.update({
      where: { id: provider.id },
      data: {
        subscriptionTier: subscription.tier,
        subscriptionStatus: subscription.status,
        trialEndsAt: subscription.trialEndsAt,
      },
    })

    return { user, provider }
    }, { timeout: 30000 })
  } catch (raceError) {
    if (isDuplicateEmailRace(raceError)) {
      return { ok: false, status: 400, body: { error: 'Email already registered' } }
    }
    console.error(
      '[register] Registration transaction failed (non-duplicate)',
      (raceError as { code?: string; message?: string })?.code,
      (raceError as { message?: string })?.message
    )
    throw raceError
  }

  const { user, provider } = result

  try {
    const businessId = `biz_${provider.id}`
    await createBusinessFromTemplate(prisma as any, businessId, provider.id, templateConfig)
  } catch (templateError) {
    console.error('[register] Business template creation failed (non-critical):', templateError)
  }

  try {
    const baseUrl = process.env.NEXTAUTH_URL?.startsWith('http')
      ? process.env.NEXTAUTH_URL.replace(/\/$/, '')
      : `https://${process.env.NEXT_PUBLIC_ROOT_DOMAIN || 'drivebook.com.au'}`
    const verifyUrl = `${baseUrl}/api/auth/verify-email?token=${verificationToken}`
    const businessTypeName = data.businessType === 'driving' ? 'driving instructor'
      : data.businessType === 'plumber' ? 'plumber'
      : data.businessType === 'electrician' ? 'electrician'
      : data.businessType === 'beauty' ? 'beauty professional'
      : data.businessType === 'tax' ? 'tax professional'
      : 'service provider'
    await emailService.sendGenericEmail({
      from: 'DriveBook Account Verification <verification@drivebook.com.au>',
      to: user.email,
      subject: `Welcome to ${process.env.PLATFORM_NAME || 'DriveBook'}! Please verify your email`,
      html: registrationWelcomeHtml(provider.name, businessTypeName, verifyUrl, baseUrl),
    })
  } catch (emailError) {
    console.error('Failed to send welcome email:', emailError)
  }

  try {
    const businessTypeName = data.businessType === 'driving' ? 'Driving Instructor'
      : data.businessType === 'plumber' ? 'Plumber'
      : data.businessType === 'electrician' ? 'Electrician'
      : data.businessType === 'beauty' ? 'Beauty Professional'
      : data.businessType === 'tax' ? 'Tax Professional'
      : 'Service Provider'
    await emailService.sendGenericEmail({
      from: 'DriveBook Support <support@drivebook.com.au>',
      to: process.env.ADMIN_EMAIL || 'admin@drivebook.com',
      subject: `New ${businessTypeName} Registration`,
      html: registrationAdminHtml(businessTypeName, provider, user),
    })
  } catch (emailError) {
    console.error('Failed to send admin notification:', emailError)
  }

  if (data.businessType === 'driving') {
    const { sendOnboardingStep } = await import('@/lib/extensions/driving/emails/onboarding-sequence')
    sendOnboardingStep(
      {
        id: provider.id,
        name: provider.name,
        email: user.email,
        voiceLineStatus: 'NONE',
        subscriptionTier: 'BASIC',
      },
      'onboarding.welcome',
      1
    ).catch((e: unknown) => console.error('[register] Onboarding welcome email failed (non-critical):', e))
  }

  return {
    ok: true,
    status: 201,
    body: {
      message: 'Registration successful. Please verify your email then log in.',
      userId: user.id,
      providerId: provider.id,
      businessType: data.businessType,
      organisationType,
      commercialAgreementType,
      commercialAgreementStatus,
      status: 'pending_approval',
      redirectTo: '/login',
    },
  }
}

function registrationWelcomeHtml(name: string, businessTypeName: string, verifyUrl: string, baseUrl: string): string {
  return `<!DOCTYPE html><html><body style="font-family:Arial,sans-serif;line-height:1.6;color:#333">
  <p>Hi ${name},</p>
  <p>Thank you for registering as a ${businessTypeName} on our platform!</p>
  <p>Verify your email to access your dashboard. This link expires in 24 hours:</p>
  <p><a href="${verifyUrl}" style="display:inline-block;background:#2563eb;color:#fff;padding:12px 30px;text-decoration:none;border-radius:6px">Verify Email</a></p>
  <p style="font-size:12px;color:#9ca3af;word-break:break-all">${verifyUrl}</p>
  <p><a href="${baseUrl}/setup">Complete Your Profile</a></p>
  <p>Best regards,<br>The ${process.env.PLATFORM_NAME || 'DriveBook'} Team</p>
</body></html>`
}

function registrationAdminHtml(businessTypeName: string, provider: { name: string; phone: string }, user: { email: string }): string {
  return `<!DOCTYPE html><html><body style="font-family:Arial,sans-serif;line-height:1.6;color:#333">
  <p>A new provider has registered and is awaiting approval.</p>
  <p><strong>Business Type:</strong> ${businessTypeName}<br>
     <strong>Name:</strong> ${provider.name}<br>
     <strong>Email:</strong> ${user.email}<br>
     <strong>Phone:</strong> ****${provider.phone.slice(-4)}<br>
     <strong>Registered:</strong> ${new Date().toLocaleString()}</p>
  <p><strong>Action Required:</strong> Please review and approve/reject this application at
     <a href="${process.env.NEXTAUTH_URL}/admin/register">the admin review page</a>.</p>
</body></html>`
}
