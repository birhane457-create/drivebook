'use client'

import { useState, useEffect, Suspense } from 'react'
import { Search, Calendar, Clock, MapPin, DollarSign, User, Mail, Phone } from 'lucide-react'
import { useRouter, useSearchParams } from 'next/navigation'

function ManageBookingContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [bookingId, setBookingId] = useState(searchParams.get('id') || '')
  const [loading, setLoading] = useState(false)
  const [booking, setBooking] = useState<any>(null)
  const [error, setError] = useState('')
  const [contact, setContact] = useState('')
  const [verificationId, setVerificationId] = useState('')
  const [verificationCode, setVerificationCode] = useState('')
  const [codeSent, setCodeSent] = useState(false)
  const [notice, setNotice] = useState('')

  // A link may prefill the booking reference, but never fetches details by ID.
  useEffect(() => {
    const id = searchParams.get('id')
    if (id) setBookingId(id)
  }, [])

  const contactPayload = () => contact.includes('@')
    ? { email: contact.trim().toLowerCase() }
    : { phone: contact.trim() }

  const handleBookingIdChange = (value: string) => {
    setBookingId(value)
    setBooking(null)
    setVerificationId('')
    setVerificationCode('')
    setCodeSent(false)
    setError('')
    setNotice('')
  }

  const handleSendCode = async () => {
    setLoading(true)
    setError('')
    setNotice('')
    setBooking(null)

    try {
      const response = await fetch('/api/verifications/otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...contactPayload(), purpose: 'login' }),
      })
      const data = await response.json()
      if (!response.ok || !data.verificationId) throw new Error('Could not send the verification code.')
      setVerificationId(data.verificationId)
      setCodeSent(true)
      setNotice('If the contact belongs to a DriveBook account, a code has been sent.')
    } catch {
      setError('Could not send a verification code. Check the contact details and try again.')
    } finally {
      setLoading(false)
    }
  }

  const handleVerifyAndSearch = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!verificationId || !verificationCode) return
    setLoading(true)
    setError('')
    setNotice('')
    setBooking(null)

    try {
      const confirmation = await fetch('/api/verifications/otp/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...contactPayload(),
          verificationId,
          code: verificationCode,
          purpose: 'login',
        }),
      })
      const confirmed = await confirmation.json()
      if (!confirmation.ok || !confirmed.valid || !confirmed.verificationToken) {
        throw new Error('The code is invalid or expired.')
      }

      const response = await fetch(`/api/public/bookings/${encodeURIComponent(bookingId.trim())}`, {
        headers: { 'x-verification-token': confirmed.verificationToken },
      })
      if (!response.ok) throw new Error('Booking could not be verified.')
      setBooking(await response.json())
    } catch {
      setError('We could not verify that booking. Check your code and contact details, then try again.')
    } finally {
      setLoading(false)
    }
  }

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString('en-AU', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    })
  }

  const formatTime = (dateString: string) => {
    return new Date(dateString).toLocaleTimeString('en-AU', {
      hour: '2-digit',
      minute: '2-digit'
    })
  }

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'CONFIRMED': return 'bg-green-100 text-green-800'
      case 'PENDING': return 'bg-yellow-100 text-yellow-800'
      case 'COMPLETED': return 'bg-blue-100 text-blue-800'
      case 'CANCELLED': return 'bg-red-100 text-red-800'
      default: return 'bg-gray-100 text-gray-800'
    }
  }

  return (
    <div className="min-h-screen bg-background py-10">
      <div className="max-w-3xl mx-auto px-4 py-8">
        <div className="text-center mb-8 text-foreground/90">
          <h1 className="text-3xl font-bold mb-2">Manage Your Booking</h1>
          <p className="text-foreground/60">Enter your Booking ID to view or modify your lesson</p>
        </div>

        <form onSubmit={handleVerifyAndSearch} className="bg-gradient-to-br from-white/5 to-white/2 rounded-2xl shadow-2xl p-6 mb-6 border border-border backdrop-blur-sm space-y-4">
          <label className="block text-sm font-medium mb-2" htmlFor="booking-id">
            <Search className="inline h-4 w-4 mr-1" />
            Booking ID
          </label>
          <div className="flex gap-2">
            <input
              id="booking-id"
              type="text"
              required
              value={bookingId}
              onChange={(e) => handleBookingIdChange(e.target.value)}
              placeholder="Enter your booking ID (e.g., 65a1b2c3d4e5f6g7h8i9j0k1)"
              className="w-full px-4 py-3 bg-secondary border border-white/20 rounded-lg focus:ring-2 focus:ring-purple-500 placeholder-white/50 font-mono text-sm text-foreground"
            />
          </div>

          <label className="block text-sm font-medium mb-2" htmlFor="booking-contact">
            Email or phone used for this booking
          </label>
          <input
            id="booking-contact"
            type="text"
            required
            autoComplete="username"
            value={contact}
            onChange={(e) => {
              setContact(e.target.value)
              setVerificationId('')
              setVerificationCode('')
              setCodeSent(false)
              setBooking(null)
              setError('')
              setNotice('')
            }}
            className="w-full px-4 py-3 bg-secondary border border-white/20 rounded-lg text-foreground"
          />
          <button
            type="button"
            onClick={handleSendCode}
            disabled={loading || !bookingId.trim() || !contact.trim()}
            className="w-full bg-gradient-to-r from-purple-600 to-pink-600 text-white px-6 py-3 rounded-lg font-semibold disabled:opacity-50"
          >
            {loading && !codeSent ? 'Sending code...' : codeSent ? 'Send a new code' : 'Send verification code'}
          </button>

          {codeSent && (
            <>
              <label className="block text-sm font-medium mb-2" htmlFor="booking-verification-code">
                Verification code
              </label>
              <input
                id="booking-verification-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                value={verificationCode}
                onChange={(e) => setVerificationCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                className="w-full px-4 py-3 bg-secondary border border-white/20 rounded-lg text-foreground tracking-widest"
              />
              <button
                type="submit"
                disabled={loading || verificationCode.length !== 6}
                className="w-full bg-primary text-white px-6 py-3 rounded-lg font-semibold disabled:opacity-50"
              >
                {loading ? 'Verifying...' : 'Verify and view booking'}
              </button>
            </>
          )}
          {notice && <p className="text-sm text-foreground/70" role="status">{notice}</p>}
          {error && (
            <p className="text-destructive text-sm mt-2" role="status">{error}</p>
          )}
        </form>

        {booking && (
          <div className="bg-gradient-to-br from-white/5 to-white/2 rounded-2xl shadow-2xl p-6 space-y-6 border border-border backdrop-blur-sm text-white">
            <div className="flex justify-between items-start">
              <div>
                <h2 className="text-2xl font-bold mb-2 text-foreground/90">Booking Details</h2>
                <span className={`inline-block px-3 py-1 rounded-full text-sm font-medium ${getStatusColor(booking.status)}`}>
                  {booking.status}
                </span>
              </div>
              <div className="text-right">
                <p className="text-sm text-foreground/60">Booking ID</p>
                <p className="font-mono text-xs text-foreground/80">{booking.bookingId}</p>
              </div>
            </div>

            <div className="border-t pt-6">
              <h3 className="font-semibold mb-4 text-foreground/90">Lesson Information</h3>
              <div className="space-y-3">
                <div className="flex items-start gap-3">
                  <Calendar className="h-5 w-5 text-muted-foreground mt-0.5" />
                  <div>
                    <p className="text-sm text-foreground/60">Date</p>
                    <p className="font-medium text-foreground">{formatDate(booking.startTime)}</p>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <Clock className="h-5 w-5 text-muted-foreground mt-0.5" />
                  <div>
                    <p className="text-sm text-foreground/60">Time</p>
                    <p className="font-medium text-foreground">
                      {formatTime(booking.startTime)} - {formatTime(booking.endTime)}
                    </p>
                  </div>
                </div>

                {booking.pickupAddress && (
                  <div className="flex items-start gap-3">
                    <MapPin className="h-5 w-5 text-muted-foreground mt-0.5" />
                    <div>
                      <p className="text-sm text-foreground/60">Pickup Location</p>
                      <p className="font-medium text-foreground">{booking.pickupAddress}</p>
                    </div>
                  </div>
                )}

                <div className="flex items-start gap-3">
                  <DollarSign className="h-5 w-5 text-muted-foreground mt-0.5" />
                  <div>
                    <p className="text-sm text-muted-foreground/60">Price</p>
                    <p className="font-medium text-lg">${booking.price.toFixed(2)}</p>
                  </div>
                </div>
              </div>
            </div>

            <div className="border-t pt-6">
              <h3 className="font-semibold mb-4">Your Details</h3>
              <div className="space-y-3">
                <div className="flex items-start gap-3">
                  <User className="h-5 w-5 text-muted-foreground mt-0.5" />
                  <div>
                    <p className="text-sm text-muted-foreground/60">Name</p>
                    <p className="font-medium">{booking.customer.name}</p>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <Mail className="h-5 w-5 text-muted-foreground mt-0.5" />
                  <div>
                    <p className="text-sm text-muted-foreground/60">Email</p>
                    <p className="font-medium">{booking.customer.email}</p>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <Phone className="h-5 w-5 text-muted-foreground mt-0.5" />
                  <div>
                    <p className="text-sm text-muted-foreground/60">Phone</p>
                    <p className="font-medium">{booking.customer.phone}</p>
                  </div>
                </div>
              </div>
            </div>

            <div className="border-t pt-6">
              <h3 className="font-semibold mb-4">Instructor Details</h3>
              <div className="space-y-3">
                <div className="flex items-start gap-3">
                  <User className="h-5 w-5 text-muted-foreground mt-0.5" />
                  <div>
                    <p className="text-sm text-muted-foreground/60">Name</p>
                    <p className="font-medium">{booking.provider.name}</p>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <Phone className="h-5 w-5 text-muted-foreground mt-0.5" />
                  <div>
                    <p className="text-sm text-muted-foreground/60">Phone</p>
                    <p className="font-medium">{booking.provider.phone}</p>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <Mail className="h-5 w-5 text-muted-foreground mt-0.5" />
                  <div>
                    <p className="text-sm text-muted-foreground/60">Email</p>
                    <p className="font-medium">{booking.provider.email}</p>
                  </div>
                </div>
              </div>
            </div>

            {booking.notes && (
              <div className="border-t pt-6">
                <h3 className="font-semibold mb-2">Notes</h3>
                <p className="text-gray-700">{booking.notes}</p>
              </div>
            )}

            {booking.status !== 'CANCELLED' && booking.status !== 'COMPLETED' && (
              <div className="border-t pt-6 space-y-3">
                <button
                  onClick={() => router.push(`/cancel-booking/${booking.bookingId}`)}
                  className="w-full bg-destructive text-foreground px-4 py-3 rounded-lg font-semibold hover:bg-destructive/90"
                >
                  Cancel Booking
                </button>
                <p className="text-xs text-muted-foreground/60 text-center">
                  Cancellation policy applies: 48+ hours (100% refund) • 24-48 hours (50% refund) • Less than 24 hours (No refund)
                </p>
              </div>
            )}

            <div className="bg-gray-50 rounded-lg p-4 text-sm text-gray-600">
              <p className="font-medium mb-1">Need to make changes?</p>
              <p>Contact your instructor directly at {booking.provider.phone} or {booking.provider.email}</p>
            </div>
          </div>
        )}

        {!booking && !error && (
          <div className="bg-blue-50 border border-blue-200 rounded-lg p-6 text-center">
            <p className="text-blue-800">
              Your Booking ID was sent to your email when you made the booking.
              <br />
              Check your inbox for the confirmation email.
            </p>
          </div>
        )}
      </div>
    </div>
  )
}

export default function ManageBookingPage() {
  return (
    <Suspense fallback={<div className="light min-h-screen bg-gray-50 flex items-center justify-center"><div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" /></div>}>
      <ManageBookingContent />
    </Suspense>
  )
}
