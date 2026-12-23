/**
 * POST /api/verifications/otp
 *
 * Sends an OTP (one-time password) to a phone number or email.
 * Used by the AI voice receptionist to verify caller identity before
 * sensitive actions (cancel, reschedule).
 *
 * Shared Redis limits bound sends per contact and per source IP. Missing
 * security storage fails closed; challenge IDs are never minted on that path.
 *
 * OTP challenges are stored in shared Redis, separate from password-reset tokens.
 * TTL: 5 minutes
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { emailService } from '@/lib/services/email';
import { z } from 'zod';
import crypto from 'crypto';
import { checkOtpSendRateLimits, getTrustedClientIp } from '@/lib/otp/rate-limit';
import { storeOtpChallenge } from '@/lib/otp/challenges';
import { authorizeFinalReceptionistAction } from '@/lib/voice/final-receptionist-authorization';

export const dynamic = 'force-dynamic';

const schema = z.object({
  phone: z.string().trim().max(40).optional(),
  email: z.string().trim().email().transform(value => value.toLowerCase()).optional(),
  purpose: z.enum(['cancel', 'reschedule', 'login']).default('cancel'),
}).refine(d => Boolean(d.phone) !== Boolean(d.email), {
  message: 'provide exactly one of phone or email',
});

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const data = schema.parse(body);

    const receptionistAction = data.purpose === 'login' ? 'message' : data.purpose
    const providerAuthorization = await authorizeFinalReceptionistAction(req, receptionistAction)
    if (!providerAuthorization.ok) {
      return NextResponse.json({ error: providerAuthorization.error }, { status: providerAuthorization.status })
    }

    const clientIp = getTrustedClientIp(req);
    const otpSecret = process.env.OTP_HASH_SECRET;
    if (!clientIp || !otpSecret) {
      return NextResponse.json({ error: 'OTP security controls are unavailable.' }, { status: 503 });
    }
    const identifier = data.email ?? data.phone!.replace(/\s/g, '');
    const rateCheck = await checkOtpSendRateLimits(identifier, clientIp);
    if (rateCheck.unavailable) {
      return NextResponse.json({ error: 'OTP security controls are unavailable.' }, { status: 503 });
    }
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { error: 'Too many OTP requests. Please wait before trying again.', retryAfter: rateCheck.retryAfter },
        { status: 429 }
      );
    }

    // Find user + generate OTP in parallel ΓÇö both are independent
    const [userResult] = await Promise.all([
      data.email
        ? prisma.user.findUnique({ where: { email: data.email }, select: { id: true, email: true } })
        : prisma.customer.findFirst({
            where: { phone: data.phone!.replace(/\s/g, '') },
            select: { user: { select: { id: true, email: true } } },
          }).then(c => c?.user ?? null),
    ]);
    const user = userResult as { id: string; email: string } | null;

    // Generate 6-digit OTP
    const otp = crypto.randomInt(100000, 999999).toString();
    const otpExpiry = new Date(Date.now() + 5 * 60 * 1000); // 5 minutes
    const verificationId = crypto.randomUUID();

    // FIX #5: Hash the OTP before storing ΓÇö plain-text OTP in DB is a data-leak risk.
    // We store HMAC-SHA256(otp, OTP_HASH_SECRET) so a DB read never reveals the code.
    // CRITICAL: OTP_HASH_SECRET must be configured in production
    const otpHash = crypto.createHmac('sha256', otpSecret).update(otp).digest('hex');

    // Store user association, purpose, and hash before reporting success.
    if (user) {
      try {
        await storeOtpChallenge(verificationId, {
          userId: user.id,
          purpose: data.purpose,
          codeHash: otpHash,
          expiresAt: otpExpiry.getTime(),
        });
      } catch {
        return NextResponse.json({ error: 'OTP security controls are unavailable.' }, { status: 503 });
      }
    }
    // No user found ΓÇö OTP not stored, confirm will fail gracefully (prevents enumeration)

    // Send email/SMS ΓÇö must await to ensure delivery completes before serverless freeze
    // Vercel freezes execution immediately after response is sent; fire-and-forget fails
    if (data.email && user) {
      await emailService.sendGenericEmail({
        from: 'DriveBook Account Verification <verification@drivebook.com.au>',
        to: data.email,
        subject: `${otp} is your DriveBook verification code`,
        html: `
          <div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px">
            <h2 style="margin:0 0 8px;font-size:18px;color:#0f172a">Your verification code</h2>
            <p style="margin:0 0 20px;color:#475569;font-size:14px">
              Enter this code in the DriveBook flow that requested it. It expires in 5 minutes.
            </p>
            <div style="background:#f1f5f9;border-radius:10px;padding:24px;text-align:center;margin-bottom:20px">
              ${otp.split('').map(d =>
                `<span style="display:inline-block;width:40px;height:48px;line-height:48px;background:#fff;border:2px solid #e2e8f0;border-radius:8px;font-size:28px;font-weight:bold;color:#0f172a;text-align:center;margin:0 3px">${d}</span>`
              ).join('')}
            </div>
            <p style="margin:0 0 8px;color:#64748b;font-size:13px;text-align:center">
              Or copy the full code: <strong style="color:#0f172a;letter-spacing:4px">${otp}</strong>
            </p>
            <p style="margin:16px 0 0;color:#94a3b8;font-size:12px">
              If you didn't request this code, someone may be attempting to access your account.
              You can safely ignore this email ΓÇö your account remains secure.
            </p>
          </div>
        `,
      }).catch((err: any) => { console.error('[OTP] Email delivery failed:', err); throw err; });
    } else if (data.phone && user) {
      const { smsService } = await import('@/lib/services/sms');
      const delivered = await smsService.sendSMS({
        to: data.phone!,
        message: `DriveBook verification code: ${otp}. Expires in 5 minutes.`,
      });
      if (!delivered) {
        console.error('[OTP] SMS delivery reported failure');
        return NextResponse.json({ error: 'OTP security controls are unavailable.' }, { status: 503 });
      }
    }

    return NextResponse.json({
      success: true,
      verificationId,
      expiresAt: otpExpiry.toISOString(),
      message: `Verification code sent to ${data.phone || data.email}`,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.errors }, { status: 400 });
    }
    console.error('OTP send error:', error);
    return NextResponse.json({ error: 'Failed to send verification code' }, { status: 500 });
  }
}