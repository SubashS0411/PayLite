import {
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  Download,
  Flag,
  Lock,
  ShieldCheck,
  Smartphone,
  Webhook,
} from 'lucide-react';
import { PayLiteLogo, ShieldMedallion } from '../components/BrandMark';
import { PayLiteHero3D } from '../components/PayLiteHero3D';
import { TestModeBanner } from '../components/TestModeBanner';

export function HomeView({
  onNavigate,
  onOpenCheckout,
}: {
  onNavigate: (href: string) => void;
  onOpenCheckout: (token: string) => void;
}) {
  return (
    <div className="min-h-screen bg-[#ECEFF9] text-[#0F172A]">
      {/* Clean 3-Zone Top Navigation */}
      <header className="sticky top-0 z-40 border-b border-[#D6DDF0] bg-[#F4F5FC]">
        <div className="mx-auto flex h-16 max-w-[1360px] items-center justify-between gap-6 px-5 sm:px-8">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="shrink-0 focus:outline-none"
          >
            <PayLiteLogo />
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-[#475569]" aria-label="Homepage navigation">
            <a
              href="/overview"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/overview');
              }}
              className="hover:text-[#0F172A] transition-colors whitespace-nowrap"
            >
              Console
            </a>
            <a
              href="/payments"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/payments');
              }}
              className="hover:text-[#0F172A] transition-colors whitespace-nowrap"
            >
              Payments
            </a>
            <a
              href="/proof-lab"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/proof-lab');
              }}
              className="hover:text-[#0F172A] transition-colors whitespace-nowrap"
            >
              Proof lab
            </a>
            <a
              href="/simulator"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/simulator');
              }}
              className="hover:text-[#0F172A] transition-colors whitespace-nowrap"
            >
              Bank simulator
            </a>
          </nav>

          <button
            type="button"
            onClick={() => onNavigate('/overview')}
            className="paylite-btn-primary inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-semibold whitespace-nowrap shrink-0 cursor-pointer"
          >
            Open console
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </header>

      <TestModeBanner />

      {/* Atmospheric Hero with Seamless Interactive 3D Diorama */}
      <section
        className="relative overflow-hidden border-b border-[#C5D1EC]"
        style={{
          background: 'linear-gradient(180deg, #F0F2FB 0%, #E8ECF8 100%)',
        }}
      >
        <div className="mx-auto max-w-[1360px] px-5 pt-7 sm:px-8 sm:pt-9">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 pb-5">
            <div className="max-w-3xl">
              <h1
                className="text-[clamp(3.1rem,7.8vw,6.2rem)] font-light tracking-[-0.05em] text-[#17213E] leading-[0.9]"
                style={{ textWrap: 'balance' }}
              >
                PAYLITE
                <span className="block font-semibold tracking-[-0.035em] text-[#3D52A0] text-[clamp(1.65rem,3vw,2.55rem)] mt-2">
                  Never charged twice.
                </span>
              </h1>
            </div>

            <div className="max-w-md lg:pb-1">
              <p className="text-sm sm:text-[15px] leading-relaxed text-[#3F4D6B]">
                UPI-style payment reliability for small Indian merchants. Built around idempotent constraints, signed webhooks, and live 100-request burst proof.
              </p>
              <div className="mt-4 flex flex-wrap sm:flex-nowrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => onNavigate('/overview')}
                  className="paylite-btn-primary inline-flex items-center gap-2 rounded-lg px-5 py-2.5 text-sm font-semibold whitespace-nowrap cursor-pointer"
                >
                  Open console
                  <ArrowRight className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('/proof-lab')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#BCC8E5] bg-white px-4 py-2.5 text-sm font-semibold text-[#2F428A] hover:bg-[#F5F7FD] transition-colors whitespace-nowrap cursor-pointer"
                >
                  Run 100-request proof
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Full-Width Unobstructed 3D Stepped Plinth Diorama */}
        <div className="mx-auto max-w-[1600px]">
          <PayLiteHero3D className="h-[440px] sm:h-[520px] lg:h-[560px]" />
        </div>
      </section>

      {/* Promise Metrics Band */}
      <section className="border-b border-[#D5DDF0] bg-white">
        <div className="mx-auto max-w-[1280px] px-5 py-10 sm:px-8">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-8">
            <div>
              <div className="text-3xl sm:text-4xl font-bold tracking-tight text-[#3D52A0] money-tabular">1</div>
              <div className="mt-1.5 text-sm font-semibold text-[#0F172A]">Max bank debits per order</div>
              <div className="mt-0.5 text-xs text-[#64748B]">Enforced by unique key &amp; order constraints</div>
            </div>
            <div>
              <div className="text-3xl sm:text-4xl font-bold tracking-tight text-[#3D52A0] money-tabular">0</div>
              <div className="mt-1.5 text-sm font-semibold text-[#0F172A]">Timeouts marked as failed</div>
              <div className="mt-0.5 text-xs text-[#64748B]">Only an explicit bank decline sets Failed</div>
            </div>
            <div>
              <div className="text-3xl sm:text-4xl font-bold tracking-tight text-[#3D52A0] money-tabular">100×</div>
              <div className="mt-1.5 text-sm font-semibold text-[#0F172A]">Concurrent burst verified</div>
              <div className="mt-0.5 text-xs text-[#64748B]">1 payment, 1 bank call, 99 replays</div>
            </div>
            <div>
              <div className="text-3xl sm:text-4xl font-bold tracking-tight text-[#3D52A0] money-tabular">₹1–₹1L</div>
              <div className="mt-1.5 text-sm font-semibold text-[#0F172A]">Whole-paise precision</div>
              <div className="mt-0.5 text-xs text-[#64748B]">Zero floating-point math across the stack</div>
            </div>
          </div>
        </div>
      </section>

      {/* Asymmetric Architectural Bento Capabilities */}
      <section className="mx-auto max-w-[1280px] px-5 py-16 sm:px-8 sm:py-20">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-10">
          <div>
            <h2 className="text-2xl sm:text-[32px] font-bold tracking-tight text-[#0F172A]">
              Engineered for the moment a bank goes silent
            </h2>
            <p className="mt-2 max-w-2xl text-sm sm:text-[15px] text-[#475569]">
              Every screen in the PayLite console maps directly to a reliability rule — from atomic payment creation to signed callback verification and one-click CSV reconciliation.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-5">
          {/* Card 1: Large Proof Lab */}
          <button
            type="button"
            onClick={() => onNavigate('/proof-lab')}
            className="paylite-card group md:col-span-7 p-7 text-left hover:border-[#7091E6] transition-all cursor-pointer flex flex-col justify-between"
          >
            <div>
              <div className="flex items-center justify-between">
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[#EDE8F5] text-[#3D52A0]">
                  <ShieldCheck className="h-5 w-5" />
                </span>
                <ArrowUpRight className="h-5 w-5 text-[#64748B] group-hover:text-[#3D52A0] transition-colors" />
              </div>
              <h3 className="mt-5 text-xl font-bold text-[#0F172A]">Live Proof Lab</h3>
              <p className="mt-2 text-sm leading-relaxed text-[#475569] max-w-lg">
                Fire 100 identical payment requests simultaneously against the real API port, simulate silent banks, dropped packets, and duplicate webhooks — then verify 1 debit on screen.
              </p>
            </div>
            <div className="mt-6 grid grid-cols-10 gap-1.5" aria-hidden="true">
              {Array.from({ length: 20 }, (_, i) => (
                <div
                  key={i}
                  className={`h-4 rounded ${i === 0 ? 'bg-[#3D52A0]' : 'bg-[#22C55E]'}`}
                />
              ))}
            </div>
            <div className="mt-3 flex items-center justify-between text-xs font-mono text-[#475569]">
              <span>1× 201 Created · 99× 200 Idempotent-Replayed</span>
              <span className="font-semibold text-[#15803D]">PASS</span>
            </div>
          </button>

          {/* Card 2: CSV Reconciliation Export */}
          <button
            type="button"
            onClick={() => onNavigate('/payments')}
            className="paylite-card group md:col-span-5 p-7 text-left hover:border-[#7091E6] transition-all cursor-pointer flex flex-col justify-between"
          >
            <div>
              <div className="flex items-center justify-between">
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[#E8EEFA] text-[#3D52A0]">
                  <Download className="h-5 w-5" />
                </span>
                <ArrowUpRight className="h-5 w-5 text-[#64748B] group-hover:text-[#3D52A0] transition-colors" />
              </div>
              <h3 className="mt-5 text-xl font-bold text-[#0F172A]">Reconciliation CSV Export</h3>
              <p className="mt-2 text-sm leading-relaxed text-[#475569]">
                Export filtered payments with idempotency keys, bank request counts, debit references, webhook verification totals, and review notes in a clean spreadsheet-safe CSV.
              </p>
            </div>
            <div className="mt-6 rounded-lg border border-[#DDE3F0] bg-[#F7F8FD] px-3.5 py-2.5 font-mono text-[11px] text-[#334155]">
              paylite-reconciliation.csv · 18 columns · RFC 4180
            </div>
          </button>

          {/* Card 3: Review Queue */}
          <button
            type="button"
            onClick={() => onNavigate('/review')}
            className="paylite-card group md:col-span-4 p-6 text-left hover:border-[#7091E6] transition-all cursor-pointer flex flex-col justify-between"
          >
            <div>
              <div className="flex items-center justify-between">
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[#F3E8FF] text-[#7E22CE]">
                  <Flag className="h-5 w-5" />
                </span>
                <ArrowUpRight className="h-5 w-5 text-[#64748B] group-hover:text-[#3D52A0] transition-colors" />
              </div>
              <h3 className="mt-4 text-lg font-bold text-[#0F172A]">Contradiction review queue</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-[#475569]">
                When a bank approves first and declines later, PayLite preserves the recorded status and surfaces both payloads side by side.
              </p>
            </div>
          </button>

          {/* Card 4: Signed Webhooks */}
          <button
            type="button"
            onClick={() => onNavigate('/developers')}
            className="paylite-card group md:col-span-4 p-6 text-left hover:border-[#7091E6] transition-all cursor-pointer flex flex-col justify-between"
          >
            <div>
              <div className="flex items-center justify-between">
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[#E8F7EE] text-[#15803D]">
                  <Webhook className="h-5 w-5" />
                </span>
                <ArrowUpRight className="h-5 w-5 text-[#64748B] group-hover:text-[#3D52A0] transition-colors" />
              </div>
              <h3 className="mt-4 text-lg font-bold text-[#0F172A]">Signed HMAC webhooks</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-[#475569]">
                Constant-time signature checks over raw request bytes, 5-minute replay protection, and duplicate event deduplication.
              </p>
            </div>
          </button>

          {/* Card 5: Atomic State Machine */}
          <button
            type="button"
            onClick={() => onNavigate('/overview')}
            className="paylite-card group md:col-span-4 p-6 text-left hover:border-[#7091E6] transition-all cursor-pointer flex flex-col justify-between"
          >
            <div>
              <div className="flex items-center justify-between">
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[#EEF2FA] text-[#3D52A0]">
                  <Lock className="h-5 w-5" />
                </span>
                <ArrowUpRight className="h-5 w-5 text-[#64748B] group-hover:text-[#3D52A0] transition-colors" />
              </div>
              <h3 className="mt-4 text-lg font-bold text-[#0F172A]">Strict 4-state lifecycle</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-[#475569]">
                Created → Pending → Succeeded or Failed. Only 4 of 16 state-event pairs succeed; conditional updates lock out race conditions.
              </p>
            </div>
          </button>
        </div>
      </section>

      {/* Hosted Checkout Preview Band */}
      <section className="mx-auto max-w-[1280px] px-5 pb-20 sm:px-8">
        <div
          className="rounded-2xl border border-[#C9D3EC] p-8 sm:p-12 grid grid-cols-1 lg:grid-cols-12 gap-8 items-center"
          style={{
            background: 'linear-gradient(135deg, #FFFFFF 0%, #F1F3FC 55%, #DDE4F7 100%)',
          }}
        >
          <div className="lg:col-span-7">
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#0F172A]">
              Try double-tapping a live checkout link
            </h2>
            <p className="mt-3 text-sm sm:text-[15px] leading-relaxed text-[#475569] max-w-xl">
              Open the mobile-first Hosted Checkout as a customer of Lotus Books. Use payer IDs like <span className="font-mono text-[#2F428A]">silent@paylite</span>, <span className="font-mono text-[#2F428A]">slow@paylite</span>, or <span className="font-mono text-[#2F428A]">flip@paylite</span> to watch recovery happen in real time.
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => onOpenCheckout('lnk_84c1a9f2')}
                className="paylite-btn-primary inline-flex items-center gap-2 rounded-lg px-5 py-2.5 text-sm font-semibold cursor-pointer"
              >
                <Smartphone className="h-4 w-4" />
                Open hosted checkout
              </button>
              <button
                type="button"
                onClick={() => onNavigate('/links')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#C6D1EC] bg-white px-4 py-2.5 text-sm font-semibold text-[#2F428A] hover:bg-[#F5F7FD] cursor-pointer"
              >
                Manage payment links
              </button>
            </div>
          </div>

          <div className="lg:col-span-5 flex justify-center lg:justify-end">
            <div className="w-full max-w-[300px] rounded-2xl border border-[#CBD5EC] bg-white p-6 shadow-md text-center">
              <ShieldMedallion />
              <div className="mt-3 text-sm font-semibold text-[#0F172A]">Lotus Books</div>
              <div className="mt-0.5 font-mono text-xs text-[#64748B]">ORD-1043</div>
              <div className="mt-2.5 text-3xl font-bold tracking-tight text-[#0F172A] money-tabular">
                ₹1,199.00
              </div>
              <div className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-[#BBF7D0] bg-[#F0FDF4] px-3 py-1 text-xs font-semibold text-[#15803D]">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Refresh &amp; double-click safe
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Quiet Editorial Footer */}
      <footer className="border-t border-[#D5DDF0] bg-[#F6F7FC]">
        <div className="mx-auto flex flex-col sm:flex-row max-w-[1280px] items-center justify-between gap-4 px-5 py-7 sm:px-8 text-xs text-[#64748B]">
          <div className="flex items-center gap-3">
            <PayLiteLogo size="sm" />
            <span>Idempotent UPI-style payments for small merchants</span>
          </div>
          <div className="flex flex-wrap items-center gap-5 font-medium text-[#475569]">
            <button type="button" onClick={() => onNavigate('/overview')} className="hover:text-[#0F172A] cursor-pointer">
              Overview
            </button>
            <button type="button" onClick={() => onNavigate('/payments')} className="hover:text-[#0F172A] cursor-pointer">
              Payments
            </button>
            <button type="button" onClick={() => onNavigate('/proof-lab')} className="hover:text-[#0F172A] cursor-pointer">
              Proof lab
            </button>
            <button type="button" onClick={() => onNavigate('/simulator')} className="hover:text-[#0F172A] cursor-pointer">
              Bank simulator
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
