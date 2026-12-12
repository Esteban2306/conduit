import { formatBotEvent } from 'src/bot/router/bot-event';
import { ReplyMetricsService } from 'src/bot/router/reply-metrics.service';

describe('bot-event', () => {
  it('formatea una línea buscable y enmascara el chat', () => {
    const line = formatBotEvent('takeover_reply_discarded', {
      conv: 'c1',
      chat: '573001234567',
      source: 'memory',
      retryInMs: 6000,
    });
    expect(line).toBe(
      'bot_event=takeover_reply_discarded conv=c1 chat=***4567 source=memory retryInMs=6000',
    );
    expect(line).not.toContain('573001234567');
  });

  it('omite campos vacíos y no deja espacios en los valores', () => {
    expect(
      formatBotEvent('x', { a: undefined, b: null, c: 'dos palabras' }),
    ).toBe('bot_event=x c=dos_palabras');
  });

  it('los contadores nuevos existen y arrancan en cero', () => {
    const snapshot = new ReplyMetricsService().snapshot();
    for (const name of [
      'takeoverReplyDiscarded',
      'takeoverToolBlocked',
      'leaseLost',
      'ownAckIgnored',
      'humanNonTextTakeover',
      'sweeperGaveUp',
    ] as const) {
      expect(snapshot[name]).toBe(0);
    }
  });
});
