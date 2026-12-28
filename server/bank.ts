import crypto from 'node:crypto';
import type { BankOutcome, SimulatorConfig } from '../src/core/types.ts';

export interface BankDebitRecord {
  reference: string;
  amountPaise: number;
  payerVpa: string;
  outcome: 'APPROVED' | 'DECLINED';
  debitRef: string;
  createdAt: string;
}

export interface BankRequestLogEntry {
  id: string;
  reference: string;
  kind: 'DEBIT' | 'STATUS_CHECK';
  payerVpa: string;
  receivedAt: string;
}

export interface BankDebitResponse {
  status: 'APPROVED' | 'DECLINED' | 'TIMED_OUT' | 'LOST';
  debitRef?: string;
  duplicate?: boolean;
  reason?: string;
}

export interface BankStatusResponse {
  outcome: BankOutcome;
  debitRef?: string;
  amountPaise?: number;
}

export interface BankWebhookPayload {
  eventId: string;
  reference: string;
  outcome: 'APPROVED' | 'DECLINED';
  amountPaise: number;
  debitRef?: string;
  merchantId: string;
}

export type WebhookSender = (
  payload: BankWebhookPayload,
  options?: { overrideOutcome?: 'APPROVED' | 'DECLINED'; repeatCount?: number; eventId?: string },
) => Promise<void>;

export const DEFAULT_SIMULATOR_CONFIG: SimulatorConfig = {
  approvePct: 70,
  declinePct: 15,
  timeoutPct: 15,
  responseDelayMs: 250,
  webhookDelayMs: 1200,
  webhookRepeatCount: 1,
  sendContradictoryResult: false,
  neverSendWebhook: false,
  timingProfile: 'demo',
};

export function signWebhookBody(rawBody: string, timestamp: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
}

export class MockBankService {
  readonly debits = new Map<string, BankDebitRecord>();
  readonly requestLog: BankRequestLogEntry[] = [];
  readonly lostOnce = new Set<string>();
  config: SimulatorConfig = { ...DEFAULT_SIMULATOR_CONFIG };
  private webhookSender: WebhookSender | null = null;
  private rngState = 1337;

  setWebhookSender(sender: WebhookSender): void {
    this.webhookSender = sender;
  }

  getConfig(): SimulatorConfig {
    return { ...this.config };
  }

  updateConfig(partial: Partial<SimulatorConfig>): SimulatorConfig {
    const next: SimulatorConfig = {
      ...this.config,
      ...partial,
    };
    const pcts = [next.approvePct, next.declinePct, next.timeoutPct];
    if (pcts.some((v) => typeof v !== 'number' || !Number.isFinite(v) || !Number.isInteger(v) || v < 0 || v > 100)) {
      throw new Error('Approve, Decline, and Time out percentages must be whole numbers between 0 and 100.');
    }
    const total = next.approvePct + next.declinePct + next.timeoutPct;
    if (total !== 100) {
      throw new Error('Approve, Decline, and Time out percentages must total 100%.');
    }
    if (!Number.isFinite(next.responseDelayMs) || !Number.isFinite(next.webhookDelayMs) || !Number.isFinite(next.webhookRepeatCount)) {
      throw new Error('Simulator delays and repeat count must be finite numbers.');
    }
    next.responseDelayMs = Math.max(0, Math.min(5000, Math.round(next.responseDelayMs)));
    next.webhookDelayMs = Math.max(100, Math.min(10000, Math.round(next.webhookDelayMs)));
    next.webhookRepeatCount = Math.max(1, Math.min(10, Math.round(next.webhookRepeatCount)));
    if (next.timingProfile !== 'demo' && next.timingProfile !== 'upi') {
      throw new Error('timingProfile must be "demo" or "upi".');
    }
    this.config = next;
    return this.getConfig();
  }

  resetConfig(): SimulatorConfig {
    this.config = { ...DEFAULT_SIMULATOR_CONFIG };
    return this.getConfig();
  }

  countDebitRequestsForReference(reference: string): number {
    return this.requestLog.filter((r) => r.kind === 'DEBIT' && r.reference === reference).length;
  }

  countDebitsForReference(reference: string): number {
    const record = this.debits.get(reference);
    return record && record.outcome === 'APPROVED' ? 1 : 0;
  }

  private nextRandomPct(): number {
    // Simple deterministic LCG mixed lightly with entropy for realistic mix
    this.rngState = (this.rngState * 1664525 + 1013904223) % 4294967296;
    return (this.rngState / 4294967296) * 100;
  }

  private pickRandomOutcome(): 'APPROVED' | 'DECLINED' | 'TIMED_OUT' {
    const roll = this.nextRandomPct();
    if (roll < this.config.approvePct) return 'APPROVED';
    if (roll < this.config.approvePct + this.config.declinePct) return 'DECLINED';
    return 'TIMED_OUT';
  }

  private makeDebitRef(): string {
    return `bnk_${crypto.randomBytes(4).toString('hex')}`;
  }

  private scheduleWebhook(
    payload: BankWebhookPayload,
    delayMs: number,
    options?: { repeatCount?: number; eventId?: string },
  ): void {
    if (!this.webhookSender) return;
    if (this.config.neverSendWebhook) return;
    const sender = this.webhookSender;
    setTimeout(() => {
      void sender(payload, options);
    }, delayMs);
  }

  private delay(ms: number): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async debit(input: {
    reference: string;
    amountPaise: number;
    payerVpa: string;
    merchantId: string;
    fastProofMode?: boolean;
    suppressAutoWebhook?: boolean;
  }): Promise<BankDebitResponse> {
    const vpa = input.payerVpa.trim().toLowerCase();

    // Deterministic "lost@paylite": first request never reaches the bank!
    if (vpa === 'lost@paylite' && !this.lostOnce.has(input.reference)) {
      this.lostOnce.add(input.reference);
      await this.delay(input.fastProofMode ? 60 : Math.min(this.config.responseDelayMs, 350));
      return { status: 'LOST', reason: 'Network dropped before reaching bank.' };
    }

    // Record every request that actually arrives at the bank (duplicates included)
    this.requestLog.push({
      id: `breq_${crypto.randomBytes(4).toString('hex')}`,
      reference: input.reference,
      kind: 'DEBIT',
      payerVpa: vpa,
      receivedAt: new Date().toISOString(),
    });

    // Rule 6: Bank deduplicates strictly by reference (unique debit per reference)
    const existing = this.debits.get(input.reference);
    if (existing) {
      return {
        status: existing.outcome,
        debitRef: existing.debitRef,
        duplicate: true,
      };
    }

    const waitMs = input.fastProofMode ? 40 : Math.min(this.config.responseDelayMs, 800);
    await this.delay(waitMs);

    const debitRef = this.makeDebitRef();

    if (vpa === 'success@paylite') {
      this.debits.set(input.reference, {
        reference: input.reference,
        amountPaise: input.amountPaise,
        payerVpa: vpa,
        outcome: 'APPROVED',
        debitRef,
        createdAt: new Date().toISOString(),
      });
      if (this.config.sendContradictoryResult && !input.suppressAutoWebhook) {
        this.scheduleWebhook(
          {
            eventId: `evt_${crypto.randomBytes(4).toString('hex')}`,
            reference: input.reference,
            outcome: 'DECLINED',
            amountPaise: input.amountPaise,
            debitRef,
            merchantId: input.merchantId,
          },
          input.fastProofMode ? 80 : 600,
        );
      }
      return { status: 'APPROVED', debitRef };
    }

    if (vpa === 'decline@paylite') {
      this.debits.set(input.reference, {
        reference: input.reference,
        amountPaise: input.amountPaise,
        payerVpa: vpa,
        outcome: 'DECLINED',
        debitRef,
        createdAt: new Date().toISOString(),
      });
      return { status: 'DECLINED', debitRef, reason: 'Insufficient funds (test decline)' };
    }

    if (vpa === 'slow@paylite') {
      // Bank debits, sync call times out, then webhook arrives
      this.debits.set(input.reference, {
        reference: input.reference,
        amountPaise: input.amountPaise,
        payerVpa: vpa,
        outcome: 'APPROVED',
        debitRef,
        createdAt: new Date().toISOString(),
      });
      this.scheduleWebhook(
        {
          eventId: `evt_${crypto.randomBytes(4).toString('hex')}`,
          reference: input.reference,
          outcome: 'APPROVED',
          amountPaise: input.amountPaise,
          debitRef,
          merchantId: input.merchantId,
        },
        input.fastProofMode ? 120 : this.config.webhookDelayMs,
        { repeatCount: this.config.webhookRepeatCount },
      );
      return { status: 'TIMED_OUT', debitRef, reason: 'Bank read timed out after debiting' };
    }

    if (vpa === 'silent@paylite') {
      // Takes the money and never sends a webhook — retry worker must recover it!
      this.debits.set(input.reference, {
        reference: input.reference,
        amountPaise: input.amountPaise,
        payerVpa: vpa,
        outcome: 'APPROVED',
        debitRef,
        createdAt: new Date().toISOString(),
      });
      return { status: 'TIMED_OUT', debitRef, reason: 'Bank silent after debiting' };
    }

    if (vpa === 'lost@paylite') {
      // Second attempt (resent by worker with same reference) succeeds cleanly!
      this.debits.set(input.reference, {
        reference: input.reference,
        amountPaise: input.amountPaise,
        payerVpa: vpa,
        outcome: 'APPROVED',
        debitRef,
        createdAt: new Date().toISOString(),
      });
      return { status: 'APPROVED', debitRef };
    }

    if (vpa === 'repeat@paylite') {
      this.debits.set(input.reference, {
        reference: input.reference,
        amountPaise: input.amountPaise,
        payerVpa: vpa,
        outcome: 'APPROVED',
        debitRef,
        createdAt: new Date().toISOString(),
      });
      if (!input.suppressAutoWebhook) {
        const eventId = `evt_${crypto.randomBytes(4).toString('hex')}`;
        this.scheduleWebhook(
          {
            eventId,
            reference: input.reference,
            outcome: 'APPROVED',
            amountPaise: input.amountPaise,
            debitRef,
            merchantId: input.merchantId,
          },
          input.fastProofMode ? 60 : Math.min(this.config.webhookDelayMs, 500),
          { repeatCount: 5, eventId },
        );
      }
      return { status: 'TIMED_OUT', debitRef, reason: 'Awaiting repeated webhook callback' };
    }

    if (vpa === 'flip@paylite') {
      this.debits.set(input.reference, {
        reference: input.reference,
        amountPaise: input.amountPaise,
        payerVpa: vpa,
        outcome: 'APPROVED',
        debitRef,
        createdAt: new Date().toISOString(),
      });
      if (!input.suppressAutoWebhook) {
        this.scheduleWebhook(
          {
            eventId: `evt_${crypto.randomBytes(4).toString('hex')}`,
            reference: input.reference,
            outcome: 'DECLINED',
            amountPaise: input.amountPaise,
            debitRef,
            merchantId: input.merchantId,
          },
          input.fastProofMode ? 80 : Math.min(this.config.webhookDelayMs, 800),
        );
      }
      return { status: 'APPROVED', debitRef };
    }

    // Any other payer ID follows the random outcome mix from Bank Simulator
    const randomOutcome = this.pickRandomOutcome();
    if (randomOutcome === 'APPROVED') {
      this.debits.set(input.reference, {
        reference: input.reference,
        amountPaise: input.amountPaise,
        payerVpa: vpa,
        outcome: 'APPROVED',
        debitRef,
        createdAt: new Date().toISOString(),
      });
      if (this.config.sendContradictoryResult && !input.suppressAutoWebhook) {
        this.scheduleWebhook(
          {
            eventId: `evt_${crypto.randomBytes(4).toString('hex')}`,
            reference: input.reference,
            outcome: 'DECLINED',
            amountPaise: input.amountPaise,
            debitRef,
            merchantId: input.merchantId,
          },
          600,
        );
      } else if (this.config.webhookRepeatCount > 1) {
        this.scheduleWebhook(
          {
            eventId: `evt_${crypto.randomBytes(4).toString('hex')}`,
            reference: input.reference,
            outcome: 'APPROVED',
            amountPaise: input.amountPaise,
            debitRef,
            merchantId: input.merchantId,
          },
          this.config.webhookDelayMs,
          { repeatCount: this.config.webhookRepeatCount },
        );
      }
      return { status: 'APPROVED', debitRef };
    }

    if (randomOutcome === 'DECLINED') {
      this.debits.set(input.reference, {
        reference: input.reference,
        amountPaise: input.amountPaise,
        payerVpa: vpa,
        outcome: 'DECLINED',
        debitRef,
        createdAt: new Date().toISOString(),
      });
      return { status: 'DECLINED', debitRef, reason: 'Bank declined transaction' };
    }

    // Random timeout: bank actually approves behind the scenes & calls back later (or stays silent)
    this.debits.set(input.reference, {
      reference: input.reference,
      amountPaise: input.amountPaise,
      payerVpa: vpa,
      outcome: 'APPROVED',
      debitRef,
      createdAt: new Date().toISOString(),
    });
    this.scheduleWebhook(
      {
        eventId: `evt_${crypto.randomBytes(4).toString('hex')}`,
        reference: input.reference,
        outcome: 'APPROVED',
        amountPaise: input.amountPaise,
        debitRef,
        merchantId: input.merchantId,
      },
      this.config.webhookDelayMs,
      { repeatCount: this.config.webhookRepeatCount },
    );
    return { status: 'TIMED_OUT', debitRef, reason: 'Bank response timed out' };
  }

  async checkStatus(reference: string): Promise<BankStatusResponse> {
    this.requestLog.push({
      id: `breq_${crypto.randomBytes(4).toString('hex')}`,
      reference,
      kind: 'STATUS_CHECK',
      payerVpa: '',
      receivedAt: new Date().toISOString(),
    });
    const record = this.debits.get(reference);
    if (!record) {
      return { outcome: 'NOT_FOUND' };
    }
    return {
      outcome: record.outcome,
      debitRef: record.debitRef,
      amountPaise: record.amountPaise,
    };
  }
}
