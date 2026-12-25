export const MIN_AMOUNT_PAISE = 100; // ₹1.00
export const MAX_AMOUNT_PAISE = 10_000_000; // ₹1,00,000.00

const inrFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const inrWholeFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

/**
 * Formats integer paise using Indian digit grouping (e.g. 12345678 -> "₹1,23,456.78").
 * Rejects non-integer paise inputs rather than rounding silently.
 */
export function formatINR(paise: number): string {
  if (!Number.isInteger(paise)) {
    throw new RangeError(`Expected integer paise, received ${String(paise)}`);
  }
  const negative = paise < 0;
  const abs = Math.abs(paise);
  const rupees = Math.trunc(abs / 100);
  const remPaise = abs % 100;
  const formattedRupees = inrWholeFormatter.format(rupees);
  const result = `${formattedRupees}.${String(remPaise).padStart(2, '0')}`;
  return negative ? `-${result}` : result;
}

/**
 * Converts a user-typed rupee string into integer paise without floating point math.
 * Accepts inputs like "499", "499.5", "499.50", "1,250.00".
 * Rejects more than 2 decimal places, negative signs, symbols other than commas, or out-of-range values.
 */
export function parseRupeesToPaise(raw: string): { ok: true; paise: number } | { ok: false; error: string } {
  const cleaned = raw.trim().replaceAll(',', '').replace(/^₹\s*/, '');
  if (cleaned.length === 0) {
    return { ok: false, error: 'Enter an amount in rupees.' };
  }
  if (!/^\d+(\.\d+)?$/.test(cleaned)) {
    return { ok: false, error: 'Enter a valid positive amount (up to 2 decimal places).' };
  }
  const parts = cleaned.split('.');
  const wholePart = parts[0];
  const fracPart = parts[1] ?? '';
  if (fracPart.length > 2) {
    return { ok: false, error: 'Amounts cannot have fractions of a paisa (max 2 decimal places).' };
  }
  const wholeNum = Number.parseInt(wholePart, 10);
  const fracPadded = fracPart.padEnd(2, '0');
  const fracNum = Number.parseInt(fracPadded, 10);
  const paise = wholeNum * 100 + fracNum;

  if (!Number.isSafeInteger(paise)) {
    return { ok: false, error: 'Amount is too large.' };
  }
  if (paise < MIN_AMOUNT_PAISE) {
    return { ok: false, error: `Minimum amount is ${formatINR(MIN_AMOUNT_PAISE)}.` };
  }
  if (paise > MAX_AMOUNT_PAISE) {
    return { ok: false, error: `Maximum amount is ${formatINR(MAX_AMOUNT_PAISE)}.` };
  }
  return { ok: true, paise };
}

/**
 * Validates that an API-supplied amountPaise value is strictly an integer in range.
 */
export function validateAmountPaise(value: unknown): { ok: true; paise: number } | { ok: false; error: string } {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { ok: false, error: 'amountPaise must be a finite integer.' };
  }
  if (!Number.isInteger(value)) {
    return { ok: false, error: 'amountPaise must be whole paise (no decimals allowed).' };
  }
  if (value < MIN_AMOUNT_PAISE || value > MAX_AMOUNT_PAISE) {
    return {
      ok: false,
      error: `amountPaise must be between ${MIN_AMOUNT_PAISE} and ${MAX_AMOUNT_PAISE} (${formatINR(MIN_AMOUNT_PAISE)} to ${formatINR(MAX_AMOUNT_PAISE)}).`,
    };
  }
  return { ok: true, paise: value };
}

export function formatINRCompact(paise: number): string {
  return inrFormatter.format(paise / 100);
}
