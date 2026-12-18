import { EventEmitter } from 'events';

// Baileys es solo ESM: se simula lo que usan el plugin y el session manager.
const fakeSockets: FakeSocket[] = [];
jest.mock('@whiskeysockets/baileys', () => ({
  __esModule: true,
  default: jest.fn(() => {
    const sock = new FakeSocket();
    fakeSockets.push(sock);
    return sock;
  }),
  DisconnectReason: {
    loggedOut: 401,
    connectionReplaced: 440,
    forbidden: 403,
    restartRequired: 515,
  },
  fetchLatestBaileysVersion: jest
    .fn()
    .mockResolvedValue({ version: [2, 3000, 1], isLatest: true }),
  fetchLatestWaWebVersion: jest
    .fn()
    .mockResolvedValue({ version: [2, 3000, 9], isLatest: true }),
  makeCacheableSignalKeyStore: jest.fn((keys: unknown) => keys),
  BufferJSON: { replacer: undefined, reviver: undefined },
  initAuthCreds: jest.fn(() => ({})),
  proto: {
    Message: { AppStateSyncKeyData: { fromObject: (v: unknown) => v } },
  },
}));

class FakeSocket {
  ev = new EventEmitter();
  user = { id: '573000000000:1@s.whatsapp.net' };
  signalRepository = {
    lidMapping: { getPNForLID: jest.fn().mockResolvedValue(null) },
  };
  onWhatsApp = jest.fn().mockResolvedValue([{ exists: true }]);
  sendPresenceUpdate = jest.fn().mockResolvedValue(undefined);
  sendMessage = jest.fn().mockResolvedValue({
    key: { id: 'WAID1' },
    message: { conversation: 'x' },
  });
  end = jest.fn().mockResolvedValue(undefined);
}

import makeWASocket, { fetchLatestWaWebVersion } from '@whiskeysockets/baileys';
import { BaileysPlugin } from 'src/channels/whatsapp/baileys/BaileysPlugin';
import { BaileysSessionManager } from 'src/channels/whatsapp/baileys/BaileysSessionManager';

const flush = () => new Promise((r) => setImmediate(r));

describe('BaileysPlugin — endurecimiento', () => {
  const runNow = { enqueue: jest.fn((fn: () => Promise<unknown>) => fn()) };
  let sock: FakeSocket;
  let session: { isConnected: jest.Mock; get: jest.Mock };
  let contacts: {
    campaignGate: jest.Mock;
    cachedExistence: jest.Mock;
    saveExistence: jest.Mock;
  };
  let plugin: BaileysPlugin;

  beforeEach(() => {
    jest.useFakeTimers();
    sock = new FakeSocket();
    session = {
      isConnected: jest.fn().mockReturnValue(true),
      get: jest.fn().mockReturnValue(sock),
    };
    contacts = {
      campaignGate: jest.fn().mockResolvedValue({ allowed: true }),
      cachedExistence: jest.fn().mockResolvedValue(null),
      saveExistence: jest.fn().mockResolvedValue(undefined),
    };
    plugin = new BaileysPlugin(
      { get: () => runNow, getOrCreate: () => runNow } as never,
      session as never,
      { register: jest.fn() } as never,
      contacts as never,
      { remember: jest.fn() } as never,
    );
  });

  afterEach(() => jest.useRealTimers());

  async function send(payload: Record<string, unknown>) {
    const promise = plugin.send({
      content: 'Hola',
      connectionId: 'c1',
      ...payload,
    } as never);
    await jest.runAllTimersAsync();
    return promise;
  }

  it('bloquea una campaña a quien no escribió, sin tocar WhatsApp', async () => {
    contacts.campaignGate.mockResolvedValue({
      allowed: false,
      reason: 'nunca escribió',
    });

    const result = await send({ to: '+573001234567' });

    expect(result).toMatchObject({
      success: false,
      errorCode: 'RECIPIENT_NOT_OPTED_IN',
      retryable: false,
    });
    expect(sock.sendMessage).not.toHaveBeenCalled();
  });

  it('una respuesta de conversación no pasa por la regla ni consulta onWhatsApp', async () => {
    const result = await send({
      to: '573001234567',
      priority: 'conversation',
    });

    expect(result.success).toBe(true);
    expect(contacts.campaignGate).not.toHaveBeenCalled();
    expect(sock.onWhatsApp).not.toHaveBeenCalled();
  });

  it('usa la caché de existencia en vez de consultar a WhatsApp', async () => {
    contacts.cachedExistence.mockResolvedValue(true);

    await send({ to: '573001234567' });

    expect(sock.onWhatsApp).not.toHaveBeenCalled();
    expect(sock.sendMessage).toHaveBeenCalled();
  });

  it('consulta una sola vez y guarda el resultado', async () => {
    await send({ to: '573001234567' });

    expect(sock.onWhatsApp).toHaveBeenCalledTimes(1);
    expect(contacts.saveExistence).toHaveBeenCalledWith(
      'c1',
      '573001234567',
      true,
    );
  });

  it('el id del mensaje queda registrado como del bot antes de enviarlo, para que su eco nunca parezca de una persona', async () => {
    const registered: string[] = [];
    const order: string[] = [];
    plugin = new BaileysPlugin(
      { get: () => runNow, getOrCreate: () => runNow } as never,
      session as never,
      {
        register: (id: string) => {
          registered.push(id);
          order.push('register');
        },
      } as never,
      contacts as never,
      { remember: jest.fn() } as never,
    );
    const realSend = sock.sendMessage.getMockImplementation();
    sock.sendMessage.mockImplementation((...args: unknown[]) => {
      order.push('send');
      return realSend
        ? (realSend(...args) as Promise<unknown>)
        : Promise.resolve(undefined);
    });

    await send({ to: '573001234567', priority: 'conversation' });

    expect(order.slice(0, 2)).toEqual(['register', 'send']);
    const [, , options] = sock.sendMessage.mock.calls[0] as [
      string,
      unknown,
      { messageId: string },
    ];
    expect(registered[0]).toBe(options.messageId);
    expect(options.messageId).toMatch(/^3EB0[0-9A-F]{20}$/);
  });

  it('responde a un LID solo en conversación', async () => {
    const reply = await send({
      to: '123456789012345@lid',
      priority: 'conversation',
    });
    expect(reply.success).toBe(true);
    expect(sock.sendMessage).toHaveBeenCalledWith(
      '123456789012345@lid',
      expect.any(Object),
      expect.objectContaining({ messageId: expect.any(String) as unknown }),
    );

    const campaign = await send({ to: '123456789012345@lid' });
    expect(campaign).toMatchObject({ errorCode: 'INVALID_RECIPIENT' });
  });

  it('obtiene el socket al enviar: si se desconectó mientras esperaba, falla reintentable', async () => {
    session.get.mockReturnValueOnce(sock).mockReturnValue(undefined);
    session.isConnected
      .mockReturnValueOnce(true) // al encolar
      .mockReturnValue(false); // al enviar

    const result = await send({ to: '573001234567' });

    expect(result).toMatchObject({
      errorCode: 'WHATSAPP_NOT_CONNECTED',
      retryable: true,
    });
  });
});

describe('BaileysSessionManager — cierres de conexión y lease', () => {
  let connections: Record<string, jest.Mock>;
  let manager: BaileysSessionManager;
  let alerts: { report: jest.Mock };
  let limiter: { reportDisconnect: jest.Mock };
  let sessionRows: { findUnique: jest.Mock; deleteMany: jest.Mock };
  let prismaService: {
    whatsAppSession: unknown;
    assertSchemaCurrent: jest.Mock;
  };

  beforeEach(() => {
    fakeSockets.length = 0;
    connections = {
      findForSessionManager: jest.fn().mockResolvedValue({
        id: 'c1',
        tenantId: 't1',
        botConfigId: null,
        warmupLevel: 'NORMAL',
        name: 'Línea del spa',
      }),
      acquireSessionLease: jest.fn().mockResolvedValue(null),
      releaseSessionLease: jest.fn().mockResolvedValue(undefined),
      updateStatus: jest.fn().mockResolvedValue(undefined),
      markConnected: jest.fn().mockResolvedValue({ numberConflict: false }),
      updateQR: jest.fn(),
    };
    sessionRows = {
      findUnique: jest.fn().mockResolvedValue(null),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    };
    prismaService = {
      whatsAppSession: sessionRows,
      assertSchemaCurrent: jest.fn().mockResolvedValue(undefined),
    };
    const prisma = prismaService;
    alerts = { report: jest.fn(() => true) };
    limiter = { reportDisconnect: jest.fn() };
    manager = new BaileysSessionManager(
      {} as never,
      prisma as never,
      connections as never,
      {
        getOrCreate: jest.fn(),
        hydrate: jest.fn().mockResolvedValue(undefined),
        enterReconnectThrottle: jest.fn(),
        reportDisconnect: limiter.reportDisconnect,
      } as never,
      { markChatActive: jest.fn() } as never,
      { consume: jest.fn(), wasSentByBot: jest.fn() } as never,
      { recordInbound: jest.fn(), findAddressByLid: jest.fn() } as never,
      { find: jest.fn() } as never,
      alerts as never,
      { seal: (v: string) => v, open: (v: string) => v } as never,
    );
  });

  afterEach(async () => {
    await manager.onApplicationShutdown();
  });

  function close(code: number) {
    fakeSockets[0].ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error: { output: { statusCode: code, payload: {} } } },
    });
  }

  async function failSixTimes(code: number) {
    await manager.start('c1');
    for (let i = 0; i < 6; i++) {
      const count = fakeSockets.length;
      fakeSockets[count - 1].ev.emit('connection.update', {
        connection: 'close',
        lastDisconnect: {
          error: { output: { statusCode: code, payload: {} } },
        },
      });
      for (let s = 0; s < 120 && fakeSockets.length === count; s++) {
        await jest.advanceTimersByTimeAsync(1_000);
      }
    }
  }

  it('una línea ya vinculada nunca pierde sus credenciales aunque WhatsApp la rechace 6 veces (405)', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      sessionRows.findUnique.mockResolvedValue({
        data: {
          noiseKey: 'n',
          signedIdentityKey: 's',
          registrationId: 1,
          me: { id: '573000000000:1@s.whatsapp.net' },
        },
        updatedAt: new Date(),
      });
      await failSixTimes(405);

      expect(connections.updateStatus).toHaveBeenCalledWith('c1', 'ERROR');
      expect(connections.releaseSessionLease).toHaveBeenCalled();
      expect(sessionRows.deleteMany).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('un intento de vinculación que nunca se autenticó sí se limpia', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      await failSixTimes(500);

      expect(sessionRows.deleteMany).toHaveBeenCalledWith({
        where: { connectionId: 'c1' },
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('usa la versión que entrega WhatsApp Web y, si no la puede leer, la última buena', async () => {
    const versions = () =>
      jest
        .mocked(makeWASocket)
        .mock.calls.slice(-1)
        .map(([config]) => config.version);

    await manager.start('c1');
    expect(versions()).toEqual([[2, 3000, 9]]);

    await manager.stop('c1');
    jest.mocked(fetchLatestWaWebVersion).mockResolvedValueOnce({
      version: [2, 3000, 1],
      isLatest: false,
    });
    await manager.start('c1');
    expect(versions()).toEqual([[2, 3000, 9]]);
  });

  it('WHATSAPP_WEB_VERSION fija la versión cuando haga falta', async () => {
    process.env.WHATSAPP_WEB_VERSION = '2.3000.77';
    try {
      await manager.start('c1');

      expect(jest.mocked(makeWASocket).mock.calls.at(-1)?.[0].version).toEqual([
        2, 3000, 77,
      ]);
    } finally {
      delete process.env.WHATSAPP_WEB_VERSION;
    }
  });

  it('no abre socket si otra instancia tiene el lease', async () => {
    connections.acquireSessionLease.mockResolvedValue(
      new Date(Date.now() + 60_000),
    );

    await manager.start('c1');

    expect(fakeSockets).toHaveLength(0);
  });

  it('440 (sesión reemplazada): se detiene, marca ERROR y no reconecta', async () => {
    await manager.start('c1');
    close(440);
    await flush();
    await flush();

    expect(connections.updateStatus).toHaveBeenCalledWith('c1', 'ERROR');
    expect(fakeSockets).toHaveLength(1);
  });

  it('un solo 403 no se da por bloqueo: espera y reintenta; el segundo seguido sí marca BANNED y avisa', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      await manager.start('c1');
      close(403);
      await flush();
      expect(connections.updateStatus).not.toHaveBeenCalledWith('c1', 'BANNED');
      expect(alerts.report).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(3 * 60_000);
      expect(fakeSockets).toHaveLength(2);

      fakeSockets[1].ev.emit('connection.update', {
        connection: 'close',
        lastDisconnect: { error: { output: { statusCode: 403, payload: {} } } },
      });
      await flush();
      await flush();
      expect(connections.updateStatus).toHaveBeenCalledWith('c1', 'BANNED');
      expect(alerts.report).toHaveBeenCalledWith(
        't1',
        'connection',
        expect.stringContaining('posible bloqueo'),
        expect.objectContaining({ immediate: true }),
      );
      expect(fakeSockets).toHaveLength(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('cierres de protocolo y de red (500, 408, 428, 503) no suben el riesgo ni avisan', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      await manager.start('c1');
      for (const code of [500, 408, 428]) {
        const index = fakeSockets.length - 1;
        fakeSockets[index].ev.emit('connection.update', { connection: 'open' });
        await flush();
        fakeSockets[index].ev.emit('connection.update', {
          connection: 'close',
          lastDisconnect: {
            error: { output: { statusCode: code, payload: {} } },
          },
        });
        await jest.advanceTimersByTimeAsync(60_000);
      }
      expect(limiter.reportDisconnect).not.toHaveBeenCalled();
      expect(alerts.report).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('una conexión que se cae 4 veces en 10 minutos avisa como inestable (no como bloqueo) y sube el riesgo una vez', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      await manager.start('c1');
      for (let i = 0; i < 4; i++) {
        const index = fakeSockets.length - 1;
        fakeSockets[index].ev.emit('connection.update', { connection: 'open' });
        await flush();
        fakeSockets[index].ev.emit('connection.update', {
          connection: 'close',
          lastDisconnect: {
            error: { output: { statusCode: 500, payload: {} } },
          },
        });
        await jest.advanceTimersByTimeAsync(60_000);
      }
      expect(limiter.reportDisconnect).toHaveBeenCalledTimes(1);
      expect(alerts.report).toHaveBeenCalledWith(
        't1',
        'connection',
        expect.stringContaining('inestable, pero no es una señal de bloqueo'),
        expect.anything(),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('con migraciones sin aplicar no abre ningún socket (el QR nunca quedaría a medias)', async () => {
    prismaService.assertSchemaCurrent.mockRejectedValueOnce(
      new Error('migraciones pendientes'),
    );

    await expect(manager.start('c1')).rejects.toThrow('migraciones pendientes');

    expect(fakeSockets).toHaveLength(0);
  });

  it('515 (reinicio requerido): reconecta de inmediato', async () => {
    await manager.start('c1');
    close(515);
    for (let i = 0; i < 5; i++) await flush();

    expect(fakeSockets).toHaveLength(2);
  });

  it('401 y 440 avisan al equipo de inmediato por un canal que no es WhatsApp', async () => {
    for (const [code, fragment] of [
      [401, 'QR nuevo'],
      [440, 'misma sesión'],
    ] as const) {
      fakeSockets.length = 0;
      alerts.report.mockClear();
      await manager.start('c1');
      close(code);
      await flush();
      await flush();
      expect(alerts.report).toHaveBeenCalledWith(
        't1',
        'connection',
        expect.stringContaining(fragment),
        expect.objectContaining({ immediate: true }),
      );
      expect((alerts.report.mock.calls[0] as unknown[])[2]).toContain(
        'Línea del spa',
      );
      await manager.stop('c1');
    }
  });

  it('una caída recuperable avisa solo si pasan 3 minutos sin conexión, y avisa cuando vuelve', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      await manager.start('c1');
      fakeSockets[0].ev.emit('connection.update', { connection: 'open' });
      await flush();
      expect(alerts.report).not.toHaveBeenCalled();
      close(428);
      await jest.advanceTimersByTimeAsync(2 * 60_000);
      expect(alerts.report).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(2 * 60_000);
      expect(alerts.report).toHaveBeenCalledWith(
        't1',
        'connection',
        expect.stringContaining('sin conexión desde hace 3 minutos'),
        expect.anything(),
      );

      alerts.report.mockClear();
      fakeSockets[fakeSockets.length - 1].ev.emit('connection.update', {
        connection: 'open',
      });
      await flush();
      expect(alerts.report).toHaveBeenCalledWith(
        't1',
        'connection',
        expect.stringContaining('volvió a conectarse'),
        expect.anything(),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('si el número ya pertenece a otra conexión del tenant, avisa al equipo con la forma de fusionarlas y llama al manejador', async () => {
    connections.markConnected.mockResolvedValue({ numberConflict: true });
    connections.findByPhoneNumber = jest
      .fn()
      .mockResolvedValue({ id: 'old', key: 'linea-vieja', status: 'ERROR' });
    const handler = jest.fn();
    manager.setNumberConflictHandler(handler);

    await manager.start('c1');
    Object.assign(fakeSockets[0], {
      user: { id: '573001112233:7@s.whatsapp.net' },
    });
    fakeSockets[0].ev.emit('connection.update', { connection: 'open' });
    await flush();
    await flush();

    expect(alerts.report).toHaveBeenCalledWith(
      't1',
      'connection',
      expect.stringContaining('adopt/c1'),
      expect.anything(),
    );
    expect((alerts.report.mock.calls[0] as unknown[])[2]).toContain(
      'linea-vieja',
    );
    expect(handler).toHaveBeenCalledWith({
      tenantId: 't1',
      newConnectionId: 'c1',
      existing: { id: 'old', key: 'linea-vieja', status: 'ERROR' },
      phoneNumber: '573001112233',
    });
  });

  it('un mensaje demasiado viejo se guarda sin responder y se avisa, en vez de perderse', async () => {
    connections.findForSessionManager.mockResolvedValue({
      id: 'c1',
      tenantId: 't1',
      botConfigId: 'bot1',
      warmupLevel: 'NORMAL',
      name: 'Línea del spa',
    });
    const botRouter = {
      route: jest.fn().mockResolvedValue(undefined),
      recordMissedInbound: jest.fn().mockResolvedValue('573001112233'),
      recoverPending: jest.fn().mockResolvedValue(0),
    };
    manager.setBotRouter(botRouter as never);
    await manager.start('c1');
    fakeSockets[0].ev.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: {
            remoteJid: '573001112233@s.whatsapp.net',
            id: 'OLD1',
            fromMe: false,
          },
          messageTimestamp: Math.floor(Date.now() / 1000) - 3 * 3600,
          message: { conversation: 'hola, ¿siguen atendiendo?' },
        },
      ],
    });
    await flush();
    await flush();
    expect(botRouter.route).not.toHaveBeenCalled();
    expect(botRouter.recordMissedInbound).toHaveBeenCalledTimes(1);
    expect(alerts.report).toHaveBeenCalledWith(
      't1',
      'undelivered',
      expect.stringContaining('573001112233'),
    );
  });
});
