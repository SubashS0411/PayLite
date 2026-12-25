import test from 'node:test';
import assert from 'node:assert/strict';
import { computeDailyTrends, formatShortRupeeAxis } from './analytics.ts';

test('computeDailyTrends returns ordered daily buckets and sums succeeded volume in integer paise', () => {
  const nowMs = Date.UTC(2026, 11, 25, 12, 0, 0); // 2026-12-25
  const points = computeDailyTrends(
    [
      { createdAt: '2026-12-25T08:00:00.000Z', status: 'SUCCEEDED', amountPaise: 49900 },
      { createdAt: '2026-12-25T09:00:00.000Z', status: 'SUCCEEDED', amountPaise: 125000 },
      { createdAt: '2026-12-25T10:00:00.000Z', status: 'FAILED', amountPaise: 65000 },
      { createdAt: '2026-12-25T11:00:00.000Z', status: 'PENDING', amountPaise: 85000 },
      { createdAt: '2026-12-23T15:00:00.000Z', status: 'SUCCEEDED', amountPaise: 300000 },
      { createdAt: '2026-12-22T06:00:00.000Z', status: 'PENDING', amountPaise: 10000 },
      { createdAt: '2026-12-01T00:00:00.000Z', status: 'SUCCEEDED', amountPaise: 999900 }, // out of range
    ],
    7,
    nowMs,
  );

  assert.equal(points.length, 7);
  assert.equal(points[0].dateKey, '2026-12-19');
  assert.equal(points[6].dateKey, '2026-12-25');

  const today = points[6];
  assert.equal(today.volumePaise, 174900);
  assert.equal(today.volumeRupees, 1749);
  assert.equal(today.totalCount, 4);
  assert.equal(today.succeededCount, 2);
  assert.equal(today.failedCount, 1);
  assert.equal(today.pendingCount, 1);
  assert.equal(today.successRatePct, 66.7);

  const dec23 = points.find((p) => p.dateKey === '2026-12-23')!;
  assert.equal(dec23.volumePaise, 300000);
  assert.equal(dec23.successRatePct, 100);

  // Pending-only day has no finalized payments so success rate is null
  const dec22 = points.find((p) => p.dateKey === '2026-12-22')!;
  assert.equal(dec22.volumePaise, 0);
  assert.equal(dec22.pendingCount, 1);
  assert.equal(dec22.successRatePct, null);

  // Empty day has zero volume and null success rate
  const dec19 = points[0];
  assert.equal(dec19.totalCount, 0);
  assert.equal(dec19.volumePaise, 0);
  assert.equal(dec19.successRatePct, null);
});

test('formatShortRupeeAxis formats zero, thousands, and lakhs concisely', () => {
  assert.equal(formatShortRupeeAxis(0), '₹0');
  assert.equal(formatShortRupeeAxis(500), '₹500');
  assert.equal(formatShortRupeeAxis(15000), '₹15k');
  assert.equal(formatShortRupeeAxis(12500), '₹12.5k');
  assert.equal(formatShortRupeeAxis(150000), '₹1.5L');
});
