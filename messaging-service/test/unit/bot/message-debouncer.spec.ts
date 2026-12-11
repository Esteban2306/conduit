import { MessageDebouncer } from 'src/bot/router/MessageDebouncer';
import type { TurnRef } from 'src/bot/router/turn-types';
import { chatKey, sessionKeyFor } from 'src/shared/whatsapp/chat-key';
import { phoneToJid } from 'src/shared/whatsapp/jid.util';

const ref = (conversationId: string): TurnRef => ({
  conversationId,
  connectionId: 'conn',
  botConfigId: 'bot',
  tenantId: 'tenant',
});

describe('MessageDebouncer (TurnScheduler en memoria)', () => {
  let debouncer: MessageDebouncer;
  let run: jest.Mock<Promise<void>, [TurnRef]>;

  beforeEach(() => {
    jest.useFakeTimers();
    debouncer = new MessageDebouncer();
    run = jest.fn<Promise<void>, [TurnRef]>().mockResolvedValue(undefined);
    debouncer.registerRunner(run);
  });
  afterEach(() => {
    debouncer.onModuleDestroy();
    jest.useRealTimers();
  });

  it('ejecuta el turno con su referencia al vencer la espera', async () => {
    debouncer.schedule('k', ref('c1'), 1_000, 'reset');
    await expect(debouncer.hasPending('k')).resolves.toBe(true);
    jest.advanceTimersByTime(1_000);
    expect(run).toHaveBeenCalledWith(ref('c1'));
    await expect(debouncer.hasPending('k')).resolves.toBe(false);
  });

  it('reset reinicia la espera: un solo turno, con la última referencia', () => {
    debouncer.schedule('k', ref('c1'), 1_000, 'reset');
    jest.advanceTimersByTime(800);
    debouncer.schedule('k', ref('c2'), 1_000, 'reset');
    jest.advanceTimersByTime(800);
    expect(run).not.toHaveBeenCalled();
    jest.advanceTimersByTime(200);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(ref('c2'));
  });

  it('ifIdle no pisa un turno ya en espera', () => {
    debouncer.schedule('k', ref('c1'), 1_000, 'reset');
    debouncer.schedule('k', ref('c2'), 10, 'ifIdle');
    jest.advanceTimersByTime(1_000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(ref('c1'));
  });

  it('ifIdle agenda cuando el chat no tiene espera', () => {
    debouncer.schedule('k', ref('c1'), 500, 'ifIdle');
    jest.advanceTimersByTime(500);
    expect(run).toHaveBeenCalledWith(ref('c1'));
  });

  it('cancel evita que el turno se ejecute', async () => {
    debouncer.schedule('k', ref('c1'), 1_000, 'reset');
    debouncer.cancel('k');
    jest.advanceTimersByTime(5_000);
    expect(run).not.toHaveBeenCalled();
    await expect(debouncer.hasPending('k')).resolves.toBe(false);
  });

  it('un error del ejecutor no rompe el planificador', async () => {
    run.mockRejectedValueOnce(new Error('falló'));
    debouncer.schedule('k', ref('c1'), 10, 'reset');
    jest.advanceTimersByTime(10);
    await Promise.resolve();
    debouncer.schedule('k', ref('c2'), 10, 'reset');
    jest.advanceTimersByTime(10);
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe('sessionKeyFor', () => {
  it('coincide con chatKey del jid original (teléfono)', () => {
    expect(sessionKeyFor('conn', '573001234567')).toBe(
      chatKey('conn', phoneToJid('573001234567')),
    );
  });

  it('coincide con chatKey para una dirección LID', () => {
    expect(sessionKeyFor('conn', '98765432101@lid')).toBe(
      chatKey('conn', '98765432101@lid'),
    );
  });
});
