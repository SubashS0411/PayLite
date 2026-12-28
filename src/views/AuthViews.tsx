import { useState } from 'react';
import { api } from '../api/client';
import { parseRupeesToPaise } from '../core/money';
import { isValidEmail } from '../core/validation';
import { ArchitecturalVaultVisual, PayLiteLogo } from '../components/BrandMark';
import { CopyButton } from '../components/CopyButton';
import { TestModeBanner } from '../components/TestModeBanner';

export function LoginView({
  isDemo = false,
  onSuccess,
  onGoSignup,
}: {
  isDemo?: boolean;
  onSuccess: () => void;
  onGoSignup: () => void;
}) {
  const [email, setEmail] = useState('anupriyaa@lotusbooks.in');
  const [password, setPassword] = useState('paylite-demo-password');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!isValidEmail(email)) {
      setError('Enter a valid email address.');
      return;
    }
    setSubmitting(true);
    try {
      await api.login(email, password);
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid email or password.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDemo = async () => {
    setError(null);
    setSubmitting(true);
    try {
      await api.demoLogin();
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not sign in with the demo merchant.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      <TestModeBanner />
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-2">
        <div className="hidden lg:flex flex-col justify-between bg-[#F9FAFE] p-12 border-r border-[#DDE3F0]">
          <PayLiteLogo />
          <div className="max-w-md space-y-6">
            <h1 className="text-[40px] font-extrabold tracking-tight text-[#0F172A] leading-[1.08]">
              Payments your customers can trust.
            </h1>
            <p className="text-sm text-[#475569] leading-relaxed">
              Sign in to inspect payment timelines, manage payment links, and verify zero-double-charge guarantees in the Proof Lab.
            </p>
            <ArchitecturalVaultVisual />
          </div>
          <p className="text-xs text-[#64748B]">Instant settlement · INR only</p>
        </div>

        <div className="flex items-center justify-center p-6 sm:p-12">
          <form onSubmit={handleSubmit} className="paylite-card w-full max-w-md p-8 space-y-5" noValidate>
            <div className="lg:hidden mb-2">
              <PayLiteLogo />
            </div>
            <div>
              <h2 className="text-2xl font-bold text-[#0F172A]">Log in</h2>
              <p className="mt-1 text-sm text-[#475569]">
                Welcome back to your PayLite merchant console.
              </p>
            </div>

            <div>
              <label htmlFor="login-email" className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                Email
              </label>
              <input
                id="login-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-lg border border-[#D4DBE9] bg-white px-3.5 py-2.5 text-sm text-[#0F172A]"
              />
            </div>

            <div>
              <label htmlFor="login-password" className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                Password
              </label>
              <input
                id="login-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-lg border border-[#D4DBE9] bg-white px-3.5 py-2.5 text-sm text-[#0F172A]"
              />
            </div>

            {error && (
              <p className="text-xs font-medium text-[#B91C1C]" role="alert">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="paylite-btn-primary w-full rounded-lg py-2.5 text-sm font-semibold cursor-pointer"
            >
              {submitting ? 'Signing in…' : 'Log in'}
            </button>

            {isDemo && (
              <button
                type="button"
                onClick={() => void handleDemo()}
                className="w-full rounded-lg border border-[#D4DBE9] bg-white py-2 text-xs font-semibold text-[#3D52A0] hover:bg-[#F4F2FA] cursor-pointer"
              >
                Continue with demo merchant (Lotus Books)
              </button>
            )}

            <p className="text-center text-xs text-[#64748B]">
              New to PayLite?{' '}
              <button type="button" onClick={onGoSignup} className="font-semibold text-[#3D52A0] hover:underline cursor-pointer">
                Create account
              </button>
            </p>
          </form>
        </div>
      </div>
    </div>
  );
}

export function SignupView({
  onCreated,
  onGoLogin,
}: {
  onCreated: (rawApiKey: string) => void;
  onGoLogin: () => void;
}) {
  const [businessName, setBusinessName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<{ businessName?: string; email?: string; password?: string; general?: string }>({});
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const next: typeof errors = {};
    if (businessName.trim().length < 2) next.businessName = 'Enter your business name.';
    if (!isValidEmail(email)) next.email = 'Enter a valid email address.';
    if (password.length < 8) next.password = 'Password must be at least 8 characters';
    if (Object.keys(next).length > 0) {
      setErrors(next);
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      const res = await api.signup(businessName, email, password);
      onCreated(res.rawApiKey);
    } catch (err) {
      setErrors({ general: err instanceof Error ? err.message : 'Could not create account.' });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      <TestModeBanner />
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-2">
        <div className="hidden lg:flex flex-col justify-between bg-[#F9FAFE] p-12 border-r border-[#DDE3F0]">
          <PayLiteLogo />
          <div className="max-w-md space-y-6">
            <h1 className="text-[40px] font-extrabold tracking-tight text-[#0F172A] leading-[1.08]">
              Payments your customers can trust.
            </h1>
            <p className="text-sm text-[#475569] leading-relaxed">
              Start accepting payments in under five minutes. Every payment link is safe to refresh, double-click, and retry without ever charging twice.
            </p>
            <ArchitecturalVaultVisual />
          </div>
          <p className="text-xs text-[#64748B]">Instant settlement · INR only</p>
        </div>

        <div className="flex items-center justify-center p-6 sm:p-12">
          <form onSubmit={handleSubmit} className="paylite-card w-full max-w-md p-8 space-y-5" noValidate>
            <div className="lg:hidden mb-2">
              <PayLiteLogo />
            </div>
            <div>
              <h2 className="text-2xl font-bold text-[#0F172A]">Create your account</h2>
              <p className="mt-1 text-sm text-[#475569]">
                Set up your merchant console for your store.
              </p>
            </div>

            <div>
              <label htmlFor="signup-business" className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                Business name
              </label>
              <input
                id="signup-business"
                type="text"
                value={businessName}
                onChange={(e) => setBusinessName(e.target.value)}
                placeholder="Lotus Books"
                className={`w-full rounded-lg border bg-white px-3.5 py-2.5 text-sm text-[#0F172A] ${
                  errors.businessName ? 'border-[#DC2626]' : 'border-[#D4DBE9]'
                }`}
              />
              {errors.businessName && <p className="mt-1 text-xs font-medium text-[#B91C1C]">{errors.businessName}</p>}
            </div>

            <div>
              <label htmlFor="signup-email" className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                Email
              </label>
              <input
                id="signup-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@store.in"
                className={`w-full rounded-lg border bg-white px-3.5 py-2.5 text-sm text-[#0F172A] ${
                  errors.email ? 'border-[#DC2626]' : 'border-[#D4DBE9]'
                }`}
              />
              {errors.email && <p className="mt-1 text-xs font-medium text-[#B91C1C]">{errors.email}</p>}
            </div>

            <div>
              <label htmlFor="signup-password" className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                Password
              </label>
              <input
                id="signup-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 8 characters"
                className={`w-full rounded-lg border bg-white px-3.5 py-2.5 text-sm text-[#0F172A] ${
                  errors.password ? 'border-[#DC2626]' : 'border-[#D4DBE9]'
                }`}
              />
              {errors.password && <p className="mt-1 text-xs font-medium text-[#B91C1C]">{errors.password}</p>}
            </div>

            {errors.general && (
              <p className="text-xs font-medium text-[#B91C1C]" role="alert">
                {errors.general}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="paylite-btn-primary w-full rounded-lg py-2.5 text-sm font-semibold cursor-pointer"
            >
              {submitting ? 'Creating account…' : 'Create account'}
            </button>

            <p className="text-center text-xs text-[#64748B]">
              Already have an account?{' '}
              <button type="button" onClick={onGoLogin} className="font-semibold text-[#3D52A0] hover:underline cursor-pointer">
                Log in
              </button>
            </p>
          </form>
        </div>
      </div>
    </div>
  );
}

export function OnboardingView({
  initialApiKey,
  onOpenCheckout,
  onFinish,
}: {
  initialApiKey?: string | null;
  onOpenCheckout: (token: string) => void;
  onFinish: () => void;
}) {
  const [step, setStep] = useState(1);
  const [apiKey, setApiKey] = useState<string | null>(initialApiKey || null);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [generatingKey, setGeneratingKey] = useState(false);
  const [savedConfirmed, setSavedConfirmed] = useState(false);
  const [orderId, setOrderId] = useState(`ORD-${Math.floor(2000 + Math.random() * 7000)}`);
  const [amount, setAmount] = useState('499.00');
  const [linkError, setLinkError] = useState<string | null>(null);
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [creatingLink, setCreatingLink] = useState(false);

  const handleGenerateKey = async () => {
    setKeyError(null);
    setGeneratingKey(true);
    try {
      const res = await api.createApiKey();
      setApiKey(res.rawKey);
      setSavedConfirmed(false);
    } catch (err) {
      setKeyError(err instanceof Error ? err.message : 'Could not create API key.');
    } finally {
      setGeneratingKey(false);
    }
  };

  const handleCreateFirstLink = async () => {
    setLinkError(null);
    const parsed = parseRupeesToPaise(amount);
    if (!parsed.ok) {
      setLinkError(parsed.error);
      return;
    }
    setCreatingLink(true);
    try {
      const res = await api.createLink({
        orderId: orderId.trim(),
        amountPaise: parsed.paise,
        expiresHours: 24,
      });
      setCreatedToken(res.link.token);
      setStep(3);
    } catch (err) {
      setLinkError(err instanceof Error ? err.message : 'Could not create link.');
    } finally {
      setCreatingLink(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      <TestModeBanner />
      <div className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-xl space-y-5">
          <div className="flex items-center justify-between">
            <PayLiteLogo size="sm" />
            <span className="text-xs font-medium text-[#475569]">Step {step} of 3</span>
          </div>

          <div className="grid grid-cols-3 gap-2" aria-hidden="true">
            {[1, 2, 3].map((n) => (
              <div
                key={n}
                className={`h-1.5 rounded-full transition-colors ${
                  n <= step ? 'bg-[#3D52A0]' : 'bg-[#D4DBE9]'
                }`}
              />
            ))}
          </div>

          <div className="paylite-card p-7 space-y-6">
            {step === 1 && (
              <>
                <div>
                  <h1 className="text-xl font-bold text-[#0F172A]">Your test API key</h1>
                  <p className="mt-1.5 text-sm text-[#475569]">
                    Save this key in your backend environment. We show it once and store only its hash.
                  </p>
                </div>

                {apiKey ? (
                  <>
                    <div className="flex items-center justify-between gap-3 rounded-xl bg-[#EDE8F5]/80 border border-[#E0DBEE] px-4 py-3">
                      <code className="font-mono text-xs text-[#0F172A] truncate">{apiKey}</code>
                      <CopyButton value={apiKey} label="Copy" />
                    </div>

                    <label className="flex items-center gap-2.5 text-sm text-[#0F172A] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={savedConfirmed}
                        onChange={(e) => setSavedConfirmed(e.target.checked)}
                        className="h-4 w-4 accent-[#3D52A0] cursor-pointer"
                      />
                      I have saved it
                    </label>
                  </>
                ) : (
                  <div className="rounded-xl bg-[#F6F5FB] border border-[#DDE3F0] p-4 space-y-3">
                    <p className="text-xs text-[#475569]">
                      Generate a new test API key to show once here, or create one later in the Developers tab.
                    </p>
                    <button
                      type="button"
                      disabled={generatingKey}
                      onClick={() => void handleGenerateKey()}
                      className="paylite-btn-primary rounded-lg px-4 py-2 text-xs font-semibold cursor-pointer"
                    >
                      {generatingKey ? 'Generating…' : 'Generate test API key'}
                    </button>
                    {keyError && (
                      <p className="text-xs font-medium text-[#B91C1C]" role="alert">
                        {keyError}
                      </p>
                    )}
                  </div>
                )}

                <div className="flex items-center justify-between pt-4 border-t border-[#E5E8F2]">
                  <button
                    type="button"
                    onClick={onFinish}
                    className="rounded-lg border border-[#D4DBE9] bg-white px-4 py-2 text-sm font-medium text-[#475569] hover:bg-[#F4F2FA] cursor-pointer"
                  >
                    Skip to console
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(apiKey && !savedConfirmed)}
                    onClick={() => setStep(2)}
                    className="paylite-btn-primary rounded-lg px-5 py-2 text-sm font-semibold cursor-pointer"
                  >
                    Continue
                  </button>
                </div>
              </>
            )}

            {step === 2 && (
              <>
                <div>
                  <h1 className="text-xl font-bold text-[#0F172A]">Create your first payment link</h1>
                  <p className="mt-1.5 text-sm text-[#475569]">
                    Fix an order ID and rupee amount to generate a double-click-safe checkout page.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="ob-order" className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                      Order ID
                    </label>
                    <input
                      id="ob-order"
                      type="text"
                      value={orderId}
                      onChange={(e) => setOrderId(e.target.value)}
                      className="w-full rounded-lg border border-[#D4DBE9] bg-white px-3.5 py-2.5 text-sm text-[#0F172A]"
                    />
                  </div>
                  <div>
                    <label htmlFor="ob-amount" className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                      Amount in rupees
                    </label>
                    <input
                      id="ob-amount"
                      type="text"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      className="w-full rounded-lg border border-[#D4DBE9] bg-white px-3.5 py-2.5 text-sm text-[#0F172A] money-tabular"
                    />
                  </div>
                </div>

                {linkError && <p className="text-xs font-medium text-[#B91C1C]">{linkError}</p>}

                <div className="flex items-center justify-between pt-4 border-t border-[#E5E8F2]">
                  <button
                    type="button"
                    onClick={() => setStep(1)}
                    className="rounded-lg border border-[#D4DBE9] bg-white px-4 py-2 text-sm font-medium text-[#0F172A] hover:bg-[#F4F2FA] cursor-pointer"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    disabled={creatingLink}
                    onClick={() => void handleCreateFirstLink()}
                    className="paylite-btn-primary rounded-lg px-5 py-2 text-sm font-semibold cursor-pointer"
                  >
                    {creatingLink ? 'Creating…' : 'Create & continue'}
                  </button>
                </div>
              </>
            )}

            {step === 3 && (
              <>
                <div>
                  <h1 className="text-xl font-bold text-[#0F172A]">Try your checkout link</h1>
                  <p className="mt-1.5 text-sm text-[#475569]">
                    Open your hosted checkout and pay using <code className="font-mono font-semibold text-[#3D52A0]">success@paylite</code> (or test <code className="font-mono">silent@paylite</code>).
                  </p>
                </div>

                <div className="flex flex-col sm:flex-row gap-3">
                  {createdToken && (
                    <button
                      type="button"
                      onClick={() => onOpenCheckout(createdToken)}
                      className="paylite-btn-primary flex-1 rounded-lg py-2.5 text-sm font-semibold cursor-pointer"
                    >
                      Open checkout
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onFinish}
                    className="flex-1 rounded-lg border border-[#D4DBE9] bg-white py-2.5 text-sm font-semibold text-[#0F172A] hover:bg-[#F4F2FA] cursor-pointer"
                  >
                    Go to console
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
