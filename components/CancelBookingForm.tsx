'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { AlertCircle, DollarSign } from 'lucide-react'

interface CancelBookingFormProps {
  bookingId: string
}

type CancellationPolicy = {
  eligible: boolean
  canCancel: boolean
  isPendingPayment?: boolean
  refundPercentage: number
  refundAmount: number
  reason: string
  status: string
}

export default function CancelBookingForm({ bookingId }: CancelBookingFormProps) {
  const router = useRouter()
  const [loading, setLoading] = useState(false)
  const [reason, setReason] = useState('')
  const [contact, setContact] = useState('')
  const [verificationId, setVerificationId] = useState('')
  const [verificationCode, setVerificationCode] = useState('')
  const [verificationToken, setVerificationToken] = useState('')
  const [policy, setPolicy] = useState<CancellationPolicy | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const contactPayload = () => contact.includes('@')
    ? { email: contact.trim().toLowerCase() }
    : { phone: contact.trim() }

  const sendCode = async () => {
    setLoading(true)
    setError('')
    setNotice('')
    try {
      const response = await fetch('/api/verifications/otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...contactPayload(), purpose: 'cancel' }),
      })
      const data = await response.json()
      if (!response.ok || !data.verificationId) throw new Error('Could not send the code.')
      setVerificationId(data.verificationId)
      setVerificationToken('')
      setPolicy(null)
      setNotice('If the contact belongs to a DriveBook account, a code has been sent.')
    } catch {
      setError('Could not send a verification code. Check the contact details and try again.')
    } finally {
      setLoading(false)
    }
  }

  const verifyOwner = async () => {
    setLoading(true)
    setError('')
    setNotice('')
    try {
      const response = await fetch('/api/verifications/otp/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...contactPayload(),
          verificationId,
          code: verificationCode,
          purpose: 'cancel',
        }),
      })
      const data = await response.json()
      if (!response.ok || !data.valid || !data.verificationToken) throw new Error('Code invalid or expired.')

      const policyResponse = await fetch(`/api/public/bookings/${encodeURIComponent(bookingId)}/cancellation-policy`, {
        headers: { 'x-verification-token': data.verificationToken },
      })
      if (!policyResponse.ok) throw new Error('Booking could not be verified.')
      setVerificationToken(data.verificationToken)
      setPolicy(await policyResponse.json())
    } catch {
      setError('We could not verify this booking. Check the code and contact details, then try again.')
    } finally {
      setLoading(false)
    }
  }

  const handleCancel = async () => {
    if (!verificationToken || !policy?.canCancel || !confirm('Are you sure you want to cancel this booking?')) return

    setLoading(true)
    setError('')
    try {
      const response = await fetch(`/api/public/bookings/${bookingId}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reason,
          verificationToken,
          ...contactPayload(),
        }),
      })

      if (response.ok) {
        const data = await response.json()
        const amount = Number(data.refund?.amount ?? policy.refundAmount ?? 0)
        const percentage = Number(data.refund?.percentage ?? policy.refundPercentage ?? 0)
        alert(`Booking cancelled! Refund: $${amount.toFixed(2)} (${percentage}%)`)
        router.push('/')
      } else {
        const error = await response.json()
        setError(error.error || 'Failed to cancel booking.')
      }
    } catch {
      setError('Failed to cancel booking. Please try again.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="space-y-6">
      {!verificationToken && (
        <div className="bg-white border rounded-lg p-6 space-y-4">
          <h2 className="font-semibold">Verify booking ownership</h2>
          <p className="text-sm text-gray-600">We will send a one-time code to the email or phone on your DriveBook account.</p>
          <label className="block text-sm font-medium" htmlFor="cancel-contact">Email or phone</label>
          <input
            id="cancel-contact"
            value={contact}
            onChange={(event) => setContact(event.target.value)}
            autoComplete="username"
            required
            className="w-full px-3 py-2 border rounded-lg"
          />
          <button type="button" onClick={sendCode} disabled={loading || !contact.trim()} className="w-full px-4 py-3 rounded-lg bg-primary text-white disabled:opacity-50">
            {loading && !verificationId ? 'Sending code...' : verificationId ? 'Send a new code' : 'Send verification code'}
          </button>
          {verificationId && (
            <>
              <label className="block text-sm font-medium" htmlFor="cancel-code">Verification code</label>
              <input
                id="cancel-code"
                value={verificationCode}
                onChange={(event) => setVerificationCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                className="w-full px-3 py-2 border rounded-lg tracking-widest"
              />
              <button type="button" onClick={verifyOwner} disabled={loading || verificationCode.length !== 6} className="w-full px-4 py-3 rounded-lg bg-primary text-white disabled:opacity-50">
                {loading ? 'Verifying...' : 'Verify and view cancellation policy'}
              </button>
            </>
          )}
          {notice && <p role="status" className="text-sm text-gray-600">{notice}</p>}
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        </div>
      )}

      {policy && (
        <>
      <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4">
        <div className="flex items-start gap-3">
          <AlertCircle className="h-5 w-5 text-yellow-600 flex-shrink-0 mt-0.5" />
          <div className="text-sm text-yellow-800">
            <p className="font-semibold mb-1">Cancellation policy</p>
            <p>{policy.reason}</p>
          </div>
        </div>
      </div>

      <div className="bg-white border rounded-lg p-6">
        <h3 className="font-semibold mb-4">Your Refund</h3>
        <div className="space-y-3">
          {policy.isPendingPayment && <p className="text-sm text-gray-600">No payment has been captured for this booking.</p>}
          <div className="flex justify-between">
            <span className="text-gray-600">Refund percentage:</span>
            <span className="font-semibold">{policy.refundPercentage}%</span>
          </div>
          <div className="border-t pt-3 flex justify-between items-center">
            <span className="text-lg font-semibold">Refund amount:</span>
            <span className="text-2xl font-bold text-green-600">
              <DollarSign className="inline h-5 w-5" />
              {Number(policy.refundAmount).toFixed(2)}
            </span>
          </div>
        </div>
      </div>

      {/* Reason */}
      <div>
        <label className="block text-sm font-medium mb-2">
          Reason for cancellation (optional)
        </label>
        <textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={3}
          placeholder="Let us know why you're cancelling..."
          className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-600"
        />
      </div>

      {/* Actions */}
      <div className="flex gap-4">
        <button
          type="button"
          onClick={() => router.back()}
          className="flex-1 px-4 py-3 border rounded-lg hover:bg-gray-50"
        >
          Keep Booking
        </button>
        <button
          onClick={handleCancel}
          disabled={loading}
          className="flex-1 bg-destructive text-foreground px-4 py-3 rounded-lg hover:bg-destructive/90 disabled:opacity-50"
        >
          {loading ? 'Cancelling...' : 'Cancel Booking'}
        </button>
      </div>

      {!policy.canCancel && <p className="text-sm text-red-600 text-center">This booking cannot be cancelled.</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {policy.canCancel && (
        <button onClick={handleCancel} disabled={loading} className="w-full bg-destructive text-white px-4 py-3 rounded-lg disabled:opacity-50">
          {loading ? 'Cancelling...' : 'Cancel booking'}
        </button>
      )}
        </>
      )}
    </div>
  )
}
