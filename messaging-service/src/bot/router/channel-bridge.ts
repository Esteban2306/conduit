import { Injectable } from '@nestjs/common';
import type { WAMessageKey } from '@whiskeysockets/baileys';

/**
 * Lo único que el bot necesita del canal. El módulo de canales lo implementa
 * y lo registra al iniciar (ver ChannelsModule.onModuleInit), de modo que el
 * bot no importa nada del módulo de canales: la dependencia va solo de
 * canales hacia el bot.
 */
export interface ChannelPort {
  hasSession(connectionId: string): boolean;
  markRead(connectionId: string, keys: WAMessageKey[]): Promise<void>;
  isChatActive(chatKey: string, withinMs?: number): boolean;
  isTyping(chatKey: string): boolean;
  msSinceActive(chatKey: string): number;
  supersedeUnsent(conversationId: string): Promise<number>;
}

@Injectable()
export class ChannelBridge implements ChannelPort {
  private port: ChannelPort | null = null;

  register(port: ChannelPort): void {
    this.port = port;
  }

  /** Sin canal registrado todo responde "sin actividad": el bot no se bloquea. */
  hasSession(connectionId: string): boolean {
    return this.port?.hasSession(connectionId) ?? false;
  }

  markRead(connectionId: string, keys: WAMessageKey[]): Promise<void> {
    return this.port?.markRead(connectionId, keys) ?? Promise.resolve();
  }

  isChatActive(chatKey: string, withinMs?: number): boolean {
    return this.port?.isChatActive(chatKey, withinMs) ?? false;
  }

  isTyping(chatKey: string): boolean {
    return this.port?.isTyping(chatKey) ?? false;
  }

  msSinceActive(chatKey: string): number {
    return this.port?.msSinceActive(chatKey) ?? Number.POSITIVE_INFINITY;
  }

  supersedeUnsent(conversationId: string): Promise<number> {
    return this.port?.supersedeUnsent(conversationId) ?? Promise.resolve(0);
  }
}
