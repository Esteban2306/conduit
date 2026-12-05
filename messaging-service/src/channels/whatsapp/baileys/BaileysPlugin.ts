import { Injectable, Logger } from '@nestjs/common';
import { sleep } from 'src/shared/utils/sleep';
import {
  ChannelSendPayload,
  ChannelSendResult,
  IChannelPlugin,
  SendGate,
} from 'src/channels/types/IChannelPlugin';
import { BaileysRateLimiterRegistry } from './BaileysRateLimiterRegistry';
import { JobPriority, WarmupLevel } from './BaileysRateLimiter';
import { BaileysSessionManager } from './BaileysSessionManager';
import { randomBytes } from 'node:crypto';
import { WASocket } from '@whiskeysockets/baileys';
import { BotSentMessageRegistry } from 'src/channels/whatsapp/baileys/BotSentMessageRegistry';
import { normalizeWhatsAppAddress } from 'src/shared/whatsapp/whatsapp-address.util';
import { isLidAddress, phoneToJid } from 'src/shared/whatsapp/jid.util';
import { WhatsAppContactService } from 'src/shared/whatsapp/contacts/WhatsAppContactService';
import { SentMessageStore } from './SentMessageStore';
import { bubbleGapMs, typingMs } from 'src/shared/whatsapp/human-timing';
import {
  PRESENCE_TIMEOUT_MS,
  SEND_TIMEOUT_MS,
  TimeoutError,
  withTimeout,
} from './with-timeout';

@Injectable()
export class BaileysPlugin implements IChannelPlugin {
  readonly channel = 'WHATSAPP';
  readonly providerName = 'baileys';

  private readonly logger = new Logger(BaileysPlugin.name);

  constructor(
    private readonly limiters: BaileysRateLimiterRegistry,
    private readonly session: BaileysSessionManager,
    private readonly botSentRegistry: BotSentMessageRegistry,
    private readonly contacts: WhatsAppContactService,
    private readonly sentMessages: SentMessageStore,
  ) {}

  validateRecipient(address: string): boolean {
    return normalizeWhatsAppAddress(address) !== null;
  }

  async send(payload: ChannelSendPayload): Promise<ChannelSendResult> {
    const { connectionId } = payload;
    const isConversation = payload.priority === 'conversation';

    if (!connectionId) {
      return this.fail(
        'MISSING_CONNECTION_ID',
        'No se especificó connectionId para el envío por WhatsApp.',
        false,
      );
    }

    if (!this.session.isConnected(connectionId)) {
      return this.notConnected();
    }

    // Una dirección LID (cliente cuyo teléfono WhatsApp no reveló) solo es
    // válida para responderle: el negocio no puede iniciar con un LID.
    const to =
      isConversation && isLidAddress(payload.to)
        ? payload.to
        : normalizeWhatsAppAddress(payload.to);
    if (!to) {
      return this.fail(
        'INVALID_RECIPIENT',
        `Número inválido: ${payload.to}`,
        false,
      );
    }

    if (!isConversation) {
      const gate = await this.contacts.campaignGate(connectionId, to);
      if (!gate.allowed) {
        return this.fail(
          'RECIPIENT_NOT_OPTED_IN',
          `${gate.reason}. Por política anti-bloqueo, el negocio solo inicia mensajes con quien le escribió antes.`,
          false,
        );
      }
    }

    let limiter = this.limiters.get(connectionId);
    if (!limiter) {
      this.logger.warn(
        `Rate limiter ausente para conexión conectada ${connectionId}. Creando con nivel NORMAL por defecto.`,
      );
      limiter = this.limiters.getOrCreate(connectionId, WarmupLevel.NORMAL);
    }

    return limiter.enqueue(
      () => this.sendFlow(connectionId, { ...payload, to }, isConversation),
      {
        priority: isConversation
          ? JobPriority.CONVERSATION
          : JobPriority.CAMPAIGN,
        maxAttempts: 1,
        ...(isConversation && {
          chatKey: to,
          weight: payload.content.length,
        }),
      },
    );
  }

  /**
   * Se ejecuta cuando el rate limiter le da turno, que puede ser minutos u
   * horas después de encolar: el socket se obtiene aquí, no al encolar, para
   * no escribir sobre uno que ya se cerró por una reconexión.
   */
  private async sendFlow(
    connectionId: string,
    payload: ChannelSendPayload,
    isConversation: boolean,
  ): Promise<ChannelSendResult> {
    const sock = this.session.get(connectionId);
    if (!sock || !this.session.isConnected(connectionId)) {
      return this.notConnected();
    }

    // Quien escribió ya existe en WhatsApp: no hace falta consultar.
    if (!isConversation && !isLidAddress(payload.to)) {
      const hasWhatsApp = await this.checkWhatsAppAccount(
        sock,
        connectionId,
        payload.to,
      );
      if (!hasWhatsApp) {
        return this.fail(
          'NO_WHATSAPP_ACCOUNT',
          `El número ${payload.to} no tiene una cuenta de WhatsApp asociada.`,
          false,
        );
      }
    }

    return this.sendMessage(sock, payload, isConversation);
  }

  private async sendMessage(
    sock: WASocket,
    payload: ChannelSendPayload,
    isConversation: boolean,
  ): Promise<ChannelSendResult> {
    try {
      const jid = isLidAddress(payload.to)
        ? payload.to
        : phoneToJid(payload.to);
      const clean = this.stripHtml(payload.content);
      const text = isConversation ? clean : this.addInvisibleVariation(clean);

      const before = await this.checkGate(payload);
      if (before !== 'send') return this.gated(before);

      // "Escribiendo…" se hace por tramos: si el cliente vuelve a escribir, se
      // detiene en el acto y no sale una respuesta que ya no corresponde.
      // Antes de teclear, una pausa corta (sin "escribiendo"): entre burbujas
      // una persona no vuelve a teclear en el mismo instante en que envió.
      const gap = await this.typeFor(bubbleGapMs(), payload);
      if (gap) return this.gated(gap);
      await this.presence(sock, 'composing', jid);
      const stopped = await this.typeFor(typingMs(clean.length), payload);
      await this.presence(sock, 'paused', jid);
      if (stopped) return this.gated(stopped);

      const messageId =
        payload.messageId ??
        `3EB0${randomBytes(10).toString('hex').toUpperCase()}`;
      this.botSentRegistry.register(messageId);
      const response = await withTimeout(
        sock.sendMessage(jid, { text }, { messageId }),
        SEND_TIMEOUT_MS,
        'sendMessage',
      );

      if (response?.key?.id) {
        if (response.key.id !== messageId) {
          this.botSentRegistry.register(response.key.id);
        }
        this.sentMessages.remember(response.key.id, response.message);
      }

      return {
        success: true,
        provider: this.providerName,
        providerMessageId: response?.key?.id ?? undefined,
        raw: response,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof TimeoutError) {
        this.logger.error(`Send error: ${message}`);
        return this.fail(
          'SEND_TIMEOUT',
          'WhatsApp no confirmó el envío: puede haber llegado.',
          Boolean(payload.messageId),
        );
      }
      const isConnectionError = /connection|closed|timed out|socket/i.test(
        message,
      );
      const isOverlimit = /rate-overlimit|too many requests/i.test(message);
      this.logger.error(`Send error: ${message}`);

      return {
        success: false,
        provider: this.providerName,
        retryable: isConnectionError || isOverlimit,
        errorCode: isOverlimit
          ? 'RATE_OVERLIMIT'
          : isConnectionError
            ? 'CONNECTION_ERROR'
            : 'SEND_FAILED',
        error: message,
        raw: error,
      };
    }
  }

  private presence(
    sock: WASocket,
    state: 'composing' | 'paused',
    jid: string,
  ): Promise<void> {
    return withTimeout(
      sock.sendPresenceUpdate(state, jid),
      PRESENCE_TIMEOUT_MS,
      'sendPresenceUpdate',
    ).catch((error: unknown) => {
      this.logger.debug(
        `No se pudo mostrar "${state}": ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  /** Un fallo al consultar la compuerta nunca bloquea una respuesta. */
  private async checkGate(payload: ChannelSendPayload): Promise<SendGate> {
    if (!payload.gate) return 'send';
    try {
      return await payload.gate();
    } catch (error) {
      this.logger.warn(
        `No se pudo revisar si la respuesta sigue vigente; se envía: ${error instanceof Error ? error.message : String(error)}`,
      );
      return 'send';
    }
  }

  /** Espera `ms` revisando la compuerta cada segundo; devuelve por qué se detuvo, si lo hizo. */
  private async typeFor(
    ms: number,
    payload: ChannelSendPayload,
  ): Promise<Exclude<SendGate, 'send'> | null> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      await sleep(Math.min(1000, end - Date.now()));
      const verdict = await this.checkGate(payload);
      if (verdict !== 'send') return verdict;
    }
    return null;
  }

  private gated(verdict: Exclude<SendGate, 'send'>): ChannelSendResult {
    return verdict === 'cancel'
      ? this.fail(
          'SUPERSEDED',
          'El cliente escribió de nuevo: la respuesta quedó desactualizada.',
          false,
        )
      : this.fail(
          'CLIENT_TYPING',
          'El cliente está escribiendo: se espera antes de responder.',
          false,
        );
  }

  /**
   * Consultar `onWhatsApp` antes de cada envío es un patrón de enumeración
   * de contactos que WhatsApp vigila: el resultado se cachea por número.
   * Si la consulta falla se asume que existe (el envío dirá si no).
   */
  private async checkWhatsAppAccount(
    sock: WASocket,
    connectionId: string,
    phone: string,
  ): Promise<boolean> {
    const cached = await this.contacts
      .cachedExistence(connectionId, phone)
      .catch(() => null);
    if (cached !== null) return cached;

    try {
      const waResult = await withTimeout(
        sock.onWhatsApp(phone),
        PRESENCE_TIMEOUT_MS,
        'onWhatsApp',
      );
      const exists = waResult?.[0]?.exists ?? false;
      await this.contacts
        .saveExistence(connectionId, phone, exists)
        .catch(() => {});
      return exists;
    } catch {
      return true;
    }
  }

  isAvailable(connectionId?: string): boolean {
    return (
      Boolean(connectionId) && this.session.isConnected(connectionId as string)
    );
  }

  private notConnected(): ChannelSendResult {
    return this.fail(
      'WHATSAPP_NOT_CONNECTED',
      'WhatsApp no está conectado. Escanea el QR para reconectar.',
      true,
    );
  }

  private randomInt(min: number, max: number): number {
    return Math.floor(Math.random() * (max - min + 1)) + min;
  }

  private addInvisibleVariation(text: string): string {
    const invisibleChars = ['​', '‌', '‍', '﻿'];
    const lastChar = text.at(-1) ?? '';
    if (invisibleChars.includes(lastChar)) return text;

    const count = this.randomInt(1, 3);
    let suffix = '';
    for (let i = 0; i < count; i++) {
      suffix += invisibleChars[this.randomInt(0, invisibleChars.length - 1)];
    }
    return text + suffix;
  }

  private stripHtml(html: string): string {
    return html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .trim();
  }

  private fail(
    errorCode: string,
    error: string,
    retryable: boolean,
  ): ChannelSendResult {
    return {
      success: false,
      provider: this.providerName,
      retryable,
      errorCode,
      error,
      raw: null,
    };
  }
}
