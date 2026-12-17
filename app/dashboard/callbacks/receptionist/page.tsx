'use client'

import { FormEvent, useState } from 'react'
import Link from 'next/link'

type Message = { role: 'user' | 'assistant'; content: string }
type Details = { callerName: string; callbackNumber: string; reason: string; preferredTime?: string }

type Lesson = { date: string; time: string; name: string; email: string; phone: string; pickup: string }
type BookingResult = { status?: string; bookingId?: string; checkoutUrl?: string }

export default function ReceptionistPage() {
  const [messages, setMessages] = useState<Message[]>([])
  const [input, setInput] = useState('')
  const [lesson, setLesson] = useState<Lesson>()
  const [booking, setBooking] = useState<BookingResult>()
  const [proposal, setProposal] = useState<Details>()
  const [conversationId, setConversationId] = useState('')
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')

  async function request(body: object) {
    const response = await fetch('/api/voice/browser', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || 'Please try again.')
    return result
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !input.trim() || proposal || lesson || saved || booking) return
    const next: Message[] = [...messages, { role: 'user', content: input.trim() }]
    setBusy(true)
    setError('')
    try {
      const result = await request({ action: 'chat', messages: next.slice(-24) })
      setMessages([...next, { role: 'assistant', content: result.reply }])
      setInput('')
      if (result.lesson) {
        setConversationId(crypto.randomUUID())
        setLesson(result.lesson)
      }
      if (result.details) {
        setConversationId(conversationId || crypto.randomUUID())
        setProposal(result.details)
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Please try again.')
    } finally {
      setBusy(false)
    }
  }

  async function save() {
    if (!proposal || busy || saved) return
    setBusy(true)
    setError('')
    try {
      const result = await request({ action: 'save', conversationId, details: proposal })
      if (result.saved !== true) throw new Error('The callback could not be confirmed.')
      setSaved(true)
      setProposal(undefined)
      setMessages(previous => [...previous, { role: 'assistant', content: 'Your callback request was saved.' }])
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Please try again.')
    } finally {
      setBusy(false)
    }
  }

  async function confirmLesson() {
    if (!lesson || busy || booking) return
    setBusy(true)
    setError('')
    try {
      const result = await request({ action: 'book', conversationId, details: lesson })
      setBooking(result)
      setLesson(undefined)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="mx-auto max-w-2xl space-y-4">
      <h1 className="text-2xl font-semibold">Test receptionist</h1>
      <p className="text-muted-foreground">Try a text conversation with sample caller details. Confirming a callback adds it to your DriveBook inbox.</p>
      <div role="log" aria-label="Conversation" className="space-y-2 rounded-lg border border-border p-4">
        <p>Receptionist: How can I help?</p>
        {messages.map((message, index) => (
          <p key={index} className="break-words">{message.role === 'user' ? 'Caller' : 'Receptionist'}: {message.content}</p>
        ))}
      </div>
      <form onSubmit={send} className="flex gap-2">
        <input className="min-w-0 flex-1 rounded border border-border bg-background p-2" aria-label="Your reply" maxLength={2000} required value={input} onChange={event => setInput(event.target.value)} disabled={busy || !!proposal || !!lesson || saved || !!booking} />
        <button className="rounded bg-primary px-4 text-primary-foreground disabled:opacity-50" disabled={busy || !!proposal || !!lesson || saved || !!booking}>Send</button>
      </form>
      {proposal && (
        <div className="space-y-2 rounded-lg border border-border p-4">
          <h2 className="font-semibold">Confirm callback</h2>
          <p>{proposal.callerName} · {proposal.callbackNumber}</p>
          <p>{proposal.reason}</p>
          {proposal.preferredTime && <p>Preferred time: {proposal.preferredTime}</p>}
          <div className="flex gap-3">
            <button type="button" className="rounded bg-primary px-3 py-2 text-primary-foreground" onClick={save} disabled={busy}>Save callback</button>
            <button type="button" className="underline" disabled={busy} onClick={() => {
              setMessages(previous => [...previous, { role: 'assistant', content: `Proposed callback: ${JSON.stringify(proposal)}. What should I change?` }])
              setProposal(undefined)
            }}>Edit in conversation</button>
          </div>
        </div>
      )}
      {lesson && (
        <div className="space-y-2 rounded-lg border border-border p-4">
          <h2 className="font-semibold">Confirm a 60-minute lesson</h2>
          <p>{lesson.date} at {lesson.time}</p>
          <p>{lesson.pickup}</p>
          <p className="text-sm text-muted-foreground">Submitting uses DriveBook’s live booking flow and may reserve the slot or send booking messages.</p>
          <p>{lesson.name} · {lesson.email} · {lesson.phone}</p>
          <button type="button" className="rounded bg-primary px-3 py-2 text-primary-foreground" disabled={busy} onClick={confirmLesson}>Submit booking</button>
          <button type="button" className="ml-3 underline" disabled={busy} onClick={() => {
            setMessages(previous => [...previous, { role: 'assistant', content: `Proposed lesson: ${JSON.stringify(lesson)}. What should I change?` }])
            setLesson(undefined)
          }}>Edit in conversation</button>
        </div>
      )}
      {booking && (
        <div role="status" className="space-y-2 rounded-lg border border-border p-4">
          <p>{booking.status === 'PENDING_PAYMENT' ? 'Payment is needed to complete the booking.' :
            booking.status === 'PENDING' ? 'The request is awaiting instructor approval.' :
            booking.status === 'CONFIRMED' ? 'DriveBook confirmed the booking.' : 'DriveBook accepted the booking request.'}</p>
          {booking.bookingId && <p>Booking reference: {booking.bookingId}</p>}
          {booking.checkoutUrl && <a className="text-primary underline" href={booking.checkoutUrl}>Continue to payment</a>}
        </div>
      )}
      {busy && <p role="status">Working…</p>}
      {error && <p role="alert">{error}</p>}
      {saved && <Link href="/dashboard/callbacks" className="underline">View callback inbox</Link>}
    </section>
  )
}

