import {
  Home, Calendar, Users, DollarSign, Settings,
  FileText, Palette, CreditCard, BarChart2,
  Package, Wallet, ClipboardList, User, HelpCircle,
  TrendingUp, Landmark, CalendarDays, Megaphone, ShieldCheck,
  Building2, MessageSquare,
} from 'lucide-react';

/* ── Provider navigation configuration — single source of truth ──────────────
   Consumed by BOTH navigation surfaces:
     components/DashboardSidebar.tsx  — production hybrid layout sidebar
     components/DashboardNav.tsx      — retained horizontal nav (rollback)

   Never duplicate this configuration in a component. New provider nav items,
   permission gates (businessType / paymentModel) and group membership are
   defined here only.

   Gates:
     businessType === 'driving'      → driving-only items (Packages, PDA,
                                        Student Progress, Marketing, Cards)
     paymentModel  === 'marketplace'  → marketplace sees Payout Wallet and
                                        NOT Quotes; non-marketplace (SaaS)
                                        sees Quotes and NOT Payout Wallet.
   ─────────────────────────────────────────────────────────────────────────── */

export interface NavItem {
  href:  string;
  label: string;
  icon:  React.ComponentType<{ className?: string }>;
}

export function getNavGroups(businessType?: string | null, paymentModel?: string | null) {
  const isDriving     = businessType === 'driving';
  const isMarketplace = paymentModel  === 'marketplace';

  return {
    core: {
      label: null,
      items: [
        { href: '/dashboard',           label: 'Dashboard',      icon: Home          },
        { href: '/dashboard/bookings',  label: 'Bookings',       icon: Calendar      },
        // Callbacks nav item hidden until the callback-inbox workstream lands
        // its pages and the /api/voice/browser route they depend on.
        // { href: '/dashboard/callbacks', label: 'Callbacks',      icon: Calendar      },
        { href: '/dashboard/schedule',  label: 'Schedule',       icon: CalendarDays  },
        { href: '/dashboard/clients',   label: 'Customers',      icon: Users         },
        { href: '/dashboard/earnings',  label: 'Earnings',       icon: DollarSign    },
        ...(!isMarketplace ? [{ href: '/dashboard/quotes', label: 'Quotes', icon: MessageSquare }] : []),
      ],
    },
    business: {
      label: 'Business',
      items: [
        { href: '/dashboard/expenses',          label: 'Business Records', icon: TrendingUp  },
        { href: '/dashboard/analytics',         label: 'Analytics',        icon: BarChart2   },
        ...(isMarketplace ? [{ href: '/dashboard/wallet', label: 'Payout Wallet', icon: Wallet }] : []),
        { href: '/dashboard/settings/payout',   label: 'Tax & Payout',     icon: Landmark    },
        { href: '/dashboard/settings/security', label: 'Security',         icon: ShieldCheck },
        ...(isDriving ? [
          { href: '/dashboard/marketing',       label: 'Marketing Flyer',  icon: Megaphone   },
          { href: '/dashboard/marketing/cards', label: 'Business Cards',   icon: CreditCard  },
        ] : []),
      ],
    },
    operations: {
      label: 'Operations',
      items: [
        { href: '/dashboard/availability', label: 'Availability',     icon: Calendar      },
        ...(isDriving ? [
          { href: '/dashboard/packages',   label: 'Packages',         icon: Package       },
          { href: '/dashboard/pda-tests',  label: 'PDA Tests',        icon: ClipboardList },
          { href: '/dashboard/progress',   label: 'Student Progress', icon: TrendingUp    },
        ] : []),
        { href: '/dashboard/documents',    label: 'Documents',        icon: FileText      },
      ],
    },
    account: {
      label: 'Account',
      items: [
        { href: '/business-setup',         label: 'Business Setup',   icon: Building2  },
        { href: '/dashboard/branding',     label: 'Branding & URLs',  icon: Palette    },
        { href: '/dashboard/subscription', label: 'Subscription',     icon: CreditCard },
        { href: '/dashboard/profile',      label: 'Profile',          icon: User       },
        { href: '/dashboard/settings',     label: 'Settings',         icon: Settings   },
        { href: '/dashboard/help',         label: 'Help',             icon: HelpCircle },
      ],
    },
  } as const;
}

export type NavGroups = ReturnType<typeof getNavGroups>;
export type NavGroupKey = keyof NavGroups;

/** Ordered non-core group keys used by the sidebar's grouped sections. */
export const NAV_GROUP_KEYS = ['business', 'operations', 'account'] as const;
