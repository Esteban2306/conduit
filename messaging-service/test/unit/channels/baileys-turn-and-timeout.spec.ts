jest.mock('@whiskeysockets/baileys', () => ({
  __esModule: true,
  default: jest.fn(),
  DisconnectReason: { loggedOut: 401 },
  proto: {},
}));
jest.mock('src/channels/whatsapp/baileys/human-timing', () => ({
  ...jest.requireActual<object>('src/channels/whatsapp/baileys/human-timing'),
  typingMs: () => 5_000,
}));

import { BaileysPlugin } from 'src/channels/whatsapp/baileys/BaileysPlugin';
import {
  BaileysRateLimiter,
  JobPriority,
  WarmupLevel,
} from 'src/channels/whatsapp/baileys/BaileysRateLimiter';
import { BaileysSessionManager } from 'src/channels/whatsapp/baileys/BaileysSessionManager';
import { verdictFor } from 'src/channels/whatsapp/outbox/outbox-policy';

type Socket = Record<
  'sendPresenceUpdate' | 'sendMessage' | 'readMessages',
  jest.Mock
>;

function world(overrides: Partial<Socket> = {}) {
  const order: string[] = [];
  const socket: Socket = {
    sendPresenceUpdate: jest.fn((state: string) => {
      order.push(state);
      return Promise.resolve();
    }),
    sendMessage: jest.fn((jid: string) => {
      order.push(`send:${jid.split('@')[0]}`);
      return Promise.resolve({ key: { id: 'K1' }, message: {} });
    }),
    readMessages: jest.fn(() => {
      order.push('read');
      return Promise.resolve();
    }),
    ...overrides,
  };
  const limiter = new BaileysRateLimiter('c1', WarmupLevel.NORMAL);
  const session = { isConnected: () => true, get: () => socket };
  const plugin = new BaileysPlugin(
    { get: () => limiter } as never,
    session as never,
    { register: jest.fn() } as never,
    {} as never,
    { remember: jest.fn() } as never,
  );
  const read = () =>
    BaileysSessionManager.prototype.readMessages.call(
      { get: () => socket, limiter: { get: () => limiter } },
      'c1',
      [{ remoteJid: '573000000002@s.whatsapp.net', id: 'WA-1' }],
    ) as Promise<void>;
  const send = (to: string, messageId?: string) =>
    plugin.send({
      to,
      content: 'hola',
      connectionId: 'c1',
      priority: 'conversation',
      messageId,
    });
  return { order, socket, limiter, send, read };
}

describe('leído y envío por turno', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('no marca leído otro chat mientras escribe: espera a que salga el mensaje', async () => {
    const w = world();
    const sent = w.send('573000000001');
    await jest.advanceTimersByTimeAsync(1_000);
    const read = w.read();
    await jest.advanceTimersByTimeAsync(1_000);

    expect(w.socket.readMessages).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(5_000);
    await Promise.all([sent, read]);

    expect(w.order).toEqual([
      'composing',
      'paused',
      'send:573000000001',
      'read',
    ]);
  });

  it('sin nada escribiéndose, el leído sale en el momento y no cuenta como envío', async () => {
    const w = world();

    await w.read();

    expect(w.socket.readMessages).toHaveBeenCalledTimes(1);
    expect(w.limiter.getQueueSize()).toBe(0);
  });

  it('un envío colgado se corta, queda para reintento y no bloquea al siguiente', async () => {
    const hung = jest.fn(() => new Promise<never>(() => undefined));
    const w = world({ sendMessage: hung });
    const first = w.send('573000000001', 'ID-1');
    await jest.advanceTimersByTimeAsync(40_000);
    const result = await first;

    expect(result).toMatchObject({
      success: false,
      retryable: true,
      errorCode: 'SEND_TIMEOUT',
    });
    expect(verdictFor(result, 1)).toMatchObject({ action: 'retry' });

    hung.mockImplementation(() =>
      Promise.resolve({ key: { id: 'K2' }, message: {} } as never),
    );
    const second = w.send('573000000002');
    await jest.advanceTimersByTimeAsync(40_000);

    await expect(second).resolves.toMatchObject({ success: true });
  });

  it('sin id fijo, un envío colgado no se reintenta: podría llegar dos veces', async () => {
    const w = world({
      sendMessage: jest.fn(() => new Promise<never>(() => undefined)),
    });
    const sent = w.send('573000000001');
    await jest.advanceTimersByTimeAsync(40_000);

    await expect(sent).resolves.toMatchObject({
      errorCode: 'SEND_TIMEOUT',
      retryable: false,
    });
  });

  it('si falla el "escribiendo", el mensaje igual sale', async () => {
    const w = world({
      sendPresenceUpdate: jest.fn(() => Promise.reject(new Error('sin red'))),
    });
    const sent = w.send('573000000001');
    await jest.advanceTimersByTimeAsync(10_000);

    await expect(sent).resolves.toMatchObject({ success: true });
  });

  it('un leído colgado no deja la cola detenida', async () => {
    const w = world({
      readMessages: jest.fn(() => new Promise<never>(() => undefined)),
    });
    const read = w.read().catch((error: Error) => error.message);
    const sent = w.limiter.enqueue(() => Promise.resolve({ success: true }), {
      priority: JobPriority.CONVERSATION,
    });
    await jest.advanceTimersByTimeAsync(11_000);

    await expect(read).resolves.toContain('timed out');
    await expect(sent).resolves.toEqual({ success: true });
  });
});
