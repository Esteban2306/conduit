import { HumanPresenceService } from 'src/bot/presence/HumanPresence.service';
import type { PresenceSubject } from 'src/bot/presence/HumanPresence.service';

const NOW = 1_800_000_000_000;

function build(
  opts: {
    sinceActiveMs?: number;
    lastHumanAt?: Date | null;
    pausedUntil?: Date | null;
    pausedByTeam?: boolean;
    dbFails?: boolean;
  } = {},
) {
  const channel = {
    msSinceActive: jest.fn(() => opts.sinceActiveMs ?? Number.MAX_SAFE_INTEGER),
  };
  const conversations = {
    humanPresenceState: jest.fn(() =>
      opts.dbFails
        ? Promise.reject(new Error('db caída'))
        : Promise.resolve({
            lastHumanAt: opts.lastHumanAt ?? null,
            pausedUntil: opts.pausedUntil ?? null,
            pausedByTeam: opts.pausedByTeam ?? opts.pausedUntil != null,
          }),
    ),
    recordTeamActivity: jest.fn().mockResolvedValue(undefined),
  };
  const service = new HumanPresenceService(
    channel as never,
    conversations as never,
  );
  const subject: PresenceSubject = {
    conversationId: 'c1',
    sessionKey: 'conn|573001234567',
    botConfig: { humanTakeoverMinutes: 10, botResponseDelaySeconds: 15 },
  };
  return { service, channel, conversations, subject };
}

describe('HumanPresenceService', () => {
  it('sin actividad ni mensajes humanos: no hay presencia y no se espera nada', async () => {
    const { service, subject } = build();
    await expect(service.check(subject, { now: NOW })).resolves.toEqual({
      active: false,
    });
  });

  it('actividad reciente en memoria: presencia sin tocar la base de datos', async () => {
    const { service, subject, conversations } = build({ sinceActiveMs: 5_000 });
    const result = await service.check(subject, { now: NOW });
    expect(result).toMatchObject({ active: true, source: 'memory' });
    expect(conversations.humanPresenceState).not.toHaveBeenCalled();
  });

  it('la ventana en memoria es al menos 30 s aunque el retraso del bot sea corto', async () => {
    const { service, subject } = build({ sinceActiveMs: 25_000 });
    subject.botConfig.botResponseDelaySeconds = 1; // (1+5)s < 30 s
    await expect(service.check(subject, { now: NOW })).resolves.toMatchObject({
      active: true,
      source: 'memory',
    });
  });

  it('con un retraso largo la ventana es delay+5 s', async () => {
    const { service, subject } = build({ sinceActiveMs: 40_000 });
    subject.botConfig.botResponseDelaySeconds = 60; // 65 s
    await expect(service.check(subject, { now: NOW })).resolves.toMatchObject({
      active: true,
      source: 'memory',
    });
  });

  it('takeover por mensaje humano reciente: espera hasta que termine', async () => {
    const lastHumanAt = new Date(NOW - 3 * 60_000);
    const { service, subject } = build({ lastHumanAt });
    const result = await service.check(subject, { now: NOW });
    expect(result).toMatchObject({ active: true, source: 'takeover' });
    if (result.active) {
      expect(result.until.getTime()).toBe(lastHumanAt.getTime() + 10 * 60_000);
      expect(result.retryInMs).toBe(7 * 60_000 + 1_000);
    }
  });

  it('un mensaje humano más viejo que la ventana de takeover no cuenta', async () => {
    const { service, subject } = build({
      lastHumanAt: new Date(NOW - 11 * 60_000),
    });
    await expect(service.check(subject, { now: NOW })).resolves.toEqual({
      active: false,
    });
  });

  it('pide a la base solo lo posterior al inicio de la ventana de takeover', async () => {
    const { service, subject, conversations } = build();
    await service.check(subject, { now: NOW });
    expect(conversations.humanPresenceState).toHaveBeenCalledWith(
      'c1',
      new Date(NOW - 10 * 60_000),
    );
  });

  it('la pausa solo cuenta con considerPause', async () => {
    const pausedUntil = new Date(NOW + 60 * 60_000);
    const { service, subject } = build({ pausedUntil });
    await expect(service.check(subject, { now: NOW })).resolves.toEqual({
      active: false,
    });
    await expect(
      service.check(subject, { now: NOW, considerPause: true }),
    ).resolves.toMatchObject({ active: true, source: 'paused' });
  });

  it('una pausa de traspaso del propio bot no cuenta como equipo aunque se pida', async () => {
    const { service, subject } = build({
      pausedUntil: new Date(NOW + 60 * 60_000),
      pausedByTeam: false,
    });
    await expect(
      service.check(subject, { now: NOW, considerPause: true }),
    ).resolves.toEqual({ active: false });
  });

  it('el reintento nunca baja de 6 s (suelo de 5 s + margen) para evitar bucles', async () => {
    const lastHumanAt = new Date(NOW - 10 * 60_000 + 500); // vence en 0,5 s
    const { service, subject } = build({ lastHumanAt });
    const result = await service.check(subject, { now: NOW });
    expect(result).toMatchObject({ active: true });
    if (result.active) expect(result.retryInMs).toBe(6_000);
  });

  it('un fallo de la base de datos se propaga: quien llama decide fallar cerrado', async () => {
    const { service, subject } = build({ dbFails: true });
    await expect(service.check(subject, { now: NOW })).rejects.toThrow(
      'db caída',
    );
  });

  it('recordActivity guarda la actividad sin texto', async () => {
    const { service, conversations } = build();
    const at = new Date(NOW);
    await service.recordActivity('c1', at);
    expect(conversations.recordTeamActivity).toHaveBeenCalledWith('c1', at);
  });
});
