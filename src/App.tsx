import { useCallback, useEffect, useState } from 'react';
import { api } from './api/client';
import type { SessionInfo } from './core/types';
import { ConsoleShell } from './components/ConsoleShell';
import type { ConsoleRoute } from './components/ConsoleShell';
import { TestModeBanner } from './components/TestModeBanner';
import { OverviewView } from './views/OverviewView';
import { PaymentsView } from './views/PaymentsView';
import { PaymentDetailView } from './views/PaymentDetailView';
import { PaymentLinksView } from './views/PaymentLinksView';
import { ReviewQueueView } from './views/ReviewQueueView';
import { DevelopersView } from './views/DevelopersView';
import { BankSimulatorView } from './views/BankSimulatorView';
import { ProofLabView } from './views/ProofLabView';
import { SettingsView } from './views/SettingsView';
import { CheckoutView } from './views/CheckoutView';
import { HomeView } from './views/HomeView';
import { LoginView, OnboardingView, SignupView } from './views/AuthViews';

interface ParsedRoute {
  mode: 'home' | 'console' | 'checkout' | 'login' | 'signup' | 'onboarding';
  consoleRoute: ConsoleRoute;
  param?: string;
}

function parsePath(pathname: string): ParsedRoute {
  if (pathname === '/' || pathname === '') return { mode: 'home', consoleRoute: 'overview' };
  if (pathname === '/overview') return { mode: 'console', consoleRoute: 'overview' };
  if (pathname === '/login') return { mode: 'login', consoleRoute: 'overview' };
  if (pathname === '/signup') return { mode: 'signup', consoleRoute: 'overview' };
  if (pathname === '/onboarding') return { mode: 'onboarding', consoleRoute: 'overview' };
  if (pathname.startsWith('/checkout/')) {
    return {
      mode: 'checkout',
      consoleRoute: 'overview',
      param: decodeURIComponent(pathname.slice('/checkout/'.length)),
    };
  }
  if (pathname.startsWith('/payments/')) {
    return {
      mode: 'console',
      consoleRoute: 'payment-detail',
      param: decodeURIComponent(pathname.slice('/payments/'.length)),
    };
  }
  if (pathname === '/payments') return { mode: 'console', consoleRoute: 'payments' };
  if (pathname === '/links') return { mode: 'console', consoleRoute: 'links' };
  if (pathname === '/review') return { mode: 'console', consoleRoute: 'review' };
  if (pathname === '/developers') return { mode: 'console', consoleRoute: 'developers' };
  if (pathname === '/simulator') return { mode: 'console', consoleRoute: 'simulator' };
  if (pathname === '/proof-lab') return { mode: 'console', consoleRoute: 'proof-lab' };
  if (pathname === '/settings') return { mode: 'console', consoleRoute: 'settings' };
  return { mode: 'console', consoleRoute: 'overview' };
}

export default function App() {
  const [pathname, setPathname] = useState(() => window.location.pathname);
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [needsReviewCount, setNeedsReviewCount] = useState(0);
  const [pendingOnboardingKey, setPendingOnboardingKey] = useState<string | null>(null);

  const navigate = useCallback((href: string) => {
    window.history.pushState({}, '', href);
    setPathname(href.split('?')[0]);
    window.scrollTo({ top: 0 });
  }, []);

  const refreshSession = useCallback(async () => {
    try {
      const s = await api.getSession();
      setSession(s);
      setNeedsReviewCount(s.needsReviewCount);
    } catch {
      setSession({
        authenticated: false,
        merchant: null,
        userName: null,
        needsReviewCount: 0,
        isDemo: false,
        csrfToken: '',
      });
    }
  }, []);

  useEffect(() => {
    void refreshSession();
    const onPop = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [refreshSession]);

  const parsed = parsePath(pathname);

  if (parsed.mode === 'home') {
    return (
      <HomeView
        onNavigate={(href) => navigate(href)}
        onOpenCheckout={(token) => navigate(`/checkout/${token}`)}
      />
    );
  }

  if (parsed.mode === 'checkout' && parsed.param) {
    return (
      <CheckoutView
        token={parsed.param}
        onDone={() => {
          void refreshSession();
          navigate('/payments');
        }}
      />
    );
  }

  if (parsed.mode === 'login') {
    return (
      <LoginView
        isDemo={Boolean(session?.isDemo)}
        onSuccess={() => {
          void refreshSession().then(() => navigate('/overview'));
        }}
        onGoSignup={() => navigate('/signup')}
      />
    );
  }

  if (parsed.mode === 'signup') {
    return (
      <SignupView
        onCreated={(rawApiKey) => {
          setPendingOnboardingKey(rawApiKey);
          void refreshSession().then(() => navigate('/onboarding'));
        }}
        onGoLogin={() => navigate('/login')}
      />
    );
  }

  if (parsed.mode === 'onboarding') {
    return (
      <OnboardingView
        initialApiKey={pendingOnboardingKey}
        onOpenCheckout={(token) => navigate(`/checkout/${token}`)}
        onFinish={() => {
          void refreshSession().then(() => navigate('/overview'));
        }}
      />
    );
  }

  if (!session) {
    return (
      <div className="min-h-screen flex flex-col">
        <TestModeBanner />
        <div className="flex-1 flex items-center justify-center text-sm text-[#475569]">
          Loading PayLite…
        </div>
      </div>
    );
  }

  if (!session.authenticated) {
    return (
      <LoginView
        isDemo={session.isDemo}
        onSuccess={() => {
          void refreshSession().then(() => navigate('/overview'));
        }}
        onGoSignup={() => navigate('/signup')}
      />
    );
  }

  const handleLogout = async () => {
    await api.logout();
    setSession({ ...session, authenticated: false });
    navigate('/login');
  };

  return (
    <ConsoleShell
      route={parsed.consoleRoute}
      session={session}
      needsReviewCount={needsReviewCount}
      onNavigate={navigate}
      onOpenOnboarding={() => navigate('/onboarding')}
      onOpenSignup={() => navigate('/signup')}
      onLogout={() => void handleLogout()}
    >
      {parsed.consoleRoute === 'overview' && (
        <OverviewView
          onNavigate={navigate}
          onSelectPayment={(id) => navigate(`/payments/${id}`)}
        />
      )}
      {parsed.consoleRoute === 'payments' && (
        <PaymentsView onSelectPayment={(id) => navigate(`/payments/${id}`)} />
      )}
      {parsed.consoleRoute === 'payment-detail' && parsed.param && (
        <PaymentDetailView
          paymentId={parsed.param}
          onBack={() => navigate('/payments')}
        />
      )}
      {parsed.consoleRoute === 'links' && (
        <PaymentLinksView onOpenCheckout={(token) => navigate(`/checkout/${token}`)} />
      )}
      {parsed.consoleRoute === 'review' && (
        <ReviewQueueView onCaseCountChange={(count) => setNeedsReviewCount(count)} />
      )}
      {parsed.consoleRoute === 'developers' && <DevelopersView isDemo={session.isDemo} />}
      {parsed.consoleRoute === 'simulator' &&
        (session.isDemo ? (
          <BankSimulatorView />
        ) : (
          <OverviewView
            onNavigate={navigate}
            onSelectPayment={(id) => navigate(`/payments/${id}`)}
          />
        ))}
      {parsed.consoleRoute === 'proof-lab' &&
        (session.isDemo ? (
          <ProofLabView onReviewUpdated={() => void refreshSession()} />
        ) : (
          <OverviewView
            onNavigate={navigate}
            onSelectPayment={(id) => navigate(`/payments/${id}`)}
          />
        ))}
      {parsed.consoleRoute === 'settings' && (
        <SettingsView
          onOpenCheckout={(token) => navigate(`/checkout/${token}`)}
          onNavigate={navigate}
        />
      )}
    </ConsoleShell>
  );
}
