'use client';

import { useState, useEffect, ReactNode } from 'react';
import DashboardTopBar from './DashboardTopBar';
import DashboardSidebar from './DashboardSidebar';

/* ── Hybrid layout wrapper ─────────────────────────────────────────────────
   Top bar: logo, search, notifications, profile (always visible)
   Sidebar: collapsible vertical nav (desktop) / overlay drawer (mobile)
   
   State management:
   - Desktop collapse state persisted in localStorage
   - Mobile sidebar controlled by hamburger in top bar
   - Sidebar pushes content on desktop, overlays on mobile
   ───────────────────────────────────────────────────────────────────────── */

interface DashboardHybridLayoutProps {
  children: ReactNode;
}

export default function DashboardHybridLayout({ children }: DashboardHybridLayoutProps) {
  // Start with expanded state to match server render
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [hydrated, setHydrated] = useState(false);

  // Load sidebar preference from localStorage on mount
  useEffect(() => {
    const stored = localStorage.getItem('drivebook-sidebar-collapsed');
    if (stored !== null) {
      setSidebarCollapsed(stored === 'true');
    }
    // Mark as hydrated after a frame to allow CSS transition
    requestAnimationFrame(() => setHydrated(true));
  }, []);

  // Save sidebar preference to localStorage when it changes (after initial hydration)
  useEffect(() => {
    if (hydrated) {
      localStorage.setItem('drivebook-sidebar-collapsed', String(sidebarCollapsed));
    }
  }, [sidebarCollapsed, hydrated]);

  const handleToggleSidebar = () => {
    setSidebarCollapsed((prev) => !prev);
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
