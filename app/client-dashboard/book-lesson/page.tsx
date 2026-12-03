'use client';

import React, { useRef, useState, useEffect } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import {
  calculateBookingCartTotal,
  detachPdaFromRemovedLesson,
  removePdaFromCart,
} from '@/lib/utils/client-booking-cart';
import type { PdaCartItem } from '@/lib/utils/client-booking-cart';
import {
  MapPin,
  Clock,
  AlertCircle,
  ChevronRight,
  Loader2,
  ShoppingCart,
  X as XIcon,
  Home,
  Calendar as CalendarIcon,
  ArrowLeft,
  Check,
  Star,
  Phone,
  Mail,
  Zap,
} from 'lucide-react';
import PDABookingForm from '@/components/PDABookingForm';

interface Instructor {
  id: string;
  name: string;
  profileImage?: string;
  bio?: string;
  phone?: string;
  hourlyRate: number;
  averageRating: number;
  totalReviews: number;
  distance: number;
  baseAddress: string;
  serviceRadiusKm: number;
  allowedDurations?: number[]; // minutes
}

interface Service {
  duration: number;
  price: number;
}

interface PDAConfig {
  id: string;
  name: string;
  durationMinutes: number;
  price: number;
  discountPercent?: number | null;
  testCentres: Array<{ id: string; name: string; address: string }>;
  includes?: {
    pickup?: boolean;
    dropoff?: boolean;
    debriefing?: boolean;
  };
}

interface CartItem {
  id: string;
  providerId: string;
  instructorName: string;
  date: string;
  time: string;
  duration: number;
  price: number;
  pickupLocation: string;
  service: string;
}

type Step = 'location' | 'providers' | 'services' | 'details' | 'payment';

export default function BookLessonPage() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [step, setStep] = useState<Step>('location');
  
  // Booking data
  const [userLocation, setUserLocation] = useState('');
  const [providers, setInstructors] = useState<Instructor[]>([]);
  const [selectedInstructor, setSelectedInstructor] = useState<Instructor | null>(null);
  const [selectedService, setSelectedService] = useState<Service | null>(null);
  const [selectedDate, setSelectedDate] = useState('');
  const [selectedTime, setSelectedTime] = useState('');
  const [pickupLocation, setPickupLocation] = useState('');
  const [availableSlots, setAvailableSlots] = useState<string[]>([]);
  
  // Cart
  const [cart, setCart] = useState<CartItem[]>([]);
  const [pdaCart, setPdaCart] = useState<PdaCartItem[]>([]);
  const checkoutRequestRef = useRef<{ signature: string; key: string } | null>(null);
  
  // UI State
  const [searchLoading, setSearchLoading] = useState(false);
  const [availabilityLoading, setAvailabilityLoading] = useState(false);
  const [paymentLoading, setPaymentLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [serviceAreaWarning, setServiceAreaWarning] = useState<{
    show: boolean;
    message: string;
    options: { label: string; action: string }[];
  } | null>(null);
  const [walletBalance, setWalletBalance] = useState(0);
  const [clientLocation, setClientLocation] = useState('');
  const [walletTransactions, setWalletTransactions] = useState<any[]>([]);
  const [showFullProfile, setShowFullProfile] = useState(false);
  const [showTransactionHistory, setShowTransactionHistory] = useState(false);

  // PDA booking state
  const [pdaConfigs, setPdaConfigs] = useState<PDAConfig[]>([]);
  const [selectedPDAConfig, setSelectedPDAConfig] = useState<PDAConfig | null>(null);
  const [addPDAToBooking, setAddPDAToBooking] = useState(false);
  const [pdaFormData, setPdaFormData] = useState<{
    testCentreId: string;
    testDate: string;
    testTime: string;
  } | null>(null);

  // Check auth
  useEffect(() => {
    if (status === 'unauthenticated') {
      router.push('/login');
    }
  }, [status, router]);

  // Fetch availability when date or service changes
  useEffect(() => {
    if (selectedDate && selectedService && selectedInstructor) {
      checkAvailability();
    }
  }, [selectedDate, selectedService?.duration, selectedInstructor?.id]);

  // Load client data on mount
  useEffect(() => {
    if (session?.user?.email) {
      loadClientData();
    }
  }, [session]);

  // Check for pre-selected instructor or new instructor search
  useEffect(() => {
    const providerId = searchParams?.get('providerId');
    const newInstructor = searchParams?.get('newInstructor');
    
    if (newInstructor === 'true') {
      // User wants to search for a new instructor — stay on location step.
      // Pre-fill address once clientLocation is available (may load after this effect).
      setStep('location');
    } else if (providerId && session?.user?.email) {
      loadPreSelectedInstructor(providerId);
    } else if (!providerId && !newInstructor && clientLocation) {
      // No params — auto-detect current instructor and skip to services
      autoLoadCurrentInstructor();
    }
  }, [searchParams, session]);

  // Pre-fill the location input as soon as clientLocation is available,
  // but only when we're on the location search step.
  useEffect(() => {
    if (clientLocation && step === 'location') {
      setUserLocation(clientLocation);
      setPickupLocation(clientLocation);
    }
  }, [clientLocation]);

  const loadPreSelectedInstructor = async (providerId: string) => {
    try {
      const res = await fetch(`/api/providers/${providerId}`);
      if (res.ok) {
        const instructor = await res.json();
        setSelectedInstructor(instructor);
        // If user has location, skip directly to services
        if (clientLocation) {
          setUserLocation(clientLocation);
          setPickupLocation(clientLocation);
        }
        setStep('services');
      }
    } catch (error) {
      console.error('Failed to load instructor:', error);
    }
  };

  const autoLoadCurrentInstructor = async () => {
    try {
      const res = await fetch('/api/client/current-instructor');
      if (res.ok) {
        const data = await res.json();
        if (data.currentInstructor) {
          loadPreSelectedInstructor(data.currentInstructor.id);
        }
        // If no current instructor, stay on step 1 (location)
      }
    } catch (error) {
      console.error('Failed to auto-load current instructor:', error);
    }
  };

  const loadPDAConfigs = async (providerId: string) => {
    try {
      const res = await fetch(`/api/providers/${providerId}/pda-configs`);
      if (res.ok) {
        const data = await res.json();
        setPdaConfigs((data as any).configs || []);
      }
    } catch (error) {
      console.error('Failed to load PDA configs:', error);
      setPdaConfigs([]);
    }
  };

  const loadClientData = async () => {
    try {
      // Add cache-busting timestamp to prevent stale data
      const timestamp = Date.now();
      const [profileRes, walletRes] = await Promise.all([
        fetch(`/api/client/profile?t=${timestamp}`),
        fetch(`/api/client/wallet?t=${timestamp}`)
      ]);

      if (profileRes.ok) {
        const profile = await profileRes.json();
        const savedAddress = profile.user?.address || '';
        setClientLocation(savedAddress);
        setPickupLocation(savedAddress);
        setUserLocation(savedAddress);
      }

      if (walletRes.ok) {
        const wallet = await walletRes.json();
        setWalletBalance(wallet.creditsRemaining || 0);
        setWalletTransactions((wallet as any).transactions || []);
      }
    } catch (error) {
      console.error('Failed to load client data:', error);
    }
  };

  const searchInstructors = async () => {
    if (!userLocation.trim()) {
      setError('Please enter a location');
      return;
    }

    try {
      setSearchLoading(true);
      setError(null);
      const res = await fetch(`/api/providers/search?location=${encodeURIComponent(userLocation)}`);
      
      if (!res.ok) {
        throw new Error('Location not found');
      }

      const data = await res.json();
      setInstructors((data as any).providers || []);
      
      if (data.providers.length === 0) {
        setError('No providers available in this area');
      } else {
        setStep('providers');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Search failed');
    } finally {
      setSearchLoading(false);
    }
  };

  const selectInstructor = (instructor: Instructor) => {
    setSelectedInstructor(instructor);
    setPickupLocation(clientLocation);
    setShowFullProfile(false);
    setAddPDAToBooking(false);
    setSelectedPDAConfig(null);
    setPdaFormData(null);
    loadPDAConfigs(instructor.id);
    setStep('services');
  };

  const switchInstructor = () => {
    // If we have providers list, go to providers step
    // Otherwise, go to location step to search
    if (providers.length > 0) {
      setStep('providers');
    } else {
      setStep('location');
    }
    setSelectedInstructor(null);
  };

  const selectService = (duration: number) => {
    const price = selectedInstructor!.hourlyRate * duration;
    setSelectedService({ duration, price });
    setStep('details');
  };

  const goToPdaForm = () => {
    if (!selectedInstructor) return;
    router.push(`/client-dashboard/pda-tests/book?providerId=${encodeURIComponent(selectedInstructor.id)}`);
  };

  const checkAvailability = async () => {
    if (!selectedDate || !selectedInstructor || !selectedService) return;

    try {
      setAvailabilityLoading(true);
      setError(null);
      const durationMins = selectedService.duration * 60;
      const res = await fetch(
        `/api/availability/slots?providerId=${selectedInstructor.id}&date=${selectedDate}&duration=${durationMins}`
      );
      if (res.ok) {
        const data = await res.json();
        setAvailableSlots(data.slots?.map((s: any) => s.time || s) || []);
        if (((data as any).slots || []).length === 0) {
          setError('No times available for this date');
        }
      } else {
        const data = await res.json();
        setError(data.error || 'Failed to load availability');
        setAvailableSlots([]);
      }
    } catch (error) {
      console.error('Availability check error:', error);
      setError('Failed to load availability. Please try again.');
      setAvailableSlots([]);
    } finally {
      setAvailabilityLoading(false);
    }
  };

  const validatePickupLocation = async (): Promise<boolean> => {
    if (!pickupLocation.trim()) {
      setError('Please enter a pickup location');
      return false;
    }

    if (!selectedInstructor) return true;

    try {
      const res = await fetch(
        `/api/public/check-service-area?providerId=${encodeURIComponent(selectedInstructor.id)}&address=${encodeURIComponent(pickupLocation)}`
      );
      if (res.ok) {
        const data = await res.json();
        if (data.result === 'out') {
          setServiceAreaWarning({
            show: true,
            message: `${selectedInstructor.name} operates within a ${data.radiusKm ?? selectedInstructor.serviceRadiusKm}km service radius. Your address is ${data.distanceKm}km away.`,
            options: [
              { label: 'Search for providers in this area', action: 'search' },
              { label: "Use instructor's base address instead", action: 'useDefault' },
              { label: 'Proceed anyway', action: 'proceed' },
            ],
          });
          return false;
        }
      }
    } catch {
      // If check fails, allow through — don't block booking
    }

    return true;
  };

  const addToCart = async () => {
    if (!selectedDate || !selectedTime || !selectedService || !selectedInstructor) {
      setError('Please fill in all fields');
      return;
    }

    if (!await validatePickupLocation()) {
      return;
    }

    // Check for duplicate booking in cart
    const duplicate = cart.find(item => 
      item.providerId === selectedInstructor.id &&
      item.date === selectedDate &&
      item.time === selectedTime
    );

    if (duplicate) {
      setError(`You already have a booking with ${selectedInstructor.name} on ${selectedDate} at ${selectedTime} in your cart`);
      return;
    }

    // Check credits
    if (walletBalance < selectedService.price) {
      setError(
        `Insufficient credits. You need $${selectedService.price.toFixed(2)} but only have $${walletBalance.toFixed(2)}`
      );
      return;
    }

    const cartItem: CartItem = {
      id: Math.random().toString(36),
      providerId: selectedInstructor.id,
      instructorName: selectedInstructor.name,
      date: selectedDate,
      time: selectedTime,
      duration: selectedService.duration,
      price: selectedService.price,
      pickupLocation,
      service: `${selectedService.duration}h Lesson`,
    };

    setCart([...cart, cartItem]);
    setError(null);
    
    // Refresh wallet balance to ensure it's current
    await loadClientData();
    
    // Reset form for next booking but keep instructor selected for quick multi-booking
    setSelectedService(null);
    setSelectedDate('');
    setSelectedTime('');
    setPickupLocation(clientLocation);
    setStep('services');
  };

  const removeFromCart = (id: string) => {
    setCart(current => current.filter(item => item.id !== id));
    setPdaCart(current => detachPdaFromRemovedLesson(current, id));
  };

  const addToCombinedCart = async () => {
    if (!selectedDate || !selectedTime || !selectedService || !selectedInstructor) {
      setError('Please fill in lesson details');
      return;
    }

    if (addPDAToBooking && (!selectedPDAConfig || !pdaFormData)) {
      setError('Please complete PDA test booking details');
      return;
    }

    if (!await validatePickupLocation()) return;

    const duplicate = cart.find(item =>
      item.providerId === selectedInstructor.id &&
      item.date === selectedDate &&
      item.time === selectedTime
    );
    if (duplicate) {
      setError(`You already have a booking with ${selectedInstructor.name} on ${selectedDate} at ${selectedTime} in your cart`);
      return;
    }

    const pdaPrice = addPDAToBooking && selectedPDAConfig
      ? selectedPDAConfig.discountPercent
        ? Number((selectedPDAConfig.price * (1 - selectedPDAConfig.discountPercent / 100)).toFixed(2))
        : selectedPDAConfig.price
      : 0;
    const newPdaItems = addPDAToBooking && selectedPDAConfig && pdaFormData
      ? [...pdaCart, {
          price: pdaPrice,
        }]
      : pdaCart;
    const newCartTotal = calculateBookingCartTotal(
      [...cart, { price: selectedService.price }],
      newPdaItems,
    );
    if (walletBalance < newCartTotal) {
      setError(
        `Insufficient credits. You need $${newCartTotal.toFixed(2)} but only have $${walletBalance.toFixed(2)}`
      );
      return;
    }

    const testCentre = addPDAToBooking && selectedPDAConfig && pdaFormData
      ? selectedPDAConfig.testCentres.find(centre => centre.id === pdaFormData.testCentreId)
      : undefined;
    const lessonCartId = Math.random().toString(36);
    const cartItem: CartItem = {
      id: lessonCartId,
      providerId: selectedInstructor.id,
      instructorName: selectedInstructor.name,
      date: selectedDate,
      time: selectedTime,
      duration: selectedService.duration,
      price: selectedService.price,
      pickupLocation,
      service: `${selectedService.duration}h Lesson`,
    };

    setCart(current => [...current, cartItem]);
    if (addPDAToBooking && selectedPDAConfig && pdaFormData) {
      setPdaCart(current => [...current, {
        id: Math.random().toString(36),
        providerId: selectedInstructor.id,
        instructorName: selectedInstructor.name,
        configId: selectedPDAConfig.id,
        configName: selectedPDAConfig.name,
        testCentreId: pdaFormData.testCentreId,
        testCentreName: testCentre?.name ?? 'Test centre',
        testDate: pdaFormData.testDate,
        testTime: pdaFormData.testTime,
        price: pdaPrice,
        parentLessonId: lessonCartId,
      }]);
    }
    setError(null);
    setSelectedService(null);
    setSelectedDate('');
    setSelectedTime('');
    setPickupLocation(clientLocation);
    setAddPDAToBooking(false);
    setSelectedPDAConfig(null);
    setPdaFormData(null);
    setStep('services');
  };

  const proceedToPayment = () => {
    if (cart.length === 0 && pdaCart.length === 0) {
      setError('Add at least one lesson or PDA test to cart');
      return;
    }

    const totalPrice = cartTotal;
    if (walletBalance < totalPrice) {
      setError(`Need additional $${(totalPrice - walletBalance).toFixed(2)}`);
      return;
    }

    setStep('payment');
  };

  const cartTotal = calculateBookingCartTotal(cart, pdaCart);
  const remainingBalance = walletBalance - cartTotal;

  if (status === 'loading') {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="w-12 h-12 animate-spin text-blue-600" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background text-foreground py-8">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Service Area Warning Dialog */}
        {serviceAreaWarning?.show && (
          <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 mb-8">
            <div className="bg-white dark:bg-card rounded-xl shadow-xl max-w-md w-full mx-4 p-6 border border-gray-200 dark:border-border">
              <h3 className="text-lg font-bold text-gray-900 dark:text-foreground mb-2 flex items-center gap-2">
                <AlertCircle className="w-5 h-5 text-orange-500" />
                Service Area Warning
              </h3>
              <p className="text-gray-700 dark:text-foreground mb-6">{serviceAreaWarning.message}</p>
              <div className="space-y-3">
                {serviceAreaWarning.options.map((option) => (
                  <button
                    key={option.action}
                    onClick={() => {
                      if (option.action === 'search') {
                        setServiceAreaWarning(null);
                        setStep('location');
                      } else if (option.action === 'useDefault') {
                        setPickupLocation(selectedInstructor?.baseAddress || clientLocation);
                        setServiceAreaWarning(null);
                      } else if (option.action === 'proceed') {
                        setServiceAreaWarning(null);
                      }
                    }}
                    className="w-full px-4 py-2 text-left rounded-lg border border-gray-200 dark:border-border bg-gray-50 dark:bg-secondary text-gray-700 dark:text-foreground hover:bg-gray-100 dark:hover:bg-secondary/70 transition"
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Header */}
        <div className="mb-8">
          <Link
            href="/client-dashboard"
            className="inline-flex items-center gap-2 text-gray-500 dark:text-muted-foreground hover:text-gray-900 dark:hover:text-foreground mb-4"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Dashboard
          </Link>
          <h1 className="text-3xl font-bold text-gray-900 dark:text-foreground">Book a Lesson</h1>
          <p className="text-gray-500 dark:text-muted-foreground mt-2">
            {step === 'location' ? 'Step 1 of 5' :
             step === 'providers' ? 'Step 2 of 5' :
             step === 'services' ? (providers.length > 0 ? 'Step 3 of 5' : 'Step 1 of 3') :
             step === 'details' ? (providers.length > 0 ? 'Step 4 of 5' : 'Step 2 of 3') :
             (providers.length > 0 ? 'Step 5 of 5' : 'Step 3 of 3')}
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Main Content */}
          <div className="lg:col-span-2">
            {/* Location Search */}
            {step === 'location' && (
              <div className="bg-white dark:bg-card rounded-2xl border border-gray-200 dark:border-border shadow-sm p-4 sm:p-6 lg:p-8">
                <h2 className="text-2xl font-bold text-gray-900 dark:text-foreground mb-6">Find providers Near You</h2>
                <div className="space-y-4">
                  <div>
                    <label className="block text-sm font-semibold text-gray-700 dark:text-foreground mb-2">
                      <MapPin className="inline w-4 h-4 mr-2" />
                      Location or Suburb
                    </label>
                    <input
                      type="text"
                      value={userLocation}
                      onChange={(e) => setUserLocation(e.target.value)}
                      placeholder="e.g., Maylands WA, 6051"
                      className="w-full px-4 py-3 border border-gray-300 dark:border-border bg-white dark:bg-secondary text-gray-900 dark:text-foreground placeholder-gray-400 dark:placeholder-slate-500 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                      onKeyPress={(e) => e.key === 'Enter' && searchInstructors()}
                    />
                  </div>
                  
                  {error && (
                    <div className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-700/50 rounded-lg flex gap-2">
                      <AlertCircle className="w-5 h-5 text-red-600 dark:text-destructive flex-shrink-0" />
                      <p className="text-sm text-red-700 dark:text-destructive">{error}</p>
                    </div>
                  )}

                  <button
                    onClick={searchInstructors}
                    disabled={searchLoading}
                    className="w-full bg-primary text-white py-3 rounded-lg font-semibold hover:bg-primary/90 disabled:opacity-50 flex items-center justify-center gap-2 transition"
                  >
                    {searchLoading ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Searching...
                      </>
                    ) : (
                      'Search providers'
                    )}
                  </button>
                </div>
              </div>
            )}

            {/* Instructor Selection */}
            {step === 'providers' && (
              <div className="bg-white dark:bg-card rounded-2xl border border-gray-200 dark:border-border shadow-sm p-4 sm:p-6 lg:p-8">
                <div className="flex items-center gap-2 mb-6">
                  <button
                    onClick={() => setStep('location')}
                    className="text-primary hover:text-primary/80"
                  >
                    <ArrowLeft className="w-5 h-5" />
                  </button>
                  <h2 className="text-2xl font-bold text-gray-900 dark:text-foreground">Select an Instructor</h2>
                </div>
                <div className="space-y-3">
                  {providers.map((instructor: any) => (
                    <button
                      key={instructor.id}
                      onClick={() => selectInstructor(instructor)}
                      className="w-full p-3 border-2 border-gray-200 dark:border-border bg-gray-50 dark:bg-secondary/50 rounded-xl hover:border-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/20 transition text-left"
                    >
                      <div className="flex items-center gap-3">
                        {instructor.profileImage ? (
                          <img
                            src={instructor.profileImage}
                            alt={instructor.name}
                            className="w-14 h-14 rounded-full object-cover shrink-0 border-2 border-gray-200 dark:border-border"
                          />
                        ) : (
                          <div className="w-14 h-14 rounded-full bg-blue-100 dark:bg-blue-900/40 flex items-center justify-center shrink-0 border-2 border-blue-300 dark:border-blue-600">
                            <span className="text-xl font-bold text-primary">
                              {instructor.name.charAt(0)}
                            </span>
                          </div>
                        )}
                        <div className="flex-1 min-w-0">
                          <h3 className="font-bold text-gray-900 dark:text-foreground">{instructor.name}</h3>
                          <p className="text-xs text-gray-500 dark:text-muted-foreground flex items-center gap-1">
                            <MapPin className="w-3 h-3" />
                            {(instructor.distance || 0).toFixed(1)}km away
                          </p>
                          <div className="flex items-center gap-2 mt-1">
                            <span className="text-xs text-gray-500 dark:text-muted-foreground">
                              ⭐ {(instructor.averageRating || 0).toFixed(1)}
                            </span>
                            <span className="text-sm font-bold text-primary">
                              ${(instructor.hourlyRate || 0).toFixed(2)}/hr
                            </span>
                          </div>
                        </div>
                        <ChevronRight className="w-5 h-5 text-gray-400 dark:text-muted-foreground/60 shrink-0" />
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Service Selection */}
            {step === 'services' && selectedInstructor && (
              <div className="bg-white dark:bg-card rounded-2xl border border-gray-200 dark:border-border shadow-sm p-4 sm:p-6 lg:p-8">
                <div className="flex items-center justify-between mb-6">
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => {
                        if (providers.length > 0) {
                          setStep('providers');
                          setSelectedInstructor(null);
                        } else {
                          router.push('/client-dashboard');
                        }
                      }}
                      className="text-primary hover:text-primary/80"
                    >
                      <ArrowLeft className="w-5 h-5" />
                    </button>
                    <h2 className="text-2xl font-bold text-gray-900 dark:text-foreground">{selectedInstructor.name}</h2>
                  </div>
                  <button
                    onClick={switchInstructor}
                    className="px-3 py-1 text-sm bg-gray-100 dark:bg-secondary hover:bg-gray-200 dark:hover:bg-secondary/70 rounded-lg text-gray-700 dark:text-foreground font-semibold transition"
                  >
                    Switch Instructor
                  </button>
                </div>
                <p className="text-gray-500 dark:text-muted-foreground mb-6">Select lesson duration</p>

                <div className="space-y-3 mb-6">
                  {(selectedInstructor.allowedDurations?.length
                    ? selectedInstructor.allowedDurations.map((m: number) => m / 60)
                    : [1, 2, 3]
                  ).map((hours: number) => {
                    const price = selectedInstructor.hourlyRate * hours;
                    return (
                      <button
                        key={hours}
                        onClick={() => selectService(hours)}
                        className="w-full p-4 border-2 border-gray-200 dark:border-border bg-gray-50 dark:bg-secondary/50 rounded-lg hover:border-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/20 transition text-left"
                      >
                        <div className="flex items-center justify-between">
                          <div>
                            <h3 className="font-bold text-gray-900 dark:text-foreground">{hours} Hour{hours !== 1 ? 's' : ''} Lesson</h3>
                            <p className="text-sm text-gray-500 dark:text-muted-foreground">Single lesson session</p>
                          </div>
                          <p className="font-bold text-primary">${price.toFixed(2)}</p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Booking Details — instructor profile card */}
            {step === 'details' && selectedInstructor && (
              <div className="bg-white dark:bg-card rounded-2xl border border-gray-200 dark:border-border shadow-sm p-4 sm:p-6 lg:p-8 space-y-6">
                <div className="border-b border-gray-200 dark:border-border pb-6">
                  <div className="flex items-start justify-between mb-4">
                    <h2 className="text-2xl font-bold text-gray-900 dark:text-foreground">{selectedInstructor.name}</h2>
                    <button
                      onClick={switchInstructor}
                      className="px-3 py-1 text-sm bg-gray-100 dark:bg-secondary hover:bg-gray-200 dark:hover:bg-secondary/70 rounded-lg text-gray-700 dark:text-foreground font-semibold transition"
                    >
                      Switch Instructor
                    </button>
                  </div>
                  <div className="flex items-start gap-4">
                    {selectedInstructor.profileImage && (
                      <img 
                        src={selectedInstructor.profileImage} 
                        alt={selectedInstructor.name}
                        className="w-20 h-20 rounded-full object-cover border border-gray-200 dark:border-border"
                      />
                    )}
                    <div className="flex-1">
                      <div className="flex items-center gap-2 mt-1">
                        <Star className="w-4 h-4 text-yellow-400 fill-yellow-400" />
                        <span className="text-sm text-gray-700 dark:text-foreground">
                          {(selectedInstructor.averageRating || 0).toFixed(1)} ({selectedInstructor.totalReviews || 0} reviews)
                        </span>
                      </div>
                      
                      <div className="mt-4 p-3 bg-blue-50 dark:bg-blue-900/30 border border-blue-200 dark:border-blue-700/50 rounded-lg">
                        <p className="text-sm text-blue-700 dark:text-primary font-semibold">${(selectedInstructor.hourlyRate || 0).toFixed(2)}/hour</p>
                        <p className="text-xs text-blue-600 dark:text-primary mt-1">Service radius: {selectedInstructor.serviceRadiusKm || 5}km</p>
                      </div>

                      <button
                        onClick={() => setShowFullProfile(!showFullProfile)}
                        className="mt-3 text-sm text-primary hover:text-primary/80 font-semibold underline"
                      >
                        {showFullProfile ? '− Hide Details' : '+ View Bio'}
                      </button>

                      {showFullProfile && (
                        <div className="mt-4 space-y-3 pt-3 border-t border-gray-200 dark:border-border">
                          <p className="text-gray-600 dark:text-muted-foreground text-sm">{selectedInstructor.bio || 'Experienced instructor'}</p>
                          <div className="space-y-2 text-sm">
                            <p className="flex items-center gap-2 text-gray-700 dark:text-foreground">
                              <Phone className="w-4 h-4" /> {selectedInstructor.phone || 'Phone available'}
                            </p>
                            <p className="flex items-center gap-2 text-gray-700 dark:text-foreground">
                              <MapPin className="w-4 h-4" /> {selectedInstructor.baseAddress}
                            </p>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Service Selection (if not yet selected) */}
                {!selectedService && (
                  <div>
                    <label className="block text-sm font-semibold text-gray-700 dark:text-foreground mb-3">Select Lesson Type</label>
                    <div className="space-y-2">
                      <div className="mb-4 pb-4 border-b border-gray-200 dark:border-border">
                        <p className="text-xs text-gray-500 dark:text-muted-foreground mb-2 font-semibold">Standard Lessons</p>
                        {(selectedInstructor.allowedDurations?.length
                          ? selectedInstructor.allowedDurations.map((m: number) => m / 60)
                          : [1, 1.5, 2]
                        ).map((hours: number) => {
                          const price = selectedInstructor.hourlyRate * hours;
                          return (
                            <button
                              key={`hour-${hours}`}
                              onClick={() => selectService(hours)}
                              className="w-full p-3 border-2 border-gray-200 dark:border-border bg-gray-50 dark:bg-secondary/50 rounded-lg hover:border-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/20 transition text-left flex items-center justify-between mb-2"
                            >
                              <div>
                                <span className="font-semibold text-gray-900 dark:text-foreground">{hours}h Lesson</span>
                                <p className="text-xs text-gray-500 dark:text-muted-foreground">Single lesson session</p>
                              </div>
                              <span className="text-primary font-bold">${price.toFixed(2)}</span>
                            </button>
                          );
                        })}
                      </div>

                      {pdaConfigs.length > 0 && (
                        <button
                          onClick={goToPdaForm}
                          className="w-full p-3 border-2 border-amber-300 dark:border-amber-700/50 bg-amber-50 dark:bg-amber-900/20 rounded-lg hover:border-amber-400 hover:bg-amber-100 dark:hover:bg-amber-900/30 transition text-left flex items-center justify-between"
                        >
                          <div>
                            <span className="font-semibold text-gray-900 dark:text-foreground">Book a PDA Test Only</span>
                            <p className="text-xs text-gray-500 dark:text-muted-foreground">Book a PDA test without adding a lesson</p>
                          </div>
                          <Zap className="w-4 h-4 text-amber-500" />
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {selectedService && (
                  <div>
                    <label className="block text-sm font-semibold text-gray-700 dark:text-foreground mb-3">
                      Selected Duration: <span className="text-primary">{selectedService.duration}h - ${selectedService.price.toFixed(2)}</span>
                    </label>
                  </div>
                )}
              </div>
            )}

            {/* Booking Details Form (when service selected) */}
            {step === 'details' && selectedInstructor && selectedService && (
              <div className="bg-white dark:bg-card rounded-2xl border border-gray-200 dark:border-border shadow-sm p-4 sm:p-6 lg:p-8 space-y-6">
                <div className="flex items-center gap-2 mb-4">
                  <button
                    onClick={() => setSelectedService(null)}
                    className="text-primary hover:text-primary/80"
                  >
                    <ArrowLeft className="w-5 h-5" />
                  </button>
                  <h2 className="text-2xl font-bold text-gray-900 dark:text-foreground">Booking Details</h2>
                </div>

                {/* Date */}
                <div>
                  <label className="block text-sm font-semibold text-gray-700 dark:text-foreground mb-2">
                    <CalendarIcon className="inline w-4 h-4 mr-2" />
                    Date
                  </label>
                  <input
                    type="date"
                    value={selectedDate}
                    onChange={(e) => {
                      setSelectedDate(e.target.value);
                      setSelectedTime('');
                      setAvailableSlots([]);
                    }}
                    min={new Date().toISOString().split('T')[0]}
                    className="w-full px-4 py-3 border border-gray-300 dark:border-border bg-white dark:bg-secondary text-gray-900 dark:text-foreground rounded-lg focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                {/* Time */}
                <div>
                  <label className="block text-sm font-semibold text-gray-700 dark:text-foreground mb-2">
                    <Clock className="inline w-4 h-4 mr-2" />
                    Time
                  </label>
                  {availabilityLoading ? (
                    <div className="w-full px-4 py-3 border border-gray-200 dark:border-border bg-gray-50 dark:bg-secondary rounded-lg flex items-center gap-2 text-gray-500 dark:text-muted-foreground">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Loading available times...
                    </div>
                  ) : availableSlots.length > 0 ? (
                    <select
                      value={selectedTime}
                      onChange={(e) => setSelectedTime(e.target.value)}
                      className="w-full px-4 py-3 border border-gray-300 dark:border-border bg-white dark:bg-secondary text-gray-900 dark:text-foreground rounded-lg focus:ring-2 focus:ring-blue-500"
                    >
                      <option value="">Select a time slot</option>
                      {availableSlots.map((slot) => (
                        <option key={slot} value={slot}>{slot}</option>
                      ))}
                    </select>
                  ) : selectedDate ? (
                    <p className="text-gray-500 dark:text-muted-foreground">No times available for this date</p>
                  ) : (
                    <p className="text-gray-500 dark:text-muted-foreground">Select a date to see available times</p>
                  )}
                </div>

                {/* Pickup Location */}
                <div>
                  <label className="block text-sm font-semibold text-gray-700 dark:text-foreground mb-2">
                    <Home className="inline w-4 h-4 mr-2" />
                    Pickup Location
                  </label>
                  <input
                    type="text"
                    value={pickupLocation}
                    onChange={(e) => setPickupLocation(e.target.value)}
                    placeholder="Enter your pickup address"
                    className="w-full px-4 py-3 border border-gray-300 dark:border-border bg-white dark:bg-secondary text-gray-900 dark:text-foreground placeholder-gray-400 dark:placeholder-slate-500 rounded-lg focus:ring-2 focus:ring-blue-500"
                  />
                  <p className="text-xs text-gray-500 dark:text-muted-foreground mt-2">
                    Instructor serves within {selectedInstructor.serviceRadiusKm}km radius
                  </p>
                </div>

                {/* PDA Test Add Option */}
                {pdaConfigs.length > 0 && (
                  <div className="border-t border-gray-200 dark:border-border pt-6">
                    <label htmlFor="add-pda" className="flex items-center gap-4 p-4 border-2 border-amber-300 dark:border-amber-700/40 bg-amber-50 dark:bg-amber-900/20 rounded-xl cursor-pointer hover:bg-amber-100 dark:hover:bg-amber-900/30 hover:border-amber-400 dark:hover:border-amber-600/60 transition">
                      <input
                        type="checkbox"
                        id="add-pda"
                        checked={addPDAToBooking}
                        onChange={(e) => {
                          setAddPDAToBooking(e.target.checked);
                          if (!e.target.checked) {
                            setSelectedPDAConfig(null);
                            setPdaFormData(null);
                          }
                        }}
                        className="w-6 h-6 rounded border-gray-300 dark:border-border bg-white dark:bg-secondary cursor-pointer accent-amber-500"
                      />
                      <div className="flex items-center gap-3">
                        <Zap className="w-5 h-5 text-amber-500" />
                        <div>
                          <p className="font-semibold text-gray-900 dark:text-foreground">Add PDA Test</p>
                          <p className="text-xs text-gray-500 dark:text-muted-foreground">Book your driving test together with this lesson</p>
                        </div>
                      </div>
                    </label>

                    {addPDAToBooking && (
                      <div className="mt-4 bg-amber-50 dark:bg-amber-900/20 rounded-xl p-5 border border-amber-200 dark:border-amber-700/40 space-y-4">
                        <div>
                          <label className="block text-sm font-semibold text-amber-700 dark:text-amber-300 mb-3">Select PDA Test Package</label>
                          <select
                            value={selectedPDAConfig?.id || ''}
                            onChange={(e) => {
                              const config = pdaConfigs.find(c => c.id === e.target.value);
                              setSelectedPDAConfig(config || null);
                              setPdaFormData(null);
                            }}
                            className="w-full px-4 py-3 bg-white dark:bg-background border border-amber-300 dark:border-amber-700/40 rounded-lg text-gray-900 dark:text-foreground focus:border-amber-500 focus:ring-2 focus:ring-amber-500/30 transition"
                          >
                            <option value="">Choose a PDA test option...</option>
                            {pdaConfigs.map(config => {
                              const price = config.discountPercent
                                ? config.price * (1 - config.discountPercent / 100)
                                : config.price;
                              return (
                                <option key={config.id} value={config.id}>
                                  {config.name} - ${price.toFixed(2)} ({Math.floor(config.durationMinutes / 60)}h {config.durationMinutes % 60 > 0 ? `${config.durationMinutes % 60}m` : ''})
                                </option>
                              );
                            })}
                          </select>
                        </div>

                        {selectedPDAConfig && (
                          <div className="bg-white dark:bg-secondary/50 rounded-lg p-4 border border-amber-200 dark:border-amber-700/30">
                            <PDABookingForm
                              config={selectedPDAConfig}
                              providerId={selectedInstructor.id}
                              onSubmit={(data) => setPdaFormData(data)}
                              isLoading={false}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {error && (
                  <div className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-700/50 rounded-lg flex gap-2">
                    <AlertCircle className="w-5 h-5 text-red-600 dark:text-destructive flex-shrink-0" />
                    <p className="text-sm text-red-700 dark:text-destructive">{error}</p>
                  </div>
                )}

                <div className="flex gap-3">
                  <button
                    onClick={() => setStep('services')}
                    className="flex-1 px-4 py-3 border border-gray-300 dark:border-border bg-white dark:bg-secondary rounded-lg font-semibold text-gray-700 dark:text-foreground hover:bg-gray-50 dark:hover:bg-secondary/70 transition"
                  >
                    Back
                  </button>
                  <button
                    onClick={addToCombinedCart}
                    disabled={!selectedDate || !selectedTime || !pickupLocation || (addPDAToBooking && !pdaFormData)}
                    className="flex-1 px-4 py-3 bg-emerald-600 text-white rounded-lg font-semibold hover:bg-emerald-500 disabled:opacity-50 flex items-center justify-center gap-2 transition"
                  >
                    <ShoppingCart className="w-4 h-4" />
                    Add to Cart
                  </button>
                </div>
              </div>
            )}

            {/* Payment */}
            {step === 'payment' && (
              <div className="bg-white dark:bg-card rounded-2xl border border-gray-200 dark:border-border shadow-sm p-8">
                <h2 className="text-2xl font-bold text-gray-900 dark:text-foreground mb-6">Payment Confirmation</h2>
                <div className="space-y-4">
                  {cart.map((item) => (
                    <div key={item.id} className="p-4 border border-gray-200 dark:border-border bg-gray-50 dark:bg-secondary/50 rounded-lg">
                      <div className="font-semibold text-gray-900 dark:text-foreground">{item.instructorName}</div>
                      <div className="text-sm text-gray-500 dark:text-muted-foreground">
                        {item.date} at {item.time} • {item.service}
                      </div>
                      <div className="text-right font-bold text-primary">${item.price.toFixed(2)}</div>
                    </div>
                  ))}
                  {pdaCart.map((item) => (
                    <div key={item.id} className="p-4 border border-gray-200 dark:border-border bg-gray-50 dark:bg-secondary/50 rounded-lg">
                      <div className="font-semibold text-gray-900 dark:text-foreground">PDA test: {item.configName}</div>
                      <div className="text-sm text-gray-500 dark:text-muted-foreground">
                        {item.instructorName} · {item.testDate} at {item.testTime} · {item.testCentreName}
                      </div>
                      <div className="text-right font-bold text-primary">${item.price.toFixed(2)}</div>
                    </div>
                  ))}
                </div>

                {error && (
                  <div className="mt-4 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-700/50 rounded-lg flex gap-2">
                    <AlertCircle className="w-5 h-5 text-red-600 dark:text-destructive flex-shrink-0" />
                    <p className="text-sm text-red-700 dark:text-destructive">{error}</p>
                  </div>
                )}

                <button
                  onClick={async () => {
                    try {
                      setPaymentLoading(true);
                      setError(null);

                      const checkoutBody = {
                        cart: cart.map(item => ({ ...item, expectedPrice: item.price })),
                        pdaBookings: pdaCart.map(item => {
                          const parentBookingIndex = item.parentLessonId
                            ? cart.findIndex(lesson => lesson.id === item.parentLessonId)
                            : -1;
                          return {
                            providerId: item.providerId,
                            configId: item.configId,
                            testCentreId: item.testCentreId,
                            testDate: item.testDate,
                            testTime: item.testTime,
                            expectedPrice: item.price,
                            ...(parentBookingIndex >= 0 ? { parentBookingIndex } : {}),
                          };
                        }),
                      };
                      const signature = JSON.stringify(checkoutBody);
                      const idempotencyKey = checkoutRequestRef.current?.signature === signature
                        ? checkoutRequestRef.current.key
                        : crypto.randomUUID();
                      checkoutRequestRef.current = { signature, key: idempotencyKey };
                      const res = await fetch('/api/client/bookings/create-bulk', {
                        method: 'POST',
                        headers: {
                          'Content-Type': 'application/json',
                          'Idempotency-Key': idempotencyKey,
                        },
                        body: JSON.stringify(checkoutBody),
                      });

                      const data = await res.json();

                      if (!res.ok) {
                        if (
                          res.status === 409 &&
                          typeof data.currentPrice === 'number' &&
                          typeof data.configId === 'string'
                        ) {
                          setPdaCart(current => current.map(item =>
                            item.configId === data.configId
                              ? { ...item, price: data.currentPrice }
                              : item,
                          ));
                          throw new Error(`PDA price changed to ${data.currentPrice.toFixed(2)}. Review the updated total and confirm again.`);
                        }
                        if (res.status === 409 && data.code === 'PRICE_CHANGED' && Array.isArray(data.priceChanges)) {
                          setCart(current => current.map(item => {
                            const change = data.priceChanges.find((entry: any) =>
                              entry.cartItemId
                                ? entry.cartItemId === item.id
                                : entry.providerId === item.providerId && entry.date === item.date &&
                                  entry.time === item.time && entry.duration === item.duration
                            );
                            return change && Number.isFinite(Number(change.currentPrice))
                              ? { ...item, price: Number(change.currentPrice) }
                              : item;
                          }));
                          setError('An instructor rate changed. Updated prices are now shown in your cart. Review the new total and confirm again.');
                          return;
                        }
                        throw new Error(data.error || 'Booking failed');
                      }

                      if (data.remainingBalance !== undefined) {
                        setWalletBalance(data.remainingBalance);
                      }
                      setCart([]);
                      setPdaCart([]);
                      checkoutRequestRef.current = null;
                      await new Promise(resolve => setTimeout(resolve, 1000));
                      await loadClientData();
                      router.push('/client-dashboard?bookingSuccess=true');
                    } catch (err) {
                      setError(err instanceof Error ? err.message : 'Booking failed');
                    } finally {
                      setPaymentLoading(false);
                    }
                  }}
                  disabled={paymentLoading}
                  className="w-full mt-6 px-4 py-3 bg-primary text-white rounded-lg font-semibold hover:bg-primary/90 disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {paymentLoading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Processing...
                    </>
                  ) : (
                    <>
                      <Check className="w-4 h-4" />
                      Confirm & Book
                    </>
                  )}
                </button>
              </div>
            )}
          </div>

          {/* Cart Sidebar */}
          <div className="lg:col-span-1">
            <div className="bg-white dark:bg-card rounded-2xl border border-gray-200 dark:border-border shadow-sm p-6 sticky top-8">
              <h3 className="text-lg font-bold text-gray-900 dark:text-foreground mb-4 flex items-center gap-2">
                <ShoppingCart className="w-5 h-5" />
                Your Cart
              </h3>

              {cart.length === 0 && pdaCart.length === 0 ? (
                <p className="text-gray-500 dark:text-muted-foreground text-center py-8">No bookings added yet</p>
              ) : (
                <>
                  <div className="space-y-3 mb-4 max-h-96 overflow-y-auto">
                    {cart.map((item) => (
                      <div key={item.id} className="p-3 bg-gray-50 dark:bg-secondary/50 border border-gray-200 dark:border-border rounded-lg">
                        <div className="flex items-start justify-between">
                          <div className="text-sm flex-1">
                            <p className="font-semibold text-gray-900 dark:text-foreground">{item.instructorName}</p>
                            <p className="text-xs text-gray-500 dark:text-muted-foreground">{item.duration}h •${item.price.toFixed(2)}</p>
                            <p className="text-xs text-gray-400 dark:text-muted-foreground/60">{item.date} @ {item.time}</p>
                          </div>
                          <button
                            onClick={() => removeFromCart(item.id)}
                            className="text-red-500 hover:text-red-600 transition"
                          >
                            <XIcon className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ))}
                    {pdaCart.map(item => (
                      <div key={item.id} className="p-3 bg-gray-50 dark:bg-secondary/50 border border-gray-200 dark:border-border rounded-lg">
                        <div className="flex items-start justify-between">
                          <div className="text-sm flex-1">
                            <p className="font-semibold text-gray-900 dark:text-foreground">PDA: {item.configName}</p>
                            <p className="text-xs text-gray-500 dark:text-muted-foreground">{item.instructorName} · ${item.price.toFixed(2)}</p>
                            <p className="text-xs text-gray-400 dark:text-muted-foreground/60">
                              {item.testDate} @ {item.testTime} · {item.testCentreName}
                            </p>
                            {item.parentLessonId && (
                              <p className="mt-1 text-xs text-gray-400 dark:text-muted-foreground">Booked with lesson</p>
                            )}
                          </div>
                          <button
                            onClick={() => setPdaCart(current => removePdaFromCart(current, item.id))}
                            aria-label={`Remove PDA test ${item.configName}`}
                            className="text-red-500 hover:text-red-600 transition"
                          >
                            <XIcon className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="border-t border-gray-200 dark:border-border pt-4 space-y-2">
                    <div className="flex justify-between">
                      <span className="text-gray-500 dark:text-muted-foreground">Subtotal:</span>
                      <span className="font-semibold text-gray-900 dark:text-foreground">${cartTotal.toFixed(2)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-gray-500 dark:text-muted-foreground">Available:</span>
                      <span className={walletBalance < cartTotal ? 'text-red-600 font-semibold' : 'font-semibold text-gray-900 dark:text-foreground'}>
                        ${walletBalance.toFixed(2)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-gray-500 dark:text-muted-foreground">After:</span>
                      <span className={remainingBalance < 0 ? 'text-red-600 font-semibold' : 'font-semibold text-gray-900 dark:text-foreground'}>
                        ${Math.max(0, remainingBalance).toFixed(2)}
                      </span>
                    </div>
                  </div>

                  {/* Transaction History - Collapsible */}
                  {walletTransactions.length > 0 && (
                    <div className="mt-4 border-t border-gray-200 dark:border-border pt-4">
                      <button
                        onClick={() => setShowTransactionHistory(!showTransactionHistory)}
                        className="w-full flex items-center justify-between text-sm font-semibold text-gray-700 dark:text-foreground hover:text-gray-900 dark:hover:text-foreground transition"
                      >
                        <span>Transaction History ({walletTransactions.length})</span>
                        <span>{showTransactionHistory ? '−' : '+'}</span>
                      </button>
                      
                      {showTransactionHistory && (
                        <div className="mt-3 space-y-2 max-h-48 overflow-y-auto">
                          {walletTransactions.map((tx, idx) => (
                            <div key={idx} className="p-2 bg-gray-50 dark:bg-secondary/50 border border-gray-200 dark:border-border rounded text-xs">
                              <div className="flex items-center justify-between">
                                <span className="text-gray-900 dark:text-foreground font-medium capitalize">
                                  {tx.type === 'CREDIT' ? 'Credit' : tx.type === 'DEBIT' ? 'Debit' : tx.type}
                                </span>
                                <span className={tx.type === 'CREDIT' ? 'text-emerald-600 font-semibold' : 'text-red-600 font-semibold'}>
                                  {tx.type === 'CREDIT' ? '+' : tx.type === 'DEBIT' ? '−' : ''} ${Number(tx.amount).toFixed(2)}
                                </span>
                              </div>
                              <p className="text-gray-500 dark:text-muted-foreground mt-1">
                                {tx.description || 'N/A'}
                              </p>
                              <p className="text-gray-400 dark:text-muted-foreground/60 mt-1">
                                {new Date(tx.createdAt).toLocaleDateString()} {new Date(tx.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                              </p>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {walletBalance < cartTotal && (
                    <div className="mt-4 p-3 bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-700/50 rounded-lg">
                      <p className="text-xs text-amber-700 dark:text-amber-300">
                        Need ${(cartTotal - walletBalance).toFixed(2)} more
                      </p>
                      <Link
                        href="/client-dashboard?addCredits=true"
                        className="inline-flex items-center gap-1 mt-2 text-amber-600 dark:text-amber-300 hover:text-amber-500 font-semibold text-sm transition"
                      >
                        Add Credits →
                      </Link>
                    </div>
                  )}

                  {(cart.length > 0 || pdaCart.length > 0) && walletBalance >= cartTotal && (
                    <button
                      onClick={proceedToPayment}
                      className="w-full mt-4 px-4 py-3 bg-primary text-white rounded-lg font-semibold hover:bg-primary/90 transition"
                    >
                      Proceed
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Service Area Warning Dialog */}
        {serviceAreaWarning?.show && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 mb-8">
            <div className="bg-card rounded-xl shadow-xl max-w-md w-full mx-4 p-6 border border-border">
              <h3 className="text-lg font-bold text-foreground mb-2 flex items-center gap-2">
                <AlertCircle className="w-5 h-5 text-orange-400" />
                Service Area Warning
              </h3>
              <p className="text-foreground mb-6">{serviceAreaWarning.message}</p>
              <div className="space-y-3">
                {serviceAreaWarning.options.map((option) => (
                  <button
                    key={option.action}
                    onClick={() => {
                      if (option.action === 'search') {
                        setServiceAreaWarning(null);
                        setStep('location');
                      } else if (option.action === 'useDefault') {
                        setPickupLocation(selectedInstructor?.baseAddress || clientLocation);
                        setServiceAreaWarning(null);
                      } else if (option.action === 'proceed') {
                        setServiceAreaWarning(null);
                      }
                    }}
                    className="w-full px-4 py-2 text-left rounded-lg border border-border bg-secondary text-foreground hover:bg-secondary/70 transition"
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Header */}
        <div className="mb-8">
          <Link
            href="/client-dashboard"
            className="inline-flex items-center gap-2 text-muted-foreground hover:text-foreground mb-4"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Dashboard
          </Link>
          <h1 className="text-3xl font-bold text-foreground">Book a Lesson</h1>
          <p className="text-muted-foreground mt-2">
            {step === 'location' ? 'Step 1 of 5' :
             step === 'providers' ? 'Step 2 of 5' :
             step === 'services' ? (providers.length > 0 ? 'Step 3 of 5' : 'Step 1 of 3') :
             step === 'details' ? (providers.length > 0 ? 'Step 4 of 5' : 'Step 2 of 3') :
             (providers.length > 0 ? 'Step 5 of 5' : 'Step 3 of 3')}
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Main Content */}
          <div className="lg:col-span-2">
            {/* Location Search */}
            {step === 'location' && (
              <div className="bg-card/40 backdrop-blur-xl rounded-2xl border border-border/50 shadow-2xl shadow-slate-950/50 p-4 sm:p-6 lg:p-8 transition-all hover:border-border/70">
                <h2 className="text-2xl font-bold text-foreground mb-6">Find providers Near You</h2>
                <div className="space-y-4">
                  <div>
                    <label className="block text-sm font-semibold text-foreground mb-2">
                      <MapPin className="inline w-4 h-4 mr-2" />
                      Location or Suburb
                    </label>
                    <input
                      type="text"
                      value={userLocation}
                      onChange={(e) => setUserLocation(e.target.value)}
                      placeholder="e.g., Maylands WA, 6051"
                      className="w-full px-4 py-3 border border-border bg-secondary text-foreground placeholder-slate-500 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                      onKeyPress={(e) => e.key === 'Enter' && searchInstructors()}
                    />
                  </div>
                  
                  {error && (
                    <div className="p-3 bg-red-900/20 border border-red-700/50 rounded-lg flex gap-2">
                      <AlertCircle className="w-5 h-5 text-destructive flex-shrink-0" />
                      <p className="text-sm text-destructive">{error}</p>
                    </div>
                  )}

                  <button
                    onClick={searchInstructors}
                    disabled={searchLoading}
                    className="w-full bg-primary text-foreground py-3 rounded-lg font-semibold hover:bg-primary/90 disabled:opacity-50 flex items-center justify-center gap-2 transition"
                  >
                    {searchLoading ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Searching...
                      </>
                    ) : (
                      'Search providers'
                    )}
                  </button>
                </div>
              </div>
            )}

            {/* Instructor Selection */}
            {step === 'providers' && (
              <div className="bg-card/40 backdrop-blur-xl rounded-2xl border border-border/50 shadow-2xl shadow-slate-950/50 p-4 sm:p-6 lg:p-8">
                <div className="flex items-center gap-2 mb-6">
                  <button
                    onClick={() => setStep('location')}
                    className="text-primary hover:text-primary"
                  >
                    <ArrowLeft className="w-5 h-5" />
                  </button>
                  <h2 className="text-2xl font-bold text-foreground">Select an Instructor</h2>
                </div>
                <div className="space-y-3">
                  {providers.map((instructor: any) => (
                    <button
                      key={instructor.id}
                      onClick={() => selectInstructor(instructor)}
                      className="w-full p-3 border-2 border-border bg-secondary/50 rounded-xl hover:border-blue-500 hover:bg-blue-900/20 transition text-left"
                    >
                      <div className="flex items-center gap-3">
                        {/* Profile image */}
                        {instructor.profileImage ? (
                          <img
                            src={instructor.profileImage}
                            alt={instructor.name}
                            className="w-14 h-14 rounded-full object-cover shrink-0 border-2 border-border"
                          />
                        ) : (
                          <div className="w-14 h-14 rounded-full bg-blue-900/40 flex items-center justify-center shrink-0 border-2 border-blue-600">
                            <span className="text-xl font-bold text-primary">
                              {instructor.name.charAt(0)}
                            </span>
                          </div>
                        )}
                        <div className="flex-1 min-w-0">
                          <h3 className="font-bold text-foreground">{instructor.name}</h3>
                          <p className="text-xs text-muted-foreground flex items-center gap-1">
                            <MapPin className="w-3 h-3" />
                            {(instructor.distance || 0).toFixed(1)}km away
                          </p>
                          <div className="flex items-center gap-2 mt-1">
                            <span className="text-xs text-muted-foreground">
                              ⭐ {(instructor.averageRating || 0).toFixed(1)}
                            </span>
                            <span className="text-sm font-bold text-primary">
                              ${(instructor.hourlyRate || 0).toFixed(2)}/hr
                            </span>
                          </div>
                        </div>
                        <ChevronRight className="w-5 h-5 text-muted-foreground/60 shrink-0" />
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Service Selection */}
            {step === 'services' && selectedInstructor && (
              <div className="bg-card/40 backdrop-blur-xl rounded-2xl border border-border/50 shadow-2xl shadow-slate-950/50 p-4 sm:p-6 lg:p-8">
                <div className="flex items-center justify-between mb-6">
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => {
                        if (providers.length > 0) {
                          setStep('providers');
                          setSelectedInstructor(null);
                        } else {
                          router.push('/client-dashboard');
                        }
                      }}
                      className="text-primary hover:text-primary"
                    >
                      <ArrowLeft className="w-5 h-5" />
                    </button>
                    <h2 className="text-2xl font-bold text-foreground">{selectedInstructor.name}</h2>
                  </div>
                  <button
                    onClick={switchInstructor}
                    className="px-3 py-1 text-sm bg-secondary hover:bg-secondary/70 rounded-lg text-foreground font-semibold transition"
                  >
                    Switch Instructor
                  </button>
                </div>
                <p className="text-muted-foreground mb-6">Select lesson duration</p>

                <div className="space-y-3 mb-6">
                  {(selectedInstructor.allowedDurations?.length
                    ? selectedInstructor.allowedDurations.map(m => m / 60)
                    : [1, 2, 3]
                  ).map((hours) => {
                    const price = selectedInstructor.hourlyRate * hours;
                    return (
                      <button
                        key={hours}
                        onClick={() => selectService(hours)}
                        className="w-full p-4 border-2 border-border bg-secondary/50 rounded-lg hover:border-blue-500 hover:bg-blue-900/20 transition text-left"
                      >
                        <div className="flex items-center justify-between">
                          <div>
                            <h3 className="font-bold text-foreground">{hours} Hour{hours !== 1 ? 's' : ''} Lesson</h3>
                            <p className="text-sm text-muted-foreground">Single lesson session</p>
                          </div>
                          <p className="font-bold text-primary">${price.toFixed(2)}</p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Booking Details */}
            {step === 'details' && selectedInstructor && (
              <div className="bg-card/40 backdrop-blur-xl rounded-2xl border border-border/50 shadow-2xl shadow-slate-950/50 p-4 sm:p-6 lg:p-8 space-y-6">
                {/* Instructor Profile Card */}
                <div className="border-b border-border pb-6">
                  <div className="flex items-start justify-between mb-4">
                    <h2 className="text-2xl font-bold text-foreground">{selectedInstructor.name}</h2>
                    <button
                      onClick={switchInstructor}
                      className="px-3 py-1 text-sm bg-secondary hover:bg-secondary/70 rounded-lg text-foreground font-semibold transition"
                    >
                      Switch Instructor
                    </button>
                  </div>
                  <div className="flex items-start gap-4">
                    {selectedInstructor.profileImage && (
                      <img 
                        src={selectedInstructor.profileImage} 
                        alt={selectedInstructor.name}
                        className="w-20 h-20 rounded-full object-cover border border-border"
                      />
                    )}
                    <div className="flex-1">
                      <div className="flex items-center gap-2 mt-1">
                        <Star className="w-4 h-4 text-yellow-400 fill-yellow-400" />
                        <span className="text-sm text-foreground">
                          {(selectedInstructor.averageRating || 0).toFixed(1)} ({selectedInstructor.totalReviews || 0} reviews)
                        </span>
                      </div>
                      
                      {/* Service Info - Always Visible */}
                      <div className="mt-4 p-3 bg-blue-900/30 border border-blue-700/50 rounded-lg">
                        <p className="text-sm text-primary font-semibold">${(selectedInstructor.hourlyRate || 0).toFixed(2)}/hour</p>
                        <p className="text-xs text-primary mt-1">Service radius: {selectedInstructor.serviceRadiusKm || 5}km</p>
                      </div>

                      {/* View Bio Button */}
                      <button
                        onClick={() => setShowFullProfile(!showFullProfile)}
                        className="mt-3 text-sm text-primary hover:text-primary font-semibold underline"
                      >
                        {showFullProfile ? '− Hide Details' : '+ View Bio'}
                      </button>

                      {/* Bio / Contact Info - Hidden by Default */}
                      {showFullProfile && (
                        <div className="mt-4 space-y-3 pt-3 border-t border-border">
                          {/* Bio */}
                          <p className="text-muted-foreground text-sm">{selectedInstructor.bio || 'Experienced instructor'}</p>
                          
                          {/* Contact Info */}
                          <div className="space-y-2 text-sm">
                            <p className="flex items-center gap-2 text-foreground">
                              <Phone className="w-4 h-4" /> {selectedInstructor.phone || 'Phone available'}
                            </p>
                            <p className="flex items-center gap-2 text-foreground">
                              <MapPin className="w-4 h-4" /> {selectedInstructor.baseAddress}
                            </p>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Service Selection (if not yet selected) */}
                {!selectedService && (
                  <div>
                    <label className="block text-sm font-semibold text-foreground mb-3">Select Lesson Type</label>
                    <div className="space-y-2">
                      {/* Standard hourly lessons */}
                      <div className="mb-4 pb-4 border-b border-border">
                        <p className="text-xs text-muted-foreground mb-2 font-semibold">Standard Lessons</p>
                        {(selectedInstructor.allowedDurations?.length
                          ? selectedInstructor.allowedDurations.map(m => m / 60)
                          : [1, 1.5, 2]
                        ).map((hours) => {
                          const price = selectedInstructor.hourlyRate * hours;
                          return (
                            <button
                              key={`hour-${hours}`}
                              onClick={() => selectService(hours)}
                              className="w-full p-3 border-2 border-border bg-secondary/50 rounded-lg hover:border-blue-500 hover:bg-blue-900/20 transition text-left flex items-center justify-between mb-2"
                            >
                              <div>
                                <span className="font-semibold text-foreground">{hours}h Lesson</span>
                                <p className="text-xs text-muted-foreground">Single lesson session</p>
                              </div>
                              <span className="text-primary font-bold">${price.toFixed(2)}</span>
                            </button>
                          );
                        })}
                      </div>

                      {pdaConfigs.length > 0 && (
                        <button
                          onClick={goToPdaForm}
                          className="w-full p-3 border-2 border-amber-700/50 bg-amber-900/20 rounded-lg hover:border-amber-500 hover:bg-amber-900/30 transition text-left flex items-center justify-between"
                        >
                          <div>
                            <span className="font-semibold text-foreground">Book a PDA Test Only</span>
                            <p className="text-xs text-muted-foreground">Book a PDA test without adding a lesson</p>
                          </div>
                          <Zap className="w-4 h-4 text-amber-400" />
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Booking Details Form */}
                {selectedService && (
                  <div>
                    <label className="block text-sm font-semibold text-foreground mb-3">
                      Selected Duration: <span className="text-primary">{selectedService.duration}h - ${selectedService.price.toFixed(2)}</span>
                    </label>
                  </div>
                )}
              </div>
            )}

            {/* Booking Details Form (when service selected) */}
            {step === 'details' && selectedInstructor && selectedService && (
              <div className="bg-card/40 backdrop-blur-xl rounded-2xl border border-border/50 shadow-2xl shadow-slate-950/50 p-4 sm:p-6 lg:p-8 space-y-6">
                <div className="flex items-center gap-2 mb-4">
                  <button
                    onClick={() => setSelectedService(null)}
                    className="text-primary hover:text-primary"
                  >
                    <ArrowLeft className="w-5 h-5" />
                  </button>
                  <h2 className="text-2xl font-bold text-foreground">Booking Details</h2>
                </div>

                {/* Date */}
                <div>
                  <label className="block text-sm font-semibold text-foreground mb-2">
                    <CalendarIcon className="inline w-4 h-4 mr-2" />
                    Date
                  </label>
                  <input
                    type="date"
                    value={selectedDate}
                    onChange={(e) => {
                      setSelectedDate(e.target.value);
                      setSelectedTime('');
                      setAvailableSlots([]);
                      // checkAvailability runs via useEffect when selectedDate changes
                    }}
                    min={new Date().toISOString().split('T')[0]}
                    className="w-full px-4 py-3 border border-border bg-secondary text-foreground rounded-lg focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                {/* Time */}
                <div>
                  <label className="block text-sm font-semibold text-foreground mb-2">
                    <Clock className="inline w-4 h-4 mr-2" />
                    Time
                  </label>
                  {availabilityLoading ? (
                    <div className="w-full px-4 py-3 border border-border bg-secondary rounded-lg flex items-center gap-2 text-muted-foreground">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Loading available times...
                    </div>
                  ) : availableSlots.length > 0 ? (
                    <select
                      value={selectedTime}
                      onChange={(e) => setSelectedTime(e.target.value)}
                      className="w-full px-4 py-3 border border-border bg-secondary text-foreground rounded-lg focus:ring-2 focus:ring-blue-500"
                    >
                      <option value="">Select a time slot</option>
                      {availableSlots.map((slot) => (
                        <option key={slot} value={slot}>
                          {slot}
                        </option>
                      ))}
                    </select>
                  ) : selectedDate ? (
                    <p className="text-muted-foreground">No times available for this date</p>
                  ) : (
                    <p className="text-muted-foreground">Select a date to see available times</p>
                  )}
                </div>

                {/* Pickup Location */}
                <div>
                  <label className="block text-sm font-semibold text-foreground mb-2">
                    <Home className="inline w-4 h-4 mr-2" />
                    Pickup Location
                  </label>
                  <input
                    type="text"
                    value={pickupLocation}
                    onChange={(e) => setPickupLocation(e.target.value)}
                    placeholder="Enter your pickup address"
                    className="w-full px-4 py-3 border border-border bg-secondary text-foreground placeholder-slate-500 rounded-lg focus:ring-2 focus:ring-blue-500"
                  />
                  <p className="text-xs text-muted-foreground mt-2">
                    Instructor serves within {selectedInstructor.serviceRadiusKm}km radius
                  </p>
                </div>

                {/* PDA Test Add Option */}
                {pdaConfigs.length > 0 && (
                  <div className="border-t border-border pt-6">
                    <label htmlFor="add-pda" className="flex items-center gap-4 p-4 border-2 border-amber-700/40 bg-amber-900/20 rounded-xl cursor-pointer hover:bg-amber-900/30 hover:border-amber-600/60 transition">
                      <input
                        type="checkbox"
                        id="add-pda"
                        checked={addPDAToBooking}
                        onChange={(e) => {
                          setAddPDAToBooking(e.target.checked);
                          if (!e.target.checked) {
                            setSelectedPDAConfig(null);
                            setPdaFormData(null);
                          }
                        }}
                        className="w-6 h-6 rounded border-border bg-secondary cursor-pointer accent-amber-500"
                      />
                      <div className="flex items-center gap-3">
                        <Zap className="w-5 h-5 text-amber-500" />
                        <div>
                          <p className="font-semibold text-foreground">Add PDA Test</p>
                          <p className="text-xs text-muted-foreground">Book your driving test together with this lesson</p>
                        </div>
                      </div>
                    </label>

                    {addPDAToBooking && (
                      <div className="mt-4 bg-amber-900/20 rounded-xl p-5 border border-amber-700/40 space-y-4">
                        <div>
                          <label className="block text-sm font-semibold text-amber-300 mb-3">Select PDA Test Package</label>
                          <select
                            value={selectedPDAConfig?.id || ''}
                            onChange={(e) => {
                              const config = pdaConfigs.find(c => c.id === e.target.value);
                              setSelectedPDAConfig(config || null);
                              setPdaFormData(null);
                            }}
                            className="w-full px-4 py-3 bg-background border border-amber-700/40 rounded-lg text-foreground focus:border-amber-500 focus:ring-2 focus:ring-amber-500/30 transition"
                          >
                            <option value="">Choose a PDA test option...</option>
                            {pdaConfigs.map(config => {
                              const price = config.discountPercent
                                ? config.price * (1 - config.discountPercent / 100)
                                : config.price;
                              return (
                                <option key={config.id} value={config.id}>
                                  {config.name} - ${price.toFixed(2)} ({Math.floor(config.durationMinutes / 60)}h {config.durationMinutes % 60 > 0 ? `${config.durationMinutes % 60}m` : ''})
                                </option>
                              );
                            })}
                          </select>
                        </div>

                        {selectedPDAConfig && (
                          <div className="bg-secondary/50 rounded-lg p-4 border border-amber-700/30">
                            <PDABookingForm
                              config={selectedPDAConfig}
                              providerId={selectedInstructor.id}
                              onSubmit={(data) => setPdaFormData(data)}
                              isLoading={false}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {error && (
                  <div className="p-3 bg-red-900/20 border border-red-700/50 rounded-lg flex gap-2">
                    <AlertCircle className="w-5 h-5 text-destructive flex-shrink-0" />
                    <p className="text-sm text-destructive">{error}</p>
                  </div>
                )}

                <div className="flex gap-3">
                  <button
                    onClick={() => setStep('services')}
                    className="flex-1 px-4 py-3 border border-border bg-secondary rounded-lg font-semibold text-foreground hover:bg-secondary/70 transition"
                  >
                    Back
                  </button>
                  <button
                    onClick={addToCombinedCart}
                    disabled={!selectedDate || !selectedTime || !pickupLocation || (addPDAToBooking && !pdaFormData)}
                    className="flex-1 px-4 py-3 bg-emerald-600 text-foreground rounded-lg font-semibold hover:bg-green-700 disabled:opacity-50 flex items-center justify-center gap-2 transition"
                  >
                    <ShoppingCart className="w-4 h-4" />
                    Add to Cart
                  </button>
                </div>
              </div>
            )}

            {/* Payment */}
            {step === 'payment' && (
              <div className="bg-card/40 backdrop-blur-xl rounded-2xl border border-border/50 shadow-2xl shadow-slate-950/50 p-8">
                <h2 className="text-2xl font-bold text-foreground mb-6">Payment Confirmation</h2>
                <div className="space-y-4">
                  {cart.map((item) => (
                    <div key={item.id} className="p-4 border border-border bg-secondary/50 rounded-lg">
                      <div className="font-semibold text-foreground">{item.instructorName}</div>
                      <div className="text-sm text-muted-foreground">
                        {item.date} at {item.time} • {item.service}
                      </div>
                      <div className="text-right font-bold text-primary">${item.price.toFixed(2)}</div>
                    </div>
                  ))}
                  {pdaCart.map((item) => (
                    <div key={item.id} className="p-4 border border-border bg-secondary/50 rounded-lg">
                      <div className="font-semibold text-foreground">PDA test: {item.configName}</div>
                      <div className="text-sm text-muted-foreground">
                        {item.instructorName} · {item.testDate} at {item.testTime} · {item.testCentreName}
                      </div>
                      <div className="text-right font-bold text-primary">${item.price.toFixed(2)}</div>
                    </div>
                  ))}
                </div>

                {error && (
                  <div className="mt-4 p-3 bg-red-900/20 border border-red-700/50 rounded-lg flex gap-2">
                    <AlertCircle className="w-5 h-5 text-destructive flex-shrink-0" />
                    <p className="text-sm text-destructive">{error}</p>
                  </div>
                )}

                <button
                  onClick={async () => {
                    try {
                      setPaymentLoading(true);
                      setError(null);

                      console.log('Submitting cart with items:', cart.length);
                      const checkoutBody = {
                        cart: cart.map(item => ({ ...item, expectedPrice: item.price })),
                        pdaBookings: pdaCart.map(item => {
                          const parentBookingIndex = item.parentLessonId
                            ? cart.findIndex(lesson => lesson.id === item.parentLessonId)
                            : -1;
                          return {
                            providerId: item.providerId,
                            configId: item.configId,
                            testCentreId: item.testCentreId,
                            testDate: item.testDate,
                            testTime: item.testTime,
                            expectedPrice: item.price,
                            ...(parentBookingIndex >= 0 ? { parentBookingIndex } : {}),
                          };
                        }),
                      };
                      const signature = JSON.stringify(checkoutBody);
                      const idempotencyKey = checkoutRequestRef.current?.signature === signature
                        ? checkoutRequestRef.current.key
                        : crypto.randomUUID();
                      checkoutRequestRef.current = { signature, key: idempotencyKey };
                      const res = await fetch('/api/client/bookings/create-bulk', {
                        method: 'POST',
                        headers: {
                          'Content-Type': 'application/json',
                          'Idempotency-Key': idempotencyKey,
                        },
                        body: JSON.stringify(checkoutBody),
                      });

                      const data = await res.json();
                      console.log('Booking API response:', data);

                      if (!res.ok) {
                        if (
                          res.status === 409 &&
                          typeof data.currentPrice === 'number' &&
                          typeof data.configId === 'string'
                        ) {
                          setPdaCart(current => current.map(item =>
                            item.configId === data.configId
                              ? { ...item, price: data.currentPrice }
                              : item,
                          ));
                          throw new Error(`PDA price changed to ${data.currentPrice.toFixed(2)}. Review the updated total and confirm again.`);
                        }
                        if (res.status === 409 && data.code === 'PRICE_CHANGED' && Array.isArray(data.priceChanges)) {
                          setCart(current => current.map(item => {
                            const change = data.priceChanges.find((entry: any) =>
                              entry.cartItemId
                                ? entry.cartItemId === item.id
                                : entry.providerId === item.providerId && entry.date === item.date &&
                                  entry.time === item.time && entry.duration === item.duration
                            );
                            return change && Number.isFinite(Number(change.currentPrice))
                              ? { ...item, price: Number(change.currentPrice) }
                              : item;
                          }));
                          setError('An instructor rate changed. Updated prices are now shown in your cart. Review the new total and confirm again.');
                          return;
                        }
                        throw new Error(data.error || 'Booking failed');
                      }

                      console.log('Booking successful, remaining balance:', data.remainingBalance);
                      
                      // Success - update wallet balance immediately from response
                      if (data.remainingBalance !== undefined) {
                        setWalletBalance(data.remainingBalance);
                      }
                      
                      // Clear cart
                      setCart([]);
                      setPdaCart([]);
                      checkoutRequestRef.current = null;
                      
                      // Also refresh from API to be sure - with longer wait
                      console.log('Refreshing wallet data...');
                      await new Promise(resolve => setTimeout(resolve, 1000));
                      await loadClientData();
                      
                      // Small delay to ensure state updates
                      await new Promise(resolve => setTimeout(resolve, 500));
                      
                      console.log('Final wallet balance before redirect:', walletBalance);
                      
                      // Now redirect with message
                      router.push('/client-dashboard?bookingSuccess=true');
                    } catch (err) {
                      console.error('Booking error:', err);
                      setError(err instanceof Error ? err.message : 'Booking failed');
                    } finally {
                      setPaymentLoading(false);
                    }
                  }}
                  disabled={paymentLoading}
                  className="w-full mt-6 px-4 py-3 bg-primary text-foreground rounded-lg font-semibold hover:bg-primary/90 disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {paymentLoading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Processing...
                    </>
                  ) : (
                    <>
                      <Check className="w-4 h-4" />
                      Confirm & Book
                    </>
                  )}
                </button>
              </div>
            )}
          </div>

          {/* Cart Sidebar */}
          <div className="lg:col-span-1">
            <div className="bg-card/40 backdrop-blur-xl rounded-2xl border border-border/50 shadow-2xl shadow-slate-950/50 p-6 sticky top-8 transition-all hover:border-border/70">
              <h3 className="text-lg font-bold text-foreground mb-4 flex items-center gap-2">
                <ShoppingCart className="w-5 h-5" />
                Your Cart
              </h3>

              {cart.length === 0 && pdaCart.length === 0 ? (
                <p className="text-muted-foreground text-center py-8">No bookings added yet</p>
              ) : (
                <>
                  <div className="space-y-3 mb-4 max-h-96 overflow-y-auto">
                    {cart.map((item) => (
                      <div key={item.id} className="p-3 bg-secondary/50 border border-border rounded-lg">
                        <div className="flex items-start justify-between">
                          <div className="text-sm flex-1">
                            <p className="font-semibold text-foreground">{item.instructorName}</p>
                            <p className="text-xs text-muted-foreground">{item.duration}h •${item.price.toFixed(2)}</p>
                            <p className="text-xs text-muted-foreground/60">{item.date} @ {item.time}</p>
                          </div>
                          <button
                            onClick={() => removeFromCart(item.id)}
                            className="text-destructive hover:text-destructive transition"
                          >
                            <XIcon className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ))}
                    {pdaCart.map(item => (
                      <div key={item.id} className="p-3 bg-secondary/50 border border-border rounded-lg">
                        <div className="flex items-start justify-between">
                          <div className="text-sm flex-1">
                            <p className="font-semibold text-foreground">PDA: {item.configName}</p>
                            <p className="text-xs text-muted-foreground">{item.instructorName} · ${item.price.toFixed(2)}</p>
                            <p className="text-xs text-muted-foreground/60">
                              {item.testDate} @ {item.testTime} · {item.testCentreName}
                            </p>
                            {item.parentLessonId && (
                              <p className="mt-1 text-xs text-muted-foreground">Booked with lesson</p>
                            )}
                          </div>
                          <button
                            onClick={() => setPdaCart(current => removePdaFromCart(current, item.id))}
                            aria-label={`Remove PDA test ${item.configName}`}
                            className="text-destructive hover:text-destructive transition"
                          >
                            <XIcon className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="border-t border-border pt-4 space-y-2">
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Subtotal:</span>
                      <span className="font-semibold text-foreground">${cartTotal.toFixed(2)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Available:</span>
                      <span className={walletBalance < cartTotal ? 'text-destructive font-semibold' : 'font-semibold text-foreground'}>
                        ${walletBalance.toFixed(2)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">After:</span>
                      <span className={remainingBalance < 0 ? 'text-destructive font-semibold' : 'font-semibold text-foreground'}>
                        ${Math.max(0, remainingBalance).toFixed(2)}
                      </span>
                    </div>
                  </div>

                  {/* Transaction History - Collapsible */}
                  {walletTransactions.length > 0 && (
                    <div className="mt-4 border-t border-border pt-4">
                      <button
                        onClick={() => setShowTransactionHistory(!showTransactionHistory)}
                        className="w-full flex items-center justify-between text-sm font-semibold text-foreground hover:text-foreground transition"
                      >
                        <span>Transaction History ({walletTransactions.length})</span>
                        <span>{showTransactionHistory ? '−' : '+'}</span>
                      </button>
                      
                      {showTransactionHistory && (
                        <div className="mt-3 space-y-2 max-h-48 overflow-y-auto">
                          {walletTransactions.map((tx, idx) => (
                            <div key={idx} className="p-2 bg-secondary/50 border border-border rounded text-xs">
                              <div className="flex items-center justify-between">
                                <span className="text-foreground font-medium capitalize">
                                  {tx.type === 'CREDIT' ? 'Credit' : tx.type === 'DEBIT' ? 'Debit' : tx.type}
                                </span>
                                <span className={tx.type === 'CREDIT' ? 'text-emerald-400 font-semibold' : 'text-destructive font-semibold'}>
                                  {tx.type === 'CREDIT' ? '+' : tx.type === 'DEBIT' ? '−' : ''} ${Number(tx.amount).toFixed(2)}
                                </span>
                              </div>
                              <p className="text-muted-foreground mt-1">
                                {tx.description || 'N/A'}
                              </p>
                              <p className="text-muted-foreground/60 mt-1">
                                {new Date(tx.createdAt).toLocaleDateString()} {new Date(tx.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                              </p>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {walletBalance < cartTotal && (
                    <div className="mt-4 p-3 bg-amber-900/30 border border-amber-700/50 rounded-lg">
                      <p className="text-xs text-amber-300">
                        Need ${(cartTotal - walletBalance).toFixed(2)} more
                      </p>
                      <Link
                        href="/client-dashboard?addCredits=true"
                        className="inline-flex items-center gap-1 mt-2 text-amber-300 hover:text-amber-200 font-semibold text-sm transition"
                      >
                        Add Credits →
                      </Link>
                    </div>
                  )}

                  {(cart.length > 0 || pdaCart.length > 0) && walletBalance >= cartTotal && (
                    <button
                      onClick={proceedToPayment}
                      className="w-full mt-4 px-4 py-3 bg-primary text-foreground rounded-lg font-semibold hover:bg-primary/90 transition"
                    >
                      Proceed
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
