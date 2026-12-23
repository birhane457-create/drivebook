'use client'

import { FormEvent, useState } from 'react'
import Link from 'next/link'

type Message = { role: 'user' | 'assistant'; content: string }
type Identity = { email: string; verificationToken: string; purpose: 'cancel' | 'reschedule' }
type Callback = { callerName: string; callbackNumber: string; reason: string; preferredTime?: string }
type Lesson = { date: string; time: string; pickup: string }
type BookingProposal = {
  packageType: 'CUSTOM' | 'PACKAGE_6' | 'PACKAGE_10' | 'PACKAGE_15'
  hours: number
  includeTestPackage?: boolean
  lessons: Lesson[]
  name: string
  email: string
  phone: string
}
type Card =
  | { type: 'verification'; email: string; purpose: 'cancel' | 'reschedule' }
  | { type: 'callback'; details: Callback }
  | { type: 'booking'; idempotencyId: string; details: BookingProposal; package: { name: string; hours: number; priceWithFee?: number | null }; testPackage?: { price: number; name: string } | null }
  | { type: 'cancellation'; booking: { id: string; status: string; startTime: string; duration: number; pickupAddress: string | null } }
  | { type: 'reschedule'; booking: { id: string; status: string; startTime: string; duration: number; pickupAddress: string | null }; newDate: string; newTime: string }

type BookingResult = {
  status?: string
  bookingId?: string
  checkoutUrl?: string
  total?: number
  message?: string
}

export default function ReceptionistPage() {
  const [messages, setMessages] = useState<Message[]>([])
  const [input, setInput] = useState('')
  const [card, setCard] = useState<Card>()
  const [conversationId, setConversationId] = useState('')
  const [identity, setIdentity] = useState<Identity>()
  const [ownershipEmail, setOwnershipEmail] = useState('')
  const [ownershipCode, setOwnershipCode] = useState('')
  const [ownershipToken, setOwnershipToken] = useState('')
  const [challenge, setChallenge] = useState<{ email: string; purpose: 'cancel' | 'reschedule'; verificationId: string }>()
  const [code, setCode] = useState('')
  const [result, setResult] = useState<BookingResult>()
  const [actionResult, setActionResult] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [callbackSaved, setCallbackSaved] = useState(false)
  const [error, setError] = useState('')

  async function request(body: object) {
    const response = await fetch('/api/voice/browser', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const responseBody = await response.json()
    if (!response.ok) throw new Error(responseBody.error || 'Please try again.')
    return responseBody
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !input.trim() || card || result || actionResult) return
    const next = [...messages, { role: 'user' as const, content: input.trim() }]
    setBusy(true)
    setError('')
    try {
      const response = await request({
        action: 'chat',
        messages: next.slice(-24),
        ...(identity ? { identity } : {}),
      })
      setMessages([...next, { role: 'assistant', content: response.reply }])
      setInput('')
      if (response.card) {
        setCard(response.card as Card)
        setConversationId(previous => previous || crypto.randomUUID())
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Please try again.')
    } finally {
      setBusy(false)
    }
  }

  async function sendCode() {
    if (!card || card.type !== 'verification' || busy) return
    setBusy(true)
    setError('')
    try {
      const response = await request({
        action: 'sendOtp',
        email: card.email,
        purpose: card.purpose,
      })
      setChallenge({ email: card.email, purpose: card.purpose, verificationId: response.verificationId })
      setCard(undefined)
      setMessages(previous => [...previous, {
        role: 'assistant',
        content: 'I sent a verification code to that email. Enter the code here to continue.',
      }])
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The code could not be sent.')
    } finally {
      setBusy(false)
    }
  }

  async function verifyCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!challenge || busy) return
    setBusy(true)
    setError('')
    try {
      const response = await request({
        action: 'confirmOtp',
        email: challenge.email,
        verificationId: challenge.verificationId,
        code,
        purpose: challenge.purpose,
      })
      if (!response.valid || !response.verificationToken) throw new Error('The code was not accepted.')
      setIdentity({ email: challenge.email, verificationToken: response.verificationToken, purpose: challenge.purpose })
      setChallenge(undefined)
      setCode('')
      setMessages(previous => [...previous, {
        role: 'assistant',
        content: 'Your email is verified. I can now look up bookings for this provider.',
      }])
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The code could not be verified.')
    } finally {
      setBusy(false)
    }
  }

  async function saveCallback() {
    if (!card || card.type !== 'callback' || busy) return
    setBusy(true)
    setError('')
    try {
      const response = await request({
        action: 'saveCallback',
        conversationId,
        details: card.details,
      })
      if (response.saved !== true) throw new Error('The callback could not be confirmed.')
      setCallbackSaved(true)
      setCard(undefined)
      setMessages(previous => [...previous, { role: 'assistant', content: 'The callback request was saved.' }])
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The callback could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  async function book() {
    if (!card || card.type !== 'booking' || busy) return
    setBusy(true)
    setError('')
    try {
      const response = await request({
        action: 'book',
        conversationId,
        idempotencyId: card.idempotencyId,
        details: card.details,
        ...(ownershipToken ? { emailOwnershipToken: ownershipToken } : {}),
      })
      if (response.requiresOwnershipOtp) {
        setOwnershipEmail(response.email || card.details.email)
        setError('DriveBook sent an email ownership code. Enter it below to continue.')
        return
      }
      setResult(response)
      setOwnershipToken('')
      setCard(undefined)
      setMessages(previous => [...previous, { role: 'assistant', content: 'DriveBook returned a booking result.' }])
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The booking could not be submitted.')
    } finally {
      setBusy(false)
    }
  }

  async function verifyOwnershipCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!ownershipEmail || busy) return
    setBusy(true)
    setError('')
    try {
      const response = await request({
        action: 'confirmBookingOtp',
        email: ownershipEmail,
        code: ownershipCode,
      })
      if (!response.success || !response.token) throw new Error(response.error || 'The code was not accepted.')
      setOwnershipToken(response.token)
      setOwnershipEmail('')
      setOwnershipCode('')
      setError('Email verified. Submit the booking again to continue.')
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The code could not be verified.')
    } finally {
      setBusy(false)
    }
  }

  async function confirmLifecycleAction() {
    if (!card || !identity || busy || (card.type !== 'cancellation' && card.type !== 'reschedule')) return
    setBusy(true)
    setError('')
    try {
      const response = card.type === 'cancellation'
        ? await request({ action: 'cancel', bookingId: card.booking.id, identity })
        : await request({
            action: 'reschedule',
            bookingId: card.booking.id,
            newDate: card.newDate,
            newTime: card.newTime,
            identity,
          })
      if (response.success !== true) throw new Error(response.error || 'DriveBook did not complete the request.')
      setActionResult(card.type === 'cancellation'
        ? 'Booking cancelled. Refund: ' + (response.refund?.percentage ?? 0) + '% (' + (response.refund?.amount ?? 0) + ' dollars).'
        : 'Booking rescheduled successfully.')
      setCard(undefined)
      setIdentity(undefined)
      setMessages(previous => [...previous, { role: 'assistant', content: 'DriveBook confirmed the booking update.' }])
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The booking update could not be completed.')
    } finally {
      setBusy(false)
    }
  }

  function editProposal() {
    if (!card) return
    setMessages(previous => [...previous, {
      role: 'assistant',
      content: 'Tell me what you would like to change in the proposed details.',
    }])
    setCard(undefined)
    setOwnershipToken('')
    setOwnershipEmail('')
    setOwnershipCode('')
  }

  function formatDate(value: string) {
    return new Intl.DateTimeFormat('en-AU', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Australia/Perth',
    }).format(new Date(value))
  }

  return (
    <section className="mx-auto max-w-2xl space-y-4">
      <h1 className="text-2xl font-semibold">Test receptionist</h1>
      <p className="text-muted-foreground">
        Test a text conversation using your business settings. Booking changes and callbacks wait for your confirmation.
      </p>
      <div role="log" aria-label="Conversation" className="space-y-2 rounded-lg border border-border p-4">
        <p>Receptionist: How can I help?</p>
        {messages.map((message, index) => (
          <p key={index} className="break-words">
            {message.role === 'user' ? 'Customer' : 'Receptionist'}: {message.content}
          </p>
        ))}
      </div>
      {identity && (
        <p className="text-sm text-muted-foreground">Booking email verified: {identity.email}</p>
      )}
      <form onSubmit={send} className="flex gap-2">
        <input
          className="min-w-0 flex-1 rounded border border-border bg-background p-2"
          aria-label="Your reply"
          maxLength={2000}
          required
          value={input}
          onChange={event => setInput(event.target.value)}
          disabled={busy || !!card || !!challenge || !!result || !!actionResult}
        />
        <button className="rounded bg-primary px-4 text-primary-foreground disabled:opacity-50" disabled={busy || !!card || !!challenge || !!result || !!actionResult}>
          Send
        </button>
      </form>

      {challenge && (
        <form onSubmit={verifyCode} className="space-y-3 rounded-lg border border-border p-4">
          <h2 className="font-semibold">Verify booking email</h2>
          <p className="text-sm text-muted-foreground">Enter the six-digit code sent to {challenge.email}.</p>
          <input
            aria-label="Verification code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            required
            value={code}
            onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
            className="rounded border border-border bg-background p-2"
          />
          <button className="rounded bg-primary px-3 py-2 text-primary-foreground" disabled={busy}>Verify email</button>
        </form>
      )}

      {card?.type === 'verification' && (
        <div className="space-y-2 rounded-lg border border-border p-4">
          <h2 className="font-semibold">Send an email verification code?</h2>
          <p>{card.email}</p>
          <p className="text-sm text-muted-foreground">The code is used to verify booking ownership before showing or changing a booking.</p>
          <button className="rounded bg-primary px-3 py-2 text-primary-foreground" onClick={sendCode} disabled={busy}>Send code</button>
          <button className="ml-3 underline" onClick={editProposal} disabled={busy}>Cancel</button>
        </div>
      )}

      {card?.type === 'callback' && (
        <div className="space-y-2 rounded-lg border border-border p-4">
          <h2 className="font-semibold">Confirm callback request</h2>
          <p>{card.details.callerName} ┬╖ {card.details.callbackNumber}</p>
          <p>{card.details.reason}</p>
          {card.details.preferredTime && <p>Preferred time: {card.details.preferredTime}</p>}
          <button className="rounded bg-primary px-3 py-2 text-primary-foreground" onClick={saveCallback} disabled={busy}>Save callback</button>
          <button className="ml-3 underline" onClick={editProposal} disabled={busy}>Edit in conversation</button>
        </div>
      )}

      {card?.type === 'booking' && (
        <div className="space-y-2 rounded-lg border border-border p-4">
          <h2 className="font-semibold">Confirm lesson booking</h2>
          <p>{card.package.name} ┬╖ {card.package.hours} hours</p>
          {card.package.priceWithFee != null
            ? <p>Package total: {Number(card.package.priceWithFee).toFixed(2)} dollars</p>
            : <p>DriveBook will calculate the final price at checkout.</p>}
          {card.testPackage && <p>{card.testPackage.name} ┬╖ {Number(card.testPackage.price).toFixed(2)} dollars</p>}
          <ul className="list-disc space-y-1 pl-5">
            {card.details.lessons.map((lesson, index) => (
              <li key={index}>{lesson.date} at {lesson.time} ┬╖ {lesson.pickup}</li>
            ))}
          </ul>
          <p>{card.details.name} ┬╖ {card.details.email} ┬╖ {card.details.phone}</p>
          <button className="rounded bg-primary px-3 py-2 text-primary-foreground" onClick={book} disabled={busy}>Submit booking</button>
          <button className="ml-3 underline" onClick={editProposal} disabled={busy}>Edit in conversation</button>
          <p className="text-xs text-muted-foreground">Submitting may create a booking, reserve lesson times, and send DriveBook messages.</p>
        </div>
      )}

      {ownershipEmail && (
        <form onSubmit={verifyOwnershipCode} className="space-y-3 rounded-lg border border-border p-4">
          <h2 className="font-semibold">Verify booking email</h2>
          <p className="text-sm text-muted-foreground">Enter the code DriveBook sent to {ownershipEmail}.</p>
          <input
            aria-label="Booking ownership code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            required
            value={ownershipCode}
            onChange={event => setOwnershipCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
            className="rounded border border-border bg-background p-2"
          />
          <button className="rounded bg-primary px-3 py-2 text-primary-foreground" disabled={busy}>Verify email</button>
        </form>
      )}
      {ownershipToken && <p className="text-sm text-muted-foreground">Booking email verified. Submit the booking again to continue.</p>}

      {card?.type === 'cancellation' && (
        <div className="space-y-2 rounded-lg border border-border p-4">
          <h2 className="font-semibold">Confirm booking cancellation</h2>
          <p>{formatDate(card.booking.startTime)} ┬╖ {card.booking.duration} minutes</p>
          {card.booking.pickupAddress && <p>{card.booking.pickupAddress}</p>}
          <p className="text-sm text-muted-foreground">DriveBook will calculate and return any applicable refund after you confirm.</p>
          <button className="rounded bg-destructive px-3 py-2 text-destructive-foreground" onClick={confirmLifecycleAction} disabled={busy}>Cancel booking</button>
          <button className="ml-3 underline" onClick={editProposal} disabled={busy}>Keep booking</button>
        </div>
      )}

      {card?.type === 'reschedule' && (
        <div className="space-y-2 rounded-lg border border-border p-4">
          <h2 className="font-semibold">Confirm reschedule</h2>
          <p>Current: {formatDate(card.booking.startTime)}</p>
          <p>New time: {card.newDate} at {card.newTime}</p>
          {card.booking.pickupAddress && <p>{card.booking.pickupAddress}</p>}
          <button className="rounded bg-primary px-3 py-2 text-primary-foreground" onClick={confirmLifecycleAction} disabled={busy}>Confirm reschedule</button>
          <button className="ml-3 underline" onClick={editProposal} disabled={busy}>Choose another time</button>
        </div>
      )}

      {result && (
        <div role="status" className="space-y-2 rounded-lg border border-border p-4">
          <p>{result.status === 'PENDING_PAYMENT' ? 'Payment is needed to complete the booking.' :
            result.status === 'PENDING' ? 'The request is awaiting provider approval.' :
            result.status === 'CONFIRMED' ? 'DriveBook confirmed the booking.' : 'DriveBook accepted the booking request.'}</p>
          {result.bookingId && <p>Booking reference: {result.bookingId}</p>}
          {result.total != null && <p>DriveBook total: {Number(result.total).toFixed(2)} dollars</p>}
          {result.checkoutUrl && <a className="text-primary underline" href={result.checkoutUrl}>Continue to payment</a>}
          {result.message && <p>{result.message}</p>}
        </div>
      )}
      {actionResult && <p role="status" className="rounded-lg border border-border p-4">{actionResult}</p>}
      {busy && <p role="status">WorkingΓÇª</p>}
      {error && <p role="alert">{error}</p>}
      {callbackSaved && <Link href="/dashboard/callbacks" className="underline">View callback inbox</Link>}
    </section>
  )
}