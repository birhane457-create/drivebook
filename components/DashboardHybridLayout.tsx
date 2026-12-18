'use client';
import { useState, useEffect, ReactNode } from 'react';
import DashboardTopBar from './DashboardTopBar';
import DashboardSidebar from './DashboardSidebar';

/* ── Hybrid layout wrapper ────────────────────────────────────────────────
   Top bar: logo, search, notifications, profile (always visible)
   Sidebar: collapsible vertical nav (desktop) / overlay drawer (mobile)

   Collapse preference is a server-readable cookie (drivebook-sidebar-collapsed)
   passed in as initialCollapsed by app/dashboard/layout.tsx, so the server
   render and the first client paint use the same value — no post-mount
   reflow. Toggling writes the cookie for the next request.
   ─────────────────────────────────────────────────────────────────────────── */
interface DashboardHybridLayoutProps {
  children: ReactNode;
  initialCollapsed: boolean;
}
export default function DashboardHybridLayout({
  children,
  initialCollapsed,
}: DashboardHybridLayoutProps) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(initialCollapsed);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const handleToggleSidebar = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      document.cookie = `drivebook-sidebar-collapsed=${next ? '1' : '0'}; path=/; max-age=31536000; samesite=lax`;
      return next;
    });
  };
  const handleMobileMenuToggle = () => {
    setMobileMenuOpen((prev) => !prev);
  };
  const handleMobileMenuClose = () => {
    setMobileMenuOpen(false);
  };
  // Auto-close mobile menu when viewport expands to desktop (lg = 1024px)
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const handler = (e: MediaQueryListEvent) => {
      if (e.matches) setMobileMenuOpen(false);
    };
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);
  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* Top bar */}
      <DashboardTopBar onMobileMenuToggle={handleMobileMenuToggle} />
      {/* Sidebar + main content */}
      <div className="flex">
        <DashboardSidebar
          collapsed={mobileMenuOpen ? false : sidebarCollapsed}
          onToggle={handleToggleSidebar}
          mobileOpen={mobileMenuOpen}
          onMobileClose={handleMobileMenuClose}
        />
        {/* Main content area */}
        <main className="flex-1 min-w-0">
          {children}
        </main>
      </div>
    </div>
  );
}
