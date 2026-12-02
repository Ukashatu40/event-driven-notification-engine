// tests/unit/delivery/delivery-worker.service.spec.ts
jest.mock('../../../src/infrastructure/database/prisma.service', () => ({
  PrismaService: class MockPrismaService {},
}));

import { DeliveryWorkerService } from '../../../src/delivery/workers/delivery-worker.service';

type Handler = (
  msg: Record<string, unknown>,
  ack: () => void,
  nack: (requeue?: boolean) => void,
) => Promise<void>;

describe('DeliveryWorkerService', () => {
  const consume = jest.fn();
  const process = jest.fn();
  const queues = {
    sms: { name: 'notifications.sms', prefetch: 50 },
    email: { name: 'notifications.email', prefetch: 100 },
    retry: { name: 'notifications.retry', prefetch: 20 },
  };
  const config = (extra: Record<string, unknown> = {}) => ({
    get: (k: string) => ({ 'rabbitmq.queues': queues, ...extra })[k],
  });

  const build = (extra?: Record<string, unknown>) =>
    new DeliveryWorkerService(
      { consume } as never,
      { process } as never,
      config(extra) as never,
    );

  beforeEach(() => jest.resetAllMocks());

  // The shape DispatchService.publish() puts on notifications.sms.
  const queued = {
    notificationId: '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b',
    userId: '0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d',
    correlationId: '1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e',
    channel: 'sms',
    recipient: 'user:0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d',
    body: 'hello',
    priority: 1,
  };

  it('consumes every channel queue but not the retry queue', async () => {
    await build().onApplicationBootstrap();
    expect(consume.mock.calls.map((c) => c[0])).toEqual([
      'notifications.sms',
      'notifications.email',
    ]);
    expect(consume).toHaveBeenCalledWith(
      'notifications.sms',
      50,
      expect.any(Function),
    );
  });

  it('does nothing when DELIVERY_WORKERS_ENABLED=false', async () => {
    await build({ DELIVERY_WORKERS_ENABLED: 'false' }).onApplicationBootstrap();
    expect(consume).not.toHaveBeenCalled();
  });

  it('acks after a successful process()', async () => {
    await build().onApplicationBootstrap();
    const handler = consume.mock.calls[0][2] as Handler;
    const ack = jest.fn();
    const nack = jest.fn();
    process.mockResolvedValue(undefined);

    await handler(queued, ack, nack);

    expect(process).toHaveBeenCalledWith(queued);
    expect(ack).toHaveBeenCalled();
    expect(nack).not.toHaveBeenCalled();
  });

  it('nacks WITHOUT requeue when process() throws, so a poison message cannot loop', async () => {
    await build().onApplicationBootstrap();
    const handler = consume.mock.calls[0][2] as Handler;
    const ack = jest.fn();
    const nack = jest.fn();
    process.mockRejectedValue(new Error('boom'));

    await handler(queued, ack, nack);

    expect(nack).toHaveBeenCalledWith(false);
    expect(ack).not.toHaveBeenCalled();
  });

  it('dead-letters a payload the engine did not publish, before any DB or provider call', async () => {
    await build().onApplicationBootstrap();
    const handler = consume.mock.calls[0][2] as Handler;
    const ack = jest.fn();
    const nack = jest.fn();

    await handler({ to: 'x@example.com', subject: 'hi' }, ack, nack);
    await handler({ ...queued, channel: 'email' }, ack, nack); // wrong queue

    expect(process).not.toHaveBeenCalled();
    expect(nack).toHaveBeenNthCalledWith(1, false);
    expect(nack).toHaveBeenNthCalledWith(2, false);
    expect(ack).not.toHaveBeenCalled();
  });
});
