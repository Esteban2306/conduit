import { Injectable } from '@nestjs/common';

/**
 * Ids de los mensajes que envió el propio bot, para distinguirlos de lo que
 * escribe la dueña desde su celular. Se registran ANTES de enviar, así el eco
 * no puede llegar antes que el registro.
 */
@Injectable()
export class BotSentMessageRegistry {
  /** Para `consume` (eco inmediato en `messages.upsert`). */
  private readonly ids = new Map<string, number>();
  /** Para `wasSentByBot` (acks y lecturas, que llegan más tarde y varias veces). */
  private readonly sent = new Map<string, number>();
  private readonly TTL_MS = 2 * 60 * 1000;
  private readonly SENT_TTL_MS = 30 * 60 * 1000;
  private readonly SENT_MAX = 5000;

  register(messageId: string): void {
    const now = Date.now();
    this.ids.set(messageId, now);
    this.sent.set(messageId, now);
    this.cleanup(now);
  }

  consume(messageId: string): boolean {
    const at = this.ids.get(messageId);
    this.ids.delete(messageId);
    return at !== undefined && Date.now() - at <= this.TTL_MS;
  }

  /** No consume: un mismo id recibe varios acks y lecturas. */
  wasSentByBot(messageId: string): boolean {
    const at = this.sent.get(messageId);
    return at !== undefined && Date.now() - at <= this.SENT_TTL_MS;
  }

  private cleanup(now: number): void {
    for (const [id, ts] of this.ids) {
      if (ts < now - this.TTL_MS) this.ids.delete(id);
    }
    for (const [id, ts] of this.sent) {
      if (ts < now - this.SENT_TTL_MS) this.sent.delete(id);
    }
    // Tope duro: los más antiguos primero (Map conserva el orden de inserción).
    for (const id of this.sent.keys()) {
      if (this.sent.size <= this.SENT_MAX) break;
      this.sent.delete(id);
    }
  }
}
