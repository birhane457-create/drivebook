// @ts-nocheck
import CancelBookingForm from '@/components/CancelBookingForm'
import { Car } from 'lucide-react'
import Link from 'next/link'

export default function CancelBookingPage({ params }: { params: { id: string } }) {
  return (
    <div className="light min-h-screen bg-gray-50">
      {/* Header */}
      <nav className="bg-white shadow-sm sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex justify-between h-16 items-center">
            <Link href="/" className="flex items-center">
              <Car className="h-6 w-6 sm:h-8 sm:w-8 text-blue-600" />
              <span className="ml-2 text-lg sm:text-xl font-bold text-gray-900">DriveBook</span>
            </Link>
          </div>
        </div>
      </nav>

      <div className="max-w-2xl mx-auto px-4 py-8">
        <h1 className="text-3xl font-bold mb-6">Cancel Booking</h1>
        <p className="text-gray-600 mb-6">Verify the booking owner to view the cancellation policy and continue.</p>
        <CancelBookingForm bookingId={params.id} />
      </div>
    </div>
  )
}
