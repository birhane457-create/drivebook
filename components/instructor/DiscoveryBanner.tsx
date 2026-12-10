'use client'

/**
 * DiscoveryBanner
 *
 * Prompts the instructor to explore DriveBook capabilities.
 * Dismissible — stored in localStorage so it doesn't reappear on the same device.
 * The backend condition (discovery not completed) is still the outer gate;
 * this component just adds the ability to hide it locally without completing discovery.
 */

import { useState, useEffect } from 'react'
import Link from 'next/link'
import { Sparkles, X } from 'lucide-react'

const DISMISSED_KEY = 'discovery-banner-dismissed'

export default function DiscoveryBanner() {
  const [visible, setVisible] = useState(false)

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
    <div className="rounded-xl border border-violet-500/30 bg-violet-500/5 p-4 flex items-start gap-3">
      <div className="w-9 h-9 rounded-lg bg-violet-500/10 flex items-center justify-center shrink-0">
        <Sparkles className="h-4 w-4 text-violet-500" />
      </div>
      <div className="flex-1">
        <p className="text-sm font-semibold text-violet-600">Explore DriveBook capabilities</p>
        <p className="text-xs text-muted-foreground mt-0.5">
          Discover how DriveBook can help your business and tell us what you need.
        </p>
      </div>
      <Link
        href="/dashboard/discovery"
        className="shrink-0 bg-violet-600 text-white px-3 py-1.5 rounded-lg text-xs font-semibold hover:bg-violet-700 transition-colors"
      >
        Explore
      </Link>
      <button
        onClick={dismiss}
        aria-label="Dismiss capabilities prompt"
        className="p-1 rounded text-violet-400/60 hover:text-violet-500 hover:bg-violet-500/10 transition-colors shrink-0"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}
