import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { redirect } from 'next/navigation';
import { prisma } from '@/lib/prisma';
import { Suspense } from 'react';
import DashboardHybridLayout from '@/components/DashboardHybridLayout';
import MobileBottomNav from '@/components/instructor/MobileBottomNav';
import ReadOnlyBanner from '@/components/instructor/ReadOnlyBanner';
import PendingApprovalBanner from '@/components/instructor/PendingApprovalBanner';
import SubscriptionSyncTrigger from '@/components/instructor/SubscriptionSyncTrigger';
import { checkSubscriptionAccess } from '@/lib/middleware/subscriptionValidation';

export const dynamic = 'force-dynamic';

/* ── Preview page for hybrid layout ────────────────────────────────────────
   Route: /dashboard-preview
   Purpose: Test the new sidebar + top bar layout before replacing the
            production dashboard layout.
   
   This page uses the same session auth as the real dashboard so permissions
   and nav groups render correctly.
   
   Once verified, the hybrid layout can replace DashboardNav in
   app/dashboard/layout.tsx.
   ───────────────────────────────────────────────────────────────────────── */

export default async function DashboardPreviewPage() {
  const session = await getServerSession(authOptions);

  if (!session?.user) {
    redirect('/login');
  }

  if (session.user.role === 'CLIENT') {
    redirect('/client-dashboard');
  }

  if (session.user.role === 'ADMIN' || session.user.role === 'SUPER_ADMIN') {
    redirect('/admin');
  }

  // Same parallel queries as production layout
  const [access, approvalStatusResult] = await Promise.all([
    checkSubscriptionAccess(session!.user!.id),
    session!.user!.providerId
      ? prisma.provider
          .findUnique({
            where: { id: session!.user!.providerId },
            select: { approvalStatus: true },
          })
          .catch((error: unknown) => {
            console.error('Dashboard approval status lookup failed:', error);
            return null;
          })
      : prisma.provider
          .findFirst({
            where: { userId: session!.user!.id },
            select: { approvalStatus: true },
          })
          .catch(() => null),
  ]);

  const isReadOnly = access.valid && (access as any).readOnly === true;
  const approvalStatus = approvalStatusResult?.approvalStatus ?? null;

  return (
    <DashboardHybridLayout>
      {/* Silently syncs Stripe subscription after portal return or payment */}
      <Suspense fallback={null}>
        <SubscriptionSyncTrigger />
      </Suspense>

      <div className="relative overflow-hidden">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top_left,_rgba(56,189,248,0.18),transparent_20%),radial-gradient(circle_at_top_right,_rgba(124,58,237,0.16),transparent_16%)]" />
        <div className="relative z-10 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
          
          {/* Status banners — same logic as production */}
          {approvalStatus !== null && approvalStatus !== 'APPROVED' && (
            <PendingApprovalBanner approvalStatus={approvalStatus} />
          )}
          {approvalStatus === 'APPROVED' && isReadOnly && (
            <ReadOnlyBanner
              reason={(access as any).reason}
              status={(access as any).status}
            />
          )}

          {/* Preview content */}
          <div className="space-y-6">
            <div>
              <h1 className="text-3xl font-bold text-foreground">Dashboard Layout Preview</h1>
              <p className="text-muted-foreground mt-2">
                Testing the new hybrid layout (top bar + collapsible sidebar).
              </p>
            </div>

            {/* Stats cards */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              <div className="bg-card rounded-xl border border-border p-6">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm text-muted-foreground">Bookings</p>
                    <p className="text-2xl font-bold text-foreground mt-1">24</p>
                  </div>
                  <div className="w-12 h-12 rounded-lg bg-blue-500/10 flex items-center justify-center">
                    📅
                  </div>
                </div>
              </div>

              <div className="bg-card rounded-xl border border-border p-6">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm text-muted-foreground">Earnings</p>
                    <p className="text-2xl font-bold text-foreground mt-1">$840</p>
                  </div>
                  <div className="w-12 h-12 rounded-lg bg-emerald-500/10 flex items-center justify-center">
                    💰
                  </div>
                </div>
              </div>

              <div className="bg-card rounded-xl border border-border p-6">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm text-muted-foreground">Customers</p>
                    <p className="text-2xl font-bold text-foreground mt-1">18</p>
                  </div>
                  <div className="w-12 h-12 rounded-lg bg-violet-500/10 flex items-center justify-center">
                    👥
                  </div>
                </div>
              </div>
            </div>

            {/* Table preview */}
            <div className="bg-card rounded-xl border border-border overflow-hidden">
              <div className="px-6 py-4 border-b border-border">
                <h2 className="text-lg font-semibold text-foreground">Recent Activity</h2>
              </div>
              <div className="p-6">
                <table className="w-full">
                  <thead>
                    <tr className="text-left text-sm text-muted-foreground border-b border-border">
                      <th className="pb-3 font-medium">Customer</th>
                      <th className="pb-3 font-medium">Date</th>
                      <th className="pb-3 font-medium">Status</th>
                      <th className="pb-3 font-medium text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[
                      { name: 'John Smith', date: 'Dec 15', status: 'Completed', amount: '$60' },
                      { name: 'Sarah Wilson', date: 'Dec 14', status: 'Scheduled', amount: '$120' },
                      { name: 'Mike Brown', date: 'Dec 13', status: 'Completed', amount: '$60' },
                    ].map((row, i) => (
                      <tr key={i} className="border-b border-border last:border-0">
                        <td className="py-3 text-sm text-foreground">{row.name}</td>
                        <td className="py-3 text-sm text-muted-foreground">{row.date}</td>
                        <td className="py-3">
                          <span className={`inline-flex items-center px-2 py-1 rounded-full text-xs font-medium ${
                            row.status === 'Completed' 
                              ? 'bg-emerald-500/10 text-emerald-400'
                              : 'bg-blue-500/10 text-blue-400'
                          }`}>
                            {row.status}
                          </span>
                        </td>
                        <td className="py-3 text-sm text-foreground text-right font-medium">{row.amount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Testing instructions */}
            <div className="bg-card rounded-xl border border-border p-6">
              <h3 className="font-semibold text-foreground mb-3">Testing Checklist</h3>
              <ul className="space-y-2 text-sm text-muted-foreground">
                <li className="flex items-start gap-2">
                  <span className="text-primary">□</span>
                  <span>Desktop: Click "Collapse" button to toggle sidebar width</span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="text-primary">□</span>
                  <span>Desktop: Refresh page — sidebar state should persist</span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="text-primary">□</span>
                  <span>Desktop: Hover over collapsed icons — tooltips should appear</span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="text-primary">□</span>
                  <span>Mobile: Tap hamburger menu → sidebar slides over content</span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="text-primary">□</span>
                  <span>Mobile: Tap outside sidebar or navigate → sidebar closes</span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="text-primary">□</span>
                  <span>All nav items match current DashboardNav (permissions work)</span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="text-primary">□</span>
                  <span>Active route highlights correctly in sidebar</span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="text-primary">□</span>
                  <span>Notifications bell and logout button work in top bar</span>
                </li>
              </ul>
            </div>
          </div>
        </div>
      </div>

      {/* Mobile bottom nav — same as production */}
      <MobileBottomNav />
    </DashboardHybridLayout>
  );
}
