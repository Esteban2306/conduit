import type { Logger } from '@nestjs/common';
import {
  describeError,
  ThrottledErrorLog,
} from 'src/shared/throttled-error-log';
import { MessageDebouncer } from 'src/bot/router/MessageDebouncer';

function fakeLogger() {
  return { error: jest.fn(), log: jest.fn() } as unknown as Logger & {
    error: jest.Mock;
    log: jest.Mock;
  };
}

describe('ThrottledErrorLog', () => {
  it('registra el primero, omite los repetidos y reporta el conteo después', () => {
    const logger = fakeLogger();
    const log = new ThrottledErrorLog(logger, 'Redis', 30_000);

    log.error(new Error('ECONNREFUSED'), 1_000);
    log.error(new Error('ECONNREFUSED'), 2_000);
    log.error(new Error('ECONNREFUSED'), 3_000);
    expect(logger.error).toHaveBeenCalledTimes(1);

    log.error(new Error('ECONNREFUSED'), 40_000);
    expect(logger.error).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenLastCalledWith(
      expect.stringContaining('+2 iguales omitidos'),
    );
  });

  it('avisa una sola vez cuando la dependencia vuelve', () => {
    const logger = fakeLogger();
    const log = new ThrottledErrorLog(logger, 'Redis');

    log.recovered();
    expect(logger.log).not.toHaveBeenCalled();

    log.error(new Error('x'), 1_000);
    log.recovered();
    log.recovered();
    expect(logger.log).toHaveBeenCalledTimes(1);
  });

  it('describe un AggregateError con mensaje vacío por su primer error interno', () => {
    const inner = new Error('connect ECONNREFUSED ::1:6379');
    const aggregate = new AggregateError([inner], '');
    expect(describeError(aggregate)).toBe('connect ECONNREFUSED ::1:6379');
    expect(describeError('texto')).toBe('texto');
  });
});

const REF = {
  conversationId: 'c',
  connectionId: 'k',
  botConfigId: 'b',
  tenantId: 't',
};

describe('MessageDebouncer.onModuleDestroy', () => {
  it('cancela los turnos pendientes para que no disparen tras el apagado', async () => {
    jest.useFakeTimers();
    const debouncer = new MessageDebouncer();
    const onReady = jest.fn().mockResolvedValue(undefined);
    debouncer.registerRunner(onReady);

    debouncer.schedule('conv', REF, 1_000, 'reset');
    debouncer.onModuleDestroy();
    jest.advanceTimersByTime(5_000);

    expect(onReady).not.toHaveBeenCalled();
    await expect(debouncer.hasPending('conv')).resolves.toBe(false);
    jest.useRealTimers();
  });
});
