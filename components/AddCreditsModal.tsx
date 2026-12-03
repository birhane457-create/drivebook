import React, { useState, useEffect } from 'react';
import { CardNumberElement, CardExpiryElement, CardCvcElement, useStripe, useElements } from '@stripe/react-stripe-js';
import { Loader2, X } from 'lucide-react';

interface AddCreditsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  initialAmount?: string;
}

export default function AddCreditsModal({ isOpen, onClose, onSuccess, initialAmount }: AddCreditsModalProps) {
  const stripe = useStripe();
  const elements = useElements();
  const [amount, setAmount] = useState(initialAmount ?? '100');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [feePercent, setFeePercent] = useState<number | null>(null);
  const [intentData, setIntentData] = useState<{
    clientSecret: string;
    topupAmount: number;
    platformFee: number;
    chargeAmount: number;
  } | null>(null);

  // Sync if initialAmount changes (e.g. opened from payment link)
  useEffect(() => {
    if (initialAmount) setAmount(initialAmount);
  }, [initialAmount]);

  // Fetch fee rate once so we can show the breakdown before submission
  useEffect(() => {
    fetch('/api/client/wallet-topup-intent')
      .then(r => r.json())
      .then(d => { if (d.feePercent != null) setFeePercent(d.feePercent); })
      .catch(() => {}); // non-critical — modal still works without it
  }, []);

  const numAmount = parseFloat(amount) || 0;
  const platformFeePreview = feePercent != null ? parseFloat((numAmount * feePercent / 100).toFixed(2)) : null;
  const chargePreview = platformFeePreview != null ? parseFloat((numAmount + platformFeePreview).toFixed(2)) : null;

  const presets = [50, 100, 200, 500];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stripe || !elements) return;

    setLoading(true);
    setError('');

    try {
      const numAmount = parseFloat(amount);
      if (numAmount <= 0 || !Number.isFinite(numAmount)) {
        setError('Please enter a valid amount');
        setLoading(false);
        return;
      }

      // Step 1: Create Stripe payment intent — returns topupAmount, platformFee, chargeAmount
      const intentRes = await fetch('/api/client/wallet-topup-intent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: numAmount }),
      });

      if (!intentRes.ok) {
        const { error } = await intentRes.json();
        setError(error || 'Failed to initialise payment');
        setLoading(false);
        return;
      }

      const intentJson = await intentRes.json();
      const { clientSecret, topupAmount, platformFee, chargeAmount } = intentJson;

      // Update displayed breakdown from the server's authoritative response.
      // This ensures the breakdown shown before card entry matches what Stripe charges,
      // even if the fee rate changed since the modal opened.
      if (topupAmount != null && platformFee != null && chargeAmount != null) {
        setFeePercent(intentJson.feePercent ?? feePercent);
      }

      // Step 2: Confirm card payment with Stripe — card is charged chargeAmount
      const result = await stripe.confirmCardPayment(clientSecret, {
        payment_method: {
          card: elements.getElement(CardNumberElement)!,
        },
      });

      if (result.error) {
        setError(result.error.message || 'Payment failed');
      } else if (result.paymentIntent?.status === 'succeeded') {
        // Step 3: Notify wallet-add with the topupAmount (what wallet should receive).
        // wallet-add reads chargeAmount from PI metadata for its own validation.
        const walletAddRes = await fetch('/api/client/wallet-add', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: chargeAmount ?? numAmount,    // total charged — used for PI amount validation
            paymentIntentId: result.paymentIntent.id,
          }),
        });

        // Payment already succeeded. If wallet-add fails, the webhook credits the wallet.
        if (!walletAddRes.ok) {
          console.warn('wallet-add returned non-OK; webhook will credit the wallet');
        }

        onSuccess();
        onClose();
      }
    } catch (err: any) {
      setError(err.message || 'An error occurred');
    } finally {
      setLoading(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 px-2 sm:px-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-md mx-2 sm:mx-4">
        {/* Header */}
        <div className="flex items-center justify-between p-4 sm:p-6 border-b border-gray-200">
          <h2 className="text-2xl font-bold text-gray-900">Add Credits</h2>
          <button
            onClick={onClose}
            className="p-1 hover:bg-gray-100 rounded-lg transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <form onSubmit={handleSubmit} className="p-4 sm:p-6 space-y-4 sm:space-y-6">
          {/* Amount Selection */}
          <div>
            <label className="block text-sm font-semibold text-gray-700 mb-3">
              Select or Enter Amount
            </label>
            
            {/* Preset Buttons */}
            <div className="grid grid-cols-4 gap-2 mb-4">
              {presets.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setAmount(preset.toString())}
                  className={`p-2 rounded-lg font-semibold transition ${
                    amount === preset.toString()
                      ? 'bg-primary text-foreground'
                      : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                  }`}
                >
                  ${preset}
                </button>
              ))}
            </div>

            {/* Custom Input */}
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground/60">$</span>
              <input
                type="number"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="Enter amount"
                step="0.01"
                min="1"
                max="10000"
                className="w-full pl-8 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
            </div>
          </div>

          {/* Card Details */}
          <div className="space-y-4">
            {/* Card Number */}
            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-2">
                Card Number
              </label>
              <div className="p-3 border border-gray-300 rounded-lg">
                <CardNumberElement
                  options={{
                    style: {
                      base: {
                        fontSize: '16px',
                        color: '#424770',
                        '::placeholder': {
                          color: '#aab7c4',
                        },
                      },
                      invalid: {
                        color: '#9e2146',
                      },
                    },
                  }}
                />
              </div>
            </div>

            {/* Expiry and CVC */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-2">
                  Expiry Date
                </label>
                <div className="p-3 border border-gray-300 rounded-lg">
                  <CardExpiryElement
                    options={{
                      style: {
                        base: {
                          fontSize: '16px',
                          color: '#424770',
                          '::placeholder': {
                            color: '#aab7c4',
                          },
                        },
                        invalid: {
                          color: '#9e2146',
                        },
                      },
                    }}
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-2">
                  CVC
                </label>
                <div className="p-3 border border-gray-300 rounded-lg">
                  <CardCvcElement
                    options={{
                      style: {
                        base: {
                          fontSize: '16px',
                          color: '#424770',
                          '::placeholder': {
                            color: '#aab7c4',
                          },
                        },
                        invalid: {
                          color: '#9e2146',
                        },
                      },
                    }}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Error Message */}
          {error && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-lg">
              <p className="text-sm text-red-700">{error}</p>
            </div>
          )}

          {/* Fee breakdown — shown once amount is valid */}
          {numAmount > 0 && chargePreview != null && (
            <div className="p-3 bg-gray-50 border border-gray-200 rounded-lg text-sm space-y-1">
              <div className="flex justify-between text-gray-600">
                <span>Credits added to wallet</span>
                <span>${numAmount.toFixed(2)}</span>
              </div>
              <div className="flex justify-between text-gray-600">
                <span>DriveBook service fee ({feePercent}%)</span>
                <span>${platformFeePreview!.toFixed(2)}</span>
              </div>
              <div className="flex justify-between font-semibold text-gray-900 border-t border-gray-300 pt-1 mt-1">
                <span>Total charged to card</span>
                <span>${chargePreview.toFixed(2)}</span>
              </div>
            </div>
          )}

          {/* Info Box */}
          <div className="p-3 bg-blue-50 rounded-lg">
            <p className="text-sm text-blue-700">
              💡 Your credits are non-refundable after payment. They can be used for future bookings.
            </p>
          </div>

          {/* Buttons */}
          <div className="flex gap-3 pt-4">
            <button
              type="button"
              onClick={onClose}
              disabled={loading}
              className="flex-1 px-4 py-2 border border-gray-300 text-gray-700 font-semibold rounded-lg hover:bg-gray-50 transition disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading || !stripe}
              className="flex-1 px-4 py-2 bg-primary text-foreground font-semibold rounded-lg hover:bg-primary/90 transition disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {loading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Processing...
                </>
              ) : (
                chargePreview != null
                  ? `Pay $${chargePreview.toFixed(2)}`
                  : `Add $${amount}`
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
