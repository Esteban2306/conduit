import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { MessageDebouncer } from 'src/bot/router/MessageDebouncer';
import { QueueTurnScheduler } from 'src/bot/router/QueueTurnScheduler';
import { TURN_SCHEDULER } from 'src/bot/router/turn-scheduler';
import type { TurnScheduler } from 'src/bot/router/turn-scheduler';

/** Misma selección que bot.module.ts, con el flag apagado: la cola no existe. */
describe('cola de turnos apagada (BOT_TURNS_QUEUE_ENABLED=false)', () => {
  it('arranca y apaga sin romper con providers nulos y usa el debounce en memoria', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: ConfigService, useValue: new ConfigService({}) },
        MessageDebouncer,
        { provide: QueueTurnScheduler, useFactory: () => null },
        {
          provide: TURN_SCHEDULER,
          useFactory: (
            queue: QueueTurnScheduler | null,
            memory: MessageDebouncer,
          ) => queue ?? memory,
          inject: [QueueTurnScheduler, MessageDebouncer],
        },
      ],
    }).compile();

    await moduleRef.init();
    const scheduler = moduleRef.get<TurnScheduler>(TURN_SCHEDULER);
    expect(scheduler).toBeInstanceOf(MessageDebouncer);
    await moduleRef.close();
  });
});
