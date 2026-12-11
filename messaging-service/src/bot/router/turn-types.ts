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
}

/** Cómo debe salir una respuesta. */
export interface ReplyOptions {
  /**
   * La respuesta ya está comprometida (el turno hizo una reserva, un traspaso,
   * una verificación…): sale aunque el cliente escriba de nuevo, porque el
   * cliente debe enterarse de lo que ya pasó.
   */
  mustDeliver?: boolean;
}
