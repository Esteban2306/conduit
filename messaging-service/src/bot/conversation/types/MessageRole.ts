export enum MessageRole {
  USER = 'user',
  ASSISTANT = 'assistant',
  SYSTEM = 'system',
}

/**
 * Dirección de un mensaje. En la base es una columna de texto, no un enum de
 * Prisma: por eso es un objeto constante y no un `enum` de TypeScript, que no
 * se puede comparar con el `string` que devuelve la base.
 */
export const MessageDirection = {
  INBOUND: 'INBOUND',
  OUTBOUND: 'OUTBOUND',
} as const;
export type MessageDirection =
  (typeof MessageDirection)[keyof typeof MessageDirection];
