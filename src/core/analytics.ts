import type { DailyTrendPoint, Payment } from './types.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

const dayLabelFormatter = new Intl.DateTimeFormat('en-IN', {
  day: '2-digit',
  month: 'short',
  timeZone: 'UTC',
});

export function toUtcDateKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatShortRupeeAxis(rupees: number): string {
  if (rupees === 0) return '₹0';
  if (rupees >= 100_000) {
    const lakhs = rupees / 100_000;
    return `₹${Number.isInteger(lakhs) ? lakhs : lakhs.toFixed(1)}L`;
  }
  if (rupees >= 1_000) {
    const k = rupees / 1_000;
    return `₹${Number.isInteger(k) ? k : k.toFixed(1)}k`;
  }
  return `₹${Math.round(rupees)}`;
}

/**
 * Aggregates payments into chronological daily buckets with integer-paise
 * transaction volume (SUCCEEDED payments) and finalized success rate (%).
 */
export function computeDailyTrends(
  payments: ReadonlyArray<Pick<Payment, 'createdAt' | 'status' | 'amountPaise'>>,
  days = 7,
  nowMs = Date.now(),
): DailyTrendPoint[] {
  const safeDays = Math.max(1, Math.min(90, Math.floor(days)));
  const nowDate = new Date(nowMs);
  const todayUtcStart = Date.UTC(
    nowDate.getUTCFullYear(),
    nowDate.getUTCMonth(),
    nowDate.getUTCDate(),
  );

  const buckets = new Map<string, DailyTrendPoint>();
  const orderedKeys: string[] = [];

  for (let i = safeDays - 1; i >= 0; i--) {
    const bucketMs = todayUtcStart - i * DAY_MS;
    const key = toUtcDateKey(bucketMs);
    orderedKeys.push(key);
    buckets.set(key, {
      dateKey: key,
      label: dayLabelFormatter.format(new Date(bucketMs)),
      volumePaise: 0,
      volumeRupees: 0,
      totalCount: 0,
      succeededCount: 0,
      failedCount: 0,
      pendingCount: 0,
      successRatePct: null,
    });
  }

  for (const p of payments) {
    const createdMs = Date.parse(p.createdAt);
    if (!Number.isFinite(createdMs)) continue;
    const bucket = buckets.get(toUtcDateKey(createdMs));
    if (!bucket) continue;

    bucket.totalCount += 1;
    if (p.status === 'SUCCEEDED') {
      bucket.succeededCount += 1;
      bucket.volumePaise += p.amountPaise;
    } else if (p.status === 'FAILED') {
      bucket.failedCount += 1;
    } else if (p.status === 'PENDING') {
      bucket.pendingCount += 1;
    }
  }

  return orderedKeys.map((key) => {
    const bucket = buckets.get(key)!;
    const finalized = bucket.succeededCount + bucket.failedCount;
    return {
      ...bucket,
      volumeRupees: bucket.volumePaise / 100,
      successRatePct:
        finalized === 0 ? null : Math.round((bucket.succeededCount / finalized) * 1000) / 10,
    };
  });
}
