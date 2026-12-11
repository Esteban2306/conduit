import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import type { ScheduleMode, TurnScheduler } from './turn-scheduler';
import type { TurnRef } from './turn-types';

interface ScheduledTurn {
  timer: NodeJS.Timeout;
  ref: TurnRef;
}

@Injectable()
export class MessageDebouncer implements TurnScheduler, OnModuleDestroy {
  private readonly logger = new Logger(MessageDebouncer.name);
  private readonly pending = new Map<string, ScheduledTurn>();
  private runner: ((ref: TurnRef) => Promise<void>) | null = null;

  registerRunner(run: (ref: TurnRef) => Promise<void>): void {
    this.runner = run;
  }

  schedule(
    key: string,
    ref: TurnRef,
    delayMs: number,
    mode: ScheduleMode = 'reset',
  ): void {
    const existing = this.pending.get(key);
    if (existing && mode === 'ifIdle') return;
    if (existing) clearTimeout(existing.timer);

    const entry: ScheduledTurn = {
      ref,
      timer: setTimeout(() => {
        if (this.pending.get(key) !== entry) return;
        this.pending.delete(key);
        if (!this.runner) {
          this.logger.error(`Sin ejecutor de turnos registrado para ${key}`);
          return;
        }
        this.runner(ref).catch((err: unknown) => {
          this.logger.error(
            `Error respondiendo ${key}: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      }, delayMs),
    };
    this.pending.set(key, entry);
  }

  /** Al apagar, un timer vivo dispararía el turno contra una base y un socket ya cerrados. */
  onModuleDestroy(): void {
    for (const entry of this.pending.values()) clearTimeout(entry.timer);
    this.pending.clear();
  }

  hasPending(key: string): Promise<boolean> {
    return Promise.resolve(this.pending.has(key));
  }

  cancel(key: string): void {
    const entry = this.pending.get(key);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.pending.delete(key);
    this.logger.debug(`Respuesta programada cancelada para ${key}`);
  }
}
