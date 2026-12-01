'use client';

import { useState, useEffect } from 'react';
import { useSearchParams } from 'next/navigation';
import { SUBSCRIPTION_PLANS } from '@/lib/config/subscriptions';
import { X, ArrowUp, ArrowDown, CreditCard, CheckCircle, AlertTriangle, Loader2 } from 'lucide-react';

interface SubscriptionPlansProps {
  currentTier: string;
  currentStatus: string;
  providerId: string;
  hasUsedTrial?: boolean; // SUB-01 fix: prevent trial reset exploit
  isLapsed?: boolean;     // Provider whose trial ended without payment — needs paid checkout, not trial
}

type DialogType = 'upgrade-trial' | 'downgrade-trial' | 'active-change' | null;

interface DialogState {
  type: DialogType;
  targetTier: string;
}

const TIER_ORDER: Record<string, number> = { BASIC: 1, PRO: 2, STUDIO: 3, PREMIUM: 4 };
const TIER_COLOR: Record<string, string> = {
  BASIC:    'text-gray-700',
  PRO:      'text-blue-700',
  STUDIO:   'text-indigo-700',
  PREMIUM:  'text-purple-700',
};

function isUpgrade(from: string, to: string) {
  return (TIER_ORDER[to] || 0) > (TIER_ORDER[from] || 0);
}

// ── Confirmation Dialog ───────────────────────────────────────────────────────

function PlanChangeDialog({
  dialog,
  currentTier,
  currentStatus,
  billingCycle,
  onClose,
  onConfirm,
  loading,
}: {
  dialog: DialogState;
  currentTier: string;
  currentStatus: string;
  billingCycle: 'monthly' | 'annual';
  onClose: () => void;
  onConfirm: () => void;
  loading: boolean;
}) {
  const targetPlan = SUBSCRIPTION_PLANS[dialog.targetTier as keyof typeof SUBSCRIPTION_PLANS];
  const currentPlan = SUBSCRIPTION_PLANS[currentTier as keyof typeof SUBSCRIPTION_PLANS];
  const upgrade = isUpgrade(currentTier, dialog.targetTier);
  const targetPrice = billingCycle === 'monthly' ? targetPlan.monthlyPrice : targetPlan.annualPrice;

  const content = {
    'upgrade-trial': {
      icon: <ArrowUp className="w-6 h-6 text-green-600" />,
      iconBg: 'bg-green-100',
      title: `Upgrade to ${targetPlan.name}`,
      body: (
        <div className="space-y-3 text-sm text-gray-600">
          <p>
            You're switching from <strong>{currentPlan.name}</strong> to <strong className={TIER_COLOR[dialog.targetTier]}>{targetPlan.name}</strong> during your trial.
          </p>
          <div className="bg-green-50 border border-green-200 rounded-lg p-3">
            <p className="font-semibold text-green-800 mb-1">What changes immediately:</p>
            <ul className="space-y-1 text-green-700">
              <li>✓ Commission rate: {currentPlan.commissionRate}% → <strong>{targetPlan.commissionRate}%</strong></li>
              <li>✓ All {targetPlan.name} features unlocked</li>
              <li>✓ Your trial end date stays the same</li>
            </ul>
          </div>
          <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 text-blue-800">
            <p className="text-xs">When your trial ends, you'll be charged <strong>${targetPrice}/{billingCycle === 'monthly' ? 'month' : 'year'}</strong> for {targetPlan.name}.</p>
          </div>
        </div>
      ),
      confirmLabel: `Upgrade to ${targetPlan.name}`,
      confirmStyle: 'bg-emerald-600 hover:bg-green-700 text-foreground',
    },
    'downgrade-trial': {
      icon: <ArrowDown className="w-6 h-6 text-amber-600" />,
      iconBg: 'bg-amber-100',
      title: `Downgrade to ${targetPlan.name}`,
      body: (
        <div className="space-y-3 text-sm text-gray-600">
          <p>
            You're switching from <strong>{currentPlan.name}</strong> to <strong>{targetPlan.name}</strong> during your trial.
          </p>
          <div className="bg-amber-50 border border-amber-200 rounded-lg p-3">
            <p className="font-semibold text-amber-800 mb-1">What changes immediately:</p>
            <ul className="space-y-1 text-amber-700">
              <li>• Commission rate: {currentPlan.commissionRate}% → <strong>{targetPlan.commissionRate}%</strong></li>
              <li>• Some features will be removed</li>
              <li>• Your trial end date stays the same</li>
            </ul>
          </div>
          <div className="bg-gray-50 border border-gray-200 rounded-lg p-3 text-gray-600">
            <p className="text-xs">When your trial ends, you'll be charged <strong>${targetPrice}/{billingCycle === 'monthly' ? 'month' : 'year'}</strong> for {targetPlan.name}.</p>
          </div>
        </div>
      ),
      confirmLabel: `Downgrade to ${targetPlan.name}`,
      confirmStyle: 'bg-amber-600 hover:bg-amber-700 text-foreground',
    },
    'active-change': {
      icon: <CreditCard className="w-6 h-6 text-blue-600" />,
      iconBg: 'bg-blue-100',
      title: upgrade ? `Upgrade to ${targetPlan.name}` : `Downgrade to ${targetPlan.name}`,
      body: (
        <div className="space-y-3 text-sm text-gray-600">
          <p>
            You have an active paid subscription on <strong>{currentPlan.name}</strong>.
          </p>
          <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
            <p className="font-semibold text-blue-900 mb-2">You'll be taken to the Stripe Billing Portal where you can:</p>
            <ul className="space-y-1 text-blue-800">
              {upgrade ? (
                <>
                  <li>✓ Upgrade to {targetPlan.name} — Stripe calculates the prorated difference</li>
                  <li>✓ New rate applies immediately after payment</li>
                  <li>✓ Commission changes to {targetPlan.commissionRate}% for new bookings</li>
                </>
              ) : (
                <>
                  <li>• Downgrade to {targetPlan.name} at end of current billing period</li>
                  <li>• You keep {currentPlan.name} features until then</li>
                  <li>• Commission changes to {targetPlan.commissionRate}% when downgrade takes effect</li>
                </>
              )}
            </ul>
          </div>
          <div className="flex items-start gap-2 text-xs text-muted-foreground/60">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-500" />
            <p>Existing confirmed bookings keep their original commission rate — only new bookings are affected.</p>
          </div>
        </div>
      ),
      confirmLabel: 'Open Billing Portal →',
      confirmStyle: 'bg-primary hover:bg-primary/90 text-foreground',
    },
  };

  const c = content[dialog.type!];
  if (!c) return null;

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md" onClick={e => e.stopPropagation()}>
        {/* Header */}
        <div className="flex items-center gap-3 p-5 border-b border-gray-100">
          <div className={`w-10 h-10 rounded-full ${c.iconBg} flex items-center justify-center shrink-0`}>
            {c.icon}
          </div>
          <h2 className="text-lg font-bold text-gray-900 flex-1">{c.title}</h2>
          <button onClick={onClose} className="p-1.5 hover:bg-gray-100 rounded-lg text-muted-foreground">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5">
          {c.body}
        </div>

        {/* Actions */}
        <div className="flex gap-3 p-5 border-t border-gray-100">
          <button onClick={onClose} disabled={loading}
            className="flex-1 py-2.5 border border-gray-200 text-gray-600 text-sm rounded-lg hover:bg-gray-50 disabled:opacity-50">
            Cancel
          </button>
          <button onClick={onConfirm} disabled={loading}
            className={`flex-1 flex items-center justify-center gap-2 py-2.5 text-sm font-semibold rounded-lg disabled:opacity-60 ${c.confirmStyle}`}>
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
            {loading ? 'Processing...' : c.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Main Component ────────────────────────────────────────────────────────────

export default function SubscriptionPlans({
  currentTier,
  currentStatus,
  providerId,
  hasUsedTrial = false, // SUB-01 fix
  isLapsed = false,     // trial ended without payment
}: SubscriptionPlansProps) {
  const [billingCycle, setBillingCycle] = useState<'monthly' | 'annual'>('monthly');
  const [loading, setLoading] = useState(false);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [successMsg, setSuccessMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [syncing, setSyncing] = useState(false);

  const searchParams = useSearchParams();

  // When returning from Stripe Billing Portal, sync subscription state from Stripe
  // This ensures plan changes (upgrade/downgrade) are reflected immediately
  useEffect(() => {
    const success = searchParams.get('success');
    const paymentAdded = searchParams.get('payment_added');
    const portalReturn = searchParams.get('portal_return');

    if (success === 'true' && paymentAdded === 'true') {
      // Payment method added (trial provider) — sync subscription state from Stripe immediately
      setSyncing(true);
      const url = new URL(window.location.href);
      url.searchParams.delete('success');
      url.searchParams.delete('payment_added');
      window.history.replaceState({}, '', url.toString());

      fetch('/api/instructor/subscription/sync', { method: 'POST' })
        .then(r => r.json())
        .then(data => {
          if (data.synced) {
            setSuccessMsg(data.tierChanged
              ? `Plan activated — now on ${data.tier}. Welcome!`
              : 'Payment method added and subscription is active.');
          } else {
            setSuccessMsg('Payment method added successfully.');
          }
          setTimeout(() => window.location.reload(), 2000);
        })
        .catch(() => {
          setSuccessMsg('Payment method added. Your subscription will activate shortly.');
          setTimeout(() => window.location.reload(), 2000);
        })
        .finally(() => setSyncing(false));
    } else if (success === 'true' && !paymentAdded) {
      // Lapsed provider returning from Stripe Checkout.
      // The webhook may not have landed yet — treat synced:false as PENDING,
      // never as activation. Retry the sync once, then reload.
      setSyncing(true);
      const url = new URL(window.location.href);
      url.searchParams.delete('success');
      window.history.replaceState({}, '', url.toString());

      const runSync = (attempt: number): Promise<void> =>
        fetch('/api/instructor/subscription/sync', { method: 'POST' })
          .then(r => r.json())
          .then(data => {
            if (data.synced) {
              setSuccessMsg(data.tierChanged
                ? `Subscription activated — welcome to ${data.tier}!`
                : 'Subscription is active. Your account is fully restored.');
              setTimeout(() => window.location.reload(), 1500);
            } else if (attempt < 2) {
              // Webhook not landed yet — wait 4s and retry
              setSuccessMsg('Payment received — updating your account, one moment…');
              return new Promise(resolve => setTimeout(resolve, 4000)).then(() => runSync(attempt + 1));
            } else {
              // Still not synced after retries — reload; webhook will land shortly
              setSuccessMsg('Payment received. Your account will activate within a minute or two — this page will refresh.');
              setTimeout(() => window.location.reload(), 6000);
            }
          });

      runSync(0)
        .catch(() => {
          setSuccessMsg('Payment received. Your account will update shortly — this page will refresh.');
          setTimeout(() => window.location.reload(), 4000);
        })
        .finally(() => setSyncing(false));
    } else if (portalReturn === 'true') {
      // Returning from billing portal after a plan change — sync from Stripe
      setSyncing(true);
      // Clean up URL params immediately
      const url = new URL(window.location.href);
      url.searchParams.delete('portal_return');
      window.history.replaceState({}, '', url.toString());

      fetch('/api/instructor/subscription/sync', { method: 'POST' })
        .then(r => r.json())
        .then(data => {
          if (data.synced) {
            if (data.tierChanged) {
              setSuccessMsg(`Plan updated to ${data.tier}. Commission rate now applies to new bookings.`);
            } else if (data.cancelAtPeriodEnd) {
              setSuccessMsg('Subscription set to cancel at end of billing period.');
            } else {
              setSuccessMsg('Billing details updated successfully.');
            }
            setTimeout(() => window.location.reload(), 2000);
          }
        })
        .catch(() => {
          // Sync failed — page reload will show current DB state
          window.location.reload();
        })
        .finally(() => setSyncing(false));
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const isOnTrial = currentStatus === 'TRIAL';
  const isActive = currentStatus === 'ACTIVE';
  const isPastDue = currentStatus === 'PAST_DUE';

  const handlePlanClick = (tier: string) => {
    setErrorMsg('');
    setSuccessMsg('');

    if (isOnTrial) {
      // Trial: change tier immediately via our API
      const type = isUpgrade(currentTier, tier) ? 'upgrade-trial' : 'downgrade-trial';
      setDialog({ type, targetTier: tier });
    } else if (isActive || isPastDue) {
      // Active paid: route to Stripe Billing Portal
      setDialog({ type: 'active-change', targetTier: tier });
    } else if (isLapsed) {
      // Lapsed provider: trial already used — go straight to paid Stripe Checkout
      executeLapsedCheckout(tier);
    } else {
      // Brand-new provider: start trial
      executeTrialStart(tier);
    }
  };

  const executeTrialStart = async (tier: string) => {
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/instructor/subscription', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tier, billingCycle }),
      });
      const data = await res.json();
      if (res.ok) {
        if (data.checkoutUrl) window.location.href = data.checkoutUrl;
        else { setSuccessMsg(data.message || 'Trial started!'); setTimeout(() => window.location.reload(), 1500); }
      } else {
        setErrorMsg(data.error || 'Failed to start trial');
      }
    } catch { setErrorMsg('Something went wrong. Please try again.'); }
    finally { setLoading(false); }
  };

  // Lapsed providers: trial already used — POST sends them to paid Stripe Checkout
  const executeLapsedCheckout = async (tier: string) => {
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/instructor/subscription', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tier, billingCycle }),
      });
      const data = await res.json();
      if (res.ok && data.checkoutUrl) {
        window.location.href = data.checkoutUrl;
      } else {
        setErrorMsg(data.error || 'Failed to start checkout. Please try again.');
      }
    } catch { setErrorMsg('Something went wrong. Please try again.'); }
    finally { setLoading(false); }
  };

  const executeTrialChange = async (tier: string) => {
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/instructor/subscription', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tier, billingCycle }),
      });
      const data = await res.json();
      if (res.ok) {
        if (data.checkoutUrl) {
          window.location.href = data.checkoutUrl;
        } else {
          setDialog(null);
          setSuccessMsg(data.message || `Switched to ${tier} plan`);
          setTimeout(() => window.location.reload(), 1500);
        }
      } else {
        setDialog(null);
        setErrorMsg(data.error || 'Failed to change plan');
      }
    } catch { setDialog(null); setErrorMsg('Something went wrong. Please try again.'); }
    finally { setLoading(false); }
  };

  const executeActivePlanChange = async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/instructor/subscription/billing-portal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          return_url: window.location.href,
          targetTier: dialog?.targetTier,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        if (data.url) window.location.href = data.url;
        else if (data.checkoutUrl) window.location.href = data.checkoutUrl;
        else { setDialog(null); setErrorMsg('Could not open billing portal. Please try again.'); }
      } else {
        setDialog(null);
        setErrorMsg(data.error || 'Failed to open billing portal');
      }
    } catch { setDialog(null); setErrorMsg('Something went wrong. Please try again.'); }
    finally { setLoading(false); }
  };

  const handleDialogConfirm = () => {
    if (!dialog) return;
    if (dialog.type === 'active-change') {
      executeActivePlanChange();
    } else {
      executeTrialChange(dialog.targetTier);
    }
  };

  const handleManageBilling = async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/instructor/subscription/billing-portal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ return_url: window.location.href }),
      });
      const data = await res.json();
      if (res.ok) {
        if (data.url) window.location.href = data.url;
        else if (data.checkoutUrl) window.location.href = data.checkoutUrl;
        else setErrorMsg('Could not open billing portal.');
      } else {
        setErrorMsg(data.error || 'Failed to open billing portal');
      }
    } catch { setErrorMsg('Something went wrong.'); }
    finally { setLoading(false); }
  };

  const getButtonText = (tier: string): string => {
    if (currentTier === tier && isActive) return 'Current Plan';
    if (currentTier === tier && isOnTrial) return 'Current Plan (Trial)';
    if (isActive || isPastDue) return isUpgrade(currentTier, tier) ? 'Upgrade' : 'Downgrade';
    if (isOnTrial) return isUpgrade(currentTier, tier) ? 'Upgrade' : 'Downgrade';
    if (isLapsed) return 'Subscribe Now';
    return 'Start Free Trial';
  };

  const activePlans = [
    { tier: 'BASIC',    plan: SUBSCRIPTION_PLANS.BASIC,    badge: null,             badgeColor: '',              highlight: false, comingSoon: false },
    { tier: 'PRO',      plan: SUBSCRIPTION_PLANS.PRO,      badge: 'POPULAR',        badgeColor: 'bg-primary',    highlight: true,  comingSoon: false },
    { tier: 'STUDIO',   plan: SUBSCRIPTION_PLANS.STUDIO,   badge: 'CUSTOM DOMAIN',  badgeColor: 'bg-indigo-600', highlight: false, comingSoon: false },
    { tier: 'PREMIUM',  plan: SUBSCRIPTION_PLANS.PREMIUM,  badge: 'BRANDED',        badgeColor: 'bg-purple-600', highlight: false, comingSoon: false },
    { tier: 'BUSINESS', plan: null,                         badge: 'COMING SOON',    badgeColor: 'bg-rose-600',   highlight: false, comingSoon: true  },
  ];

  return (
    <div>
      {/* Dialog */}
      {dialog && (
        <PlanChangeDialog
          dialog={dialog}
          currentTier={currentTier}
          currentStatus={currentStatus}
          billingCycle={billingCycle}
          onClose={() => { if (!loading) setDialog(null); }}
          onConfirm={handleDialogConfirm}
          loading={loading}
        />
      )}

      {/* Syncing banner — shown while syncing from Stripe after billing portal return */}
      {syncing && (
        <div className="mb-4 bg-blue-50 border border-blue-200 rounded-xl px-4 py-3 flex items-center gap-2 text-sm text-blue-800">
          <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
          Syncing your plan changes from Stripe...
        </div>
      )}

      {/* Success / Error banners */}
      {successMsg && (
        <div className="mb-4 bg-green-50 border border-green-200 rounded-xl px-4 py-3 flex items-center gap-2 text-sm text-green-800">
          <CheckCircle className="w-4 h-4 shrink-0" /> {successMsg}
        </div>
      )}
      {errorMsg && (
        <div className="mb-4 bg-red-50 border border-red-200 rounded-xl px-4 py-3 flex items-center gap-2 text-sm text-red-800">
          <AlertTriangle className="w-4 h-4 shrink-0" /> {errorMsg}
        </div>
      )}

      {/* Manage Billing button */}
      {(isActive || isOnTrial || isPastDue) && (
        <div className="mb-8 flex justify-end">
          <button
            onClick={handleManageBilling}
            disabled={loading}
            className="px-5 py-2.5 bg-gray-800 text-foreground rounded-lg hover:bg-gray-900 transition-colors flex items-center gap-2 text-sm font-medium disabled:opacity-50"
          >
            <CreditCard className="h-4 w-4" />
            {isPastDue ? 'Update Payment Method' : 'Manage Billing & Payment'}
          </button>
        </div>
      )}

      {/* Billing Cycle Toggle */}
      <div className="flex justify-center mb-8">
        <div className="bg-gray-100 rounded-lg p-1 inline-flex">
          <button
            onClick={() => setBillingCycle('monthly')}
            className={`px-6 py-2 rounded-md text-sm font-medium transition-colors ${billingCycle === 'monthly' ? 'bg-white text-gray-900 shadow' : 'text-gray-600 hover:text-gray-900'}`}
          >
            Monthly
          </button>
          <button
            onClick={() => setBillingCycle('annual')}
            className={`px-6 py-2 rounded-md text-sm font-medium transition-colors ${billingCycle === 'annual' ? 'bg-white text-gray-900 shadow' : 'text-gray-600 hover:text-gray-900'}`}
          >
            Annual
            <span className="ml-2 text-xs text-green-600 font-semibold">Save 17%</span>
          </button>
        </div>
      </div>

      {/* Plans Grid — 5 cards: 4 active + 1 coming soon */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-5">
        {activePlans.map(({ tier, plan, badge, badgeColor, highlight, comingSoon }) => {
          const isCurrent = currentTier === tier;
          const isDisabled = loading || (isCurrent && isActive) || comingSoon;

          return (
            <div
              key={tier}
              className={`bg-white rounded-xl shadow-md overflow-hidden relative flex flex-col transition-all
                ${isCurrent ? 'ring-2 ring-blue-500' : ''}
                ${comingSoon ? 'opacity-75' : ''}
                ${highlight ? 'shadow-lg' : ''}
              `}
            >
              {badge && (
                <div className={`absolute top-0 right-0 ${badgeColor} text-foreground px-3 py-1 text-xs font-semibold rounded-bl-lg`}>
                  {badge}
                </div>
              )}

              <div className="p-5 flex-1">
                <h3 className="text-xl font-bold text-gray-900">
                  {comingSoon ? 'Business' : plan!.name}
                </h3>
                <p className="mt-1 text-sm text-muted-foreground/60">
                  {tier === 'BASIC'    && 'Individual instructor'}
                  {tier === 'PRO'      && 'Growing your business'}
                  {tier === 'STUDIO'   && 'Your own branded domain'}
                  {tier === 'PREMIUM'  && 'Enhanced marketplace branding'}
                  {tier === 'BUSINESS' && 'Multi-provider — schools & agencies'}
                </p>

                {comingSoon ? (
                  <div className="mt-4 space-y-4">
                    <div>
                      <span className="text-3xl font-bold text-gray-400">$???</span>
                      <span className="text-muted-foreground/60 text-sm">/mo</span>
                    </div>
                    <ul className="space-y-2">
                      {[
                        'Everything in Premium',
                        'Unlimited providers under one account',
                        'Role-based access (admin, manager, provider)',
                        'School-level branding across all providers',
                        'Centralised payouts & reporting',
                        'Dedicated account manager',
                      ].map((f, i) => (
                        <li key={i} className="flex items-start gap-2 text-sm text-gray-500">
                          <svg className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                          </svg>
                          {f}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <div className="mt-4">
                    <span className="text-3xl font-bold text-gray-900">
                      ${billingCycle === 'monthly' ? plan!.monthlyPrice : plan!.annualPrice}
                    </span>
                    <span className="text-muted-foreground/60 text-sm">/{billingCycle === 'monthly' ? 'mo' : 'yr'}</span>
                    {!hasUsedTrial ? (
                      <p className="mt-1 text-xs text-muted-foreground">{plan!.trialDays}-day free trial</p>
                    ) : isLapsed ? (
                      <p className="mt-1 text-xs text-gray-500">No free trial</p>
                    ) : (
                      <p className="mt-1 text-xs text-gray-500">Trial already used</p>
                    )}
                  </div>
                )}

                {!comingSoon && (
                  <ul className="mt-4 space-y-2">
                    {(plan!.features as unknown as string[]).map((feature, i) => {
                      if (feature === '— Coming soon —') {
                        return (
                          <li key={i} className="flex items-center gap-2 pt-1">
                            <div className="flex-1 h-px bg-gray-200" />
                            <span className="text-xs text-muted-foreground font-medium whitespace-nowrap">Coming soon</span>
                            <div className="flex-1 h-px bg-gray-200" />
                          </li>
                        )
                      }
                      const dividerIndex = (plan!.features as unknown as string[]).indexOf('— Coming soon —')
                      const isComingSoon = dividerIndex !== -1 && i > dividerIndex
                      return (
                        <li key={i} className={`flex items-start gap-2 text-sm ${isComingSoon ? 'text-muted-foreground' : 'text-gray-700'}`}>
                          {isComingSoon ? (
                            <svg className="h-4 w-4 text-foreground shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                            </svg>
                          ) : (
                            <svg className="h-4 w-4 text-green-500 shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                            </svg>
                          )}
                          {feature}
                        </li>
                      )
                    })}
                  </ul>
                )}
              </div>

              <div className="px-5 pb-5">
                {comingSoon ? (
                  <div className="space-y-2">
                    <button disabled className="w-full py-2.5 px-4 rounded-lg text-sm font-medium bg-gray-100 text-muted-foreground cursor-not-allowed">
                      Coming Soon
                    </button>
                    <p className="text-center text-xs text-muted-foreground/60">
                      Get notified when it launches →{' '}
                      <a
                        href="mailto:hello@drivebook.com.au?subject=Business tier waitlist"
                        className="text-rose-500 hover:underline font-medium"
                      >
                        Join waitlist
                      </a>
                    </p>
                  </div>
                ) : (
                  <button
                    onClick={() => !isDisabled && handlePlanClick(tier)}
                    disabled={isDisabled}
                    className={`w-full py-2.5 px-4 rounded-lg text-sm font-medium transition-colors
                      ${isCurrent && isActive
                        ? 'bg-gray-100 text-muted-foreground cursor-not-allowed'
                        : highlight
                          ? 'bg-primary text-foreground hover:bg-primary/90'
                          : tier === 'STUDIO'
                            ? 'bg-indigo-600 text-foreground hover:bg-indigo-700'
                            : tier === 'PREMIUM'
                              ? 'bg-purple-600 text-foreground hover:bg-purple-700'
                              : 'bg-gray-800 text-foreground hover:bg-gray-900'
                      }`}
                  >
                    {loading && dialog?.targetTier === tier ? (
                      <span className="flex items-center justify-center gap-2">
                        <Loader2 className="w-4 h-4 animate-spin" /> Processing...
                      </span>
                    ) : getButtonText(tier)}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-10 bg-blue-50 rounded-xl p-6">
        <h3 className="text-base font-semibold text-gray-900 mb-4">Why upgrade?</h3>
        <div className="grid grid-cols-1 sm:grid-cols-5 gap-4">
          <div>
            <div className="text-2xl font-bold text-blue-600">15% → 10%</div>
            <p className="text-sm text-gray-600 mt-1">Lower commission as you grow</p>
          </div>
          <div>
            <div className="text-2xl font-bold text-blue-600">AI receptionist</div>
            <p className="text-sm text-gray-600 mt-1">Pro+: dedicated voice line for bookings</p>
          </div>
          <div>
            <div className="text-2xl font-bold text-blue-600">Custom domain</div>
            <p className="text-sm text-gray-600 mt-1">Studio+: your own branded URL</p>
          </div>
          <div>
            <div className="text-2xl font-bold text-blue-600">Branded</div>
            <p className="text-sm text-gray-600 mt-1">Premium: enhanced marketplace branding</p>
          </div>
          <div className="opacity-60">
            <div className="text-2xl font-bold text-rose-500">Multi-provider</div>
            <p className="text-sm text-gray-600 mt-1">Business: schools & agencies — coming soon</p>
          </div>
        </div>
      </div>
    </div>
  );
}
