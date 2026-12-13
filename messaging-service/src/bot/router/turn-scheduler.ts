import type { TurnRef } from './turn-types';

/**
 * - `reset`: reemplaza la espera anterior del chat (cada mensaje nuevo del
 *   cliente reinicia el debounce).
 * - `ifIdle`: no hace nada si el chat ya tiene un turno en espera (reintentos
 *   y recuperación: no deben pisar el lote del cliente).
 */
export type ScheduleMode = 'reset' | 'ifIdle';

/** Agenda turnos del bot por chat. Hoy en memoria; la cola de BullMQ la implementa igual. */
export interface TurnScheduler {
  schedule(
    key: string,
    ref: TurnRef,
    delayMs: number,
    mode: ScheduleMode,
  ): void;
  /** Asíncrono: con la cola, la verdad está en Redis y no en esta instancia. */
  hasPending(key: string): Promise<boolean>;
  cancel(key: string): void;
  /** Quién ejecuta el turno cuando vence la espera. */
  registerRunner(run: (ref: TurnRef) => Promise<void>): void;
}

export const TURN_SCHEDULER = Symbol('TURN_SCHEDULER');
