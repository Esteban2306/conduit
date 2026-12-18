import {
  AWAITING_TEAM_KEY,
  PHOTO_REQUESTED_KEY,
  photoRequestedRecently,
  answersWithAmount,
  awaitsTeamAnswer,
  takeoverEndsAt,
} from './team-reply';
import {
  asksForPhotoRequest as asksWithRule,
  type PhotoRequestRule,
} from './photo-request';

// Regla de un bot que pide fotos de cabello (la que publica su `rule.photo_request`).
const HAIR_RULE: PhotoRequestRule = {
  subjects: ['cabello', 'pelo'],
  notice: 'El cliente envió la foto de su cabello.',
};
const asksForPhotoRequest = (text: string) => asksWithRule(text, HAIR_RULE);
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
      asksForPhotoRequest(
        '¡Claro, Luz! 📸 Envíame una foto de tu cabello tomada desde atrás, suelta y nítida.',
      ),
    ).toBe(true);
    expect(asksForPhotoRequest('Mándame una foto de tu pelo suelto')).toBe(
      true,
    );
  });

  it('no confunde el pedido del comprobante ni otras frases', () => {
    expect(
      asksForPhotoRequest('Envíame aquí la foto del comprobante del anticipo'),
    ).toBe(false);
    expect(asksForPhotoRequest('Tu cabello quedará hermoso')).toBe(false);
  });
});

describe('detección del pedido de foto (comportamiento fijado)', () => {
  const asks: Array<[string, string]> = [
    ['mayúsculas y tildes', 'Por favor ENVÍAME UNA FOTO DE TU CABELLO'],
    ['sin tildes', 'enviame una foto de tu cabello'],
    ['plural', 'Compártenos fotos de tu pelo'],
    ['adjunta', 'Adjunta una foto clara de tu cabello'],
    ['mándanos', 'Mándanos la foto de tu cabello seco'],
    ['mándame', 'Mándame una foto de tu pelo suelto'],
    ['envíanos', 'Envíanos una foto de tu cabello'],
    ['compártime', 'Compártime una foto de tu cabello'],
    ['con saludo y emoji', '¡Claro, Luz! 📸 Envíame una foto de tu cabello.'],
    ['en el límite de la ventana', `Envía una foto ${'a'.repeat(78)} cabello`],
  ];
  it.each(asks)('pide la foto: %s', (_name, text) => {
    expect(asksForPhotoRequest(text)).toBe(true);
  });

  const doesNot: Array<[string, string]> = [
    ['otra parte del cuerpo', 'Envíame una foto de tu piel'],
    [
      'corte de oración entre foto y cabello',
      'Envíame una foto. Tu cabello es bonito',
    ],
    ['sin verbo de envío', 'Tu foto del cabello es linda'],
    ['plural de pelo', 'Envíame una foto de tus pelos'],
    [
      'un carácter pasado de la ventana',
      `Envía una foto ${'a'.repeat(79)} cabello`,
    ],
    ['demasiado lejos', `Envíame una foto ${'muy '.repeat(25)}de tu cabello`],
    ['pregunta en medio', 'Envíame una foto? tu cabello'],
    ['comprobante', 'Envíame aquí la foto del comprobante del anticipo'],
    ['sin foto', 'Envíame tu cabello'],
    ['texto vacío', ''],
  ];
  it.each(doesNot)('no la pide: %s', (_name, text) => {
    expect(asksForPhotoRequest(text)).toBe(false);
  });

  it('la foto pedida vale unas horas y no antes de pedirla', () => {
    const at = new Date(NOW - 60_000).toISOString();
    expect(photoRequestedRecently({ [PHOTO_REQUESTED_KEY]: at }, NOW)).toBe(
      true,
    );
    const old = new Date(NOW - 4 * 3_600_000).toISOString();
    expect(photoRequestedRecently({ [PHOTO_REQUESTED_KEY]: old }, NOW)).toBe(
      false,
    );
    expect(photoRequestedRecently({}, NOW)).toBe(false);
    expect(photoRequestedRecently({ [PHOTO_REQUESTED_KEY]: null }, NOW)).toBe(
      false,
    );
  });

  it('la clave de contexto del pedido de foto no cambia', () => {
    expect(PHOTO_REQUESTED_KEY).toBe('fotoPedidaEn');
  });
});
