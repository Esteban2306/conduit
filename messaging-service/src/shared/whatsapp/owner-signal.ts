/**
 * ¿Un ack o recibo de WhatsApp indica que la dueña está activa en el chat?
 *
 * Los acks (`messages.update`) y los recibos de lectura llegan también para los
 * mensajes que envía el propio bot. Contarlos como "la dueña está presente"
 * hacía que el bot se silenciara a sí mismo tras cada burbuja (respuestas
 * diferidas o descartadas). Solo cuentan los de mensajes que NO envió el bot.
 */
export type OwnerSignal = 'owner' | 'own-bot' | 'ignore';

export interface AckLike {
  /** Id del mensaje al que se refiere el ack. */
  messageId: string | null | undefined;
  fromMe: boolean;
}

export function ackMeansOwner(
  ack: AckLike,
  wasSentByBot: (messageId: string) => boolean,
  justReconnected: boolean,
): OwnerSignal {
  if (!ack.fromMe || justReconnected) return 'ignore';
  if (ack.messageId && wasSentByBot(ack.messageId)) return 'own-bot';
  return 'owner';
}
