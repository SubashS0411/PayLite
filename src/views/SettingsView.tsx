import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronRight,
  ExternalLink,
  RotateCcw,
} from 'lucide-react';
import { api } from '../api/client';
import {
  CHECKOUT_THEME_PRESETS,
  DEFAULT_CHECKOUT_ACCENT,
  getAccessibleButtonPalette,
  normalizeHexColor,
} from '../core/theme';
import { ShieldMedallion } from '../components/BrandMark';

export function SettingsView({
  onOpenCheckout,
  onNavigate,
}: {
  onOpenCheckout: (token: string) => void;
  onNavigate: (href: string) => void;
}) {
  const [merchantName, setMerchantName] = useState('Lotus Books');
  const [savedHex, setSavedHex] = useState(DEFAULT_CHECKOUT_ACCENT);
  const [draftInput, setDraftInput] = useState(DEFAULT_CHECKOUT_ACCENT);
  const [previewToken, setPreviewToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [settingsRes, linksRes] = await Promise.all([
        api.getSettings(),
        api.listLinks().catch(() => ({ links: [] })),
      ]);
      const accent = settingsRes.theme?.accentColor || DEFAULT_CHECKOUT_ACCENT;
      setMerchantName(settingsRes.merchant?.name || 'Lotus Books');
      setSavedHex(accent);
      setDraftInput(accent);
      const unpaid = linksRes.links.find((l) => l.state === 'UNPAID') || linksRes.links[0];
      setPreviewToken(unpaid ? unpaid.token : null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not load merchant settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const parsed = normalizeHexColor(draftInput);
  const effectiveHex = parsed.ok ? parsed.hex : savedHex;
  const palette = getAccessibleButtonPalette(effectiveHex);
  const isDirty = parsed.ok && parsed.hex !== savedHex;
  const isDefault = parsed.ok && parsed.hex === DEFAULT_CHECKOUT_ACCENT;
  const inkLabel = palette.textColor === '#FFFFFF' ? 'White text' : 'Dark ink';
  const passesAA = palette.contrast >= 4.5;

  const selectColor = (hex: string) => {
    setDraftInput(hex.toUpperCase());
    setSaveMessage(null);
    setSaveError(null);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!parsed.ok || saving) return;
    setSaving(true);
    setSaveMessage(null);
    setSaveError(null);
    try {
      const res = await api.updateCheckoutTheme(parsed.hex);
      setSavedHex(res.theme.accentColor);
      setDraftInput(res.theme.accentColor);
      setSaveMessage('Hosted checkout theme saved.');
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not save theme.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">Settings</h1>
          <p className="mt-1 text-sm text-[#475569]">
            Customize the primary accent color customers see on your hosted checkout page.
          </p>
        </div>
        {previewToken ? (
          <button
            type="button"
            onClick={() => onOpenCheckout(previewToken)}
            className="inline-flex items-center gap-1.5 self-start sm:self-auto rounded-lg border border-[#D4DBE9] bg-white px-3.5 py-2 text-sm font-medium text-[#0F172A] hover:bg-[#F4F2FA] transition-colors cursor-pointer"
          >
            Open live checkout
            <ExternalLink className="h-3.5 w-3.5 text-[#64748B]" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onNavigate('/links')}
            className="inline-flex items-center gap-1.5 self-start sm:self-auto rounded-lg border border-[#D4DBE9] bg-white px-3.5 py-2 text-sm font-medium text-[#0F172A] hover:bg-[#F4F2FA] transition-colors cursor-pointer"
          >
            Create payment link
          </button>
        )}
      </div>

      {loading ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 paylite-card p-6 space-y-5 animate-pulse">
            <div className="h-5 w-48 rounded bg-[#E6EAF4]" />
            <div className="grid grid-cols-4 gap-3">
              {Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="h-12 rounded-xl bg-[#EEF1F8]" />
              ))}
            </div>
            <div className="h-10 w-full rounded-lg bg-[#EEF1F8]" />
          </div>
          <div className="lg:col-span-5 paylite-card p-6 space-y-4 animate-pulse">
            <div className="mx-auto h-16 w-16 rounded-2xl bg-[#EEF1F8]" />
            <div className="mx-auto h-6 w-32 rounded bg-[#E6EAF4]" />
            <div className="h-44 rounded-xl bg-[#F4F2FA]" />
          </div>
        </div>
      ) : loadError ? (
        <div className="paylite-card p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="h-5 w-5 text-[#B91C1C] shrink-0 mt-0.5" />
            <div>
              <div className="text-sm font-semibold text-[#0F172A]">Could not load settings</div>
              <p className="text-sm text-[#475569] mt-0.5">{loadError}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            className="rounded-lg border border-[#D4DBE9] bg-white px-4 py-2 text-sm font-semibold text-[#0F172A] hover:bg-[#F4F2FA] cursor-pointer"
          >
            Reload
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left: Theme Picker Form */}
          <form onSubmit={handleSave} className="lg:col-span-7 paylite-card p-6 space-y-6">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-[#0F172A]">Checkout accent color</h2>
                <p className="mt-0.5 text-sm text-[#475569]">
                  Applies to the shield badge, primary Pay button, and checkout highlights.
                </p>
              </div>
              <span className="font-mono text-xs font-medium text-[#475569] bg-[#F3F1FA] border border-[#E2E6F2] rounded-md px-2 py-1 shrink-0">
                {savedHex}
              </span>
            </div>

            {/* Curated Swatches */}
            <div>
              <div className="text-xs font-semibold uppercase tracking-wider text-[#64748B] mb-3">
                Presets
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5" role="group" aria-label="Accent color presets">
                {CHECKOUT_THEME_PRESETS.map((preset) => {
                  const selected = parsed.ok && parsed.hex === preset.hex;
                  const swatchPalette = getAccessibleButtonPalette(preset.hex);
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => selectColor(preset.hex)}
                      aria-pressed={selected}
                      aria-label={`${preset.name} (${preset.hex})`}
                      className={`group flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-all cursor-pointer ${
                        selected
                          ? 'border-[#0F172A] bg-[#F6F7FB] ring-2 ring-[#0F172A]/10'
                          : 'border-[#DDE3F0] bg-white hover:border-[#B6C2DC] hover:bg-[#FAFBFD]'
                      }`}
                    >
                      <span
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-black/10"
                        style={{ backgroundColor: preset.hex, color: swatchPalette.textColor }}
                      >
                        {selected && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-xs font-semibold text-[#0F172A]">
                          {preset.name.replace(/^PayLite /, '')}
                        </span>
                        <span className="block font-mono text-[11px] text-[#64748B]">
                          {preset.hex}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Custom Color Input */}
            <div className="space-y-2 border-t border-[#E8ECF5] pt-5">
              <label htmlFor="custom-accent-hex" className="block text-sm font-semibold text-[#0F172A]">
                Custom hex color
              </label>
              <div className="flex items-center gap-3">
                <label className="relative flex h-10 w-12 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-lg border border-[#CBD5E1] bg-white shadow-xs">
                  <input
                    type="color"
                    value={effectiveHex}
                    onChange={(e) => selectColor(e.target.value)}
                    aria-label="Pick custom accent color"
                    className="absolute -inset-2 h-14 w-16 cursor-pointer border-0 bg-transparent p-0"
                  />
                </label>
                <input
                  id="custom-accent-hex"
                  type="text"
                  value={draftInput}
                  onChange={(e) => {
                    setDraftInput(e.target.value);
                    setSaveMessage(null);
                    setSaveError(null);
                  }}
                  placeholder="#3D52A0"
                  maxLength={7}
                  spellCheck={false}
                  autoComplete="off"
                  className={`w-full max-w-[180px] rounded-lg border bg-white px-3 py-2 font-mono text-sm text-[#0F172A] placeholder:text-[#64748B] ${
                    !parsed.ok ? 'border-[#DC2626]' : 'border-[#D4DBE9]'
                  }`}
                />
                <span
                  className="text-xs font-medium inline-flex items-center gap-1.5"
                  style={{ color: passesAA ? '#15803D' : '#B45309' }}
                >
                  {passesAA ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span className="money-tabular">
                    {inkLabel} · {palette.contrast.toFixed(2)}:1 {passesAA ? 'AA' : 'Low contrast'}
                  </span>
                </span>
              </div>
              {!parsed.ok && (
                <p className="text-xs font-medium text-[#B91C1C]" role="alert">
                  {parsed.error}
                </p>
              )}
              {parsed.ok && !passesAA && (
                <p className="text-xs text-[#92400E]">
                  This shade has lower contrast for button labels. Consider a slightly darker or brighter color.
                </p>
              )}
            </div>

            {/* Feedback Messages */}
            {saveMessage && (
              <div
                className="flex items-center gap-2 rounded-lg border border-[#BBF7D0] bg-[#F0FDF4] px-3.5 py-2.5 text-sm font-medium text-[#15803D]"
                role="status"
              >
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                {saveMessage}
              </div>
            )}
            {saveError && (
              <div
                className="flex items-center gap-2 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-sm font-medium text-[#B91C1C]"
                role="alert"
              >
                <AlertTriangle className="h-4 w-4 shrink-0" />
                {saveError}
              </div>
            )}

            {/* Actions */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#E8ECF5] pt-5">
              <button
                type="button"
                disabled={saving || isDefault}
                onClick={() => selectColor(DEFAULT_CHECKOUT_ACCENT)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4DBE9] bg-white px-3.5 py-2 text-sm font-medium text-[#334155] hover:bg-[#F4F2FA] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset to default
              </button>
              <button
                type="submit"
                disabled={!parsed.ok || saving || !isDirty}
                className="paylite-btn-primary rounded-lg px-5 py-2 text-sm font-semibold disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              >
                {saving ? 'Saving…' : 'Save theme'}
              </button>
            </div>
          </form>

          {/* Right: Live Hosted Checkout Preview */}
          <div className="lg:col-span-5 paylite-card p-6 space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-[#0F172A]">Live preview</h2>
              <span className="font-mono text-xs text-[#64748B]">{effectiveHex}</span>
            </div>

            <div className="rounded-2xl border border-[#DDE3F0] bg-gradient-to-b from-[#F8F9FD] to-[#EEF0F9] px-5 py-7">
              <div className="mx-auto max-w-[300px] space-y-5">
                <div className="text-center space-y-1.5">
                  <ShieldMedallion accentColor={effectiveHex} />
                  <div className="pt-1.5 text-sm font-bold text-[#0F172A]">{merchantName}</div>
                  <div className="text-[11px] text-[#475569]">
                    Order <span className="font-mono font-medium text-[#0F172A]">ORD-1043</span>
                  </div>
                  <div className="text-[28px] font-extrabold tracking-tight text-[#0F172A] money-tabular leading-none">
                    ₹1,199.00
                  </div>
                </div>

                <div className="rounded-xl border border-[#DDE3F0] bg-white p-4 space-y-3 shadow-xs">
                  <div>
                    <div className="text-xs font-semibold text-[#0F172A] mb-1.5">Your payer ID</div>
                    <div className="rounded-lg border border-[#D4DBE9] bg-white px-3 py-2 text-xs text-[#64748B]">
                      success@paylite
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 rounded-lg border border-[#E4E1F0] bg-[#F3F1FA] px-2.5 py-1.5 text-[11px] font-semibold text-[#334155]">
                    <ChevronRight className="h-3 w-3" />
                    Test IDs
                  </div>
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-hidden="true"
                    className="w-full rounded-xl border py-2.5 text-xs font-semibold money-tabular shadow-sm transition-colors duration-200 pointer-events-none"
                    style={{
                      background: `linear-gradient(180deg, ${palette.top} 0%, ${palette.bottom} 100%)`,
                      borderColor: palette.border,
                      color: palette.textColor,
                    }}
                  >
                    Pay ₹1,199.00
                  </button>
                  <p className="text-center text-[11px] text-[#64748B]">
                    Tapping twice will not charge you twice.
                  </p>
                </div>

                <p className="text-center text-[11px] text-[#64748B]">Powered by PayLite</p>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
