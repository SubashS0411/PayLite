import { CheckCircle2, Circle, Clock, Flag, XCircle } from 'lucide-react';
import type { PaymentLinkState, PaymentStatus } from '../core/types';

export function PaymentStatusBadge({ status, needsReview }: { status: PaymentStatus; needsReview?: boolean }) {
  if (needsReview) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-[#E9D5FF] bg-[#FAF5FF] px-2.5 py-0.5 text-xs font-medium text-[#7E22CE] whitespace-nowrap">
        <Flag className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Needs review
      </span>
    );
  }
  switch (status) {
    case 'SUCCEEDED':
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#BBF7D0] bg-[#F0FDF4] px-2.5 py-0.5 text-xs font-medium text-[#15803D] whitespace-nowrap">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Succeeded
        </span>
      );
    case 'PENDING':
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#FDE68A] bg-[#FFFBEB] px-2.5 py-0.5 text-xs font-medium text-[#B45309] whitespace-nowrap">
          <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Pending
        </span>
      );
    case 'FAILED':
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#FECACA] bg-[#FEF2F2] px-2.5 py-0.5 text-xs font-medium text-[#B91C1C] whitespace-nowrap">
          <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Failed
        </span>
      );
    case 'CREATED':
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#CBD5E1] bg-[#F8FAFC] px-2.5 py-0.5 text-xs font-medium text-[#475569] whitespace-nowrap">
          <Circle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Created
        </span>
      );
  }
}

export function NeedsReviewBadge() {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-[#E9D5FF] bg-[#FAF5FF] px-2.5 py-0.5 text-xs font-medium text-[#7E22CE] whitespace-nowrap">
      <Flag className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      Needs review
    </span>
  );
}

export function LinkStateBadge({ state }: { state: PaymentLinkState }) {
  switch (state) {
    case 'PAID':
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#BBF7D0] bg-[#F0FDF4] px-2.5 py-0.5 text-xs font-medium text-[#15803D] whitespace-nowrap">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Paid
        </span>
      );
    case 'PAYMENT_IN_PROGRESS':
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#FDE68A] bg-[#FFFBEB] px-2.5 py-0.5 text-xs font-medium text-[#B45309] whitespace-nowrap">
          <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Payment in progress
        </span>
      );
    case 'EXPIRED':
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#FECACA] bg-[#FEF2F2] px-2.5 py-0.5 text-xs font-medium text-[#B91C1C] whitespace-nowrap">
          <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Expired
        </span>
      );
    case 'UNPAID':
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#CBD5E1] bg-[#F8FAFC] px-2.5 py-0.5 text-xs font-medium text-[#475569] whitespace-nowrap">
          <Circle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Unpaid
        </span>
      );
  }
}
