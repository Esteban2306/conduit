import { Injectable } from '@nestjs/common';
import { ChannelBridge } from 'src/bot/router/channel-bridge';
import { ConversationService } from 'src/bot/conversation/ConversationService';

/** Lo mínimo del chat y del bot que hace falta para decidir si hay un humano. */
export interface PresenceSubject {
  conversationId: string;
  sessionKey: string;
  botConfig: {
    humanTakeoverMinutes?: number | null;
    botResponseDelaySeconds?: number | null;
  };
}

export type PresenceSource = 'memory' | 'takeover' | 'paused';

export type Presence =
  | { active: false }
  | {
      active: true;
      source: PresenceSource;
      until: Date;
      /** Cuánto esperar antes de volver a intentar el turno. */
      retryInMs: number;
    };

/** Nunca se reintenta más rápido que esto: evita bucles calientes. */
const MIN_RETRY_MS = 5_000;
const RETRY_MARGIN_MS = 1_000;
/** Ventana mínima de actividad del equipo en memoria (ack, escritura, lectura). */
const MIN_MEMORY_WINDOW_MS = 30_000;
const DEFAULT_TAKEOVER_MINUTES = 10;
const DEFAULT_RESPONSE_DELAY_SECONDS = 15;

/**
 * Única fuente de verdad de «¿hay una persona del equipo atendiendo este chat?».
 * Combina la señal en memoria (actividad reciente del dueño en el socket) con
 * el estado durable (último mensaje humano, actividad sin texto, pausa).
 * Lo consultan el inicio del turno, las herramientas con efectos, el envío y
 * el traspaso, para que ningún punto decida por su cuenta con otra ventana.
 */
@Injectable()
export class HumanPresenceService {
  constructor(
    private readonly channel: ChannelBridge,
    private readonly conversations: ConversationService,
  ) {}

  memoryWindowMs(botConfig: PresenceSubject['botConfig']): number {
    const delay =
      botConfig.botResponseDelaySeconds ?? DEFAULT_RESPONSE_DELAY_SECONDS;
    return Math.max((delay + 5) * 1000, MIN_MEMORY_WINDOW_MS);
  }

  /**
   * `considerPause`: cuenta también la pausa que puso una persona (panel). Una
   * pausa de traspaso del propio bot no cuenta (sigue en modo callado). El
   * inicio del turno no la usa porque `applyPolicy` ya la trata.
   * Lanza si la base de datos falla: quien llama decide fallar cerrado.
   */
  async check(
    subject: PresenceSubject,
    options: { considerPause?: boolean; now?: number } = {},
  ): Promise<Presence> {
    const now = options.now ?? Date.now();
    const windowMs = this.memoryWindowMs(subject.botConfig);
    const sinceActive = this.channel.msSinceActive(subject.sessionKey);
    if (sinceActive < windowMs) {
      return active('memory', now + (windowMs - sinceActive), now);
    }

    const takeoverMs =
      (subject.botConfig.humanTakeoverMinutes ?? DEFAULT_TAKEOVER_MINUTES) *
      60_000;
    const state = await this.conversations.humanPresenceState(
      subject.conversationId,
      new Date(now - takeoverMs),
    );
    if (state.lastHumanAt) {
      const end = state.lastHumanAt.getTime() + takeoverMs;
      if (end > now) return active('takeover', end, now);
    }
    if (options.considerPause && state.pausedUntil && state.pausedByTeam) {
      const end = state.pausedUntil.getTime();
      if (end > now) return active('paused', end, now);
    }
    return { active: false };
  }

  /** El equipo está atendiendo pero no dejó texto (sticker, ubicación, video…). */
  async recordActivity(conversationId: string, at = new Date()): Promise<void> {
    await this.conversations.recordTeamActivity(conversationId, at);
  }
}

function active(source: PresenceSource, until: number, now: number): Presence {
  return {
    active: true,
    source,
    until: new Date(until),
    retryInMs: Math.max(until - now, MIN_RETRY_MS) + RETRY_MARGIN_MS,
  };
}
