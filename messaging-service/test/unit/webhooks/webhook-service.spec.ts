import { WebhookDispatcher } from 'src/webhooks/WebhookDispatcher';
import { WebhookService } from 'src/webhooks/Webhook.service';
import { WebhookMaintenance } from 'src/webhooks/WebhookMaintenance';

const endpoint = (extra: Record<string, unknown> = {}) => ({
  id: 'w1',
  url: 'https://empresa.example/hooks',
  events: ['message.sent'],
  payloadVersion: 1,
  includeContactData: true,
  isActive: true,
  ...extra,
});

function world(found: unknown = endpoint(), delivery: unknown = null) {
  const prisma = {
    webhookEndpoint: {
      findFirst: jest.fn().mockResolvedValue(found),
      create: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
    },
    webhookDelivery: {
      findFirst: jest.fn().mockResolvedValue(delivery),
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const queue = {
    add: jest.fn().mockResolvedValue({}),
    getJob: jest.fn().mockResolvedValue(undefined),
  };
  return {
    prisma,
    queue,
    service: new WebhookService(prisma as never, queue as never),
    maintenance: new WebhookMaintenance(prisma as never, queue as never),
  };
}

describe('configurar endpoints', () => {
  it('rechaza un tipo nuevo en formato 1', async () => {
    const w = world();
    await expect(
      w.service.update('w1', 't1', { events: ['message.received'] }),
    ).rejects.toThrow('payloadVersion 2');
    expect(w.prisma.webhookEndpoint.update).not.toHaveBeenCalled();
  });

  it('acepta el tipo nuevo junto con el formato 2', async () => {
    const w = world();
    await w.service.update('w1', 't1', {
      events: ['message.received'],
      payloadVersion: 2,
    });
    expect(w.prisma.webhookEndpoint.update).toHaveBeenCalled();
  });

  it('en producción exige https si recibe datos de contacto', async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const w = world(endpoint({ url: 'http://empresa.example/hooks' }));
      const patch = { events: ['message.received'], payloadVersion: 2 };
      await expect(w.service.update('w1', 't1', patch)).rejects.toThrow(
        'https',
      );
      await w.service.update('w1', 't1', {
        ...patch,
        includeContactData: false,
      });
    } finally {
      process.env.NODE_ENV = previous;
    }
  });
});

describe('reenvío y mantenimiento', () => {
  it('reenvía con un job distinto y limpia el fallo', async () => {
    const w = world(endpoint(), {
      id: 'd1',
      payload: {},
      deliveredAt: null,
      redeliveries: 0,
    });
    await w.service.redeliver('w1', 'd1', 't1');
    expect(w.queue.add).toHaveBeenCalledWith(
      'deliver',
      { deliveryId: 'd1' },
      { jobId: 'wh-d1-r1' },
    );
  });

  it('no reenvía mientras el envío anterior sigue vivo', async () => {
    const w = world(endpoint(), {
      id: 'd1',
      payload: {},
      deliveredAt: null,
      redeliveries: 0,
    });
    w.queue.getJob.mockResolvedValue({
      getState: () => Promise.resolve('delayed'),
    });
    await expect(w.service.redeliver('w1', 'd1', 't1')).rejects.toThrow(
      'todavía se está intentando',
    );
    expect(w.queue.add).not.toHaveBeenCalled();
  });

  it('solo toca endpoints del propio tenant', async () => {
    const w = world(null);
    await expect(
      w.service.update('w1', 'otro', { events: ['ops.alert'] }),
    ).rejects.toThrow('no encontrado');
    expect(w.prisma.webhookEndpoint.findFirst).toHaveBeenCalledWith({
      where: { id: 'w1', tenantId: 'otro' },
    });
  });

  it('si la cola falla, todas las filas quedan creadas para el barrido', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'd' });
    const dispatcher = new WebhookDispatcher(
      {
        webhookEndpoint: {
          findMany: jest
            .fn()
            .mockResolvedValue([
              endpoint({ events: ['*'] }),
              endpoint({ id: 'w2', events: ['*'] }),
            ]),
        },
        webhookDelivery: { create },
      } as never,
      { add: jest.fn().mockRejectedValue(new Error('redis caído')) } as never,
    );
    await expect(
      dispatcher.dispatchSystem('t1', 'ops.alert', {}),
    ).resolves.toBe(2);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('no reenvía una entrega ya recibida', async () => {
    const w = world(endpoint(), {
      id: 'd1',
      payload: {},
      deliveredAt: new Date(),
    });
    await expect(w.service.redeliver('w1', 'd1', 't1')).rejects.toThrow(
      'ya fue recibida',
    );
    expect(w.queue.add).not.toHaveBeenCalled();
  });

  it('el barrido reencola las pendientes con su mismo job', async () => {
    const w = world();
    w.prisma.webhookDelivery.findMany.mockResolvedValue([
      { id: 'd1', redeliveries: 0 },
    ]);
    await expect(w.maintenance.requeuePending()).resolves.toBe(1);
    expect(w.queue.add).toHaveBeenCalledWith(
      'deliver',
      { deliveryId: 'd1' },
      { jobId: 'wh-d1' },
    );
  });

  it('dos endpoints reciben el mismo id de evento, cada uno en su formato', async () => {
    const created: { eventId: string; payload: Record<string, unknown> }[] = [];
    const prisma = {
      webhookEndpoint: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            endpoint({ events: ['*'] }),
            endpoint({ id: 'w2', events: ['ops.alert'], payloadVersion: 2 }),
          ]),
      },
      webhookDelivery: {
        create: jest.fn(({ data }: { data: (typeof created)[number] }) => {
          created.push(data);
          return Promise.resolve({ id: `d${created.length}` });
        }),
      },
    };
    const dispatcher = new WebhookDispatcher(
      prisma as never,
      { add: jest.fn() } as never,
    );
    await expect(
      dispatcher.dispatchSystem('t1', 'ops.alert', { kind: 'x' }),
    ).resolves.toBe(2);
    expect(created[0].eventId).toBe(created[1].eventId);
    expect(created[0].payload).not.toHaveProperty('id');
    expect(created[1].payload.id).toBe(created[1].eventId);
  });
});
