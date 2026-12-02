// src/delivery/delivery.module.ts
import { Module } from '@nestjs/common';
import { CircuitBreakerService } from './circuit-breaker/circuit-breaker.service';
import { RetryWorkerService } from './retry/retry-worker.service';
import { Msg91Provider } from './providers/sms/msg91.provider';
import { TwilioProvider } from './providers/sms/twilio.provider';
import { TermiiProvider } from './providers/sms/termii.provider';
import { NodemailerProvider } from './providers/email/nodemailer.provider';
import { BrevoProvider } from './providers/email/brevo.provider';
import {
  EMAIL_PROVIDER,
  emailProviderFactory,
} from './providers/email/email-provider';
import { FcmProvider } from './providers/push/fcm.provider';
import { WhatsAppProvider } from './providers/whatsapp/whatsapp-cloud.provider';
import { InAppProvider } from './providers/inapp/inapp.provider';
import { DeliveryService } from './delivery.service';
import { DispatchService } from './dispatch/dispatch.service';
import { DeliveryWorkerService } from './workers/delivery-worker.service';
import { ComplianceModule } from '../compliance/compliance.module';
import { DashboardModule } from '../dashboard/dashboard.module';

@Module({
  imports: [ComplianceModule, DashboardModule],
  providers: [
    CircuitBreakerService,
    RetryWorkerService,
    Msg91Provider,
    TwilioProvider,
    TermiiProvider,
    NodemailerProvider,
    BrevoProvider,
    emailProviderFactory,
    FcmProvider,
    WhatsAppProvider,
    InAppProvider,
    DeliveryService,
    DispatchService,
    DeliveryWorkerService,
  ],
  exports: [
    DeliveryService,
    DispatchService,
    CircuitBreakerService,
    RetryWorkerService,
    // Needed by OtpService (src/auth/otp.service.ts), which sends the OTP
    // directly through a provider rather than through the full send pipeline.
    Msg91Provider,
    TermiiProvider,
    TwilioProvider,
    EMAIL_PROVIDER,
  ],
})
export class DeliveryModule {}
