import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { DailyTrendPoint } from '../core/types';
import { formatShortRupeeAxis } from '../core/analytics';
import { formatINR } from '../core/money';

interface TooltipPayloadItem {
  payload?: DailyTrendPoint;
}

function DailyTrendTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: TooltipPayloadItem[];
}) {
  if (!active || !payload || payload.length === 0 || !payload[0].payload) {
    return null;
  }
  const point = payload[0].payload;
  const fullDate = new Date(`${point.dateKey}T00:00:00.000Z`).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });

  return (
    <div className="rounded-xl border border-[#D4DBE9] bg-white px-3.5 py-2.5 shadow-lg text-xs">
      <div className="font-semibold text-[#0F172A] pb-1.5 mb-1.5 border-b border-[#EEF1F8]">
        {fullDate}
      </div>
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-5">
          <span className="inline-flex items-center gap-1.5 text-[#475569]">
            <span className="h-2 w-2 rounded-full bg-[#3D52A0]" aria-hidden="true" />
            Volume
          </span>
          <span className="font-semibold text-[#0F172A] money-tabular">
            {formatINR(point.volumePaise)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-5">
          <span className="inline-flex items-center gap-1.5 text-[#475569]">
            <span className="h-2 w-2 rounded-full bg-[#15803D]" aria-hidden="true" />
            Success rate
          </span>
          <span className="font-semibold text-[#0F172A] money-tabular">
            {point.successRatePct === null ? '—' : `${point.successRatePct.toFixed(1)}%`}
          </span>
        </div>
      </div>
      <div className="mt-2 pt-1.5 border-t border-[#EEF1F8] text-[11px] text-[#64748B] money-tabular">
        {point.succeededCount} succeeded · {point.failedCount} failed · {point.pendingCount} pending
      </div>
    </div>
  );
}

export function DailyTrendChart({ data }: { data: DailyTrendPoint[] }) {
  const hasAnyActivity = data.some((d) => d.totalCount > 0);
  const totalVolumePaise = data.reduce((sum, d) => sum + d.volumePaise, 0);
  const totalSucceeded = data.reduce((sum, d) => sum + d.succeededCount, 0);
  const totalFailed = data.reduce((sum, d) => sum + d.failedCount, 0);
  const totalFinalized = totalSucceeded + totalFailed;
  const periodRate =
    totalFinalized === 0 ? null : Math.round((totalSucceeded / totalFinalized) * 1000) / 10;

  return (
    <section className="paylite-card p-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-[#0F172A]">
            Daily volume &amp; success rate
          </h2>
          <p className="text-xs text-[#64748B] mt-0.5 money-tabular">
            Last {data.length} days · {formatINR(totalVolumePaise)} settled
            {periodRate !== null ? ` · ${periodRate.toFixed(1)}% finalized success` : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-4 text-xs text-[#475569]">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-4 rounded-full bg-[#3D52A0]" aria-hidden="true" />
            Volume (₹)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="w-4 border-t-2 border-dashed border-[#15803D]"
              aria-hidden="true"
            />
            Success rate (%)
          </span>
        </div>
      </div>

      {!hasAnyActivity ? (
        <div className="mt-6 flex h-[240px] flex-col items-center justify-center rounded-xl border border-[#E7E5F2] bg-[#F6F5FB] text-center px-4">
          <p className="text-sm font-semibold text-[#0F172A]">No daily trend data yet</p>
          <p className="mt-1 text-xs text-[#64748B]">
            Volume and success rate appear once payments are created.
          </p>
        </div>
      ) : (
        <div className="mt-5 h-[260px] w-full min-w-0">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 16, right: 8, left: 0, bottom: 2 }}>
              <CartesianGrid
                strokeDasharray="3 3"
                vertical={false}
                stroke="#E6EAF4"
              />
              <XAxis
                dataKey="label"
                axisLine={false}
                tickLine={false}
                tick={{ fill: '#64748B', fontSize: 11 }}
                dy={8}
              />
              <YAxis
                yAxisId="volume"
                orientation="left"
                axisLine={false}
                tickLine={false}
                width={54}
                tickFormatter={formatShortRupeeAxis}
                tick={{ fill: '#64748B', fontSize: 11 }}
              />
              <YAxis
                yAxisId="rate"
                orientation="right"
                domain={[0, 100]}
                ticks={[0, 25, 50, 75, 100]}
                axisLine={false}
                tickLine={false}
                width={42}
                tickFormatter={(v: number) => `${v}%`}
                tick={{ fill: '#64748B', fontSize: 11 }}
              />
              <Tooltip content={<DailyTrendTooltip />} />
              <Line
                yAxisId="volume"
                type="monotone"
                dataKey="volumeRupees"
                name="Volume"
                stroke="#3D52A0"
                strokeWidth={2.5}
                isAnimationActive={false}
                dot={{ r: 3.5, fill: '#3D52A0', stroke: '#FFFFFF', strokeWidth: 2 }}
                activeDot={{ r: 5.5, fill: '#3D52A0', stroke: '#FFFFFF', strokeWidth: 2 }}
              />
              <Line
                yAxisId="rate"
                type="monotone"
                dataKey="successRatePct"
                name="Success rate"
                stroke="#15803D"
                strokeWidth={2.25}
                strokeDasharray="5 4"
                connectNulls
                isAnimationActive={false}
                dot={{ r: 3.5, fill: '#15803D', stroke: '#FFFFFF', strokeWidth: 2 }}
                activeDot={{ r: 5.5, fill: '#15803D', stroke: '#FFFFFF', strokeWidth: 2 }}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  );
}
