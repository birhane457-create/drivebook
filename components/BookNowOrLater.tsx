'use client';

import React, { useState } from 'react';
import { useBooking } from '@/lib/contexts/BookingContext';

export default function BookNowOrLater() {
  const { bookingState, updateBooking } = useBooking();
  const [tooltip, setTooltip] = useState<string | null>(null);

  const handleSelection = (type: 'now' | 'later') => {
    updateBooking({ bookingType: type });
  };

  return (
    <div className="space-y-6">
      <div className="text-center mb-6">
        <h2 className="text-xl font-bold text-gray-900 mb-1">When would you like to schedule?</h2>
        <p className="text-gray-600 text-sm">Choose now for immediate slots or later to schedule from your dashboard.</p>
      </div>

      <div className="flex flex-col sm:flex-row gap-6 max-w-2xl mx-auto pb-12">
        {/* Book Now Option */}
        <button
          onClick={() => handleSelection('now')}
          className={`flex-1 p-4 sm:p-5 rounded-xl border-2 text-left transition-all duration-100 ${
            bookingState.bookingType === 'now' 
              ? 'border-sky-500 bg-sky-600 text-white shadow-[0_5px_0_0_#1d4ed8,0_15px_30px_0_rgba(37,99,235,0.3)] translate-y-[4px]' 
              : 'border-gray-300 bg-white hover:border-gray-400 text-gray-900 shadow-[0_9px_0_0_#d1d5db,0_20px_30px_0_rgba(0,0,0,0.08)] hover:translate-y-[-2px] hover:shadow-[0_11px_0_0_#d1d5db,0_25px_35px_0_rgba(0,0,0,0.12)] active:translate-y-[4px] active:shadow-[0_5px_0_0_#d1d5db,0_15px_20px_0_rgba(0,0,0,0.08)]'
          }`}
        >
          <div className="flex items-center justify-between mb-1.5">
            <h3 className="font-extrabold text-inherit text-base tracking-wide">Book Now</h3>
            <div className="relative z-20">
              <button
                onMouseEnter={() => setTooltip('now')}
                onMouseLeave={() => setTooltip(null)}
                onClick={(e) => {
                  e.stopPropagation();
                  setTooltip(tooltip === 'now' ? null : 'now');
                }}
                className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-black transition ${
                  bookingState.bookingType === 'now'
                    ? 'bg-sky-700 text-white hover:bg-sky-800'
                    : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                }`}
              >
                ?
              </button>
              {tooltip === 'now' && (
                <div className="absolute right-0 top-7 w-40 p-2 text-sm bg-white border border-gray-200 rounded-md shadow-lg text-gray-700 z-50">
                  See available time slots and confirm instantly.
                </div>
              )}
            </div>
          </div>
          
          <div className="mt-3 pt-2 border-t border-gray-200 flex items-center justify-between">
            <span className={`font-bold text-xs uppercase tracking-wider transition ${
              bookingState.bookingType === 'now' ? 'text-sky-100' : 'text-primary'
            }`}>
              {bookingState.bookingType === 'now' ? '✓ Selected' : 'Immediate slots'}
            </span>
          </div>
        </button>

        {/* Book Later Option */}
        <button
          onClick={() => handleSelection('later')}
          className={`flex-1 p-4 sm:p-5 rounded-xl border-2 text-left transition-all duration-100 ${
            bookingState.bookingType === 'later' 
              ? 'border-cyan-500 bg-cyan-600 text-white shadow-[0_5px_0_0_#0891b2,0_15px_30px_0_rgba(6,182,212,0.3)] translate-y-[4px]' 
              : 'border-gray-300 bg-white hover:border-gray-400 text-gray-900 shadow-[0_9px_0_0_#d1d5db,0_20px_30px_0_rgba(0,0,0,0.08)] hover:translate-y-[-2px] hover:shadow-[0_11px_0_0_#d1d5db,0_25px_35px_0_rgba(0,0,0,0.12)] active:translate-y-[4px] active:shadow-[0_5px_0_0_#d1d5db,0_15px_20px_0_rgba(0,0,0,0.08)]'
          }`}
        >
          <div className="flex items-center justify-between mb-1.5">
            <h3 className="font-extrabold text-inherit text-base tracking-wide">Book Later</h3>
            <div className="relative z-20">
              <button
                onMouseEnter={() => setTooltip('later')}
                onMouseLeave={() => setTooltip(null)}
                onClick={(e) => {
                  e.stopPropagation();
                  setTooltip(tooltip === 'later' ? null : 'later');
                }}
                className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-black transition ${
                  bookingState.bookingType === 'later'
                    ? 'bg-cyan-700 text-white hover:bg-cyan-800'
                    : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                }`}
              >
                ?
              </button>
              {tooltip === 'later' && (
                <div className="absolute right-0 top-7 w-40 p-2 text-sm bg-white border border-gray-200 rounded-md shadow-lg text-gray-700 z-50">
                  Pay now and schedule lessons later from your dashboard.
                </div>
              )}
            </div>
          </div>

          <div className="mt-3 pt-2 border-t border-gray-200 flex items-center justify-between">
            <span className={`font-bold text-xs uppercase tracking-wider transition ${
              bookingState.bookingType === 'later' ? 'text-cyan-100' : 'text-cyan-600'
            }`}>
              {bookingState.bookingType === 'later' ? '✓ Selected' : 'Schedule anytime'}
            </span>
          </div>
        </button>
      </div>

      {/* Info note at bottom with spacing */}
      <div className="bg-blue-50 border-2 border-blue-200 rounded-lg p-3 max-w-2xl mx-auto text-center text-sm text-blue-700 font-medium shadow-sm">
        <span className="font-bold">Note:</span> Your wallet credit is valid for 12 months from last account activity
      </div>
    </div>
  );
}
