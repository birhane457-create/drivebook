'use client'

import { useState } from 'react'
import { AlertTriangle, CheckCircle2 } from 'lucide-react'

/**
 * SaaS terms acceptance action for PENDING providers.
 *
 * While terms are unpublished this renders the informational banner (no
 * acceptance is possible or required). Once terms are published with a server
 * version, it renders the affirmative acceptance contract: the published terms
 * link and version are shown, an explicit checkbox must be ticked, and only
 * then does the Accept button POST { accepted: true } to
 * /api/instructor/saas-terms — the route rejects any authenticated request
 * lacking that affirmative signal, and the recorded version is always the
 * server-side published constant.
 */
export default function SaasTermsAcceptance({
  published,
  version,
  termsUrl,
}: {
  published: boolean
  version: string | null
  termsUrl: string
}) {
  const [checked, setChecked] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState('')

  if (!published || !version) {
    return (
      <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 flex items-start gap-3">
        <div className="w-9 h-9 rounded-lg bg-amber-500/10 flex items-center justify-center shrink-0">
          <AlertTriangle className="h-4 w-4 text-amber-500" />
        </div>
        <div className="flex-1">
          <p className="text-sm font-semibold text-amber-600">Service agreement pending</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            DriveBook SaaS Terms are being finalised. Your account and all booking, scheduling and business management features are available now. You will be notified and asked to accept the terms here before commercial payment services are activated.
          </p>
        </div>
      </div>
    )
  }

  if (done) {
    return (
      <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4 flex items-center gap-3">
        <CheckCircle2 className="h-5 w-5 text-emerald-500 shrink-0" />
        <div>
          <p className="text-sm font-semibold text-emerald-600">SaaS Terms accepted</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            Agreement version {version} recorded for your account.
          </p>
        </div>
      </div>
    )
  }

  return (
    <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 flex items-start gap-3">
      <div className="w-9 h-9 rounded-lg bg-amber-500/10 flex items-center justify-center shrink-0">
        <AlertTriangle className="h-4 w-4 text-amber-500" />
      </div>
      <div className="flex-1">
        <p className="text-sm font-semibold text-amber-600">Accept the DriveBook SaaS Terms</p>
        <p className="text-xs text-muted-foreground mt-0.5">
          Review the{' '}
          <a className="text-primary underline" href={termsUrl}>
            DriveBook SaaS Terms (version {version})
          </a>{' '}
          before activating commercial payment services on your account.
        </p>
        <label className="flex items-start gap-2 text-xs text-foreground mt-3">
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => setChecked(e.target.checked)}
            className="mt-0.5"
            aria-required="true"
          />
          <span>
            I have read and accept the DriveBook SaaS Terms, version {version}, for this account.
          </span>
        </label>
        {error && <p className="text-xs text-destructive mt-2">{error}</p>}
        <button
          type="button"
          disabled={!checked || submitting}
          onClick={async () => {
            setSubmitting(true)
            setError('')
            try {
              const res = await fetch('/api/instructor/saas-terms', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ accepted: true }),
              })
              if (res.ok) {
                setDone(true)
              } else {
                const data = await res.json().catch(() => null)
                setError(data?.error || 'Acceptance could not be recorded. Please try again.')
              }
            } catch {
              setError('Network error — acceptance was not recorded.')
            } finally {
              setSubmitting(false)
            }
          }}
          className="mt-3 inline-flex items-center rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50"
        >
          {submitting ? 'Recording acceptance…' : 'Accept SaaS Terms'}
        </button>
      </div>
    </div>
  )
}
