import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { emailService } from '@/lib/services/email';
import { requirePermission } from '@/lib/auth/requireRole';
import { PERM } from '@/lib/rbac/permissions';
import { enqueueNotification, drainRetryQueueAsync } from '@/lib/services/notificationRetry';
import { writeAuditLog } from '@/lib/services/audit';
import { acquireAuthLock } from '@/lib/db/advisory-lock';

export const dynamic = 'force-dynamic';

export async function POST(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const session = await getServerSession(authOptions);

    const deny = await requirePermission(session, PERM.USERS_PROVIDERS_APPROVE);
    if (deny) return deny;

    // MEDIUM-7 FIX: Verify required documents exist before approval
    const instructorBase = await (prisma as any).provider.findUnique({
      where: { id: params.id }
    });

    if (!instructorBase) {
      return NextResponse.json({ error: 'Instructor not found' }, { status: 404 });
    }

    // Merge document fields from extension table
    const { mergeDrivingProfile } = await import('@/lib/extensions/driving/providerProfile');
    const instructor = await mergeDrivingProfile(instructorBase.id, instructorBase as any) as any;

    // Check for required documents
    const requiredDocuments = [
      'licenseImageFront',
      'licenseImageBack',
      'insurancePolicyDoc',
      'policeCheckDoc',
      'profileImage'
    ];

    const missingDocuments: string[] = [];
    for (const doc of requiredDocuments) {
      const docValue = (instructor as any)[doc];
      if (!docValue || docValue.trim() === '') {
        missingDocuments.push(doc);
      }
    }

    if (missingDocuments.length > 0) {
      return NextResponse.json({
        error: `Cannot approve instructor. Missing required documents: ${missingDocuments.join(', ')}`,
        code: 'MISSING_REQUIRED_DOCUMENTS',
        missingDocuments
      }, { status: 400 });
    }

    // All required documents present - proceed with approval
    // AUDIT-05 fix: Wrap Provider state change + audit in same transaction
    const approvedInstructor = await prisma.$transaction(async (tx) => {
      // CRIT-1: Plain SELECT for businessId before advisory lock (no FOR UPDATE).
      const providerMeta = await tx.provider.findUnique({
        where: { id: params.id },
        select: { businessId: true },
      })
      // CRIT-1: Acquire advisory locks (business first, then provider).
      await acquireAuthLock(tx, {
        businessId: providerMeta?.businessId ?? null,
        providerId: params.id,
      })
      const updated = await tx.provider.update({
        where: { id: params.id },
        data: {
          approvalStatus: 'APPROVED',
          isActive: true,
          documentsVerified: true,
          documentsVerifiedAt: new Date(),
        },
        include: {
          user: true,
        },
      });

      // AUDIT-05: Write audit log atomically with state change
      await writeAuditLog(tx, {
        action:     'APPROVE_INSTRUCTOR',
        actorId:    session!.user!.id!,
        actorRole:  'ADMIN',
        targetType: 'provider',
        targetId:   params.id,
        ipAddress:  req.headers.get('x-forwarded-for') || req.headers.get('x-real-ip'),
        userAgent:  req.headers.get('user-agent'),
        metadata:   {
          instructorName: updated.name,
          instructorEmail: updated.user?.email,
        },
        success:    true,
      });

      return updated;
    });

    // Send approval email
    try {
      if (approvedInstructor.user?.email) {
        await emailService.sendGenericEmail({
          to: approvedInstructor.user.email,
          subject: 'Congratulations! Your Instructor Application is Approved',
          html: `
            <!DOCTYPE html>
            <html>
            <head>
              <style>
                body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
                .container { max-width: 600px; margin: 0 auto; padding: 20px; }
                .header { background: linear-gradient(135deg, #10b981 0%, #059669 100%); color: white; padding: 30px; text-align: center; border-radius: 10px 10px 0 0; }
                .content { background: #f9fafb; padding: 30px; border-radius: 0 0 10px 10px; }
                .button { display: inline-block; background: #2563eb; color: white; padding: 12px 30px; text-decoration: none; border-radius: 6px; margin: 20px 0; }
                .footer { text-align: center; margin-top: 30px; color: #6b7280; font-size: 14px; }
              </style>
            </head>
            <body>
              <div class="container">
                <div class="header">
                  <h1 style="margin: 0;">🎉 Application Approved!</h1>
                </div>
                <div class="content">
                  <p>Dear ${approvedInstructor.name},</p>
                  
                  <p>Congratulations! We're excited to inform you that your application to join ${process.env.PLATFORM_NAME || 'DriveBook'} as a driving instructor has been approved!</p>
                  
                  <p><strong>What's Next?</strong></p>
                  <ul>
                    <li>Log in to your instructor dashboard</li>
                    <li>Complete your profile and set your availability</li>
                    <li>Start accepting bookings from students</li>
                    <li>Build your reputation with great reviews</li>
                  </ul>
                  
                  <div style="text-align: center;">
                    <a href="${process.env.NEXTAUTH_URL || 'http://localhost:3000'}/dashboard" class="button">Go to Dashboard</a>
                  </div>
                  
                  <p><strong>Need Help?</strong><br>
                  Check out our instructor guide or contact support at ${process.env.ADMIN_EMAIL || 'support@drivebook.com'}</p>
                  
                  <p>We're thrilled to have you on board and look forward to your success!</p>
                  
                  <p>Best regards,<br>The ${process.env.PLATFORM_NAME || 'DriveBook'} Team</p>
                  
                  <div class="footer">
                    <p>${process.env.PLATFORM_NAME || 'DriveBook'} - Your Driving Instructor Platform</p>
                  </div>
                </div>
              </div>
            </body>
            </html>
          `
        });
      }
    } catch (emailError) {
      console.error('Failed to send approval email:', emailError);
      if (approvedInstructor.user?.email) {
        await enqueueNotification({
          channel: 'EMAIL',
          recipient: approvedInstructor.user.email,
          subject: 'Your Instructor Application is Approved',
          body: `<p>Dear ${approvedInstructor.name}, congratulations! Your application has been approved. Log in to your dashboard to get started: ${process.env.NEXTAUTH_URL}/dashboard</p>`,
          idempotencyKey: `instructor-approve-email-${params.id}`,
        })
      }
      // Don't fail the approval if email fails
    }

    // Onboarding Email 6 — Approved (event-driven, fires immediately on approval)
    // Fire-and-forget — approval must not fail if this email fails.
    if (approvedInstructor.user?.email) {
      const { sendOnboardingStep } = await import('@/lib/extensions/driving/emails/onboarding-sequence')
      sendOnboardingStep(
        {
          id: approvedInstructor.id,
          name: approvedInstructor.name,
          email: approvedInstructor.user.email,
          voiceLineStatus: (approvedInstructor as any).voiceLineStatus ?? 'NONE',
          subscriptionTier: approvedInstructor.subscriptionTier ?? 'BASIC',
        },
        'onboarding.approved',
        1
      ).catch((e: any) => console.error('[approve] Onboarding approved email failed (non-critical):', e))
    }

    return NextResponse.json({ success: true, instructor: approvedInstructor });
  } catch (error) {
    console.error('Error approving instructor:', error);
    return NextResponse.json(
      { error: 'Failed to approve instructor' },
      { status: 500 }
    );
  }
}