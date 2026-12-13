import type { LeaseState } from 'src/bot/conversation/lease-heartbeat';
import type { RoutingBotConfig } from 'src/bot/config/BotConfigService';

/** Tipos compartidos entre BotRouter (entrada del turno) y TurnProcessor (respuesta). */

export interface TurnContext {
  tenantId: string;
  sessionKey: string;
  phoneNumber: string;
  botConfig: RoutingBotConfig;
  connectionId: string;
  conversationId: string;
  /**
   * Hora del último mensaje del cliente que la pasada en curso está
   * contestando. Con ella se sabe si, al salir la respuesta, el cliente ya
   * escribió algo más y la respuesta quedó desactualizada.
   */
  answeredUntil?: Date | null;
  /** Reserva del turno: si se perdió, otra instancia puede estar contestando. */
  lease?: LeaseState;
}

/**
 * Referencia mínima y serializable a un turno pendiente: solo ids. Es lo que
 * se programa (en memoria o en una cola); el turno se rehidrata desde la base
 * al ejecutarse, así que no viaja ni el teléfono ni la configuración del bot.
 */
export interface TurnRef {
  conversationId: string;
  connectionId: string;
  botConfigId: string;
  tenantId: string;
}

/** Cómo debe salir una respuesta. */
export interface ReplyOptions {
  /**
   * La respuesta ya está comprometida (el turno hizo una reserva, un traspaso,
   * una verificación…): sale aunque el cliente escriba de nuevo, porque el
   * cliente debe enterarse de lo que ya pasó.
   */
  mustDeliver?: boolean;
  /**
   * `respect` (por defecto): si el equipo atiende el chat, la respuesta no sale
   * y el turno se reagenda. `effect`: es la confirmación de algo que el bot ya
   * hizo (una reserva): la clienta debe enterarse aunque el equipo esté.
   */
  humanGate?: 'respect' | 'effect';
}
