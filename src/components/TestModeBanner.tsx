import { Info } from 'lucide-react';

export function TestModeBanner({ className = '' }: { className?: string }) {
  return (
    <div
      role="status"
      className={`w-full border-b border-[#FDE68A] bg-[#FFFBEB] px-4 py-1.5 text-center text-xs font-semibold text-[#92400E] ${className}`}
    >
      <span className="inline-flex items-center justify-center gap-1.5">
        <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Test mode: no real money
      </span>
    </div>
  );
}
