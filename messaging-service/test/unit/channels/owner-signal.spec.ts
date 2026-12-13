import { BotSentMessageRegistry } from 'src/channels/whatsapp/baileys/BotSentMessageRegistry';
import { ackMeansOwner } from 'src/shared/whatsapp/owner-signal';

describe('ackMeansOwner', () => {
  const botIds = new Set(['bot-1']);
  const wasSent = (id: string) => botIds.has(id);

  it('el ack de un mensaje que envió el bot NO cuenta como dueña activa', () => {
    expect(
      ackMeansOwner({ messageId: 'bot-1', fromMe: true }, wasSent, false),
    ).toBe('own-bot');
  });

  it('el ack de un mensaje que escribió la dueña sí cuenta', () => {
    expect(
      ackMeansOwner({ messageId: 'owner-9', fromMe: true }, wasSent, false),
    ).toBe('owner');
  });

  it('se ignora tras una reconexión reciente y lo que no es fromMe', () => {
    expect(
      ackMeansOwner({ messageId: 'owner-9', fromMe: true }, wasSent, true),
    ).toBe('ignore');
    expect(
      ackMeansOwner({ messageId: 'owner-9', fromMe: false }, wasSent, false),
    ).toBe('ignore');
  });

  it('sin id de mensaje cuenta como dueña (no hay forma de saber que es del bot)', () => {
    expect(
      ackMeansOwner({ messageId: null, fromMe: true }, wasSent, false),
    ).toBe('owner');
  });
});

describe('BotSentMessageRegistry', () => {
  afterEach(() => jest.useRealTimers());

  it('consume borra el id pero wasSentByBot sigue reconociéndolo (varios acks)', () => {
    const registry = new BotSentMessageRegistry();
    registry.register('a');
    expect(registry.consume('a')).toBe(true);
    expect(registry.consume('a')).toBe(false);
    expect(registry.wasSentByBot('a')).toBe(true);
    expect(registry.wasSentByBot('a')).toBe(true);
  });

  it('un eco que llega pasados los 2 min se sigue reconociendo como del bot', () => {
    jest.useFakeTimers();
    const registry = new BotSentMessageRegistry();
    registry.register('a');
    jest.advanceTimersByTime(5 * 60_000);
    expect(registry.consume('a')).toBe(false);
    expect(registry.wasSentByBot('a')).toBe(true);
  });

  it('olvida los ids tras 30 min y respeta el tope', () => {
    jest.useFakeTimers();
    const registry = new BotSentMessageRegistry();
    registry.register('viejo');
    jest.advanceTimersByTime(31 * 60_000);
    registry.register('nuevo');
    expect(registry.wasSentByBot('viejo')).toBe(false);
    expect(registry.wasSentByBot('nuevo')).toBe(true);

    for (let i = 0; i < 5100; i++) registry.register(`m${i}`);
    expect(registry.wasSentByBot('m0')).toBe(false);
    expect(registry.wasSentByBot('m5099')).toBe(true);
  });
});
