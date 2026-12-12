import { ConversationService } from 'src/bot/conversation/ConversationService';

const NOW = Date.parse('2026-12-11T15:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();

function build(opts: {
  context?: Record<string, unknown>;
  humanAt?: Date | null;
  missing?: boolean;
}) {
  const findFirst = jest.fn(() =>
    Promise.resolve(opts.humanAt ? { createdAt: opts.humanAt } : null),
  );
  const prisma = {
    conversation: {
      findUnique: jest.fn(() =>
        Promise.resolve(opts.missing ? null : { context: opts.context ?? {} }),
      ),
    },
    botMessage: { findFirst },
  };
  const service = Object.create(ConversationService.prototype) as {
    humanPresenceState: ConversationService['humanPresenceState'];
  };
  Object.assign(service, { prisma });
  return { service, findFirst };
}

describe('ConversationService.humanPresenceState', () => {
  const since = new Date(NOW - 10 * 60_000);

  it('conversación inexistente: sin presencia', async () => {
    const { service } = build({ missing: true });
    await expect(service.humanPresenceState('c', since, NOW)).resolves.toEqual({
      lastHumanAt: null,
      pausedUntil: null,
      pausedByTeam: false,
    });
  });

  it('devuelve el último mensaje humano', async () => {
    const humanAt = new Date(NOW - 2 * 60_000);
    const { service } = build({ humanAt });
    const state = await service.humanPresenceState('c', since, NOW);
    expect(state.lastHumanAt).toEqual(humanAt);
  });

  it('la actividad sin texto cuenta y gana si es más reciente que el mensaje', async () => {
    const { service } = build({
      humanAt: new Date(NOW - 5 * 60_000),
      context: { actividadEquipoEn: iso(NOW - 60_000) },
    });
    const state = await service.humanPresenceState('c', since, NOW);
    expect(state.lastHumanAt?.getTime()).toBe(NOW - 60_000);
  });

  it('la actividad anterior a la ventana no cuenta', async () => {
    const { service } = build({
      context: { actividadEquipoEn: iso(NOW - 30 * 60_000) },
    });
    const state = await service.humanPresenceState('c', since, NOW);
    expect(state.lastHumanAt).toBeNull();
  });

  it('el reinicio de la conversación (closedAt) invalida la actividad anterior', async () => {
    const { service, findFirst } = build({
      context: {
        actividadEquipoEn: iso(NOW - 5 * 60_000),
        closedAt: iso(NOW - 2 * 60_000),
      },
    });
    const state = await service.humanPresenceState('c', since, NOW);
    expect(state.lastHumanAt).toBeNull();
    const call = findFirst.mock.calls[0] as unknown as [
      { where: { createdAt: { gte: Date } } },
    ];
    expect(call[0].where.createdAt.gte.getTime()).toBe(NOW - 2 * 60_000);
  });

  it('la pausa solo se informa si sigue vigente', async () => {
    const future = build({ context: { botPausedUntil: iso(NOW + 60_000) } });
    await expect(
      future.service.humanPresenceState('c', since, NOW),
    ).resolves.toMatchObject({ pausedUntil: new Date(NOW + 60_000) });
    const past = build({ context: { botPausedUntil: iso(NOW - 60_000) } });
    await expect(
      past.service.humanPresenceState('c', since, NOW),
    ).resolves.toMatchObject({ pausedUntil: null });
  });

  it('una pausa sin traspaso es del equipo; con traspaso del bot no', async () => {
    const panel = build({ context: { botPausedUntil: iso(NOW + 60_000) } });
    await expect(
      panel.service.humanPresenceState('c', since, NOW),
    ).resolves.toMatchObject({ pausedByTeam: true });
    const handoff = build({
      context: { botPausedUntil: iso(NOW + 60_000), handoffAt: iso(NOW) },
    });
    await expect(
      handoff.service.humanPresenceState('c', since, NOW),
    ).resolves.toMatchObject({ pausedByTeam: false });
  });
});
