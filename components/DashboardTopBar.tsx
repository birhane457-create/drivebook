'use client';

import Link from 'next/link';
import { signOut, useSession } from 'next-auth/react';
import { Bell, LogOut, Menu, User, Zap } from 'lucide-react';
import { useState, useRef, useEffect } from 'react';
import { useNotifications } from '@/lib/hooks/useNotifications';
import { Badge } from '@/components/ui/badge';

/* ── Notification types ────────────────────────────────────────────────── */
const TYPE_ICON: Record<string, string> = {
  BOOKING_REQUEST:       '📅',
  BOOKING_CONFIRMED:     '✅',
  BOOKING_CANCELLED:     '❌',
  PAYMENT_RECEIVED:      '💰',
  APPOINTMENT_REMINDER:  '⏰',
  LESSON_REMINDER:       '⏰',
  NEW_MESSAGE:           '💬',
  DOCUMENT_EXPIRING:     '⚠️',
  REVIEW_RECEIVED:       '⭐',
};

function timeAgo(dateStr: string) {
  const diff = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1)  return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24)  return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

/* ── Notification bell ─────────────────────────────────────────────────── */
function NotificationBell() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const { notifications, unreadCount, fetchNotifications, markAllRead, markOneRead } = useNotifications();

  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => { if (!open) fetchNotifications(); setOpen(!open); }}
        className="relative p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
      >
        <Bell className="h-5 w-5" />
        {unreadCount > 0 && (
          <span className="absolute top-1 right-1 h-4 w-4 bg-red-500 text-foreground text-[10px] rounded-full flex items-center justify-center font-bold">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 mt-2 w-80 max-w-[calc(100vw-1rem)] bg-card border border-border rounded-2xl shadow-elevated z-50">
          <div className="flex items-center justify-between px-4 py-3 border-b border-border">
            <span className="font-semibold text-foreground text-sm">Notifications</span>
            {unreadCount > 0 && (
              <button onClick={markAllRead} className="text-xs text-primary hover:text-foreground transition-colors">
                Mark all read
              </button>
            )}
          </div>
          <div className="max-h-72 overflow-y-auto divide-y divide-border">
            {notifications.length === 0 ? (
              <div className="px-4 py-8 text-center text-sm text-muted-foreground">
                No notifications yet
              </div>
            ) : (
              notifications.map((n) => (
                <button
                  key={n.id}
                  onClick={() => markOneRead(n.id)}
                  className="flex gap-3 items-start px-4 py-3 hover:bg-secondary transition-colors w-full text-left"
                >
                  <span className="text-xl shrink-0 mt-0.5">{TYPE_ICON[n.type] || '📬'}</span>
                  <div className="flex-1 min-w-0">
                    <p className={`text-sm ${n.isRead ? 'text-muted-foreground' : 'text-foreground font-medium'}`}>
                      {n.title}
                    </p>
                    {n.message && (
                      <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">{n.message}</p>
                    )}
                    <p className="text-xs text-muted-foreground mt-1">{timeAgo(n.createdAt)}</p>
                  </div>
                  {!n.isRead && <span className="w-2 h-2 bg-primary rounded-full shrink-0 mt-2" />}
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/* ── Top bar component ─────────────────────────────────────────────────────
   Slim horizontal bar: logo, search placeholder, notifications, profile menu
   Mobile: adds hamburger to open sidebar
   ───────────────────────────────────────────────────────────────────────── */

interface DashboardTopBarProps {
  onMobileMenuToggle: () => void;
}

export default function DashboardTopBar({ onMobileMenuToggle }: DashboardTopBarProps) {
  const { data: session } = useSession();
  const businessType = session?.user?.businessType;

  return (
    <header className="bg-card/80 backdrop-blur-xl border-b border-border sticky top-0 z-50 h-16">
      <div className="h-full px-4 lg:px-6 flex items-center justify-between gap-4">
        
        {/* Left: Logo + mobile hamburger */}
        <div className="flex items-center gap-3">
          {/* Mobile hamburger */}
          <button
            onClick={onMobileMenuToggle}
            data-sidebar-toggle
            aria-label="Open navigation menu"
            className="lg:hidden p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
          >
            <Menu className="w-5 h-5" />
          </button>

          {/* Logo */}
          <Link href="/dashboard" className="flex items-center gap-2.5 group">
            <span className="w-8 h-8 rounded-lg bg-gradient-to-br from-blue-500 to-indigo-600 flex items-center justify-center shadow-glow group-hover:shadow-[0_0_20px_rgba(59,130,246,0.5)] transition-shadow">
              <Zap className="w-4 h-4 text-foreground" />
            </span>
            <span className="text-lg font-bold text-gradient-blue hidden sm:block">DriveBook</span>
          </Link>

          <Badge variant="sky" className="hidden xl:flex text-[10px] px-2 py-0.5">
            {businessType === 'driving' ? 'Instructor' : 'Provider'}
          </Badge>
        </div>

        {/* Center: Search placeholder (future feature) */}
        <div className="hidden md:block flex-1 max-w-md">
          {/* <input
            type="search"
            placeholder="Search bookings, customers..."
            className="w-full px-4 py-2 rounded-lg bg-secondary/50 border border-border text-sm focus:outline-none focus:ring-2 focus:ring-primary"
          /> */}
        </div>

        {/* Right: Notifications + Profile */}
        <div className="flex items-center gap-2">
          <NotificationBell />

          {/* Profile dropdown (simplified — keep existing DashboardNav dropdown if needed) */}
          <button
            onClick={() => signOut({ callbackUrl: '/login' })}
            className="flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
          >
            <LogOut className="w-4 h-4" />
            <span className="hidden lg:inline">Logout</span>
          </button>
        </div>
      </div>
    </header>
  );
}
