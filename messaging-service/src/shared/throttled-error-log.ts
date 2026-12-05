import type { Logger } from '@nestjs/common';

const DEFAULT_INTERVAL_MS = 30_000;

/** `AggregateError` (IPv4 + IPv6 caídos) llega con mensaje vacío: se toma el primer error interno. */
export function describeError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  if (err.message) return err.message;
  const inner = (err as AggregateError).errors?.[0] as Error | undefined;
  return inner?.message ?? err.name;
}

/**
 * Una dependencia caída genera un error por intento de reconexión. Registra
 * el primero y luego uno por intervalo con el conteo de los omitidos, y avisa
 * una sola vez cuando la dependencia vuelve.
 */
export class ThrottledErrorLog {
  private lastLogAt = 0;
  private suppressed = 0;

  constructor(
    private readonly logger: Logger,
    private readonly label: string,
    private readonly intervalMs: number = DEFAULT_INTERVAL_MS,
  ) {}

  error(err: unknown, now: number = Date.now()): void {
    if (this.lastLogAt !== 0 && now - this.lastLogAt < this.intervalMs) {
      this.suppressed++;
      return;
    }
    const extra =
      this.suppressed > 0 ? ` (+${this.suppressed} iguales omitidos)` : '';
    this.suppressed = 0;
    this.lastLogAt = now;
    this.logger.error(`${this.label}: ${describeError(err)}${extra}`);
  }

  recovered(): void {
    if (this.lastLogAt === 0) return;
    this.logger.log(`${this.label} recuperado`);
    this.lastLogAt = 0;
    this.suppressed = 0;
  }
}
