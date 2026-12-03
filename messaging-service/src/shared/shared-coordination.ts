import { Injectable, Logger } from '@nestjs/common';
import { RedisService } from './redis';
import { ThrottledErrorLog } from './throttled-error-log';

/**
 * Coordinación de MEJOR ESFUERZO entre instancias, apoyada en Redis.
 *
 * Sirve para cosas donde equivocarse es barato (no repetir un aviso al equipo).
 * No sirve para exclusión mutua que proteja datos: eso vive en Postgres (por
 * ejemplo el lock del turno, `ConversationService.acquireLock`).
 *
 * Si Redis no responde, cae a una memoria local con la misma regla: el sistema
 * se comporta como antes de existir Redis en vez de dejar de avisar.
 */
@Injectable()
export class SharedCoordination {
  private readonly logger = new Logger(SharedCoordination.name);
  private readonly errorLog = new ThrottledErrorLog(
    this.logger,
    'Coordinación',
  );
  private readonly local = new Map<string, number>();

  constructor(private readonly redis: RedisService) {}

  /**
   * `true` solo para el primero que reclama `key` dentro de `ttlMs`; todos los
   * demás (en cualquier instancia) reciben `false` hasta que venza.
   */
  async claimOnce(key: string, ttlMs: number): Promise<boolean> {
    try {
      const reply = await this.redis
        .getClient()
        .set(this.redisKey(key), '1', 'PX', Math.ceil(ttlMs), 'NX');
      this.errorLog.recovered();
      return reply === 'OK';
    } catch (error) {
      this.errorLog.error(error);
      return this.claimLocal(key, ttlMs);
    }
  }

  /** Devuelve la reclamación (p. ej. cuando el aviso no llegó a entregarse). */
  async forget(key: string): Promise<void> {
    this.local.delete(key);
    // Un reintento: si el DEL falla, el aviso fallido quedaría suprimido toda la ventana.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await this.redis.getClient().del(this.redisKey(key));
        return;
      } catch (error) {
        this.errorLog.error(error);
      }
    }
  }

  /** El entorno va en la clave: staging y producción pueden compartir Redis. */
  private redisKey(key: string): string {
    return `conduit:${process.env.NODE_ENV ?? 'dev'}:claim:${key}`;
  }

  private claimLocal(key: string, ttlMs: number): boolean {
    const now = Date.now();
    const until = this.local.get(key);
    if (until !== undefined && until > now) return false;
    this.local.set(key, now + ttlMs);
    if (this.local.size > 5_000) {
      for (const [k, v] of this.local) if (v <= now) this.local.delete(k);
    }
    return true;
  }
}
