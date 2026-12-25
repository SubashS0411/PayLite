import type { PaymentStatus } from './types.ts';

export interface ReconciliationRow {
  paymentId: string;
  orderId: string;
  idempotencyKey: string;
  amountPaise: number;
  currency: string;
  payerVpa: string;
  status: PaymentStatus;
  needsReview: boolean;
  reviewReason: string | null;
  debitRef: string | null;
  bankRequests: number;
  debitsCount: number;
  checkCount: number;
  webhookCount: number;
  verifiedWebhookCount: number;
  createdAt: string;
  updatedAt: string;
}

const FORMULA_PREFIX = /^[=+\-@\t\r]/;

/**
 * Escapes a single CSV field per RFC 4180 and neutralizes spreadsheet
 * formula injection by prefixing risky leading characters with a single quote.
 */
export function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (typeof value === 'string' && FORMULA_PREFIX.test(str)) {
    str = `'${str}`;
  }
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Formats integer paise as an exact decimal INR string (e.g. 49900 -> "499.00")
 * using integer division/remainder only — never floating-point arithmetic.
 */
export function paiseToDecimalString(paise: number): string {
  const safe = Number.isInteger(paise) ? paise : Math.trunc(paise);
  const abs = Math.abs(safe);
  const rupees = Math.floor(abs / 100);
  const rem = String(abs % 100).padStart(2, '0');
  return `${safe < 0 ? '-' : ''}${rupees}.${rem}`;
}

export const RECONCILIATION_HEADERS = [
  'Payment ID',
  'Order ID',
  'Idempotency Key',
  'Amount (INR)',
  'Amount (Paise)',
  'Currency',
  'Payer ID',
  'Status',
  'Needs Review',
  'Review Reason',
  'Bank Debit Ref',
  'Bank Requests',
  'Debits Count',
  'Status Checks',
  'Webhooks Received',
  'Verified Webhooks',
  'Created At',
  'Updated At',
] as const;

export function buildReconciliationCsv(rows: ReconciliationRow[]): string {
  const lines: string[] = [RECONCILIATION_HEADERS.map((h) => escapeCsvCell(h)).join(',')];
  for (const row of rows) {
    lines.push(
      [
        row.paymentId,
        row.orderId,
        row.idempotencyKey,
        paiseToDecimalString(row.amountPaise),
        row.amountPaise,
        row.currency,
        row.payerVpa,
        row.status,
        row.needsReview ? 'Yes' : 'No',
        row.reviewReason ?? '',
        row.debitRef ?? '',
        row.bankRequests,
        row.debitsCount,
        row.checkCount,
        row.webhookCount,
        row.verifiedWebhookCount,
        row.createdAt,
        row.updatedAt,
      ]
        .map((cell) => escapeCsvCell(cell))
        .join(','),
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}

export function buildCsvFilename(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `paylite-reconciliation-${y}-${m}-${d}.csv`;
}
