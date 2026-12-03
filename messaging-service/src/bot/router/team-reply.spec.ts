import {
  AWAITING_TEAM_KEY,
  asksForHairPhoto,
  answersWithAmount,
  awaitsTeamAnswer,
  takeoverEndsAt,
} from './team-reply';
import { ConversationService } from 'src/bot/conversation/ConversationService';

const NOW = new Date('2026-11-23T18:00:00.000Z').getTime();
const TEN_MIN = 10 * 60 * 1000;

describe('respuesta del equipo a una foto que el bot le pasó', () => {
  it('la espera tras un mensaje del equipo es la configurada, contada desde ese mensaje', () => {
    const createdAt = new Date(NOW - 6 * 60_000);
    expect(takeoverEndsAt({ createdAt }, TEN_MIN, NOW)).toEqual(
      new Date(createdAt.getTime() + TEN_MIN),
    );
    expect(takeoverEndsAt({ createdAt }, 5 * 60_000, NOW)).toBeNull();
  });

  it('espera la respuesta del equipo solo un tiempo y solo si trae un monto', () => {
    expect(
      awaitsTeamAnswer(
        { [AWAITING_TEAM_KEY]: new Date(NOW - 60_000).toISOString() },
        NOW,
      ),
    ).toBe(true);
    expect(
      awaitsTeamAnswer(
        { [AWAITING_TEAM_KEY]: new Date(NOW - 4 * 3_600_000).toISOString() },
        NOW,
      ),
    ).toBe(false);
    expect(awaitsTeamAnswer({}, NOW)).toBe(false);
    expect(answersWithAmount('Serán 200 para tu cabello')).toBe(true);
    expect(answersWithAmount('Te queda en $250.000')).toBe(true);
    expect(answersWithAmount('ya la reviso')).toBe(false);
    expect(answersWithAmount('te espero a las 10')).toBe(false);
    expect(answersWithAmount('a las 10:30 el 19/12')).toBe(false);
  });
});

describe('retomar tras la respuesta del equipo', () => {
  it('sigue encontrando la respuesta aunque la espera configurada pase de una hora', async () => {
    const findFirst = jest.fn().mockResolvedValue(null);
    const service = Object.assign(
      Object.create(ConversationService.prototype) as object,
      { prisma: { botMessage: { findFirst } } },
    ) as unknown as ConversationService;
    await service.teamAnswerToResume('c', { respuestaEquipo: 'm' }, 90, NOW);
    const [[query]] = findFirst.mock.calls as [
      [{ where: { createdAt: { gte: Date } } }],
    ];
    expect(NOW - query.where.createdAt.gte.getTime()).toBeGreaterThan(
      90 * 60_000,
    );
  });
});

describe('cuando el bot pide la foto del cabello', () => {
  it('reconoce el pedido de la foto del cabello', () => {
    expect(
      asksForHairPhoto(
        '¡Claro, Luz! 📸 Envíame una foto de tu cabello tomada desde atrás, suelta y nítida.',
      ),
    ).toBe(true);
    expect(asksForHairPhoto('Mándame una foto de tu pelo suelto')).toBe(true);
  });

  it('no confunde el pedido del comprobante ni otras frases', () => {
    expect(
      asksForHairPhoto('Envíame aquí la foto del comprobante del anticipo'),
    ).toBe(false);
    expect(asksForHairPhoto('Tu cabello quedará hermoso')).toBe(false);
  });
});
