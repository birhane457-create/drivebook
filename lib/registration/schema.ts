import { z } from 'zod'

/**
 * Shared registration payload schemas.
 *
 * The marketplace schema is byte-for-byte the previous inline schema from
 * app/api/register/route.ts. The tradie schema narrows it: businessModel and
 * termsAccepted are intentionally absent from the tradie pick so a client-
 * supplied "businessModel":"MARKETPLACE" is parsed-and-discarded (never read,
 * never rejected by strict-mode) while the server-side SAAS forcing in
 * perform-registration remains the only model authority.
 */

export const marketplaceRegistrationSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  name: z.string().min(2),
  phone: z.string()
    .transform(s => s.replace(/\s+/g, ''))
    .refine(p => /^\+?\d{9,15}$/.test(p), 'Invalid phone number'),
  businessType: z.enum(['driving', 'plumber', 'electrician', 'beauty', 'tax']).optional().default('driving'),
  businessModel: z.enum(['MARKETPLACE', 'SAAS']).optional(),
  organisationType: z.enum(['INDIVIDUAL_INSTRUCTOR', 'DRIVING_SCHOOL', 'SOLE_TRADER', 'REGISTERED_BUSINESS', 'BUSINESS']).optional(),
  privacyAccepted: z.literal(true, {
    errorMap: () => ({ message: 'Privacy policy acceptance is required.' }),
  }),
  baseAddress: z.string().optional().default(''),
  hourlyRate: z.number().optional().default(65),
  vehicleTypes: z.array(z.enum(['AUTO', 'MANUAL'])).optional().default(['AUTO']),
  serviceRadiusKm: z.number().optional().default(20),
  licenseNumber: z.string().optional(),
  insuranceNumber: z.string().optional(),
  termsAccepted: z.boolean().optional(),
  saasTermsAccepted: z.boolean().optional(),
})

/** The only industries reachable through /api/register/tradies. */
export const TRADIE_REGISTRATION_INDUSTRIES = ['plumber', 'electrician', 'beauty', 'tax'] as const

export const tradieRegistrationSchema = marketplaceRegistrationSchema
  .pick({
    email: true,
    password: true,
    name: true,
    phone: true,
    privacyAccepted: true,
    saasTermsAccepted: true,
    baseAddress: true,
    serviceRadiusKm: true,
  })
  .extend({
    businessType: z.enum(TRADIE_REGISTRATION_INDUSTRIES),
    organisationType: z.enum(['SOLE_TRADER', 'REGISTERED_BUSINESS']).optional(),
  })

export type MarketplaceRegistrationInput = z.infer<typeof marketplaceRegistrationSchema>
export type TradieRegistrationInput = z.infer<typeof tradieRegistrationSchema>
