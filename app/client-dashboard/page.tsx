"use client";

import { useState, useEffect } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { 
  Calendar, 
  Clock, 
  CreditCard, 
  Eye, 
  AlertCircle,
  BookOpen,
  Loader2,
  Star,
  Edit2,
  Check,
  ChevronDown,
  Phone,
  MessageCircle,
  ChevronUp,
  Wallet,
} from 'lucide-react';
import AddCreditsModal from '../../components/AddCreditsModal';
import StripeProvider from '../../components/StripeProvider';
import RescheduleModal from '../../components/RescheduleModal';
import CancelDialog from '../../components/CancelDialog';
import ReviewModal from '../../components/ReviewModal';
import { formatDurationMinutes } from '@/lib/utils/booking-duration';

interface Booking {
  id: string;
  date: string;
  time: string;
  startAt?: string | null;      // raw UTC ISO — rendered in the viewer's local timezone
  duration: number;
  price: number | string;  // Prisma Decimal serialises as string
  status: string;
  isPaid?: boolean;
  isPackageBooking?: boolean;
  packageHours?: number | null;
  pickupAddress?: string | null;
  notes?: string | null;
  provider?: {
    id: string;
    name: string;
    avatar?: string;
    hourlyRate: number;
    phone?: string | null;
    whatsapp?: string | null;
  };
  // legacy alias kept for components that may still reference instructor
  instructor?: {
    id: string;
    name: string;
    avatar?: string;
    hourlyRate: number;
    phone?: string | null;
    whatsapp?: string | null;
  };
}

interface WalletData {
  totalPaid: number;
  totalSpent: number;
  creditsRemaining: number;
  totalBookedHours: number;
  packages?: Record<string, any>;
  transactions?: Array<{
    id: string;
    date: string;
    amount: number;
    description: string;
    status: string;
    type?: string;
    createdAt?: string;
  }>;
}

interface ProfileData {
  user: { name: string; email: string; pickupLocation?: string };
  bookings: Booking[];
  upcomingCount: number;
  pastCount: number;
  wallet: WalletData;
}

interface Service {
  name: string;
  duration?: number;
  price?: number;
  includes?: string[];
}

interface InstructorData {
  id: string;
  name: string;
  profileImage?: string;
  carImage?: string;
  carMake?: string;
  carModel?: string;
  carYear?: string;
  phone: string;
  email: string;
  baseAddress: string;
  hourlyRate: number;
  bio?: string;
  averageRating: number;
  totalReviews: number;
  offersTestPackage: boolean;
  services: Service[];
  // legacy `lessonPackages` removed — packages are platform-managed (PDA) now
}

interface CurrentInstructorData {
  currentInstructor: InstructorData | null;
  packageInfo?: {
    totalHours: number;
    usedHours: number;
    remainingHours: number;
    expiryDate: string;
    status: string;
  };
  latestBookingId: string;
  latestBookingStatus: string;
}

export default function ClientDashboard() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [profile, setProfile] = useState<ProfileData | null>(null);
  const [currentInstructor, setCurrentInstructor] = useState<CurrentInstructorData | null>(null);
  const [averagePerformance, setAveragePerformance] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [dashboardError, setDashboardError] = useState<string | null>(null);
  const [successBanner, setSuccessBanner] = useState<{ title: string; description: string; tone: 'success' | 'pending' | 'info' } | null>(null);
  const [activeTab, setActiveTab] = useState('bookings');
  const [showAddCredits, setShowAddCredits] = useState(false);
  const [showTransactionHistory, setShowTransactionHistory] = useState(false);
  const [expandedBookingId, setExpandedBookingId] = useState<string | null>(null);
  const [showSwitchConfirm, setShowSwitchConfirm] = useState(false);
  const [rescheduleModal, setRescheduleModal] = useState<{
    isOpen: boolean;
    bookingId: string;
    providerId: string;
    date: string;
    time: string;
    duration: number;
    price: number;
    instructor: string;
    hourlyRate: number;
  } | null>(null);
  const [cancelDialog, setCancelDialog] = useState<{
    isOpen: boolean;
    bookingId: string;
    date: string;
    instructor: string;
    price: number;
  } | null>(null);
  const [reviewModal, setReviewModal] = useState<{
    isOpen: boolean;
    bookingId: string;
    instructorName: string;
  } | null>(null);

  useEffect(() => {
    const paymentParam = searchParams?.get('payment');
    const bookingSuccess = searchParams?.get('bookingSuccess');
    if (bookingSuccess) {
      setSuccessBanner({ title: 'Booking confirmed!', description: 'Your booking has been confirmed. Check your email for the booking details.', tone: 'success' });
    } else if (paymentParam === 'success') {
      setSuccessBanner({ title: 'Payment successful', description: 'Your payment completed. Check My Bookings for the latest booking status.', tone: 'success' });
    } else if (paymentParam === 'later') {
      setSuccessBanner({ title: 'Booking request received', description: 'Your booking is awaiting payment. Open My Bookings to review its current status and payment options.', tone: 'pending' });
    } else if (paymentParam === 'processing') {
      setSuccessBanner({ title: 'Payment processing', description: 'Your payment is still being processed. The booking status will update when confirmation is received.', tone: 'info' });
    } else {
      return;
    }
    const refreshData = async () => {
      await new Promise(resolve => setTimeout(resolve, 500));
      await loadData();
    };
    void refreshData();
    const timer = setTimeout(() => setSuccessBanner(null), 7000);
    return () => clearTimeout(timer);
  }, [searchParams]);

  useEffect(() => {
    if (status === 'unauthenticated') {
      router.push('/login');
    }
  }, [status, router]);

  useEffect(() => {
    if (session?.user?.email) {
      loadData();
    }
  }, [session]);

  const loadData = async () => {
    try {
      setLoading(true);
      setDashboardError(null);
      const [profileRes, walletRes, instructorRes, performanceRes] = await Promise.all([
        fetch('/api/client/profile', { cache: 'no-store' }),
        fetch('/api/client/wallet', { cache: 'no-store' }),
        fetch('/api/client/current-instructor', { cache: 'no-store' }),
        fetch('/api/client/my-performance', { cache: 'no-store' })
      ]);
      if (!profileRes.ok || !walletRes.ok) {
        throw new Error('Unable to load your bookings or wallet. Please try again.');
      }
      const [profileData, walletData] = await Promise.all([profileRes.json(), walletRes.json()]);
      setProfile({ ...profileData, wallet: walletData });
      if (instructorRes.ok) setCurrentInstructor(await instructorRes.json());
      else setCurrentInstructor(null);
      if (performanceRes.ok) {
        const performanceData = await performanceRes.json();
        setAveragePerformance(typeof performanceData.averagePerformance === 'number' ? performanceData.averagePerformance : null);
      } else setAveragePerformance(null);
    } catch (error) {
      console.error('Error loading client dashboard:', error);
      setDashboardError(error instanceof Error ? error.message : 'Failed to load your dashboard. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  if (status === 'loading' || loading) {
    return (
      <div className="min-h-screen bg-background text-foreground flex items-center justify-center">
        <div className="text-center">
          <Loader2 className="w-12 h-12 animate-spin text-blue-600 mx-auto mb-4" />
          <p className="text-muted-foreground">Loading your dashboard...</p>
        </div>
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="min-h-screen bg-background text-foreground flex items-center justify-center">
        <div className="text-center">
          <AlertCircle className="w-12 h-12 text-red-500 mx-auto mb-4" />
          <p className="text-muted-foreground mb-4">{dashboardError || 'Failed to load dashboard'}</p>
          <button type="button" onClick={() => void loadData()} className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground">Try again</button>
        </div>
      </div>
    );
  }

  const upcomingBookings = profile.bookings.filter(b => b.status === 'upcoming');
  const awaitingPaymentBookings = profile.bookings.filter(b => b.status === 'awaiting_payment');
  // Past lessons include explicitly completed ones, lessons whose time passed
  // but the instructor hasn't confirmed completion yet, and no-shows (distinct outcome).
  const pastBookings = profile.bookings.filter(b =>
    b.status === 'completed' ||
    b.status === 'past_awaiting_completion' ||
    b.status === 'no_show'
  );
  // "Lessons Taken" counts only instructor-confirmed completions
  const completedBookingsCount = profile.bookings.filter(b => b.status === 'completed').length;
  const usagePercent = profile.wallet.totalPaid > 0 
    ? (profile.wallet.totalSpent / profile.wallet.totalPaid) * 100 
    : 0;

  const tabs = [
    { id: 'bookings', label: 'My Bookings', icon: Calendar },
    { id: 'wallet', label: 'Wallet & Credits', icon: CreditCard },
    { id: 'history', label: 'Payment History', icon: Eye }
  ];

  // Format date safely
  const formatDate = (dateStr: string | undefined) => {
    if (!dateStr) return 'N/A';
    try {
      const date = new Date(dateStr);
      if (isNaN(date.getTime())) return 'N/A';
      return `${date.toLocaleDateString()} ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    } catch {
      return 'N/A';
    }
  };

  // Format transaction sign and amount
  const formatTransactionAmount = (amount: number, type?: string) => {
    // CHARGE/DEBIT = money out (negative, show as -)
    // CREDIT/REFUND = money in (positive, show as +)
    if (type?.toUpperCase() === 'CHARGE' || type?.toUpperCase() === 'DEBIT') {
      return `- $${Math.abs(amount).toFixed(2)}`;
    }
    // Default: credit/refund shows as positive
    return `+ $${Math.abs(amount).toFixed(2)}`;
  };

  // Format transaction type label
  const formatTransactionType = (type?: string) => {
    if (!type) return 'Transaction';
    return type.charAt(0).toUpperCase() + type.slice(1).toLowerCase();
  };

  return (
    <div className="min-h-screen bg-background text-foreground pb-24">
      {/* Header */}
      <header className="bg-card/60 border-b border-border">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-3xl font-bold">Welcome back, {profile.user.name}!</h1>
              <p className="text-primary/90 mt-2">Track your learning progress</p>
            </div>

          </div>
        </div>
      </header>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 md:py-8">
        {dashboardError && profile && (
          <div role="alert" className="mb-6 p-4 bg-amber-900/20 border border-amber-700/50 rounded-xl flex items-center justify-between gap-3">
            <p className="text-sm text-amber-200">{dashboardError}</p>
            <button type="button" onClick={() => void loadData()} className="shrink-0 rounded-lg border border-amber-600 px-3 py-1.5 text-sm font-semibold text-amber-100 hover:bg-amber-900/40">Try again</button>
          </div>
        )}

        {/* Success Banner */}
        {successBanner && (
          <div className={`mb-6 p-4 rounded-xl border flex items-start gap-3 ${
            successBanner.tone === 'success'
              ? 'bg-green-900/20 border-green-700/50'
              : successBanner.tone === 'pending'
              ? 'bg-amber-900/20 border-amber-700/50'
              : 'bg-blue-900/20 border-blue-700/50'
          }`}>
            {successBanner.tone === 'success'
              ? <Check className="w-5 h-5 text-green-600 flex-shrink-0 mt-0.5" />
              : <AlertCircle className="w-5 h-5 text-current flex-shrink-0 mt-0.5" />}
            <div>
              <p className="font-semibold text-foreground">{successBanner.title}</p>
              <p className="text-sm text-muted-foreground">{successBanner.description}</p>
            </div>
          </div>
        )}

        {/* Pickup Location */}
        {profile?.user?.pickupLocation && (
          <div className="mb-6 p-4 bg-indigo-900/20 border border-indigo-700/50 rounded-xl">
            <p className="text-sm font-semibold text-indigo-300 mb-1">📍 Your Pickup Location</p>
            <p className="text-indigo-400">{profile.user.pickupLocation}</p>
          </div>
        )}

        {/* Current Instructor Card */}
        {currentInstructor?.currentInstructor && (
          <div className="mb-8 bg-card border border-border rounded-2xl overflow-hidden">
            {/* Card header */}
            <div className="bg-blue-600/20 border-b border-border px-5 py-3">
              <p className="text-primary/900 text-sm font-semibold">👨‍🏫 Your Current Instructor</p>
            </div>

            <div className="p-5">
              <div className="flex gap-4 items-start">
                {/* Profile image */}
                <div className="shrink-0">
                  {currentInstructor.currentInstructor.profileImage ? (
                    <img
                      src={currentInstructor.currentInstructor.profileImage}
                      alt={currentInstructor.currentInstructor.name}
                      className="w-20 h-20 rounded-full object-cover border-2 border-blue-700/50"
                    />
                  ) : (
                    <div className="w-20 h-20 rounded-full bg-blue-100 flex items-center justify-center border-2 border-blue-700/50">
                      <span className="text-3xl font-bold text-blue-400">
                        {currentInstructor.currentInstructor.name.charAt(0)}
                      </span>
                    </div>
                  )}
                </div>

                {/* Name + rating + bio */}
                <div className="flex-1 min-w-0">
                  <h3 className="text-xl font-bold text-foreground leading-tight">
                    {currentInstructor.currentInstructor.name}
                  </h3>
                  <div className="flex items-center gap-1 mt-1">
                    {[...Array(5)].map((_, i) => (
                      <Star key={i} className={`w-3.5 h-3.5 ${i < Math.round(currentInstructor.currentInstructor!.averageRating) ? 'fill-yellow-400 text-yellow-400' : 'text-gray-300'}`} />
                    ))}
                    <span className="text-xs text-muted-foreground ml-1">
                      {currentInstructor.currentInstructor.averageRating.toFixed(1)}
                      {currentInstructor.currentInstructor.totalReviews > 0 && ` (${currentInstructor.currentInstructor.totalReviews})`}
                    </span>
                  </div>
                  {currentInstructor.currentInstructor.bio && (
                    <p className="text-sm text-muted-foreground mt-2 line-clamp-2">
                      {currentInstructor.currentInstructor.bio}
                    </p>
                  )}
                </div>

                {/* Car image */}
                {currentInstructor.currentInstructor.carImage && (
                  <div className="shrink-0 hidden sm:block">
                    <img
                      src={currentInstructor.currentInstructor.carImage}
                      alt="Training vehicle"
                      className="w-28 h-20 object-cover rounded-lg border border-border"
                    />
                    {(currentInstructor.currentInstructor.carMake || currentInstructor.currentInstructor.carModel) && (
                      <p className="text-xs text-muted-foreground text-center mt-1">
                        {[currentInstructor.currentInstructor.carMake, currentInstructor.currentInstructor.carModel, currentInstructor.currentInstructor.carYear].filter(Boolean).join(' ')}
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* Special Services section - Dynamic based on instructor setup */}
              <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-2">
                {currentInstructor.currentInstructor.services?.map((service, idx) => {
                  // Standard lesson shows hourly rate
                  if (service.name === 'Regular Lesson') {
                    return (
                      <div key={idx} className="flex items-center justify-between bg-blue-900/20 border border-blue-700/30 rounded-xl px-3 py-2">
                        <div>
                          <p className="text-xs font-semibold text-muted-foreground">{service.name}</p>
                          <p className="text-xs text-muted-foreground">per hour</p>
                        </div>
                        <p className="text-base font-bold text-blue-900">${Number(currentInstructor.currentInstructor!.hourlyRate).toFixed(2)}</p>
                      </div>
                    );
                  }
                  
                  // Other services show their configured pricing
                  return (
                    <div key={idx} className="flex items-center justify-between bg-indigo-900/20 border border-indigo-700/30 rounded-xl px-3 py-2">
                      <div>
                        <p className="text-xs font-semibold text-muted-foreground">{service.name}</p>
                        {service.duration && (
                          <p className="text-xs text-muted-foreground">
                            {service.duration >= 60 
                              ? `${Math.floor(service.duration / 60)}h${service.duration % 60 > 0 ? ` ${service.duration % 60}m` : ''}` 
                              : `${service.duration}m`}
                          </p>
                        )}
                      </div>
                      {service.price ? (
                        <p className="text-base font-bold text-indigo-400">${Number(service.price).toFixed(2)}</p>
                      ) : (
                        <p className="text-xs text-muted-foreground">Contact</p>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Car info on mobile (below pricing) */}
              {currentInstructor.currentInstructor.carImage && (
                <div className="mt-3 sm:hidden">
                  <img
                    src={currentInstructor.currentInstructor.carImage}
                    alt="Training vehicle"
                    className="w-full h-32 object-cover rounded-lg border border-border"
                  />
                  {(currentInstructor.currentInstructor.carMake || currentInstructor.currentInstructor.carModel) && (
                    <p className="text-xs text-muted-foreground text-center mt-1">
                      {[currentInstructor.currentInstructor.carMake, currentInstructor.currentInstructor.carModel, currentInstructor.currentInstructor.carYear].filter(Boolean).join(' ')}
                    </p>
                  )}
                </div>
              )}

              {/* Package Info — moved to standalone section below */}

              {/* Action buttons */}
              <div className="mt-4 flex gap-2">
                <button
                  onClick={() => router.push(`/client-dashboard/book-lesson?instructorId=${currentInstructor.currentInstructor!.id}`)}
                  className="flex-1 px-4 py-2.5 bg-blue-600 text-white font-semibold rounded-lg hover:bg-blue-700 transition flex items-center justify-center gap-2 text-sm"
                >
                  <Calendar className="w-4 h-4" />
                  Book a Lesson
                </button>
                {!showSwitchConfirm ? (
                  <button
                    onClick={() => {
                      if (profile?.wallet.creditsRemaining && profile.wallet.creditsRemaining > 0) {
                        setShowSwitchConfirm(true);
                      } else {
                        router.push('/client-dashboard/book-lesson?newInstructor=true');
                      }
                    }}
                    className="px-4 py-2.5 bg-secondary/50 text-foreground font-semibold rounded-lg hover:bg-secondary/70 transition text-sm"
                  >
                    Switch
                  </button>
                ) : (
                  <div className="flex-1 bg-secondary border border-border rounded-xl p-3 space-y-2">
                    <p className="text-xs text-muted-foreground">
                      You have <span className="font-bold text-foreground">${profile?.wallet.creditsRemaining.toFixed(2)}</span> in your wallet.
                      Credits are not locked to this instructor — they work with any instructor.
                    </p>
                    <div className="flex gap-2">
                      <button
                        onClick={() => router.push('/client-dashboard/book-lesson?newInstructor=true')}
                        className="flex-1 px-3 py-2 bg-blue-600 text-white font-semibold rounded-lg text-xs hover:bg-blue-700 transition"
                      >
                        Switch anyway
                      </button>
                      <button
                        onClick={() => setShowSwitchConfirm(false)}
                        className="flex-1 px-3 py-2 bg-secondary text-foreground font-semibold rounded-lg text-xs hover:bg-secondary/70 transition"
                      >
                        Keep instructor
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Standalone package + wallet credits card */}
        {currentInstructor?.packageInfo && (
          <div className="mb-6 bg-card border border-border rounded-2xl overflow-hidden">
            <div className="bg-violet-900/30 border-b border-border px-5 py-3 flex items-center justify-between">
              <p className="text-primary/900 text-sm font-semibold">📦 Your Package & Credits</p>
              <span className="text-muted-foreground text-xs">Wallet balance: <span className="text-foreground font-bold">${profile?.wallet.creditsRemaining?.toFixed(2) ?? '0.00'}</span></span>
            </div>
            <div className="p-5">
              <div className="grid grid-cols-3 gap-4 text-center mb-4">
                <div className="bg-secondary rounded-lg p-3">
                  <p className="text-xs text-muted-foreground mb-1">Total</p>
                  <p className="text-xl font-bold text-foreground">{currentInstructor.packageInfo.totalHours}h</p>
                </div>
                <div className="bg-orange-900/20 rounded-lg p-3">
                  <p className="text-xs text-muted-foreground mb-1">Used</p>
                  <p className="text-xl font-bold text-orange-900">{currentInstructor.packageInfo.usedHours}h</p>
                </div>
                <div className="bg-green-900/20 rounded-lg p-3">
                  <p className="text-xs text-muted-foreground mb-1">Remaining</p>
                  <p className="text-xl font-bold text-green-900">{currentInstructor.packageInfo.remainingHours}h</p>
                </div>
              </div>
              {/* Progress bar */}
              <div className="w-full bg-secondary rounded-full h-2 mb-3">
                <div
                  className="bg-blue-600 h-2 rounded-full transition-all"
                  style={{ width: `${currentInstructor.packageInfo.totalHours > 0 ? (currentInstructor.packageInfo.usedHours / currentInstructor.packageInfo.totalHours) * 100 : 0}%` }}
                />
              </div>
              <p className="text-xs text-muted-foreground text-center">
                Credits are instructor-agnostic — your wallet balance can be used with any instructor.
                {currentInstructor.packageInfo.expiryDate && ` Expires ${new Date(currentInstructor.packageInfo.expiryDate).toLocaleDateString('en-AU')}.`}
              </p>
            </div>
          </div>
        )}
        {/* Learning Progress Stats - New Focus */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-8">
          {/* Lessons Taken */}
          <div className="bg-card/60 backdrop-blur rounded-3xl border border-border p-4 md:p-6 border-t-4 border-blue-500 shadow-lg shadow-black/20 hover:bg-card/80 transition-all">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-muted-foreground text-sm font-semibold">Lessons Taken</p>
                <p className="text-2xl md:text-3xl font-bold text-foreground mt-2">
                  {completedBookingsCount}
                </p>
                {(upcomingBookings.length > 0 || awaitingPaymentBookings.length > 0) && (
                  <p className="text-xs text-primary mt-1">
                    + {upcomingBookings.length + awaitingPaymentBookings.length} upcoming/pending
                  </p>
                )}
              </div>
              <div className="text-4xl">📚</div>
            </div>
          </div>

          {/* Package Usage */}
          <div className="bg-card/60 backdrop-blur rounded-3xl border border-border p-4 md:p-6 border-t-4 border-green-500 shadow-lg shadow-black/20 hover:bg-card/80 transition-all">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-muted-foreground text-sm font-semibold">Package Hours</p>
                <p className="text-2xl md:text-3xl font-bold text-foreground mt-2">
                  {currentInstructor?.packageInfo?.remainingHours || 0}/{currentInstructor?.packageInfo?.totalHours || 0}h
                </p>
                {currentInstructor?.packageInfo?.expiryDate && (
                  <p className="text-xs text-emerald-600 mt-1">Expires: {new Date(currentInstructor.packageInfo.expiryDate).toLocaleDateString('en-AU', { month: 'short', day: 'numeric' })}</p>
                )}
              </div>
              <div className="text-4xl">📦</div>
            </div>
          </div>

          {/* Performance Score */}
          <div className="bg-card/60 backdrop-blur rounded-3xl border border-border p-4 md:p-6 border-t-4 border-purple-500 shadow-lg shadow-black/20 hover:bg-card/80 transition-all">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-muted-foreground text-sm font-semibold">Performance</p>
                <p className="text-2xl md:text-3xl font-bold text-foreground mt-2">
                  {averagePerformance ? `${averagePerformance}%` : '—'}
                </p>
                <Link href="/client-dashboard/progress" className="text-xs text-purple-700 mt-1 hover:text-purple-200 transition">
                  View detailed progress →
                </Link>
              </div>
              <div className="text-4xl">⭐</div>
            </div>
          </div>
        </div>

        {/* Credit Exhaustion Warning — only show if no active bookings */}
        {profile.wallet.creditsRemaining <= 0 && upcomingBookings.length === 0 && awaitingPaymentBookings.length === 0 && (
          <div className="mb-8 bg-amber-900/20 border-l-4 border-amber-500 p-4 rounded-lg">
            <div className="flex items-start gap-3">
              <AlertCircle className="w-6 h-6 text-amber-600 flex-shrink-0 mt-0.5" />
              <div className="flex-1">
                <h3 className="font-semibold text-amber-800">Credits Exhausted</h3>
                <p className="text-amber-900 text-sm mt-1">
                  You've used all your credits. Add more to continue booking lessons.
                </p>
                <button
                  onClick={() => setShowAddCredits(true)}
                  className="mt-3 px-4 py-2 bg-amber-600 text-white font-semibold rounded-lg hover:bg-amber-700 transition"
                >
                  Add Credits Now
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Tab Navigation */}
        <div className="bg-card/60 backdrop-blur rounded-3xl border border-border mb-6 overflow-hidden shadow-lg shadow-black/20">
          <div className="flex border-b border-border">
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex-1 px-6 py-4 font-semibold flex items-center justify-center gap-2 transition ${
                    isActive
                      ? 'border-b-2 border-blue-500 text-blue-400 bg-blue-900/20'
                      : 'text-muted-foreground hover:text-foreground hover:bg-white/5'
                  }`}
                >
                  <Icon className="w-5 h-5" />
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* Tab Content */}
          <div className="p-4 md:p-6">
            {/* Bookings Tab */}
            {activeTab === 'bookings' && (
              <div className="space-y-6">
                {/* Upcoming Bookings */}
                <div>
                  <h3 className="text-lg font-bold text-foreground mb-4 flex items-center gap-2">
                    <span className="inline-block w-3 h-3 bg-green-400 rounded-full"></span>
                    Upcoming Lessons
                  </h3>
                  {upcomingBookings.length > 0 ? (
                    <div className="space-y-3">
                      {upcomingBookings.map((booking) => (
                        <div key={booking.id} className="border border-border rounded-lg overflow-hidden">
                          <div className="flex items-center justify-between p-3 md:p-4 hover:bg-secondary transition">
                            <div className="flex-1">
                              <h4 className="font-semibold text-foreground">{booking.provider?.name || 'Unknown Instructor'}</h4>
                              <div className="flex items-center gap-4 mt-2 text-sm text-muted-foreground">
                                <span className="flex items-center gap-1">
                                  <Calendar className="w-4 h-4" />
                                  {booking.startAt
                                    ? new Date(booking.startAt).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' })
                                    : new Date(booking.date).toLocaleDateString()}
                                </span>
                                <span className="flex items-center gap-1">
                                  <Clock className="w-4 h-4" />
                                  {booking.startAt
                                    ? new Date(booking.startAt).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit', hour12: true })
                                    : booking.time}
                                </span>
                                <span className="flex items-center gap-1">
                                  <BookOpen className="w-4 h-4" />
                                  {formatDurationMinutes(booking.duration)}
                                </span>
                                <span className="font-semibold text-foreground">${Number(booking.price || 0).toFixed(2)}</span>
                              </div>
                            </div>
                            <div className="flex gap-2 ml-4 items-center">
                              {/* Expand contact */}
                              <button
                                onClick={() => setExpandedBookingId(expandedBookingId === booking.id ? null : booking.id)}
                                className="p-2 text-muted-foreground hover:text-blue-600 hover:bg-blue-50 rounded-lg transition"
                                title="Contact instructor"
                              >
                                {expandedBookingId === booking.id ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                              </button>
                              <button
                                onClick={() => setRescheduleModal({
                                  isOpen: true,
                                  bookingId: booking.id,
                                  providerId: booking.provider?.id ?? '',
                                  date: booking.date,
                                  time: booking.time,
                                  duration: booking.duration,
                                  price: Number(booking.price || 0),
                                  instructor: booking.provider?.name || 'Unknown Instructor',
                                  hourlyRate: booking.provider?.hourlyRate ?? 0
                                })}
                                className="px-2 py-1 md:px-3 md:py-2 text-blue-400 border border-blue-600/60 rounded-lg hover:bg-blue-900/20 transition text-sm font-semibold flex items-center gap-1"
                              >
                                <Edit2 className="w-4 h-4" />
                                Reschedule
                              </button>
                              <button
                                onClick={() => setCancelDialog({
                                  isOpen: true,
                                  bookingId: booking.id,
                                  date: booking.date,
                                  instructor: booking.provider?.name || 'Unknown Instructor',
                                  price: Number(booking.price || 0)
                                })}
                                className="px-2 py-1 md:px-3 md:py-2 text-red-400 border border-red-600/60 rounded-lg hover:bg-red-900/20 transition text-sm font-semibold"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                          {/* Expandable contact panel */}
                          {expandedBookingId === booking.id && (
                            <div className="border-t border-border bg-blue-900/20 px-4 py-3 flex flex-wrap gap-4 items-center">
                              <p className="text-xs font-semibold text-primary w-full">Contact {booking.provider?.name || 'Unknown Instructor'}</p>
                              {booking.provider?.phone && (
                                <a
                                  href={`tel:${booking.provider?.phone}`}
                                  className="flex items-center gap-2 text-sm text-primary hover:text-primary bg-secondary px-3 py-1.5 rounded-lg border border-border hover:border-blue-400 transition"
                                >
                                  <Phone className="w-4 h-4" />
                                  {booking.provider?.phone}
                                </a>
                              )}
                              {booking.provider?.whatsapp && (
                                <a
                                  href={`https://wa.me/${booking.provider?.whatsapp.replace(/\D/g, '')}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="flex items-center gap-2 text-sm text-emerald-600 hover:text-emerald-700 bg-secondary px-3 py-1.5 rounded-lg border border-border hover:border-green-400 transition"
                                >
                                  <MessageCircle className="w-4 h-4" />
                                  WhatsApp
                                </a>
                              )}
                              {!booking.provider?.phone && !booking.provider?.whatsapp && (
                                <p className="text-xs text-blue-700">Contact details will be shared by your instructor directly.</p>
                              )}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-muted-foreground text-center py-8">No upcoming lessons. Book one now!</p>
                  )}
                </div>

                {/* Awaiting Payment Bookings */}
                {awaitingPaymentBookings.length > 0 && (
                  <div>
                    <h3 className="text-lg font-bold text-foreground mb-4 flex items-center gap-2">
                      <span className="inline-block w-3 h-3 bg-amber-400 rounded-full"></span>
                      Awaiting Payment
                    </h3>
                    <div className="space-y-3">
                      {awaitingPaymentBookings.map((booking) => (
                        <div key={booking.id} className="border-2 border-amber-600/50 bg-amber-900/20 rounded-lg overflow-hidden">
                          <div className="flex items-center justify-between p-3 md:p-4 hover:bg-amber-900/30 transition">
                            <div className="flex-1">
                              <h4 className="font-semibold text-foreground">{booking.provider?.name || 'Unknown Instructor'}</h4>
                              <div className="flex items-center gap-4 mt-2 text-sm text-muted-foreground">
                                <span className="flex items-center gap-1">
                                  <Calendar className="w-4 h-4" />
                                  {booking.startAt
                                    ? new Date(booking.startAt).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' })
                                    : new Date(booking.date).toLocaleDateString()}
                                </span>
                                <span className="flex items-center gap-1">
                                  <Clock className="w-4 h-4" />
                                  {booking.startAt
                                    ? new Date(booking.startAt).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit', hour12: true })
                                    : booking.time}
                                </span>
                                <span className="flex items-center gap-1">
                                  <BookOpen className="w-4 h-4" />
                                  {formatDurationMinutes(booking.duration)}
                                </span>
                                <span className="font-semibold text-foreground">${Number(booking.price || 0).toFixed(2)}</span>
                              </div>
                              <p className="text-xs text-amber-400 mt-2 font-semibold">
                                <Wallet className="w-3 h-3 inline mr-1" />
                                Payment required to confirm this booking
                              </p>
                            </div>
                            <div className="flex gap-2 ml-4 items-start flex-col">
                              <button
                                onClick={() => router.push(`/booking/${booking.id}/confirmation?tab=payment`)}
                                className="px-3 py-2 text-white font-semibold rounded-lg hover:bg-blue-700 transition text-sm flex items-center gap-1 bg-blue-600 w-full whitespace-nowrap"
                              >
                                <CreditCard className="w-4 h-4" />
                                Pay Now
                              </button>
                              <button
                                onClick={() => setRescheduleModal({
                                  isOpen: true,
                                  bookingId: booking.id,
                                  providerId: booking.provider?.id ?? '',
                                  date: booking.date,
                                  time: booking.time,
                                  duration: booking.duration,
                                  price: Number(booking.price || 0),
                                  instructor: booking.provider?.name || 'Unknown Instructor',
                                  hourlyRate: booking.provider?.hourlyRate ?? 0
                                })}
                                className="px-3 py-1.5 text-blue-400 border border-blue-600/60 rounded-lg hover:bg-blue-900/20 transition text-sm font-semibold flex items-center gap-1 w-full justify-center"
                              >
                                <Edit2 className="w-4 h-4" />
                                Reschedule
                              </button>
                              <button
                                onClick={() => setCancelDialog({
                                  isOpen: true,
                                  bookingId: booking.id,
                                  date: booking.date,
                                  instructor: booking.provider?.name || 'Unknown Instructor',
                                  price: Number(booking.price || 0)
                                })}
                                className="px-3 py-1.5 text-red-400 border border-red-600/60 rounded-lg hover:bg-red-900/20 transition text-sm font-semibold w-full justify-center flex items-center gap-1"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Past Bookings */}
                <div>
                  <h3 className="text-lg font-bold text-foreground mb-4 flex items-center gap-2">
                    <span className="inline-block w-3 h-3 bg-slate-500 rounded-full"></span>
                    Past Lessons
                  </h3>
                  {pastBookings.length > 0 ? (
                    <div className="space-y-3">
                      {pastBookings.map((booking) => (
                        <div
                          key={booking.id}
                          className="flex items-center justify-between p-3 md:p-4 border border-border bg-secondary/50 rounded-lg hover:bg-secondary transition"
                        >
                          <div className="flex-1">
                            <h4 className="font-semibold text-foreground">
                              {booking.provider?.name || 'Unknown Instructor'}
                            </h4>
                            <div className="flex items-center gap-4 mt-2 text-sm text-muted-foreground">
                              <span className="flex items-center gap-1">
                                <Calendar className="w-4 h-4" />
                                {new Date(booking.date).toLocaleDateString()}
                              </span>
                              <span className="font-semibold text-foreground">
                                ${Number(booking.price || 0).toFixed(2)}
                              </span>
                            </div>
                          </div>
                          {booking.status === 'completed' ? (
                            <button
                              onClick={() => setReviewModal({
                                isOpen: true,
                                bookingId: booking.id,
                                instructorName: booking.provider?.name || 'Unknown Instructor'
                              })}
                              className="px-3 py-1 md:px-4 md:py-2 text-blue-400 hover:bg-blue-900/20 rounded-lg transition font-semibold flex items-center gap-1"
                            >
                              <Star className="w-4 h-4" />
                              Leave Review
                            </button>
                          ) : (
                            <span
                              className={`px-2 py-1 rounded-full text-xs font-semibold whitespace-nowrap ${
                                booking.status === 'no_show'
                                  ? 'bg-rose-950/40 text-rose-300 border border-rose-700/50'
                                  : 'bg-amber-950/40 text-amber-300 border border-amber-700/50'
                              }`}
                            >
                              {booking.status === 'no_show'
                                ? 'No-Show'
                                : 'Awaiting Instructor Confirmation'}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-muted-foreground text-center py-8">No completed lessons yet.</p>
                  )}
                </div>
              </div>
            )}

            {/* Wallet Tab */}
            {activeTab === 'wallet' && (
              <div className="space-y-6">
                {/* Usage Overview */}
                <div className="bg-card/60 backdrop-blur rounded-3xl border border-border shadow-lg shadow-black/20 p-4 sm:p-6">
                  <h3 className="text-lg font-bold text-foreground mb-4">Credit Usage</h3>
                  
                  <div className="space-y-3">
                    <div className="flex justify-between items-center">
                      <span className="text-muted-foreground">Eligible Credits</span>
                      <span className="text-2xl font-bold text-foreground">
                        ${profile.wallet.totalPaid?.toFixed(2) || '0.00'}
                      </span>
                    </div>
                    
                    {/* Progress Bar */}
                    <div className="mt-4">
                      <div className="flex justify-between items-center mb-2">
                        <span className="text-sm text-muted-foreground">Used</span>
                        <span className="text-sm font-semibold text-foreground">
                          ${profile.wallet.totalSpent?.toFixed(2) || '0.00'} ({usagePercent.toFixed(1)}%)
                        </span>
                      </div>
                      <div className="w-full bg-secondary rounded-full h-3 overflow-hidden">
                        <div
                          className={`h-full transition-all ${
                            usagePercent > 80
                              ? 'bg-red-500'
                              : usagePercent > 50
                              ? 'bg-yellow-500'
                              : 'bg-green-500'
                          }`}
                          style={{ width: `${Math.min(usagePercent, 100)}%` }}
                        />
                      </div>
                    </div>

                    <div className="pt-3 border-t border-border">
                      <div className="flex justify-between items-center">
                        <span className="text-muted-foreground">Available Balance</span>
                        <span className={`text-2xl font-bold ${
                          profile.wallet.creditsRemaining > 0
                            ? 'text-green-400'
                            : 'text-red-400'
                        }`}>
                          ${profile.wallet.creditsRemaining?.toFixed(2) || '0.00'}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Instructor Breakdown */}
                {profile.wallet.packages && Object.keys(profile.wallet.packages).length > 0 && (
                  <div>
                    <h3 className="text-lg font-bold text-foreground mb-4">Spending by Instructor</h3>
                    <div className="space-y-2">
                      {Object.entries(profile.wallet.packages).map(([instructor, data]: any) => (
                        <div key={instructor} className="flex items-center justify-between p-3 bg-card/60 backdrop-blur border border-border rounded-lg shadow-sm hover:bg-card/80 transition">
                          <div>
                            <p className="font-semibold text-foreground">{instructor}</p>
                            <p className="text-sm text-muted-foreground">{data.bookingCount} bookings</p>
                          </div>
                          <div className="text-right">
                            <p className="font-bold text-foreground">${data.totalSpent.toFixed(2)}</p>
                            <p className="text-sm text-muted-foreground">{data.totalHours}h</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Transaction History - Collapsible */}
                {profile.wallet.transactions && profile.wallet.transactions.length > 0 && (
                  <div className="bg-card/60 backdrop-blur rounded-3xl border border-border shadow-lg shadow-black/20 p-4">
                    <button
                      onClick={() => setShowTransactionHistory(!showTransactionHistory)}
                      className="w-full flex items-center justify-between text-lg font-bold text-foreground hover:text-muted-foreground transition"
                    >
                      <span>📋 Transaction History ({profile.wallet.transactions.length})</span>
                      <ChevronDown className={`w-5 h-5 transition-transform ${showTransactionHistory ? 'rotate-180' : ''}`} />
                    </button>
                    
                    {showTransactionHistory && (
                      <div className="mt-4 space-y-3 border-t border-border pt-4 max-h-96 overflow-y-auto">
                        {profile.wallet.transactions.map((tx, idx) => (
                          <div key={idx} className="p-3 bg-secondary/50 border border-border rounded-lg">
                            <div className="flex items-start justify-between">
                              <div className="flex-1">
                                <div className="flex items-center gap-2">
                                  <span className="text-sm font-semibold text-foreground">
                                    {formatTransactionType(tx.type)}
                                  </span>
                                </div>
                                <p className="text-sm text-muted-foreground mt-1">{tx.description || 'N/A'}</p>
                                <p className="text-xs text-muted-foreground mt-1">
                                  {formatDate(tx.createdAt || tx.date)}
                                </p>
                              </div>
                              <span className={`text-lg font-bold ${
                                tx.type?.toUpperCase() === 'CHARGE' || tx.type?.toUpperCase() === 'DEBIT' 
                                  ? 'text-red-400' 
                                  : 'text-green-400'
                              }`}>
                                {formatTransactionAmount(tx.amount, tx.type)}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <div className="pt-3"></div>
                <button
                  onClick={() => setShowAddCredits(true)}
                  className="w-full py-3 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-lg transition flex items-center justify-center gap-2 shadow-lg shadow-blue-600/20"
                >
                  <CreditCard className="w-5 h-5" />
                  Add More Credits
                </button>
              </div>
            )}

            {/* History Tab */}
            {activeTab === 'history' && (
              <div>
                <h3 className="text-lg font-bold text-foreground mb-4">Recent Transactions</h3>
                {profile.wallet.transactions && profile.wallet.transactions.length > 0 ? (
                  <div className="space-y-2">
                    {profile.wallet.transactions.map((transaction) => (
                      <div
                        key={transaction.id}
                        className="flex items-center justify-between p-4 border border-border rounded-lg hover:shadow-md transition"
                      >
                        <div className="flex-1">
                          <p className="font-semibold text-foreground">{transaction.description}</p>
                          <p className="text-sm text-muted-foreground">
                            {formatDate(transaction.createdAt || transaction.date)}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className={`font-bold ${
                            transaction.type?.toUpperCase() === 'CHARGE' || transaction.type?.toUpperCase() === 'DEBIT' 
                              ? 'text-red-600' 
                              : 'text-green-600'
                          }`}>
                            {formatTransactionAmount(transaction.amount, transaction.type)}
                          </p>
                          <span className={`text-xs font-semibold px-2 py-1 rounded-full ${
                            transaction.status === 'completed'
                              ? 'bg-green-900/40 text-emerald-600'
                              : 'bg-blue-900/40 text-primary'
                          }`}>
                            {transaction.status}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-muted-foreground text-center py-8">No transactions yet.</p>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Add Credits Modal */}
      {showAddCredits && (
        <StripeProvider>
          <AddCreditsModal
            isOpen={showAddCredits}
            onClose={() => setShowAddCredits(false)}
            onSuccess={() => {
              loadData();
            }}
          />
        </StripeProvider>
      )}

      {/* Reschedule Modal */}
      {rescheduleModal && (
        <RescheduleModal
          isOpen={rescheduleModal.isOpen}
          onClose={() => setRescheduleModal(null)}
          bookingId={rescheduleModal.bookingId}
          providerId={rescheduleModal.providerId}
          currentDate={rescheduleModal.date}
          currentTime={rescheduleModal.time}
          currentDuration={rescheduleModal.duration}
          currentPrice={rescheduleModal.price}
          instructorName={rescheduleModal.instructor}
          instructorHourlyRate={rescheduleModal.hourlyRate}
          onSuccess={async () => {
            // Refresh data and close modal
            await loadData();
            setRescheduleModal(null);
          }}
        />
      )}

      {/* Cancel Dialog */}
      {cancelDialog && (
        <CancelDialog
          isOpen={cancelDialog.isOpen}
          onClose={() => setCancelDialog(null)}
          bookingId={cancelDialog.bookingId}
          instructorName={cancelDialog.instructor}
          bookingDate={cancelDialog.date}
          bookingPrice={cancelDialog.price}
          onSuccess={loadData}
        />
      )}

      {/* Review Modal */}
      {reviewModal && (
        <ReviewModal
          isOpen={reviewModal.isOpen}
          onClose={() => setReviewModal(null)}
          bookingId={reviewModal.bookingId}
          instructorName={reviewModal.instructorName}
          onSuccess={loadData}
        />
      )}
    </div>
  );
}

