'use client';

import { useRef, useState, useEffect } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, AlertCircle, Loader2, Calendar, Clock, MapPin, CheckCircle } from 'lucide-react';
import PDABookingForm from '@/components/PDABookingForm';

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

interface Instructor {
  id: string;
  name: string;
  profileImage?: string;
}

export default function BookPDATestPage() {
  const { status } = useSession();
  const router = useRouter();
  const searchParams = useSearchParams();
  const providerId = searchParams?.get('providerId') || '';

  const [instructor, setInstructor] = useState<Instructor | null>(null);
  const [pdaConfigs, setPdaConfigs] = useState<PDAConfig[]>([]);
  const [selectedConfig, setSelectedConfig] = useState<PDAConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [successDetails, setSuccessDetails] = useState<{ price: number; remainingBalance: number } | null>(null);
  const checkoutRequestRef = useRef<{ signature: string; key: string } | null>(null);

  // Check auth
  useEffect(() => {
    if (status === 'unauthenticated') {
      router.push('/auth/signin');
    }
  }, [status, router]);

  // Load instructor and PDA configs
  useEffect(() => {
    if (status !== 'authenticated') return;
    if (!providerId) {
      setError('Choose an instructor before booking a PDA test.');
      setLoading(false);
      return;
    }

    const loadData = async () => {
      try {
        setLoading(true);
        setError(null);

        // Load instructor
        const instructorRes = await fetch(`/api/instructors/${providerId}`);
        if (!instructorRes.ok) {
          throw new Error('Failed to load instructor');
        }
        const instructorData = await instructorRes.json();
        setInstructor(instructorData);

        // Load PDA configs for this instructor
        const configsRes = await fetch(`/api/instructors/${providerId}/pda-configs`);
        if (!configsRes.ok) {
          throw new Error('Failed to load PDA test options');
        }
        const configsData = await configsRes.json();
        setPdaConfigs((configsData as any).configs || []);

        if (configsData.configs && configsData.configs.length > 0) {
          setSelectedConfig(configsData.configs[0]);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load booking information');
      } finally {
        setLoading(false);
      }
    };

    loadData();
  }, [providerId, status, retryCount]);

  const handleFormSubmit = async (data: {
    testCentreId: string;
    testDate: string;
    testTime: string;
  }) => {
    if (!selectedConfig || !providerId) {
      setError('Missing required information');
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const checkoutBody = {
        cart: [],
        pdaBookings: [{
          providerId,
          configId: selectedConfig.id,
          testCentreId: data.testCentreId,
          testDate: data.testDate,
          testTime: data.testTime,
          expectedPrice: selectedConfig.discountPercent
            ? Number((selectedConfig.price * (1 - selectedConfig.discountPercent / 100)).toFixed(2))
            : selectedConfig.price,
        }],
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

      if (!res.ok) {
        const errorData = await res.json();
        if (res.status === 409 && typeof errorData.currentPrice === 'number') {
          setError(`The PDA price changed to $${errorData.currentPrice.toFixed(2)}. Reload this page to review the updated price.`);
          return;
        }
        throw new Error(errorData.error || 'Failed to book PDA test');
      }

      const result = await res.json();
      setSuccessDetails({
        price: Number(result.pdaBookings?.[0]?.price ?? 0),
        remainingBalance: Number(result.remainingBalance ?? 0),
      });
      setSuccess(true);

      // Redirect to PDA tests page after 2 seconds
      setTimeout(() => {
        router.push('/client-dashboard/pda-tests');
      }, 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Booking failed');
    } finally {
      setSubmitting(false);
    }
  };

  if (status === 'loading' || loading) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 flex items-center justify-center">
        <Loader2 className="w-12 h-12 animate-spin text-blue-500" />
      </div>
    );
  }

  if (!providerId) {
    return (
      <div className="min-h-screen bg-background py-8">
        <div className="max-w-2xl mx-auto px-4">
          <h1 className="text-2xl font-bold text-foreground mb-3">Choose an instructor</h1>
          <p className="text-muted-foreground mb-6">Select an instructor first. You can then choose from their available PDA test packages.</p>
          <button type="button" onClick={() => router.push('/client-dashboard/book-lesson')} className="rounded-lg bg-primary px-5 py-3 font-semibold text-primary-foreground">Find an instructor</button>
        </div>
      </div>
    );
  }

  if (!instructor || pdaConfigs.length === 0) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 py-8">
        <div className="max-w-2xl mx-auto px-4">
          <button
            onClick={() => router.back()}
            className="inline-flex items-center gap-2 text-primary hover:text-primary mb-6"
          >
            <ArrowLeft className="w-4 h-4" />
            Back
          </button>

          <div className="bg-card/40 backdrop-blur-xl rounded-2xl border border-border/50 p-6 text-center">
            <AlertCircle className="w-12 h-12 mx-auto mb-4 text-amber-400" />
            <h2 className="text-2xl font-bold text-foreground mb-2">PDA Tests Not Available</h2>
            <p className="text-foreground mb-6">
              {error || 'This instructor does not currently offer PDA test packages.'}
            </p>
            {error && <button type="button" onClick={() => setRetryCount((count) => count + 1)} className="mb-4 rounded-lg border border-border px-4 py-2 text-sm font-semibold text-foreground">Try loading again</button>}
            <button
              onClick={() => router.back()}
              className="px-6 py-3 bg-primary hover:bg-primary/90 text-foreground font-semibold rounded-lg transition"
            >
              Go Back
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 py-8">
      <div className="max-w-2xl mx-auto px-4 sm:px-6">
        {/* Header */}
        <button
          onClick={() => router.back()}
          className="inline-flex items-center gap-2 text-primary hover:text-primary mb-6"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </button>

        <div className="mb-8">
          <h1 className="text-3xl font-bold text-foreground mb-2">Book a PDA Test</h1>
          <p className="text-muted-foreground">
            {instructor.name} - PDA Test Preparation
          </p>
        </div>

        {/* Success State */}
        {success && (
          <div className="bg-green-900/20 border border-green-700/50 rounded-2xl p-8 text-center mb-8">
            <CheckCircle className="w-16 h-16 mx-auto mb-4 text-green-500" />
            <h2 className="text-2xl font-bold text-foreground mb-2">Booking Confirmed!</h2>
            <p className="text-foreground mb-2">
              Your PDA test has been booked and your wallet was charged ${Number(successDetails?.price).toFixed(2)}.
            </p>
            <p className="text-sm text-muted-foreground mb-6">
              Wallet balance remaining: ${successDetails?.remainingBalance.toFixed(2)}
            </p>
            <p className="text-sm text-muted-foreground">Redirecting to PDA tests page...</p>
          </div>
        )}

        {/* Error State */}
        {error && (
          <div className="bg-red-900/20 border border-red-700/50 rounded-2xl p-4 mb-8 flex gap-3">
            <AlertCircle className="w-5 h-5 text-destructive flex-shrink-0 mt-0.5" />
            <p className="text-sm text-destructive">{error}</p>
          </div>
        )}

        {/* Booking Form */}
        {!success && selectedConfig && (
          <div className="bg-card/40 backdrop-blur-xl rounded-2xl border border-border/50 shadow-2xl shadow-slate-950/50 p-6 sm:p-8">
            {/* PDA Config Selector */}
            {pdaConfigs.length > 1 && (
              <div className="mb-8 pb-8 border-b border-border">
                <h3 className="text-sm font-semibold text-foreground mb-3">Select PDA Test Package</h3>
                <div className="space-y-2">
                  {pdaConfigs.map((config) => {
                    const finalPrice = config.discountPercent
                      ? config.price * (1 - config.discountPercent / 100)
                      : config.price;
                    return (
                      <button
                        key={config.id}
                        onClick={() => setSelectedConfig(config)}
                        className={`w-full p-4 rounded-lg border-2 text-left transition ${
                          selectedConfig.id === config.id
                            ? 'border-blue-500 bg-blue-900/20'
                            : 'border-border bg-secondary/50 hover:border-blue-500/50'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <div>
                            <h4 className="font-semibold text-foreground">{config.name}</h4>
                            <p className="text-sm text-muted-foreground">
                              {Math.floor(config.durationMinutes / 60)}h{' '}
                              {config.durationMinutes % 60 > 0 ? `${config.durationMinutes % 60}m` : ''}
                            </p>
                          </div>
                          <div className="text-right">
                            {config.discountPercent && config.discountPercent > 0 ? (
                              <div>
                                <div className="text-xs line-through text-muted-foreground/60">
                                  ${Number(config.price).toFixed(2)}
                                </div>
                                <div className="font-bold text-green-500">
                                  ${finalPrice.toFixed(2)}
                                </div>
                              </div>
                            ) : (
                              <div className="font-bold text-foreground">${finalPrice.toFixed(2)}</div>
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* PDA Booking Form */}
            <PDABookingForm
              config={selectedConfig}
              providerId={providerId}
              onSubmit={handleFormSubmit}
              isLoading={submitting}
            />
          </div>
        )}
      </div>
    </div>
  );
}

