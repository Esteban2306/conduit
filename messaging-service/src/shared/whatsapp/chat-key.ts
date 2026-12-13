import { conversationAddress as normalizeAddress } from './jid.util';

export const CHAT_KEY_SEPARATOR = '|';

export function chatKey(connectionId: string, jid: string): string {
  return `${connectionId}${CHAT_KEY_SEPARATOR}${normalizeAddress(jid)}`;
}

export function chatKeyPrefix(connectionId: string): string {
  return `${connectionId}${CHAT_KEY_SEPARATOR}`;
}

/**
 * Clave de chat a partir de la dirección de la conversación (teléfono en
 * dígitos o "<lid>@lid"), tal como se guarda en `Conversation.phoneNumber`.
 * Es la misma que `chatKey` con el jid original, sin reconstruir el jid.
 */
export function sessionKeyFor(connectionId: string, address: string): string {
  return `${chatKeyPrefix(connectionId)}${normalizeAddress(address)}`;
}
