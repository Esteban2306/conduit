import { ConflictException, NotFoundException } from '@nestjs/common';
import { MessageStatus } from '@prisma/client';
import { DLQHandler } from 'src/queue/Orchestrator/deadletter/DLQHandler';

function build(
  deadLetter: { requeued: boolean; reviewedAt: Date | null } | null,
) {
  const job = {
    isActive: jest.fn().mockResolvedValue(false),
    remove: jest.fn(),
  };
  const queue = { getJob: jest.fn().mockResolvedValue(job), add: jest.fn() };
  const prisma = {
    deadLetterMessage: {
      findUnique: jest.fn().mockResolvedValue(deadLetter),
      update: jest.fn().mockReturnValue('dl-update'),
    },
    message: { update: jest.fn().mockReturnValue('msg-update') },
    $transaction: jest.fn().mockResolvedValue([]),
  };
  const webhooks = { dispatch: jest.fn().mockResolvedValue(undefined) };
  const handler = new DLQHandler(
    queue as never,
    queue as never,
    queue as never,
    prisma as never,
    {} as never,
    webhooks as never,
  );
  return { handler, prisma, queue, job, webhooks };
}

describe('DLQHandler.discard', () => {
  it('marca el mensaje como revisado y cancelado, quita sus jobs y avisa', async () => {
    const { handler, prisma, queue, job, webhooks } = build({
      requeued: false,
      reviewedAt: null,
    });
    await handler.discard('m1', 'user-1');

    expect(prisma.deadLetterMessage.update).toHaveBeenCalledWith({
      where: { messageId: 'm1' },
      data: { reviewedBy: 'user-1', reviewedAt: expect.any(Date) as Date },
    });
    expect(prisma.message.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: {
        status: MessageStatus.CANCELLED,
        retryable: false,
        resolvedAt: expect.any(Date) as Date,
      },
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(queue.getJob).toHaveBeenCalledTimes(2);
    expect(job.remove).toHaveBeenCalledTimes(2);
    expect(webhooks.dispatch).toHaveBeenCalledWith('message.cancelled', 'm1');
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('es idempotente: si ya estaba descartado no cambia nada', async () => {
    const { handler, prisma, webhooks } = build({
      requeued: false,
      reviewedAt: new Date(),
    });
    await handler.discard('m1', 'user-1');
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(webhooks.dispatch).not.toHaveBeenCalled();
  });

  it('no descarta un mensaje que ya se volvió a encolar', async () => {
    const { handler, prisma } = build({
      requeued: true,
      reviewedAt: new Date(),
    });
    await expect(handler.discard('m1')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('un mensaje que no está en la DLQ da 404', async () => {
    const { handler } = build(null);
    await expect(handler.discard('m1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
