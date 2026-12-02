// src/delivery/workers/delivery-worker.service.ts
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { validate as isUuid } from 'uuid';
import { RabbitMQService } from '../../infrastructure/rabbitmq/rabbitmq.service';
import { DeliveryService } from '../delivery.service';
import { PreparedNotification } from '../providers/delivery-provider.interface';

interface QueueConfig {
  name: string;
  prefetch: number;
}

/**
 * Lists what is wrong with a queued payload, or returns [] when it has the
 * shape DispatchService.publish() produces. Anything else on a channel queue
 * was not published by the engine (a hand-published test message, another app
 * on the same exchange), and must not reach Prisma or a provider.
 */
export function payloadProblems(
  queueName: string,
  message: Record<string, unknown>,
): string[] {
  const problems: string[] = [];
  const uuidField = (key: string): void => {
    const v = message[key];
    if (typeof v !== 'string' || !isUuid(v)) problems.push(`${key} not a UUID`);
  };

  uuidField('notificationId');
  uuidField('userId');
  uuidField('correlationId');

  // DispatchService routes on `notifications.${channel}`, so the payload's
  // channel always matches the queue it arrived on.
  if (`notifications.${String(message['channel'])}` !== queueName) {
    problems.push(`channel does not match ${queueName}`);
  }
  if (typeof message['body'] !== 'string') problems.push('body not a string');
  if (!Number.isInteger(message['priority'])) {
    problems.push('priority not an integer');
  }

  return problems;
}

/**
 * Consumes the per-channel RabbitMQ queues and hands each message to
 * DeliveryService.process().
 *
 * Delivery is decoupled from event processing (no synchronous provider calls
 * in the ingestion path) so a slow provider can only back up its own channel
 * queue. Priority is honoured by the queues' x-max-priority.
 *
 * Ack semantics:
 *  - malformed payload   → nack without requeue → dead-letter, before any DB or
 *    provider call (see payloadProblems()).
 *  - process() resolved  → ack (delivered, retried later, blocked or dead-lettered
 *    — every outcome is persisted by DeliveryService).
 *  - process() threw     → nack without requeue → the queue's dead-letter exchange,
 *    so a poison message can never spin in a redelivery loop.
 *
 * Disable with DELIVERY_WORKERS_ENABLED=false (e.g. to run an API-only replica).
 */
@Injectable()
export class DeliveryWorkerService implements OnApplicationBootstrap {
  private readonly logger = new Logger(DeliveryWorkerService.name);

  constructor(
    private readonly rabbitmq: RabbitMQService,
    private readonly delivery: DeliveryService,
    private readonly config: ConfigService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (this.config.get<string>('DELIVERY_WORKERS_ENABLED') === 'false') {
      this.logger.warn(
        'Delivery workers disabled (DELIVERY_WORKERS_ENABLED=false)',
      );
      return;
    }

    const queues =
      this.config.get<Record<string, QueueConfig>>('rabbitmq.queues') ?? {};

    for (const [key, queue] of Object.entries(queues)) {
      // The retry queue is republished into the channel queues, not consumed here.
      if (key === 'retry') continue;

      await this.rabbitmq.consume(
        queue.name,
        queue.prefetch,
        (msg, ack, nack) => this.handle(queue.name, msg, ack, nack),
      );
    }
  }

  private async handle(
    queueName: string,
    message: Record<string, unknown>,
    ack: () => void,
    nack: (requeue?: boolean) => void,
  ): Promise<void> {
    const problems = payloadProblems(queueName, message);
    if (problems.length > 0) {
      // Field names only, never values: a body can hold an OTP.
      this.logger.error(
        `Malformed message on ${queueName} (${problems.join('; ')}); ` +
          `keys=[${Object.keys(message).join(',')}] — dead-lettered`,
      );
      nack(false);
      return;
    }

    try {
      await this.delivery.process(message as unknown as PreparedNotification);
      ack();
    } catch (err) {
      this.logger.error(
        `Delivery failed on ${queueName} for ${String(message['notificationId'])}: ` +
          `${(err as Error).message}`,
      );
      nack(false);
    }
  }
}
