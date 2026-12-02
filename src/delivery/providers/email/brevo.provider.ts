// src/delivery/providers/email/brevo.provider.ts
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  IDeliveryProvider,
  DeliveryResult,
  DeliveryStatus,
  ValidationResult,
  QuotaInfo,
  PreparedNotification,
} from '../delivery-provider.interface';

const BREVO_API = 'https://api.brevo.com/v3';
const TIMEOUT_MS = 10_000;

/**
 * Brevo transactional email over HTTPS
 * (https://developers.brevo.com/reference/sendtransacemail).
 *
 * Exists because SMTP is not always reachable: Render's free web services
 * block outbound ports 25/465/587, so nodemailer → Brevo's SMTP relay times
 * out there. The HTTPS API (port 443) is the same Brevo account, same
 * verified sender, different door. Chosen over nodemailer whenever
 * BREVO_API_KEY is set (see email-provider.ts).
 *
 * Two Brevo account settings can make sends fail even with a valid key:
 *  - the sender (SMTP_FROM) must be a verified sender or domain in Brevo;
 *  - Security → Authorized IPs, "Block unknown IP addresses": hosts like
 *    Render have changing outbound IPs, so leave it off or allow their ranges.
 */
@Injectable()
export class BrevoProvider implements IDeliveryProvider {
  readonly providerName = 'brevo';
  readonly channel = 'email';

  constructor(private readonly config: ConfigService) {}

  private get apiKey(): string {
    return this.config.get<string>('BREVO_API_KEY') ?? '';
  }

  async send(notification: PreparedNotification): Promise<DeliveryResult> {
    const start = Date.now();
    const subject =
      notification.subject ?? notification.title ?? 'Notification';

    try {
      const response = await fetch(`${BREVO_API}/smtp/email`, {
        method: 'POST',
        headers: {
          'api-key': this.apiKey,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          sender: {
            email:
              this.config.get<string>('SMTP_FROM') ?? 'noreply@wealthbridge.in',
            name: this.config.get<string>('app.name') ?? 'WealthBridge',
          },
          to: [{ email: notification.recipient }],
          subject,
          textContent: notification.body,
          // Brevo documents htmlContent as required without a templateId.
          htmlContent: BrevoProvider.toHtml(notification.body),
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });

      const data = (await response.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;

      if (!response.ok) {
        return {
          success: false,
          provider: this.providerName,
          latencyMs: Date.now() - start,
          // e.g. INVALID_PARAMETER / UNAUTHORIZED; the HTTP status goes in the
          // message, where classifyFailure() reads 400 → PERMANENT,
          // 401/403 → CONFIGURATION, 429/5xx → TRANSIENT.
          errorCode:
            typeof data['code'] === 'string'
              ? data['code'].toUpperCase()
              : `HTTP_${response.status}`,
          errorMessage: `HTTP ${response.status}: ${BrevoProvider.redactEmails(
            String(data['message'] ?? response.statusText),
          )}`,
        };
      }

      return {
        success: true,
        externalId: String(data['messageId'] ?? ''),
        provider: this.providerName,
        latencyMs: Date.now() - start,
        rawResponse: data,
      };
    } catch (err) {
      const timedOut = (err as Error).name === 'TimeoutError';
      return {
        success: false,
        provider: this.providerName,
        latencyMs: Date.now() - start,
        errorCode: timedOut ? 'TIMEOUT' : 'NETWORK_ERROR',
        errorMessage: timedOut
          ? `Brevo did not answer within ${TIMEOUT_MS / 1000}s`
          : (err as Error).message,
      };
    }
  }

  /** Plain text → minimal HTML: escaped, line breaks kept. */
  static toHtml(text: string): string {
    const escaped = text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
    return `<html><body><p>${escaped.replace(/\r?\n/g, '<br>')}</p></body></html>`;
  }

  /** Provider error text is persisted (failedReason, DLQ) — keep addresses out. */
  static redactEmails(text: string): string {
    return text.replace(/[^\s@<>"']+@[^\s@<>"']+/g, '[email]');
  }

  /** Delivery events arrive via Brevo webhooks, which are not wired up yet. */
  async getStatus(externalId: string): Promise<DeliveryStatus> {
    return {
      externalId,
      status: 'pending',
      updatedAt: new Date().toISOString(),
    };
  }

  async validateRecipient(email: string): Promise<ValidationResult> {
    const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
    return {
      valid,
      reason: valid ? undefined : 'Invalid email address format',
    };
  }

  /**
   * Remaining credits from GET /account. That endpoint is limited to about
   * 100 requests an hour, so this is for on-demand checks only, never polling.
   */
  async getQuota(): Promise<QuotaInfo> {
    const resetAt = new Date(Date.now() + 86_400_000).toISOString();
    try {
      const res = await fetch(`${BREVO_API}/account`, {
        headers: { 'api-key': this.apiKey, accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) return { remaining: 0, resetAt };
      const data = (await res.json()) as {
        plan?: { type?: string; credits?: number }[];
      };
      // `plan` lists the email plan and the SMS plan; we want email credits.
      const email = data.plan?.find((p) => p.type !== 'sms');
      return { remaining: email?.credits ?? 0, resetAt };
    } catch {
      return { remaining: 0, resetAt };
    }
  }

  /** True when the API key is accepted (same rate-limit caveat as getQuota). */
  async healthCheck(): Promise<boolean> {
    try {
      const res = await fetch(`${BREVO_API}/account`, {
        headers: { 'api-key': this.apiKey, accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return res.ok;
    } catch {
      return false;
    }
  }
}
