import { z } from 'zod'

export const lessonSlotSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  pickup: z.string().trim().min(5).max(300),
})

export const bookingProposalSchema = z.object({
  packageType: z.enum(['CUSTOM', 'PACKAGE_6', 'PACKAGE_10', 'PACKAGE_15']),
  hours: z.number().int().min(1).max(100),
  includeTestPackage: z.boolean().default(false),
  lessons: z.array(lessonSlotSchema).min(1).max(15),
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email().max(254),
  phone: z.string().trim().regex(/^\+?[\d ()-]{8,24}$/),
}).superRefine((value, context) => {
  const packageHours = value.packageType === 'PACKAGE_6' ? 6
    : value.packageType === 'PACKAGE_10' ? 10
      : value.packageType === 'PACKAGE_15' ? 15 : value.hours
  if (packageHours !== value.hours) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['hours'],
      message: 'Hours must match the selected package.',
    })
  }
  if (value.lessons.length > value.hours) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['lessons'],
      message: 'Scheduled lessons cannot exceed the selected package hours.',
    })
  }
  const seen = new Set<string>()
  value.lessons.forEach((lesson, index) => {
    const key = `${lesson.date}T${lesson.time}`
    if (seen.has(key)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['lessons', index],
        message: 'A lesson time may only be scheduled once.',
      })
    }
    seen.add(key)
  })
})

export type BookingProposal = z.infer<typeof bookingProposalSchema>

export function buildBulkBookingPayload(providerId: string, proposal: BookingProposal, emailOwnershipToken?: string) {
  return {
    providerId,
    packageType: proposal.packageType,
    hours: proposal.hours,
    includeTestPackage: proposal.includeTestPackage ?? false,
    bookingType: 'now' as const,
    registrationType: 'myself' as const,
    accountHolderName: proposal.name,
    accountHolderEmail: proposal.email,
    accountHolderPhone: proposal.phone.replace(/\s+/g, ''),
    ...(emailOwnershipToken ? { emailOwnershipToken } : {}),
    scheduledBookings: proposal.lessons.map(lesson => ({
      date: lesson.date,
      time: lesson.time,
      duration: 60,
      pickupLocation: lesson.pickup,
      pickupValidated: false,
    })),
  }
}

export function onlyProviderBookings<T extends { provider?: { id?: string } }>(
  bookings: T[],
  providerId: string,
) {
  return bookings.filter(booking => booking.provider?.id === providerId)
}

export function hasAvailableSlot(
  slots: Array<{ time?: string }> | undefined,
  time: string,
) {
  return Array.isArray(slots) && slots.some(slot => slot.time === time)
}

export const bookingIdentitySchema = z.object({
  email: z.string().trim().email().max(254),
  verificationToken: z.string().min(32).max(128),
  purpose: z.enum(['cancel', 'reschedule']),
})

export function providerActionEnabled(
  actions: unknown,
  action: 'book' | 'cancel' | 'reschedule',
) {
  return Array.isArray(actions) && actions.includes(action)
}
