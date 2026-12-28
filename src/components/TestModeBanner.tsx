import { Info } from 'lucide-react';
import { IS_MOCK_MODE } from '../api/client';

export function TestModeBanner({ className = '' }: { className?: string }) {
  return (
    <div
      role="status"
      className={`w-full border-b border-[#FDE68A] bg-[#FFFBEB] px-4 py-1.5 text-center text-xs font-semibold text-[#92400E] ${className}`}
    >
      <span className="inline-flex flex-wrap items-center justify-center gap-2">
        <span className="inline-flex items-center gap-1.5">
          <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Test mode: no real money
        </span>
        {IS_MOCK_MODE && (
          <span className="inline-flex items-center rounded-full border border-[#F59E0B] bg-white/80 px-2 py-0.5 text-[11px] font-bold text-[#92400E]">
            Simulated data
          </span>
        )}
      </span>
    </div>
  );
}
