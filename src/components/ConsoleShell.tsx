import { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  Code2,
  Flag,
  LayoutGrid,
  Link2,
  LogOut,
  Menu,
  ReceiptText,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Store,
  UserPlus,
  X,
} from 'lucide-react';
import type { SessionInfo } from '../core/types';
import { PayLiteLogo } from './BrandMark';
import { TestModeBanner } from './TestModeBanner';

export type ConsoleRoute =
  | 'overview'
  | 'payments'
  | 'payment-detail'
  | 'links'
  | 'review'
  | 'developers'
  | 'simulator'
  | 'proof-lab'
  | 'settings';

interface NavItem {
  id: Exclude<ConsoleRoute, 'payment-detail'>;
  label: string;
  href: string;
  icon: typeof LayoutGrid;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'overview', label: 'Overview', href: '/overview', icon: LayoutGrid },
  { id: 'payments', label: 'Payments', href: '/payments', icon: ReceiptText },
  { id: 'links', label: 'Payment links', href: '/links', icon: Link2 },
  { id: 'review', label: 'Review queue', href: '/review', icon: Flag },
  { id: 'developers', label: 'Developers', href: '/developers', icon: Code2 },
  { id: 'simulator', label: 'Bank simulator', href: '/simulator', icon: SlidersHorizontal },
  { id: 'proof-lab', label: 'Proof lab', href: '/proof-lab', icon: ShieldCheck },
  { id: 'settings', label: 'Settings', href: '/settings', icon: Settings },
];

export function ConsoleShell({
  route,
  session,
  needsReviewCount,
  onNavigate,
  onOpenOnboarding,
  onOpenSignup,
  onLogout,
  children,
}: {
  route: ConsoleRoute;
  session: SessionInfo;
  needsReviewCount: number;
  onNavigate: (href: string) => void;
  onOpenOnboarding: () => void;
  onOpenSignup: () => void;
  onLogout: () => void;
  children: React.ReactNode;
}) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setAccountOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const merchantName = session.merchant?.name || 'Lotus Books';
  const userName = session.userName || 'Anupriyaa';
  const initials = merchantName
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() || '')
    .join('');

  const activeNavId = route === 'payment-detail' ? 'payments' : route;

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between bg-[#F6F5FB] border-r border-[#DDE3F0]">
      <div>
        <div className="flex h-16 items-center justify-between px-5 border-b border-[#E7E9F4]">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              onNavigate('/');
              setMobileMenuOpen(false);
            }}
            className="focus:outline-none"
          >
            <PayLiteLogo />
          </a>
          <button
            type="button"
            className="lg:hidden inline-flex h-9 w-9 items-center justify-center rounded-lg text-[#475569] hover:bg-[#EDE8F5]"
            onClick={() => setMobileMenuOpen(false)}
            aria-label="Close navigation menu"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="p-3 space-y-1" aria-label="Primary navigation">
          {NAV_ITEMS.filter((item) => session.isDemo || (item.id !== 'simulator' && item.id !== 'proof-lab')).map((item) => {
            const Icon = item.icon;
            const active = activeNavId === item.id;
            return (
              <a
                key={item.id}
                href={item.href}
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate(item.href);
                  setMobileMenuOpen(false);
                }}
                aria-current={active ? 'page' : undefined}
                className={`flex items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#E5EAFA] text-[#2F428A] font-semibold'
                    : 'text-[#475569] hover:bg-[#ECEAF6] hover:text-[#0F172A]'
                }`}
              >
                <span className="flex items-center gap-3">
                  <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-[#3D52A0]' : 'text-[#64748B]'}`} />
                  {item.label}
                </span>
                {item.id === 'review' && needsReviewCount > 0 && (
                  <span
                    className="money-tabular text-xs font-semibold text-[#7E22CE] bg-[#F3E8FF] border border-[#E9D5FF] rounded-full px-2 py-0.5 leading-none"
                    aria-label={`${needsReviewCount} open review cases`}
                  >
                    {needsReviewCount}
                  </span>
                )}
              </a>
            );
          })}
        </nav>
      </div>

      <div className="border-t border-[#E2E5F2] px-5 py-4 text-xs text-[#64748B]">
        <div className="font-medium text-[#475569]">
          {session.isDemo ? 'Demo profile active' : 'Live profile active'}
        </div>
        <div className="mt-0.5 font-mono text-[11px] text-[#64748B]">INR only · Test bank</div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex flex-col lg:flex-row">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block lg:w-60 lg:shrink-0 lg:sticky lg:top-0 lg:h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-[#0F172A]/30 backdrop-blur-[1px]" onClick={() => setMobileMenuOpen(false)} />
          <div className="relative w-64 max-w-[82vw] h-full shadow-xl">{sidebarContent}</div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b border-[#DDE3F0] bg-white/90 px-4 sm:px-8 backdrop-blur-sm">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[#DDE3F0] bg-white text-[#0F172A]"
              aria-label="Open navigation menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 text-sm font-semibold text-[#0F172A] truncate">
              <Store className="h-4 w-4 text-[#475569] shrink-0" />
              <span className="truncate">{merchantName}</span>
            </div>
          </div>

          <div className="relative shrink-0" ref={menuRef}>
            <button
              type="button"
              onClick={() => setAccountOpen((o) => !o)}
              aria-expanded={accountOpen}
              aria-haspopup="menu"
              className="inline-flex items-center gap-2.5 rounded-lg border border-[#DDE3F0] bg-white px-2.5 py-1.5 text-sm font-medium text-[#0F172A] hover:bg-[#F6F5FB] transition-colors cursor-pointer"
            >
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-[#EDE8F5] text-[11px] font-bold text-[#3D52A0]">
                {initials || 'LB'}
              </span>
              <span className="hidden sm:inline whitespace-nowrap">{userName}</span>
              <ChevronDown className="h-4 w-4 text-[#64748B]" />
            </button>

            {accountOpen && (
              <div
                role="menu"
                className="absolute right-0 mt-2 w-56 rounded-xl border border-[#DDE3F0] bg-white p-1.5 shadow-lg z-40"
              >
                <div className="px-3 py-2 border-b border-[#EEF1F8] mb-1">
                  <div className="text-sm font-semibold text-[#0F172A] truncate">{merchantName}</div>
                  <div className="text-xs text-[#64748B] truncate">{session.merchant?.email}</div>
                </div>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setAccountOpen(false);
                    onOpenOnboarding();
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-[#334155] hover:bg-[#F4F2FA] cursor-pointer"
                >
                  <Sparkles className="h-4 w-4 text-[#64748B]" />
                  Setup wizard
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setAccountOpen(false);
                    onOpenSignup();
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-[#334155] hover:bg-[#F4F2FA] cursor-pointer"
                >
                  <UserPlus className="h-4 w-4 text-[#64748B]" />
                  Create account
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setAccountOpen(false);
                    onLogout();
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-[#B91C1C] hover:bg-[#FEF2F2] cursor-pointer"
                >
                  <LogOut className="h-4 w-4" />
                  Log out
                </button>
              </div>
            )}
          </div>
        </header>

        <TestModeBanner />

        <main className="flex-1 w-full max-w-[1220px] mx-auto px-4 sm:px-8 py-7 sm:py-8">
          {children}
        </main>
      </div>
    </div>
  );
}
