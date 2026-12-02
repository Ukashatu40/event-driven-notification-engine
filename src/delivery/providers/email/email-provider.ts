// src/delivery/providers/email/email-provider.ts
import { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { IDeliveryProvider } from '../delivery-provider.interface';
import { BrevoProvider } from './brevo.provider';
import { NodemailerProvider } from './nodemailer.provider';

/** Injection token for "the email provider", whichever one is active. */
export const EMAIL_PROVIDER = Symbol('EMAIL_PROVIDER');

/**
 * Brevo's HTTPS API when BREVO_API_KEY is set (production, and any host that
 * blocks SMTP ports), otherwise nodemailer (local dev: an Ethereal test account, or SMTP_*).
 *
 * One provider, no failover chain: both paths end at the same Brevo account,
 * and on a host that blocks SMTP a nodemailer fallback could only add a 10s
 * timeout to every failed send.
 */
export const emailProviderFactory: Provider = {
  provide: EMAIL_PROVIDER,
  inject: [ConfigService, BrevoProvider, NodemailerProvider],
  useFactory: (
    config: ConfigService,
    brevo: BrevoProvider,
    nodemailer: NodemailerProvider,
  ): IDeliveryProvider =>
    config.get<string>('BREVO_API_KEY') ? brevo : nodemailer,
};
