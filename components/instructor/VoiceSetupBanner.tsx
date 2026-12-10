'use client'

/**
 * VoiceSetupBanner
 *
 * Shown while the instructor's AI Receptionist line is being provisioned.
 * The provider can dismiss it permanently (stored in localStorage).
 * The banner reappears only if the localStorage key is cleared — e.g. on
 * a new device, or if the instructor re-enables the feature after cancelling.
 */

import { useState, useEffect } from 'react'
import Link from 'next/link'
import { Phone, X } from 'lucide-react'

const DISMISSED_KEY = 'voice-setup-banner-dismissed'

export default function VoiceSetupBanner() {
  const [visible, setVisible] = useState(false)

  // Read the dismissed flag after mount (avoids SSR hydration mismatch)
  useEffect(() => {
    if (typeof window !== 'undefined') {
      setVisible(localStorage.getItem(DISMISSED_KEY) !== 'true')
    }
  }, [])

  if (!visible) return null

  const dismiss = () => {
    localStorage.setItem(DISMISSED_KEY, 'true')
    setVisible(false)
  }

  return (
    <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-3 flex items-center gap-3">
      <Phone className="h-4 w-4 text-amber-400 shrink-0" />
      <p className="text-sm text-amber-400 font-medium flex-1">
        AI Receptionist line being set up — usually ready within a day.
      </p>
      <Link
        href="/dashboard/settings"
        className="text-xs text-muted-foreground hover:text-foreground underline shrink-0"
      >
        Details
      </Link>
      <button
        onClick={dismiss}
        aria-label="Dismiss AI Receptionist setup notice"
        className="ml-1 p-1 rounded text-amber-400/60 hover:text-amber-400 hover:bg-amber-500/10 transition-colors shrink-0"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}
