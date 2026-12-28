import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, ExternalLink, RefreshCw } from 'lucide-react';
import { api } from '../api/client';
import type { PaymentLink } from '../core/types';
import { formatINR, parseRupeesToPaise } from '../core/money';
import { isValidOrderId } from '../core/validation';
import { LinkStateBadge } from '../components/StatusBadge';
import { CopyButton } from '../components/CopyButton';
import { QrCodeBox } from '../components/QrCodeBox';

export function PaymentLinksView({ onOpenCheckout }: { onOpenCheckout: (token: string) => void }) {
  const [links, setLinks] = useState<PaymentLink[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [orderId, setOrderId] = useState('');
  const [amountInput, setAmountInput] = useState('499.00');
  const [expiresHours, setExpiresHours] = useState('24');
  const [orderError, setOrderError] = useState<string | null>(null);
  const [amountError, setAmountError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [latestLink, setLatestLink] = useState<PaymentLink | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await api.listLinks();
      setLinks(res.links);
      setLatestLink((prev) => prev ?? res.links[0] ?? null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not load payment links.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setOrderError(null);
    setAmountError(null);

    const trimmedOrder = orderId.trim();
    if (!isValidOrderId(trimmedOrder)) {
      setOrderError('Order ID must be 3–64 letters, numbers, hyphens, or underscores.');
      return;
    }

    const parsed = parseRupeesToPaise(amountInput);
    if (!parsed.ok) {
      setAmountError(parsed.error);
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.createLink({
        orderId: trimmedOrder,
        amountPaise: parsed.paise,
        expiresHours: Number(expiresHours),
      });
      setLatestLink(res.link);
      setLinks((prev) => [res.link, ...prev]);
      setOrderId('');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not create link.';
      if (msg.toLowerCase().includes('order')) {
        setOrderError(msg);
      } else {
        setAmountError(msg);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-7">
      <div>
        <h1 className="text-[28px] font-bold tracking-tight text-[#0F172A] leading-tight">
          Payment links
        </h1>
      </div>

      {/* Top Row: New Link Form + Latest Link QR */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        <form onSubmit={handleCreate} className="paylite-card p-6 lg:col-span-8 flex flex-col justify-between" noValidate>
          <div>
            <h2 className="text-base font-semibold text-[#0F172A]">New link</h2>
            <div className="mt-5 grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label htmlFor="link-order-id" className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                  Order ID
                </label>
                <input
                  id="link-order-id"
                  type="text"
                  value={orderId}
                  onChange={(e) => {
                    setOrderId(e.target.value);
                    if (orderError) setOrderError(null);
                  }}
                  placeholder="ORD-1050"
                  aria-invalid={Boolean(orderError)}
                  className={`w-full rounded-lg border px-3 py-2 text-sm text-[#0F172A] bg-white ${
                    orderError ? 'border-[#DC2626]' : 'border-[#D4DBE9]'
                  }`}
                />
                {orderError && (
                  <p className="mt-1.5 text-xs font-medium text-[#B91C1C]" role="alert">
                    {orderError}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="link-amount" className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                  Amount in rupees
                </label>
                <input
                  id="link-amount"
                  type="text"
                  inputMode="decimal"
                  value={amountInput}
                  onChange={(e) => {
                    setAmountInput(e.target.value);
                    if (amountError) setAmountError(null);
                  }}
                  placeholder="499.00"
                  aria-invalid={Boolean(amountError)}
                  className={`w-full rounded-lg border px-3 py-2 text-sm text-[#0F172A] money-tabular bg-white ${
                    amountError ? 'border-[#DC2626]' : 'border-[#D4DBE9]'
                  }`}
                />
                {amountError ? (
                  <p className="mt-1.5 text-xs font-medium text-[#B91C1C]" role="alert">
                    {amountError}
                  </p>
                ) : (
                  <p className="mt-1.5 text-xs text-[#64748B]">₹1.00 to ₹1,00,000.00</p>
                )}
              </div>

              <div>
                <label htmlFor="link-expiry" className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                  Expires in
                </label>
                <select
                  id="link-expiry"
                  value={expiresHours}
                  onChange={(e) => setExpiresHours(e.target.value)}
                  className="w-full rounded-lg border border-[#D4DBE9] bg-white px-3 py-2 text-sm text-[#0F172A]"
                >
                  <option value="1">1 hour</option>
                  <option value="24">24 hours</option>
                  <option value="72">3 days</option>
                  <option value="168">7 days</option>
                </select>
              </div>
            </div>
          </div>

          <div className="mt-6 flex justify-end">
            <button
              type="submit"
              disabled={submitting}
              className="paylite-btn-primary rounded-lg px-5 py-2.5 text-sm font-semibold whitespace-nowrap cursor-pointer"
            >
              {submitting ? 'Creating…' : 'Create link'}
            </button>
          </div>
        </form>

        <section className="paylite-card p-6 lg:col-span-4 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-[#0F172A]">Latest link</h2>
            {latestLink && (
              <span className="text-xs font-semibold text-[#15803D]">Ready to share</span>
            )}
          </div>

          {latestLink ? (
            <div className="mt-4 space-y-4">
              <div className="flex justify-center rounded-xl bg-[#F4F5FA] border border-[#E4E7F2] py-4">
                <QrCodeBox value={`${window.location.origin}/checkout/${latestLink.token}`} size={132} />
              </div>

              <div className="flex items-center gap-2">
                <code className="flex-1 min-w-0 truncate rounded-lg bg-[#EDE8F5]/75 border border-[#E4E1F0] px-2.5 py-2 font-mono text-xs text-[#0F172A]">
                  {`/checkout/${latestLink.token}`}
                </code>
                <CopyButton value={`${window.location.origin}/checkout/${latestLink.token}`} label="Copy" />
              </div>

              <button
                type="button"
                onClick={() => onOpenCheckout(latestLink.token)}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-[#D4DBE9] bg-white px-3 py-2 text-xs font-semibold text-[#3D52A0] hover:bg-[#F4F2FA] transition-colors cursor-pointer"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Open checkout for {latestLink.orderId}
              </button>
            </div>
          ) : (
            <div className="py-10 text-center text-xs text-[#64748B]">
              Create a payment link to generate its QR code.
            </div>
          )}
        </section>
      </div>

      {/* All Payment Links Table */}
      <section className="space-y-3">
        <h2 className="text-base font-semibold text-[#0F172A]">All payment links</h2>
        <div className="paylite-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#EDE8F5]/75 border-b border-[#DDE3F0] text-xs font-medium text-[#475569]">
                  <th className="py-3 pl-5 pr-3">Order ID</th>
                  <th className="py-3 px-3 text-right">Amount</th>
                  <th className="py-3 px-3">State</th>
                  <th className="py-3 px-3">Created</th>
                  <th className="py-3 pl-3 pr-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAEDF5] text-sm">
                {loadError ? (
                  <tr>
                    <td colSpan={5} className="p-8 text-center">
                      <AlertTriangle className="mx-auto h-6 w-6 text-[#B91C1C]" />
                      <p className="mt-2 text-sm font-semibold text-[#0F172A]">{loadError}</p>
                      <button
                        type="button"
                        onClick={() => void load()}
                        className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-[#DDE3F0] bg-white px-3.5 py-1.5 text-xs font-medium text-[#0F172A] hover:bg-[#F4F2FA] cursor-pointer"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        Reload
                      </button>
                    </td>
                  </tr>
                ) : loading && links.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="p-6 text-center text-xs text-[#64748B]">
                      Loading links…
                    </td>
                  </tr>
                ) : links.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="p-10 text-center">
                      <p className="text-sm font-semibold text-[#0F172A]">No payment links yet</p>
                      <p className="mt-1 text-xs text-[#64748B]">
                        Use the New link form above to create your first double-click-safe checkout link.
                      </p>
                    </td>
                  </tr>
                ) : (
                  links.map((link) => (
                    <tr key={link.token} className="hover:bg-[#F5F6FC] transition-colors">
                      <td className="py-3 pl-5 pr-3 font-semibold text-[#0F172A] whitespace-nowrap">
                        {link.orderId}
                      </td>
                      <td className="py-3 px-3 text-right font-semibold text-[#0F172A] money-tabular whitespace-nowrap">
                        {formatINR(link.amountPaise)}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <LinkStateBadge state={link.state} />
                      </td>
                      <td className="py-3 px-3 text-xs text-[#475569] money-tabular whitespace-nowrap">
                        {new Date(link.createdAt).toLocaleString('en-IN', {
                          day: '2-digit',
                          month: 'short',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </td>
                      <td className="py-3 pl-3 pr-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onOpenCheckout(link.token)}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#DDE3F0] bg-white px-2.5 py-1.5 text-xs font-medium text-[#3D52A0] hover:bg-[#F4F2FA] cursor-pointer"
                          >
                            <ExternalLink className="h-3 w-3" />
                            Open
                          </button>
                          <CopyButton
                            value={`${window.location.origin}/checkout/${link.token}`}
                            label="Copy"
                            className="px-2.5"
                          />
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  );
}
