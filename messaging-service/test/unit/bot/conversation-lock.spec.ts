import { ConversationService } from 'src/bot/conversation/ConversationService';
import {
  LeaseState,
  startLeaseHeartbeat,
} from 'src/bot/conversation/lease-heartbeat';

function serviceWith(prisma: Record<string, unknown>): ConversationService {
  const service = Object.create(
    ConversationService.prototype,
  ) as ConversationService;
  Object.assign(service, { prisma });
  return service;
}

describe('startLeaseHeartbeat', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('renueva en cada intervalo mientras el lock es nuestro', async () => {
    const renew = jest.fn(() => Promise.resolve(true));
    const onLost = jest.fn();
    const stop = startLeaseHeartbeat(renew, 1_000, onLost);

    await jest.advanceTimersByTimeAsync(3_100);
    expect(renew).toHaveBeenCalledTimes(3);
    expect(onLost).not.toHaveBeenCalled();
    stop();
  });

  it('avisa una sola vez y deja de renovar cuando otro dueño tomó el lock', async () => {
    const renew = jest.fn(() => Promise.resolve(false));
    const onLost = jest.fn();
    startLeaseHeartbeat(renew, 1_000, onLost);

    await jest.advanceTimersByTimeAsync(5_000);
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(renew).toHaveBeenCalledTimes(1);
  });

  it('un error transitorio de la base no se toma como lock perdido', async () => {
    const renew = jest
      .fn<Promise<boolean>, []>()
      .mockRejectedValueOnce(new Error('db caída'))
      .mockResolvedValue(true);
    const onLost = jest.fn();
    const stop = startLeaseHeartbeat(renew, 1_000, onLost);

    await jest.advanceTimersByTimeAsync(2_100);
    expect(renew).toHaveBeenCalledTimes(2);
    expect(onLost).not.toHaveBeenCalled();
    stop();
  });

  it('LeaseState: se pierde si otro la toma o si pasa el plazo sin renovar', async () => {
    const lease = new LeaseState(120_000, 0);
    expect(lease.isLost(119_000)).toBe(false);
    lease.renewed(119_000);
    expect(lease.isLost(200_000)).toBe(false);
    expect(lease.isLost(239_000)).toBe(true); // base caída: no renovó en 120 s

    const taken = new LeaseState();
    taken.takenByOther();
    expect(taken.isLost()).toBe(true);
  });

  it('el latido alimenta el LeaseState', async () => {
    const lease = new LeaseState(120_000);
    const renew = jest
      .fn<Promise<boolean>, []>()
      .mockResolvedValueOnce(true)
      .mockResolvedValue(false);
    startLeaseHeartbeat(renew, 1_000, jest.fn(), lease);
    await jest.advanceTimersByTimeAsync(1_100);
    expect(lease.isLost()).toBe(false);
    await jest.advanceTimersByTimeAsync(1_000);
    expect(lease.isLost()).toBe(true);
  });

  it('stop() cancela las renovaciones', async () => {
    const renew = jest.fn(() => Promise.resolve(true));
    const stop = startLeaseHeartbeat(renew, 1_000, jest.fn());
    stop();
    await jest.advanceTimersByTimeAsync(5_000);
    expect(renew).not.toHaveBeenCalled();
  });
});

describe('ConversationService: lock del turno con dueño', () => {
  it('liberar con dueño solo afecta al lock que sigue siendo suyo', async () => {
    const updateMany = jest.fn(() => Promise.resolve({ count: 1 }));
    const service = serviceWith({ conversation: { updateMany } });

    await service.releaseLock('conv-1', 'turno-A');

    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'conv-1', lockOwner: 'turno-A' },
      data: { processing: false, lockedUntil: null, lockOwner: null },
    });
  });

  it('liberar sin dueño conserva el comportamiento anterior', async () => {
    const updateMany = jest.fn(() => Promise.resolve({ count: 1 }));
    const service = serviceWith({ conversation: { updateMany } });

    await service.releaseLock('conv-1');

    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'conv-1' },
      data: { processing: false, lockedUntil: null, lockOwner: null },
    });
  });

  it('renovar devuelve false si el lock ya no es nuestro', async () => {
    const executeRaw = jest.fn(() => Promise.resolve(0));
    const service = serviceWith({ $executeRaw: executeRaw });
    await expect(service.renewLock('conv-1', 'turno-A')).resolves.toBe(false);
  });

  it('tomar el lock devuelve true solo si se actualizó la fila', async () => {
    const executeRaw = jest
      .fn()
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(0);
    const service = serviceWith({ $executeRaw: executeRaw });
    await expect(service.acquireLock('c', 'a')).resolves.toBe(true);
    await expect(service.acquireLock('c', 'b')).resolves.toBe(false);
  });
});

describe('ConversationService.close y el lock del turno', () => {
  it('no toca lockedUntil ni processing: no deja un lock huérfano', async () => {
    const update = jest.fn(() => Promise.resolve({ id: 'conv-1' }));
    const service = serviceWith({ conversation: { update } });
    Object.assign(service, {
      updateContext: jest.fn(() => Promise.resolve()),
      eventBus: { publish: jest.fn() },
      logger: { log: jest.fn() },
    });

    await service.close('conv-1', 'COMPLETED');

    const data = (
      update.mock.calls[0] as unknown as [{ data: Record<string, unknown> }]
    )[0].data;
    expect(data).not.toHaveProperty('lockedUntil');
    expect(data).not.toHaveProperty('processing');
    expect(data).not.toHaveProperty('lockOwner');
  });
});
