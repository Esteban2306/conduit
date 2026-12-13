import type { Logger } from '@nestjs/common';
import { maskChat } from './turn-trace';

type EventValue = string | number | boolean | null | undefined;

export interface BotEventFields {
  conv?: string;
  /** Dirección del chat: se enmascara siempre, nunca se registra completa. */
  chat?: string;
  [field: string]: EventValue;
}

/**
 * Una línea estructurada por evento de seguridad del bot, fácil de buscar en
 * los logs: `bot_event=<nombre> conv=<id> chat=***1234 clave=valor …`.
 * Nunca incluye el teléfono completo.
 */
export function formatBotEvent(name: string, fields: BotEventFields): string {
  const parts = [`bot_event=${name}`];
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue;
    const text =
      key === 'chat' && typeof value === 'string'
        ? maskChat(value)
        : String(value);
    parts.push(`${key}=${text.replace(/\s+/g, '_')}`);
  }
  return parts.join(' ');
}

export function botEvent(
  logger: Pick<Logger, 'log'>,
  name: string,
  fields: BotEventFields,
): void {
  logger.log(formatBotEvent(name, fields));
}
