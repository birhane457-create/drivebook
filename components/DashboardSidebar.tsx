'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useSession } from 'next-auth/react';
import {
  Home, Calendar, Users, DollarSign, Settings,
  FileText, Palette, CreditCard, BarChart2,
  Package, Wallet, ClipboardList, User, HelpCircle,
  ChevronRight, TrendingUp, Landmark, CalendarDays,
  Megaphone, ShieldCheck, Building2, MessageSquare,
  PanelLeftClose, PanelLeft,
} from 'lucide-react';
import { useState, useEffect, useRef } from 'react';
import { cn } from '@/lib/cn';

/* ── Navigation configuration (kept in sync with DashboardNav.tsx) ────────── */
function getNavGroups(businessType?: string | null, paymentModel?: string | null) {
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

const GROUP_KEYS = ['business', 'operations', 'account'] as const;

type NavItem = {
  href:  string;
  label: string;
  icon:  React.ComponentType<{ className?: string }>;
};

/* ── NavLink — module-level so React never confuses desktop vs mobile ──────── */
function NavLink({
  href, label, icon: Icon, iconOnly, isActive,
}: NavItem & { iconOnly: boolean; isActive: boolean }) {
  return (
    <Link
      href={href}
      aria-current={isActive ? 'page' : undefined}
      title={iconOnly ? label : undefined}
      className={cn(
        'flex items-center rounded-lg text-sm font-medium transition-colors',
        iconOnly
          ? 'justify-center w-10 h-10 mx-auto'
          : 'gap-3 px-3 py-2.5 w-full',
        isActive
          ? 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-sm'
          : 'text-muted-foreground hover:text-foreground hover:bg-accent'
      )}
    >
      <Icon className={cn('shrink-0', iconOnly ? 'w-5 h-5' : 'w-4 h-4')} />
      {!iconOnly && <span className="truncate">{label}</span>}
    </Link>
  );
}

/* ── SidebarContent — module-level, receives all state as explicit props ───── */
function SidebarContent({
  iconOnly,
  isMobile,
  navGroups,
  openGroup,
  setOpenGroup,
  onToggle,
  checkActive,
}: {
  iconOnly:     boolean;
  isMobile:     boolean;
  navGroups:    ReturnType<typeof getNavGroups>;
  openGroup:    string | null;
  setOpenGroup: (key: string | null) => void;
  onToggle:     () => void;
  checkActive:  (href: string) => boolean;
}) {
  return (
    <div className="flex flex-col h-full">

      {/* Core items */}
      <div className={cn('py-3', iconOnly ? 'px-1 space-y-1' : 'px-3 space-y-0.5')}>
        {navGroups.core.items.map(item => (
          <NavLink
            key={item.href}
            {...item}
            iconOnly={iconOnly}
            isActive={checkActive(item.href)}
          />
        ))}
      </div>

      {/* Grouped sections */}
      <div className="flex-1 overflow-y-auto">
        {GROUP_KEYS.map((groupKey) => {
          const group       = navGroups[groupKey];
          if (!group.label || group.items.length === 0) return null;
          const groupActive = group.items.some(i => checkActive(i.href));
          const isOpen      = openGroup === groupKey;

          return (
            <div key={groupKey}>
              <div className="mx-3 my-1 border-t border-border" />

              {iconOnly ? (
                /* Icon-only: divider + icons, no group label */
                <div className="px-1 py-2 space-y-1">
                  {group.items.map(item => (
                    <NavLink
                      key={item.href}
                      {...item}
                      iconOnly={true}
                      isActive={checkActive(item.href)}
                    />
                  ))}
                </div>
              ) : (
                /* Expanded: collapsible group header + items */
                <div className="px-3 py-2">
                  <button
                    onClick={() => setOpenGroup(isOpen ? null : groupKey)}
                    aria-expanded={isOpen}
                    className={cn(
                      'flex items-center justify-between w-full px-3 py-1.5 rounded-lg mb-1',
                      'text-xs font-semibold uppercase tracking-wider transition-colors',
                      groupActive
                        ? 'text-foreground'
                        : 'text-muted-foreground hover:text-foreground'
                    )}
                  >
                    <span>{group.label}</span>
                    <ChevronRight className={cn(
                      'w-3.5 h-3.5 transition-transform duration-200',
                      isOpen && 'rotate-90'
                    )} />
                  </button>

                  {isOpen && (
                    <div className="space-y-0.5">
                      {group.items.map(item => (
                        <NavLink
                          key={item.href}
                          {...item}
                          iconOnly={false}
                          isActive={checkActive(item.href)}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Toggle button — only on desktop sidebar, not in mobile drawer */}
      {!isMobile && (
        <div className="border-t border-border p-3">
          <button
            onClick={onToggle}
            title={iconOnly ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={iconOnly ? 'Expand sidebar' : 'Collapse sidebar'}
            className={cn(
              'flex items-center rounded-lg text-sm font-medium transition-colors w-full',
              'text-muted-foreground hover:text-foreground hover:bg-secondary',
              iconOnly ? 'justify-center w-10 h-10 mx-auto' : 'gap-3 px-3 py-2.5'
            )}
          >
            {iconOnly ? (
              <PanelLeft className="w-5 h-5 shrink-0" />
            ) : (
              <>
                <PanelLeftClose className="w-5 h-5 shrink-0" />
                <span>Collapse</span>
              </>
            )}
          </button>
        </div>
      )}
    </div>
  );
}

/* ── Props ─────────────────────────────────────────────────────────────────── */
interface DashboardSidebarProps {
  collapsed:     boolean;
  onToggle:      () => void;
  mobileOpen:    boolean;
  onMobileClose: () => void;
}

/* ── DashboardSidebar ───────────────────────────────────────────────────────
   Desktop : collapsible — 72px icon-only or 260px full labels
   Mobile  : overlay drawer — ALWAYS full labels regardless of collapsed state
   ─────────────────────────────────────────────────────────────────────────── */
export default function DashboardSidebar({
  collapsed,
  onToggle,
  mobileOpen,
  onMobileClose,
}: DashboardSidebarProps) {
  const pathname          = usePathname();
  const { data: session } = useSession();
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const isMounted         = useRef(false);

  const businessType = session?.user?.businessType;
  const paymentModel = session?.user?.paymentModel;
  const navGroups    = getNavGroups(businessType, paymentModel);

  const checkActive = (href: string) =>
    href === '/dashboard' ? pathname === href : !!pathname?.startsWith(href);

  /* Auto-open the group containing the active route when expanded */
  useEffect(() => {
    if (collapsed) return;
    for (const key of GROUP_KEYS) {
      if (navGroups[key].items.some(i => checkActive(i.href))) {
        setOpenGroup(key);
        return;
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname, collapsed]);

  /* Close mobile sidebar on route change — skip initial mount */
  useEffect(() => {
    if (!isMounted.current) { isMounted.current = true; return; }
    onMobileClose();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  /* Close on outside click — exclude the hamburger toggle button */
  useEffect(() => {
    if (!mobileOpen) return;
    const handler = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (!t.closest('[data-sidebar]') && !t.closest('[data-sidebar-toggle]')) {
        onMobileClose();
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [mobileOpen, onMobileClose]);

  /* Close on Escape */
  useEffect(() => {
    if (!mobileOpen) return;
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onMobileClose(); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [mobileOpen, onMobileClose]);

  /* Focus trap inside mobile sidebar */
  useEffect(() => {
    if (!mobileOpen) return;
    const sidebar = document.querySelector('[data-sidebar-mobile]') as HTMLElement | null;
    if (!sidebar) return;
    const focusable = Array.from(
      sidebar.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    );
    const first = focusable[0];
    const last  = focusable[focusable.length - 1];
    const trap  = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      if (e.shiftKey) {
        if (document.activeElement === first) { e.preventDefault(); last?.focus(); }
      } else {
        if (document.activeElement === last)  { e.preventDefault(); first?.focus(); }
      }
    };
    requestAnimationFrame(() => first?.focus());
    document.addEventListener('keydown', trap);
    return () => document.removeEventListener('keydown', trap);
  }, [mobileOpen]);

  /* Shared props passed to both SidebarContent instances */
  const sharedProps = { navGroups, openGroup, setOpenGroup, onToggle, checkActive };

  return (
    <>
      {/* Mobile overlay backdrop */}
      {mobileOpen && (
        <div
          className="fixed inset-0 bg-black/50 z-40 lg:hidden"
          onClick={onMobileClose}
          aria-hidden="true"
        />
      )}

      {/* Desktop sidebar — iconOnly follows collapsed preference */}
      <aside
        data-sidebar
        role="navigation"
        aria-label="Main navigation"
        className={cn(
          'hidden lg:flex flex-col',
          'fixed top-16 bottom-0 left-0 z-40',
          'bg-card border-r border-border',
          'transition-all duration-300 ease-in-out',
          collapsed ? 'w-[72px]' : 'w-64'
        )}
      >
        <SidebarContent {...sharedProps} iconOnly={collapsed} isMobile={false} />
      </aside>

      {/* Mobile drawer — iconOnly=false always, no toggle button */}
      <aside
        data-sidebar
        data-sidebar-mobile
        role="navigation"
        aria-label="Main navigation"
        className={cn(
          'lg:hidden flex flex-col',
          'fixed top-16 bottom-0 left-0 z-40',
          'w-64 bg-card border-r border-border',
          'transition-transform duration-300 ease-in-out',
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        )}
      >
        <SidebarContent {...sharedProps} iconOnly={false} isMobile={true} />
      </aside>

      {/* Desktop spacer — pushes main content right */}
      <div
        aria-hidden="true"
        className={cn(
          'hidden lg:block shrink-0 transition-all duration-300 ease-in-out',
          collapsed ? 'w-[72px]' : 'w-64'
        )}
      />
    </>
  );
}
