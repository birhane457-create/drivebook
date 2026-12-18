'use client'
import { AdminPageLayout } from '@/components/ui'

import { useState, useEffect, useCallback } from 'react'
import {
  Phone,
  Plus,
  Trash2,
  CheckCircle,
  AlertCircle,
  RefreshCw,
  UserCheck,
  UserX,
  ShieldAlert,
  ShieldCheck,
  Search as SearchIcon,
  MoreVertical,
} from 'lucide-react'

interface TwilioNumber {
  id: string
  sid: string
  phoneNumber: string
  friendlyName: string | null
  areaCode: string | null
  status: 'AVAILABLE' | 'ASSIGNED' | 'PROVISIONING' | 'FAILED' | 'QUARANTINE'
  assignedTo: string | null
  assignedAt: string | null
  releasedAt?: string | null
  provider?: {
    id: string
    name: string
    subscriptionTier: string
    voiceLineStatus: string
  } | null
  notes: string | null
  createdAt: string
  // Inventory lifecycle fields (Stage 5)
  provisioningStatus: string
  provisioningError: string | null
  purchasedAt: string | null
  lastVerifiedAt: string | null
  isQuarantined: boolean
  hasTwilioSid: boolean
  sidTail: string | null
  vapiIdTail: string | null
  accountSidTail: string | null
  answeredCalls: number
  lastCallAt: string | null
  callbacks30d: number
  usageAnomaly: boolean
}

interface PoolStats {
  available: number
  assigned: number
  provisioning: number
  failed: number
  quarantine: number
  total: number
}

interface EligibleProvider {
  id: string
  name: string
  subscriptionTier: string
  businessName: string | null
  hasVoiceLine: boolean
}

interface SearchableNumber {
  phoneNumber: string
  friendlyName: string | null
  locality: string | null
}

export default function VoiceLinesAdminPage() {
  const [numbers, setNumbers] = useState<TwilioNumber[]>([])
  const [stats, setStats] = useState<PoolStats | null>(null)
  const [loading, setLoading] = useState(true)
  const [actionLoading, setActionLoading] = useState<string | null>(null)
  const [toast, setToast] = useState<{ type: 'success' | 'error'; message: string } | null>(null)
  const [showAddForm, setShowAddForm] = useState(false)
  const [addForm, setAddForm] = useState({ sid: '', phoneNumber: '', friendlyName: '', areaCode: '', notes: '' })
  const [assignForm, setAssignForm] = useState<{ numberId: string; providerId: string } | null>(null)
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null)
  // Row-actions kebab menu — one open menu per table, keeps the row compact.
  // Opens upward when the trigger sits in the lower half of the viewport so
  // the panel is never clipped by the table footer note.
  const [menuRowId, setMenuRowId] = useState<string | null>(null)
  const [menuUp, setMenuUp] = useState(false)

  function toggleRowMenu(rowId: string, trigger: HTMLElement | null) {
    if (menuRowId === rowId) {
      setMenuRowId(null)
      return
    }
    const rect = trigger?.getBoundingClientRect()
    setMenuUp(!!rect && rect.top > (typeof window !== 'undefined' ? window.innerHeight / 2 : 0))
    setMenuRowId(rowId)
  }

  // Purchase flow state
  const [showPurchase, setShowPurchase] = useState(false)
  const [purchaseAreaCode, setPurchaseAreaCode] = useState('')
  const [searchResults, setSearchResults] = useState<SearchableNumber[] | null>(null)
  const [purchaseBusy, setPurchaseBusy] = useState<string | null>(null)

  // Provider picker state (replaces free-text provider ID entry)
  const [providerOptions, setProviderOptions] = useState<EligibleProvider[]>([])
  const [providerQuery, setProviderQuery] = useState('')

  const showToast = (type: 'success' | 'error', message: string) => {
    setToast({ type, message })
    setTimeout(() => setToast(null), 4000)
  }

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch('/api/admin/voice-lines')
      if (!res.ok) throw new Error('Failed to load')
      const data = await res.json()
      setNumbers(data.numbers)
      setStats(data.stats)
    } catch {
      showToast('error', 'Failed to load voice lines')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  // Load eligible providers whenever the assign picker opens.
  useEffect(() => {
    if (!assignForm) return
    const q = providerQuery.trim()
    fetch(`/api/admin/voice-lines/providers${q ? `?q=${encodeURIComponent(q)}` : ''}`)
      .then(r => r.ok ? r.json() : { providers: [] })
      .then(d => setProviderOptions(d.providers ?? []))
      .catch(() => setProviderOptions([]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assignForm?.numberId, providerQuery])

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault()
    setActionLoading('add')
    try {
      const res = await fetch('/api/admin/voice-lines', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(addForm),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed')
      showToast('success', `Number ${addForm.friendlyName || addForm.phoneNumber} added to pool`)
      setShowAddForm(false)
      setAddForm({ sid: '', phoneNumber: '', friendlyName: '', areaCode: '', notes: '' })
      await load()
    } catch (err: any) {
      showToast('error', err.message)
    } finally {
      setActionLoading(null)
    }
  }

  async function handleAction(numberId: string, action: string, providerId?: string) {
    setActionLoading(numberId + action)
    try {
      const res = await fetch(`/api/admin/voice-lines/${numberId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, providerId }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : 'Action failed')
      showToast('success', `Action "${action}" completed`)
      setAssignForm(null)
      await load()
    } catch (err: any) {
      showToast('error', err.message)
    } finally {
      setActionLoading(null)
    }
  }

  async function handleVerify(numberId: string) {
    setActionLoading(numberId + 'verify')
    try {
      const res = await fetch(`/api/admin/voice-lines/${numberId}/verify`, { method: 'POST' })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Verification failed')
      if (data.ok) {
        showToast('success', 'Routing endpoints verified — configuration-level check only')
      } else {
        showToast('error', `Routing mismatch: ${(data.errors ?? []).join('; ') || 'see inventory error'}`)
      }
      await load()
    } catch (err: any) {
      showToast('error', err.message)
    } finally {
      setActionLoading(null)
    }
  }

  async function handleDelete(numberId: string) {
    setActionLoading(numberId + 'delete')
    try {
      const res = await fetch(`/api/admin/voice-lines/${numberId}`, { method: 'DELETE' })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Delete failed')
      showToast('success', 'Number removed from pool')
      await load()
    } catch (err: any) {
      showToast('error', err.message)
    } finally {
      setActionLoading(null)
    }
  }

  async function handleSearch() {
    setPurchaseBusy('search')
    try {
      const qs = purchaseAreaCode.trim() ? `?areaCode=${encodeURIComponent(purchaseAreaCode.trim())}` : ''
      const res = await fetch(`/api/admin/voice-lines/search${qs}`)
      const data = await res.json()
      if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : 'Search failed')
      setSearchResults(data.numbers ?? [])
    } catch (err: any) {
      showToast('error', err.message)
      setSearchResults(null)
    } finally {
      setPurchaseBusy(null)
    }
  }

  async function handlePurchase(phoneNumber: string) {
    setPurchaseBusy(phoneNumber)
    try {
      const res = await fetch('/api/admin/voice-lines/provision', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phoneNumber,
          friendlyName: purchaseAreaCode.trim() ? `AU ${purchaseAreaCode.trim()} line` : 'AU line',
          areaCode: purchaseAreaCode.trim() || undefined,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : 'Purchase failed')
      showToast('success', `Purchased ${phoneNumber} into inventory`)
      setSearchResults(prev => (prev ?? []).filter(n => n.phoneNumber !== phoneNumber))
      await load()
    } catch (err: any) {
      showToast('error', err.message)
    } finally {
      setPurchaseBusy(null)
    }
  }

  function statusBadge(status: string) {
    if (status === 'AVAILABLE')    return <span className="rounded-full bg-green-900/40 px-2 py-0.5 text-xs font-medium text-emerald-400">Available</span>
    if (status === 'ASSIGNED')     return <span className="rounded-full bg-blue-900/40 px-2 py-0.5 text-xs font-medium text-primary">Assigned</span>
    if (status === 'PROVISIONING') return <span className="rounded-full bg-yellow-900/40 px-2 py-0.5 text-xs font-medium text-yellow-400">Provisioning</span>
    if (status === 'FAILED')       return <span className="rounded-full bg-red-900/40 px-2 py-0.5 text-xs font-medium text-red-400">Failed</span>
    if (status === 'QUARANTINE')  return <span className="rounded-full bg-orange-900/40 px-2 py-0.5 text-xs font-medium text-orange-400">Quarantine</span>
    return <span className="rounded-full bg-secondary/70 px-2 py-0.5 text-xs font-medium text-muted-foreground">{status}</span>
  }

  function provisioningBadge(ps: string) {
    const tone =
      ps === 'VAPI_LINKED' ? 'text-emerald-400 bg-green-900/30'
      : ps === 'PROVISIONED' ? 'text-sky-400 bg-sky-900/30'
      : ps === 'PROVISIONING' || ps === 'PURCHASING' || ps === 'CLAIMED' ? 'text-yellow-400 bg-yellow-900/30'
      : ps === 'FAILED' ? 'text-red-400 bg-red-900/30'
      : ps === 'RELEASED' ? 'text-muted-foreground bg-secondary/60'
      : 'text-muted-foreground bg-secondary/60'
    return <span className={`rounded-full px-2 py-0.5 text-[10px] font-mono ${tone}`}>{ps}</span>
  }

  const fmtDate = (v: string | null | undefined) =>
    v ? new Date(v).toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: '2-digit' }) : '—'

  return (
    <div className="min-h-screen bg-background text-foreground">
      <AdminPageLayout title="Voice Lines" breadcrumbs={[{ label: 'Admin', href: '/admin' }, { label: 'Voice Lines' }]}>
      <div className="max-w-6xl mx-auto px-4 py-8">
      {toast && (
        <div className={`fixed top-5 right-5 z-50 flex items-center gap-3 px-4 py-3 rounded-xl shadow-lg text-foreground text-sm font-medium
          ${toast.type === 'success' ? 'bg-emerald-600' : 'bg-destructive'}`}>
          {toast.type === 'success' ? <CheckCircle className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />}
          {toast.message}
        </div>
      )}

      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
            <Phone className="h-6 w-6" />
            AI Receptionist — Voice Lines Inventory
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Central DriveBook-owned Twilio number pool. Purchases, provisioning state and assignments are managed here.
          </p>
        </div>
        <div className="flex gap-2">
          <button onClick={load} className="flex items-center gap-1.5 rounded-lg border border-border px-3 py-2 text-sm text-muted-foreground hover:text-foreground">
            <RefreshCw className="h-4 w-4" /> Refresh
          </button>
          <button
            onClick={() => { setShowPurchase(v => !v); setSearchResults(null) }}
            className="flex items-center gap-1.5 rounded-lg border border-border px-3 py-2 text-sm text-foreground hover:bg-secondary"
          >
            <SearchIcon className="h-4 w-4" /> Purchase Number
          </button>
          <button
            onClick={() => setShowAddForm(v => !v)}
            className="flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-foreground hover:bg-primary/90"
          >
            <Plus className="h-4 w-4" /> Add Existing
          </button>
        </div>
      </div>

      {/* Inventory Stats */}
      {stats && (
        <div className="grid grid-cols-6 gap-3 mb-6">
          {[
            { label: 'Available', value: stats.available, color: 'text-emerald-400' },
            { label: 'Assigned', value: stats.assigned, color: 'text-primary' },
            { label: 'Provisioning', value: stats.provisioning, color: 'text-yellow-400' },
            { label: 'Failed', value: stats.failed, color: 'text-red-400' },
            { label: 'Quarantined', value: stats.quarantine, color: 'text-orange-400' },
            { label: 'Total', value: stats.total, color: 'text-foreground' },
          ].map(s => (
            <div key={s.label} className="rounded-xl border border-border bg-card p-3 text-center">
              <div className={`text-2xl font-bold ${s.color}`}>{s.value}</div>
              <div className="text-[10px] text-gray-400 mt-1 uppercase tracking-wide">{s.label}</div>
            </div>
          ))}
        </div>
      )}

      {/* Purchase panel */}
      {showPurchase && (
        <div className="mb-6 rounded-xl border border-blue-700 bg-card p-5 space-y-4">
          <h2 className="font-semibold text-foreground flex items-center gap-2">
            <SearchIcon className="h-4 w-4" /> Purchase from Twilio (shared subaccount)
          </h2>
          <div className="flex items-end gap-3">
            <div className="flex-1">
              <label className="block text-xs font-medium text-foreground mb-1">Area code (optional)</label>
              <input value={purchaseAreaCode} onChange={e => setPurchaseAreaCode(e.target.value)}
                placeholder="08" className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-mono text-foreground" />
            </div>
            <button onClick={handleSearch} disabled={purchaseBusy === 'search'}
              className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-foreground hover:bg-primary/90 disabled:opacity-50">
              {purchaseBusy === 'search' ? 'Searching…' : 'Search numbers'}
            </button>
          </div>
          {searchResults && (
            <div className="rounded-lg border border-border divide-y divide-border max-h-64 overflow-auto">
              {searchResults.length === 0 ? (
                <div className="px-4 py-3 text-sm text-muted-foreground">No purchasable numbers matched.</div>
              ) : searchResults.map(n => (
                <div key={n.phoneNumber} className="flex items-center justify-between px-4 py-2">
                  <div>
                    <div className="font-mono text-sm text-foreground">{n.phoneNumber}</div>
                    <div className="text-xs text-gray-300">{n.friendlyName ?? '—'} · {n.locality ?? 'AU'}</div>
                  </div>
                  <button
                    onClick={() => handlePurchase(n.phoneNumber)}
                    disabled={purchaseBusy === n.phoneNumber}
                    className="rounded bg-primary px-3 py-1 text-xs font-medium text-foreground hover:bg-primary/90 disabled:opacity-50"
                  >
                    {purchaseBusy === n.phoneNumber ? 'Purchasing…' : 'Purchase'}
                  </button>
                </div>
              ))}
            </div>
          )}
          <p className="text-xs text-gray-300">
            Australian purchases may require a Twilio regulatory bundle; failures are recorded per number in the inventory below.
          </p>
        </div>
      )}

      {/* Add Existing (console-purchased) */}
      {showAddForm && (
        <form onSubmit={handleAdd} className="mb-6 rounded-xl border border-blue-700 bg-card p-5 space-y-4">
          <h2 className="font-semibold text-foreground">Add Existing Number to Inventory</h2>
          <p className="text-xs text-muted-foreground">Enter the SID and phone number from your Twilio console. The webhook URL must already be configured in Twilio.</p>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-foreground mb-1">Twilio SID <span className="text-destructive">*</span></label>
              <input required value={addForm.sid} onChange={e => setAddForm(p => ({ ...p, sid: e.target.value }))}
                placeholder="PNxxxxxxxxxxxx" className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground font-mono" />
            </div>
            <div>
              <label className="block text-xs font-medium text-foreground mb-1">Phone Number (E.164) <span className="text-destructive">*</span></label>
              <input required value={addForm.phoneNumber} onChange={e => setAddForm(p => ({ ...p, phoneNumber: e.target.value }))}
                placeholder="+61894001234" className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground font-mono" />
            </div>
            <div>
              <label className="block text-xs font-medium text-foreground mb-1">Friendly Name</label>
              <input value={addForm.friendlyName} onChange={e => setAddForm(p => ({ ...p, friendlyName: e.target.value }))}
                placeholder="(08) 9400 1234" className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground" />
            </div>
            <div>
              <label className="block text-xs font-medium text-foreground mb-1">Area Code</label>
              <input value={addForm.areaCode} onChange={e => setAddForm(p => ({ ...p, areaCode: e.target.value }))}
                placeholder="08" className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground font-mono" />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-foreground mb-1">Notes (internal)</label>
            <input value={addForm.notes} onChange={e => setAddForm(p => ({ ...p, notes: e.target.value }))}
              placeholder="e.g. Perth metro, 08 prefix" className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground" />
          </div>
          <div className="flex gap-2 justify-end">
            <button type="button" onClick={() => setShowAddForm(false)} className="rounded-lg border border-border px-4 py-2 text-sm text-muted-foreground hover:text-foreground">Cancel</button>
            <button type="submit" disabled={actionLoading === 'add'} className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-foreground hover:bg-primary/90 disabled:opacity-50">
              {actionLoading === 'add' ? 'Adding…' : 'Add to Inventory'}
            </button>
          </div>
        </form>
      )}

      {/* Inventory Table */}
      {loading ? (
        <div className="text-center text-muted-foreground py-12">Loading…</div>
      ) : numbers.length === 0 ? (
        <div className="text-center text-muted-foreground py-12 rounded-xl border border-dashed border-border">
          <Phone className="h-8 w-8 mx-auto mb-2 opacity-30" />
          <p>No numbers in the inventory yet.</p>
          <p className="text-sm mt-1">Purchase a number or add an existing Twilio number to get started.</p>
        </div>
      ) : (
        <div className="rounded-xl border border-border overflow-visible">
          <table className="w-full text-sm">
            <thead className="bg-secondary text-muted-foreground text-xs uppercase">
              <tr>
                <th className="px-4 py-3 text-left">Number</th>
                <th className="px-4 py-3 text-left">Pool</th>
                <th className="px-4 py-3 text-left">Provisioning</th>
                <th className="px-4 py-3 text-left">Identifiers</th>
                <th className="px-4 py-3 text-left">Provider</th>
                <th className="px-4 py-3 text-left">Dates</th>
                <th className="px-4 py-3 text-left">Usage</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {numbers.map(num => (
                <tr key={num.id} className="bg-card hover:bg-secondary/50 align-top">
                  <td className="px-4 py-3">
                    <div className="font-mono font-medium text-foreground">{num.friendlyName || num.phoneNumber}</div>
                    {num.friendlyName && <div className="font-mono text-xs text-gray-400">{num.phoneNumber}</div>}
                    {num.areaCode && <div className="text-[10px] text-gray-400 mt-0.5">area {num.areaCode}</div>}
                    {num.provisioningError && (
                      <div className="mt-1 max-w-xs rounded border border-red-900/60 bg-red-950/40 px-2 py-1 text-[10px] text-red-200 break-words">
                        {num.provisioningError}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3">{statusBadge(num.status)}</td>
                  <td className="px-4 py-3">
                    <div className="flex flex-col gap-1">
                      {provisioningBadge(num.provisioningStatus)}
                      {num.isQuarantined && (
                        <span className="rounded-full bg-orange-900/40 px-2 py-0.5 text-[10px] text-orange-400">held for review</span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3 font-mono text-[10px] text-gray-300 space-y-0.5">
                    <div title="Twilio phone-number SID tail">Twilio …{num.sidTail ?? '——'}</div>
                    <div title="Vapi phone-number ID tail">Vapi …{num.vapiIdTail ?? '——'}</div>
                    <div title="Twilio account SID tail">Acct …{num.accountSidTail ?? '——'}</div>
                  </td>
                  <td className="px-4 py-3">
                    {num.provider ? (
                      <div>
                        <a
                          href={`/admin/instructors/${num.provider.id}`}
                          className="text-foreground hover:text-primary hover:underline font-medium"
                        >
                          {num.provider.name}
                        </a>
                        <div className="text-xs text-gray-400">
                          {num.provider.subscriptionTier} · {num.provider.voiceLineStatus}
                        </div>
                      </div>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-[10px] text-gray-300 space-y-0.5">
                    <div>assigned {fmtDate(num.assignedAt)}</div>
                    <div>purchased {fmtDate(num.purchasedAt)}</div>
                    <div title="Last successful routing verification">verified {fmtDate(num.lastVerifiedAt)}</div>
                  </td>
                  <td className="px-4 py-3 text-[10px] text-gray-300 space-y-0.5">
                    <div title="Lifetime calls answered by assistant resolution">calls {num.answeredCalls ?? 0}</div>
                    <div title="Callbacks lodged in the last 30 days">callbacks {num.callbacks30d ?? 0}</div>
                    <div title="Most recent resolved inbound call">last call {fmtDate(num.lastCallAt)}</div>
                    {num.usageAnomaly && (
                      <span className="inline-block rounded-full bg-red-900/40 px-2 py-0.5 text-[10px] text-red-400">
                        high volume
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="relative inline-block text-left">
                      <button
                        onClick={(e) => toggleRowMenu(num.id, e.currentTarget)}
                        className="rounded border border-border px-2 py-1 text-xs text-gray-200 hover:text-white hover:bg-secondary"
                        title="Row actions"
                        aria-haspopup="menu"
                        aria-expanded={menuRowId === num.id}
                      >
                        <MoreVertical className="h-4 w-4" />
                      </button>
                      {menuRowId === num.id && (
                        <div
                          className={`absolute right-0 z-40 w-80 rounded-lg border border-border bg-card p-3 shadow-xl space-y-2 text-left ${menuUp ? 'bottom-full mb-2' : 'top-full mt-1'}`}
                          role="menu"
                          onClick={(e) => {
                            // Any button inside the menu performs (or cancels) an
                            // action and dismisses the menu; typing in the assign
                            // picker must keep it open, and the Assign trigger is
                            // marked to persist so its picker remains reachable.
                            const btn = (e.target as HTMLElement).closest('button')
                            if (btn && !btn.hasAttribute('data-keep-menu')) setMenuRowId(null)
                          }}
                        >
                    <div className="flex flex-col items-stretch gap-2">
                      {num.status === 'AVAILABLE' && !num.isQuarantined && (
                        <>
                          {assignForm?.numberId === num.id ? (
                            <div className="flex flex-col gap-1.5 min-w-56">
                              <input
                                autoFocus
                                placeholder="Search providers…"
                                className="rounded border border-border bg-background px-2 py-1 text-xs text-foreground"
                                value={providerQuery}
                                onChange={e => setProviderQuery(e.target.value)}
                              />
                              <select
                                className="rounded border border-border bg-background px-2 py-1 text-xs text-foreground"
                                value={assignForm.providerId}
                                onChange={e => setAssignForm(f => f ? { ...f, providerId: e.target.value } : null)}
                              >
                                <option value="">Select eligible provider…</option>
                                {providerOptions.map(p => (
                                  <option key={p.id} value={p.id} disabled={p.hasVoiceLine}>
                                    {p.name} · {p.subscriptionTier}{p.hasVoiceLine ? ' · has line' : ''}
                                  </option>
                                ))}
                              </select>
                              <div className="flex gap-1.5">
                                <button
                                  onClick={() => handleAction(num.id, 'assign', assignForm.providerId)}
                                  disabled={!assignForm.providerId || actionLoading === num.id + 'assign'}
                                  className="rounded bg-primary px-2 py-1 text-xs text-foreground hover:bg-primary/90 disabled:opacity-50"
                                >
                                  {actionLoading === num.id + 'assign' ? '…' : 'Assign'}
                                </button>
                                <button onClick={() => setAssignForm(null)} className="text-gray-400 hover:text-foreground text-xs">Cancel</button>
                              </div>
                            </div>
                          ) : (
                            <button
                              data-keep-menu
                              onClick={() => { setAssignForm({ numberId: num.id, providerId: '' }); setProviderQuery(''); setProviderOptions([]) }}
                              className="flex items-center gap-1 rounded border border-border px-2 py-1 text-xs text-foreground hover:bg-secondary"
                            >
                              <UserCheck className="h-3 w-3" /> Assign
                            </button>
                          )}
                          {deleteConfirmId === num.id ? (
                            <div className="flex items-center gap-1.5">
                              <button
                                onClick={() => { handleDelete(num.id); setDeleteConfirmId(null); }}
                                disabled={actionLoading === num.id + 'delete'}
                                className="rounded bg-red-700 px-2 py-1 text-xs text-foreground hover:bg-destructive disabled:opacity-50"
                              >
                                {actionLoading === num.id + 'delete' ? '…' : 'Remove'}
                              </button>
                              <button onClick={() => setDeleteConfirmId(null)} className="rounded border border-border px-2 py-1 text-xs text-muted-foreground hover:text-foreground">
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              onClick={() => setDeleteConfirmId(num.id)}
                              className="rounded border border-red-900 px-2 py-1 text-xs text-destructive hover:bg-red-900/20"
                              title="Remove from inventory — does NOT cancel in Twilio"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </>
                      )}
                      {num.status === 'ASSIGNED' && (
                        <>
                          {num.provider?.voiceLineStatus === 'ACTIVE' ? (
                            <button
                              onClick={() => handleAction(num.id, 'suspend')}
                              disabled={actionLoading === num.id + 'suspend'}
                              className="flex items-center gap-1 rounded border border-amber-700 px-2 py-1 text-xs text-amber-400 hover:bg-amber-900/20"
                            >
                              <AlertCircle className="h-3 w-3" /> Suspend
                            </button>
                          ) : (
                            <button
                              onClick={() => handleAction(num.id, 'reactivate')}
                              disabled={actionLoading === num.id + 'reactivate'}
                              className="flex items-center gap-1 rounded border border-green-700 px-2 py-1 text-xs text-emerald-400 hover:bg-green-900/20"
                            >
                              <CheckCircle className="h-3 w-3" /> Reactivate
                            </button>
                          )}
                          <button
                            onClick={() => handleAction(num.id, 'release')}
                            disabled={actionLoading === num.id + 'release'}
                            className="flex items-center gap-1 rounded border border-border px-2 py-1 text-xs text-muted-foreground hover:bg-secondary"
                          >
                            <UserX className="h-3 w-3" /> Release
                          </button>
                        </>
                      )}
                      {num.isQuarantined ? (
                        <button
                          onClick={() => handleAction(num.id, 'unquarantine')}
                          disabled={actionLoading === num.id + 'unquarantine'}
                          className="flex items-center gap-1 rounded border border-green-700 px-2 py-1 text-xs text-emerald-400 hover:bg-green-900/20"
                        >
                          <ShieldCheck className="h-3 w-3" /> Unquarantine
                        </button>
                      ) : (
                        <button
                          onClick={() => handleAction(num.id, 'quarantine')}
                          disabled={actionLoading === num.id + 'quarantine'}
                          className="flex items-center gap-1 rounded border border-orange-700 px-2 py-1 text-xs text-orange-400 hover:bg-orange-900/20"
                          title="Hold the number for admin review — assignment and live routing decline while held"
                        >
                          <ShieldAlert className="h-3 w-3" /> Quarantine
                        </button>
                      )}
                      <button
                        onClick={() => handleVerify(num.id)}
                        disabled={actionLoading === num.id + 'verify' || !num.hasTwilioSid}
                        className="flex items-center gap-1 rounded border border-border px-2 py-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-40"
                        title="Verify Twilio webhook and Vapi assistant-request routing endpoints"
                      >
                        <ShieldCheck className="h-3 w-3" /> Verify routing
                      </button>
                        </div>
                        </div>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="mt-6 rounded-xl border border-border bg-card/50 p-4 text-xs text-gray-300 space-y-1">
        <p><strong className="text-muted-foreground">Webhook URL to set in Twilio:</strong> <code className="bg-secondary px-1.5 py-0.5 rounded font-mono">https://voice.drivebook.com.au/api/voice/incoming</code></p>
        <p>All purchased numbers receive this webhook automatically; imported console numbers must already carry it.</p>
        <p><strong className="text-muted-foreground">Verification caveat:</strong> “Verify routing” confirms configured Twilio and Vapi endpoints only. It is not proof that a live call will connect or that a provider’s assistant is operationally healthy.</p>
        <p><strong className="text-muted-foreground">Usage:</strong> call and callback counters are visibility only — lines are unlimited. A “high volume” badge highlights unusual per-day averages for admin attention, not a limit.</p>
        <p>Manual assignment is an audited administrative override; normal eligibility remains PRO+ tier, approved provider, completed Business Setup.</p>
      </div>
      </div>
      </AdminPageLayout>
    </div>
  )
}
