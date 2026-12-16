import {
  classifyHumanMessage,
  HumanMessageClassification,
} from 'src/shared/whatsapp/human-message';
import { botEvent } from './bot-event';
import { maskPhone } from 'src/shared/security/mask-phone';
import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { BotConfigService } from 'src/bot/config/BotConfigService';
import { ConversationService } from 'src/bot/conversation/ConversationService';
import { WAMessage } from '@whiskeysockets/baileys';
import { BotStatus } from '@prisma/client';
import { ConversationContext } from 'src/bot/conversation/interfaces/ConversationContext';
import { randomUUID } from 'node:crypto';
import {
  LeaseState,
  startLeaseHeartbeat,
} from 'src/bot/conversation/lease-heartbeat';
import { ChannelBridge } from './channel-bridge';
import { TurnProcessor } from './TurnProcessor';
import { TurnContext, TurnRef } from './turn-types';
import { RETAINED_IMAGES } from './retained-images';
import { extractContent, OWNER_ACTIVE_DISCARD_MS } from './turn-helpers';
import { ImageBundle, ImageTurnService } from './ImageTurnService';
import { TURN_SCHEDULER, type TurnScheduler } from './turn-scheduler';
import {
  AudioTranscriptionService,
  transcribedContent,
} from 'src/bot/ai/AudioTranscriptionService';
import { SystemPauseService } from 'src/bot/pause/SystemPause.service';
import { HANDOFF_AT_KEY } from 'src/bot/handoff/handoff-defaults';
import {
  AWAITING_TEAM_KEY,
  TEAM_ANSWER_KEY,
  AWAITING_TEAM_MAX_MS,
  AWAITING_ADVICE_KEY,
  photoRequestedRecently,
  awaitsTeamAnswer,
  isHandoffPause,
} from './team-reply';
import { maskChat } from './turn-trace';
import { jittered } from 'src/shared/whatsapp/human-timing';
import { isTaskDone } from 'src/bot/intent/intent-turn';
import { ImagePrefetchService } from './ImagePrefetch.service';
import { isIgnorableAcknowledgement } from './acknowledgement';
import { isClosingMessage } from './conversation-closure';
import {
  conversationAddress,
  isIgnorableJid,
} from 'src/shared/whatsapp/jid.util';
import { chatKey, sessionKeyFor } from 'src/shared/whatsapp/chat-key';
import { MutedContactService } from 'src/bot/mute/MutedContact.service';
import { maskError } from 'src/shared/security/mask-secrets';
import {
  EXPIRED_REPLY,
  IGNORED_INBOUND,
} from 'src/bot/conversation/ConversationService';
import { ReplyMetricsService } from './reply-metrics.service';
import { RetainedImages } from './retained-images';
import { describeError } from 'src/shared/throttled-error-log';

export interface IncomingMessageDto {
  phoneNumber: string;
  content: string;
  hasImage: boolean;
  imageUrl?: string;
}

/** Cada cuánto se renueva el lock del turno (el plazo es de 120 s). */
const LOCK_RENEW_MS = 30_000;
const SWEEP_WINDOW_MS = 60 * 60_000;
const SWEEP_MAX_PER_WINDOW = 3;
/** Espera antes de reintentar cuando el turno vence con la conversación ocupada. */
const BUSY_RETRY_MS = 2_000;
/** Espera breve antes de responder tras reanudar el bot desde el panel. */
const RESUME_DELAY_MS = 1_000;

@Injectable()
export class BotRouter {
  private readonly logger = new Logger(BotRouter.name);

  /**
   * Atajo local para no gastar una consulta cuando esta misma instancia ya
   * está en el turno. La exclusión real es el lock en la base.
   */
  private readonly processingConversations = new Set<string>();
  private readonly RECOVERY_STAGGER_MS = 3000;

  constructor(
    private readonly channel: ChannelBridge,
    private readonly botConfigService: BotConfigService,
    private readonly conversationService: ConversationService,
    @Inject(TURN_SCHEDULER) private readonly debouncer: TurnScheduler,
    private readonly images: ImageTurnService,
    private readonly replyMetrics: ReplyMetricsService,
    private readonly systemPause: SystemPauseService,
    private readonly imagePrefetch: ImagePrefetchService<ImageBundle>,
    private readonly processor: TurnProcessor,
    @Inject(RETAINED_IMAGES)
    private readonly retainedImages: RetainedImages<WAMessage>,
    @Optional()
    private readonly audioTranscription?: AudioTranscriptionService,
    @Optional() private readonly mutedContacts?: MutedContactService,
  ) {
    this.debouncer.registerRunner((ref) => this.runTurn(ref));
  }

  /**
   * Ejecuta un turno agendado: rehidrata la conversación y la configuración
   * del bot desde la base (el agendado solo guarda ids). Si el bot se apagó o
   * la conversación ya no existe mientras esperaba, el turno se descarta.
   */
  async runTurn(ref: TurnRef): Promise<void> {
    let conversation: Awaited<ReturnType<ConversationService['findById']>>;
    try {
      conversation = await this.conversationService.findById(
        ref.conversationId,
      );
    } catch (error) {
      if (error instanceof NotFoundException) {
        this.logger.warn(
          `Turno descartado: la conversación ${ref.conversationId} ya no existe.`,
        );
        return;
      }
      throw error;
    }
    if (conversation.botConfigId !== ref.botConfigId) {
      this.logger.warn(
        `Turno descartado: la conversación ${ref.conversationId} no pertenece al bot ${ref.botConfigId}.`,
      );
      return;
    }
    const botConfig = await this.botConfigService.getConfigForRouting(
      ref.botConfigId,
      ref.tenantId,
    );
    if (!botConfig || botConfig.status !== BotStatus.ACTIVE) {
      this.logger.debug(
        `Turno descartado: el bot ${ref.botConfigId} no está activo.`,
      );
      return;
    }
    const sessionKey = sessionKeyFor(
      ref.connectionId,
      conversation.phoneNumber,
    );
    // Durante la rehidratación pudo llegar un mensaje nuevo: su lote ya tiene
    // turno agendado y responder ahora contestaría a media frase.
    if (await this.debouncer.hasPending(sessionKey)) return;
    await this.respond({
      tenantId: ref.tenantId,
      sessionKey,
      phoneNumber: conversation.phoneNumber,
      botConfig,
      connectionId: ref.connectionId,
      conversationId: ref.conversationId,
    });
  }

  /** La respuesta de un turno vive en TurnProcessor; aquí solo se enlaza el reintento. */
  private answerPending(turn: TurnContext): Promise<void> {
    return this.processor.answerPending(turn, (t, delayMs) =>
      this.scheduleRetry(t, delayMs),
    );
  }

  async route(
    messages: WAMessage[],
    botConfigId: string,
    connectionId: string,
    tenantId: string,
  ): Promise<void> {
    for (const message of messages) {
      await this.handleMessage(
        message,
        botConfigId,
        connectionId,
        tenantId,
      ).catch((err) => {
        this.logger.error(
          `Error procesando mensaje ${message.key.id}: ${describeError(err)}`,
        );
      });
    }
  }

  private async handleMessage(
    message: WAMessage,
    botConfigId: string,
    connectionId: string,
    tenantId: string,
  ): Promise<void> {
    if (message.key.fromMe) return;

    const jid = message.key.remoteJidAlt ?? message.key.remoteJid;
    if (!jid || isIgnorableJid(jid)) return;

    const messageId = message.key.id;
    if (!messageId) return;

    // Teléfono si se conoce; si WhatsApp solo dio un LID, "<lid>@lid".
    const phoneNumber = conversationAddress(jid);
    const sessionKey = chatKey(connectionId, jid);

    const botConfig = await this.botConfigService.getConfigForRouting(
      botConfigId,
      tenantId,
    );

    if (!botConfig) {
      this.logger.error(
        `Inconsistencia de datos: la conexión ${connectionId} (tenant ${tenantId}) ` +
          `apunta a botConfigId ${botConfigId}, que no existe o no pertenece a ` +
          `este tenant. Revisa WhatsAppConnection.botConfigId para esta conexión. ` +
          `Mensaje de ${maskPhone(phoneNumber)} ignorado.`,
      );
      return;
    }

    const botInactive = botConfig.status !== BotStatus.ACTIVE;
    if (botInactive) {
      this.logger.warn(
        `El bot "${botConfig.name}" (${botConfig.id}) de la conexión ${connectionId} ` +
          `está en estado ${botConfig.status}, no ACTIVE: el mensaje de ${maskPhone(phoneNumber)} ` +
          `se guarda sin respuesta automática. Actívalo desde el panel para que responda.`,
      );
    }

    const paused = await this.systemPause.isPaused(tenantId);
    const muted =
      !botInactive && !paused && this.mutedContacts
        ? await this.mutedContacts
            .isMuted(botConfig.id, phoneNumber, connectionId)
            .catch((error: unknown) => {
              this.logger.warn(
                `No se pudo revisar si ${maskPhone(phoneNumber)} está silenciado; se atiende normal: ${maskError(error)}`,
              );
              return false;
            })
        : false;
    const silent = botInactive || paused || muted;

    const messageTimestap = Number(message.messageTimestamp ?? 0) * 1000;
    const messageAgeMs = Date.now() - messageTimestap;
    const MaxAgeMs = (botConfig.maxMessageAgeMinutes ?? 1440) * 60 * 1000;

    if (messageAgeMs > MaxAgeMs) {
      this.logger.debug(
        `Mensage de ${maskPhone(phoneNumber)} igonrado: anguedad ${Math.round(messageAgeMs / 60000)} min > limite ${botConfig.maxMessageAgeMinutes} min`,
      );

      if (!silent) void this.markAsRead(message, connectionId);
      return;
    }

    const extracted = extractContent(message);
    const { hasImage } = extracted;
    let text = extracted.text;
    if (!silent && message.message?.audioMessage && this.audioTranscription) {
      const result = await this.audioTranscription.transcribe(
        message,
        botConfig.id,
      );
      this.replyMetrics.increment(
        result.kind === 'TEXT'
          ? 'audioTranscribed'
          : result.kind === 'TOO_LONG'
            ? 'audioTooLong'
            : 'audioUntranscribed',
      );
      text = transcribedContent(result);
    }

    if (!text && !hasImage) {
      if (!silent) void this.markAsRead(message, connectionId);
      return;
    }

    const conversation = await this.conversationService.getOrCreate({
      botConfigId: botConfig.id,
      phoneNumber,
      tenantId: botConfig.tenantId,
      connectionId,
    });

    let ignorable = false;
    if (text && !hasImage && text.length <= 40) {
      const lastBotMessage = await this.conversationService.lastOutboundContent(
        botConfig.id,
        phoneNumber,
      );
      const hasPending = await this.debouncer.hasPending(sessionKey);
      ignorable = isIgnorableAcknowledgement(
        text,
        lastBotMessage,
        hasPending,
        isTaskDone(conversation.context as Record<string, unknown>),
      );
      if (!ignorable && !hasPending && isClosingMessage(text, lastBotMessage)) {
        if (await this.processor.conversationEndActive(botConfig.id)) {
          this.replyMetrics.increment('closureIgnored');
          ignorable = true;
        } else {
          // Sin la regla activa nada cambia: solo se mide cuánto se ahorraría.
          this.replyMetrics.increment('closureShadow');
          this.logger.debug(
            `[SHADOW] cierre de conversación en ${maskPhone(phoneNumber)}: con rule.conversation_end activa no se respondería.`,
          );
        }
      }
    }

    const saved = await this.conversationService.saveInbound(
      conversation.id,
      text ?? '[imagen]',
      hasImage,
      connectionId,
      {
        waMessageId: messageId,
        processedBy: ignorable || silent ? IGNORED_INBOUND : undefined,
      },
    );
    if (!saved.created) {
      this.logger.debug(
        `Mensaje ${messageId} ya guardado; se ignora el duplicado.`,
      );
      return;
    }

    if (silent) {
      this.logger.debug(
        `${muted ? 'Contacto silenciado' : paused ? 'Sistema en pausa' : 'Bot apagado'}: mensaje de ${maskPhone(phoneNumber)} guardado sin respuesta automática.`,
      );
      return;
    }

    if (ignorable) {
      this.logger.debug(
        `Acuse de recibo de ${maskPhone(phoneNumber)}: "${text}" (sin pregunta abierta). Marcando leído.`,
      );
      void this.markAsRead(message, connectionId);
      return;
    }

    await this.processor.discardOutdatedReplies(conversation.id, phoneNumber);

    if (hasImage) {
      this.retainedImages.keep(conversation.id, message);
      if (
        botConfig.imageAnalysisEnabled &&
        !this.conversationService.isBotPaused(
          conversation.context as ConversationContext,
        )
      ) {
        this.imagePrefetch.schedule(conversation.id, messageId, async () => {
          if (
            !(await this.processor.teamIsAway(
              botConfig,
              sessionKey,
              conversation.id,
            ))
          ) {
            return { kind: 'SKIPPED' };
          }
          return this.images.buildImageBundle({
            message,
            botConfigId: botConfig.id,
            conversationId: conversation.id,
            tenantId,
            phoneNumber,
          });
        });
      }
    }

    const turn: TurnContext = {
      tenantId,
      sessionKey,
      phoneNumber,
      botConfig,
      connectionId,
      conversationId: conversation.id,
    };
    this.debouncer.schedule(
      sessionKey,
      this.refOf(turn),
      jittered((botConfig.botResponseDelaySeconds ?? 15) * 1000),
      'reset',
    );
  }

  private refOf(turn: TurnContext): TurnRef {
    return {
      conversationId: turn.conversationId,
      connectionId: turn.connectionId,
      botConfigId: turn.botConfig.id,
      tenantId: turn.tenantId,
    };
  }

  /**
   * Barrido periódico: reagenda (ifIdle) las conversaciones con mensajes sin
   * responder que ningún puntero ni turno en curso cubre. Deriva todo de la
   * base, así que un puntero perdido (Redis, reinicio) no deja a nadie sin
   * respuesta. Tope por conversación para no insistir en chats que el bot
   * decide no contestar (pausa, equipo presente, silenciada).
   */
  sweepPending(
    connectionId: string,
    botConfigId: string,
    tenantId: string,
  ): Promise<number> {
    const now = Date.now();
    for (const [id, entry] of this.sweepCounts) {
      if (now - entry.since > SWEEP_WINDOW_MS) this.sweepCounts.delete(id);
    }
    return this.recoverPending(
      connectionId,
      botConfigId,
      tenantId,
      (c, takeover) => {
        if (this.processingConversations.has(c.id)) return false;
        const entry = this.sweepCounts.get(c.id) ?? { n: 0, since: now };
        if (entry.n >= SWEEP_MAX_PER_WINDOW) {
          void this.conversationService.reportStalled(c.id, entry.n, takeover);
          return false;
        }
        this.sweepCounts.set(c.id, { n: entry.n + 1, since: entry.since });
        return true;
      },
    );
  }

  private readonly sweepCounts = new Map<
    string,
    { n: number; since: number }
  >();

  async recoverPending(
    connectionId: string,
    botConfigId: string,
    tenantId: string,
    accept: (
      conversation: { id: string },
      takeoverMinutes: number,
    ) => boolean = () => true,
  ): Promise<number> {
    const botConfig = await this.botConfigService.getConfigForRouting(
      botConfigId,
      tenantId,
    );
    if (!botConfig || botConfig.status !== BotStatus.ACTIVE) return 0;

    const since = new Date(
      Date.now() - (botConfig.maxMessageAgeMinutes ?? 1440) * 60_000,
    );
    const withPending =
      await this.conversationService.findConversationsWithPending(
        botConfig.id,
        connectionId,
        since,
        new Date(),
        botConfig.humanTakeoverMinutes ?? 10,
      );
    // La reanudación tras el equipo es un añadido: si falla, no debe tumbar
    // la recuperación de los mensajes pendientes de siempre.
    const withTeamResume = await this.conversationService
      .findConversationsWithTeamResume(
        botConfig.id,
        connectionId,
        since,
        botConfig.humanTakeoverMinutes ?? 10,
      )
      .catch((error: unknown) => {
        this.logger.warn(
          `No se pudo buscar reanudaciones tras el equipo en ${connectionId}: ${String(error)}`,
        );
        return [];
      });
    const conversations = [
      ...new Map(
        [...withPending, ...withTeamResume].map((c) => [c.id, c]),
      ).values(),
    ].filter((c) => accept(c, botConfig.humanTakeoverMinutes ?? 10));
    const baseDelay = (botConfig.botResponseDelaySeconds ?? 15) * 1000;

    conversations.forEach((conversation, index) => {
      const sessionKey = sessionKeyFor(connectionId, conversation.phoneNumber);
      this.debouncer.schedule(
        sessionKey,
        {
          conversationId: conversation.id,
          connectionId,
          botConfigId: botConfig.id,
          tenantId,
        },
        baseDelay + index * this.RECOVERY_STAGGER_MS,
        'ifIdle',
      );
    });

    if (conversations.length > 0) {
      this.logger.log(
        `Recuperación en ${connectionId}: ${conversations.length} conversación(es) (${withPending.length} con mensajes sin responder, ${withTeamResume.length} por reanudar tras el equipo).`,
      );
    }
    return conversations.length;
  }

  /**
   * Reanuda el bot en una conversación (desde el panel) y responde lo que
   * el cliente haya escrito mientras estuvo en pausa.
   */
  async resumeConversation(
    conversationId: string,
    tenantId: string,
  ): Promise<void> {
    const conversation =
      await this.conversationService.findById(conversationId);
    await this.conversationService.resumeBot(conversationId, 'panel');
    await this.conversationService.restoreIgnoredSinceLastReply(conversationId);
    await this.conversationService.updateContext(conversationId, {
      contextPatch: { [AWAITING_ADVICE_KEY]: null },
    });

    if (!conversation.lastConnectionId) return;
    const botConfig = await this.botConfigService.getConfigForRouting(
      conversation.botConfigId,
      tenantId,
    );
    if (!botConfig || botConfig.status !== BotStatus.ACTIVE) return;

    // Se agenda en vez de ejecutarse aquí: esta petición HTTP puede haber caído
    // en una instancia que no tiene el socket de la conexión.
    this.debouncer.schedule(
      sessionKeyFor(conversation.lastConnectionId, conversation.phoneNumber),
      {
        conversationId,
        connectionId: conversation.lastConnectionId,
        botConfigId: botConfig.id,
        tenantId,
      },
      RESUME_DELAY_MS,
      // 'reset': la reanudación debe atenderse aunque hubiera un reintento largo
      // (p. ej. esperando al equipo) que la pausa ya dejó sin sentido.
      'reset',
    );
  }

  /**
   * Un solo turno de IA a la vez por conversación. Si el turno vence mientras
   * la conversación se procesa, se vuelve a agendar en unos segundos en vez de
   * descartarlo: cada pasada lee de la base todo lo pendiente, así que lo que
   * llegó durante la anterior se responde en la siguiente. No hay estado en
   * memoria que perder ni que otra instancia deba ver.
   */
  private async respond(turn: TurnContext): Promise<void> {
    const id = turn.conversationId;

    if (await this.systemPause.isPaused(turn.tenantId)) {
      this.logger.debug(
        `Sistema en pausa: no se responde la conversación ${id}.`,
      );
      return;
    }

    if (this.processingConversations.has(id)) {
      this.logger.debug(
        `Conversación ${id} en proceso: se vuelve a agendar para responder lo nuevo.`,
      );
      this.scheduleRetry(turn, BUSY_RETRY_MS);
      return;
    }

    this.processingConversations.add(id);
    try {
      const owner = randomUUID();
      const locked = await this.conversationService.acquireLock(id, owner);
      if (!locked) {
        this.logger.warn(
          `Conversación ${id} bloqueada por otro proceso; se reintenta en breve.`,
        );
        this.scheduleRetry(turn, 10_000);
        return;
      }

      // El turno puede durar más que el plazo del lock (varias pasadas, esperas
      // de escritura): se renueva mientras trabajamos.
      const lease = new LeaseState();
      turn.lease = lease;
      const stopHeartbeat = startLeaseHeartbeat(
        () => this.conversationService.renewLock(id, owner),
        LOCK_RENEW_MS,
        () =>
          this.logger.error(
            `Se perdió el lock de la conversación ${id}: otra instancia la está procesando.`,
          ),
        lease,
      );
      try {
        await this.answerPending(turn);
      } finally {
        stopHeartbeat();
        this.processor.clearReadGate(id);
        await this.conversationService.releaseLock(id, owner);
      }
    } finally {
      this.processingConversations.delete(id);
    }
  }

  /**
   * Vuelve a intentar responder más tarde. Si ya hay un lote del cliente en
   * espera, ese lote disparará la respuesta y no hace falta programar nada
   * (reemplazar su callback perdería los textos acumulados).
   */
  private scheduleRetry(turn: TurnContext, delayMs: number): void {
    this.debouncer.schedule(
      turn.sessionKey,
      this.refOf(turn),
      delayMs,
      'ifIdle',
    );
  }

  /**
   * Mensaje que llegó con demasiada antigüedad para responderse solo (por
   * ejemplo tras una caída larga): se guarda para que el equipo lo vea y
   * queda fuera de lo pendiente del bot. Devuelve el chat afectado.
   */
  async recordMissedInbound(
    message: WAMessage,
    botConfigId: string,
    connectionId: string,
    tenantId: string,
  ): Promise<string | null> {
    const jid = message.key.remoteJidAlt ?? message.key.remoteJid;
    const messageId = message.key.id;
    if (!jid || !messageId || isIgnorableJid(jid)) return null;

    const { text, hasImage } = extractContent(message);
    if (!text && !hasImage) return null;

    const botConfig = await this.botConfigService.getConfigForRouting(
      botConfigId,
      tenantId,
    );
    if (!botConfig) return null;

    const phoneNumber = conversationAddress(jid);
    const conversation = await this.conversationService.getOrCreate({
      botConfigId: botConfig.id,
      phoneNumber,
      tenantId: botConfig.tenantId,
      connectionId,
    });
    const saved = await this.conversationService.saveInbound(
      conversation.id,
      text ?? '[imagen]',
      hasImage,
      connectionId,
      { waMessageId: messageId, processedBy: EXPIRED_REPLY },
    );
    return saved.created ? phoneNumber : null;
  }

  /**
   * El equipo atiende el chat pero no dejó texto (sticker, ubicación, video…).
   * No se guarda un mensaje saliente: eso daría por respondida a la clienta y
   * su pregunta no se contestaría nunca. Se registra la actividad (la pausa de
   * atención del bot corre desde ahí) y se reagenda lo pendiente para cuando
   * termine; si el equipo sigue, `passGates` vuelve a diferirlo.
   */
  private async registerTeamActivity(
    sessionKey: string,
    phoneNumber: string,
    connectionId: string,
    botConfigId: string,
    tenantId: string,
    contentType: string,
  ): Promise<void> {
    const botConfig = await this.botConfigService.getConfigForRouting(
      botConfigId,
      tenantId,
    );
    if (!botConfig) return;
    const conversation = await this.conversationService.findActiveByPhone(
      botConfig.id,
      phoneNumber,
    );
    if (!conversation) return;

    await this.conversationService.recordTeamActivity(
      conversation.id,
      new Date(),
    );
    await this.processor.discardOutdatedReplies(conversation.id, phoneNumber);
    this.replyMetrics.increment('humanNonTextTakeover');
    botEvent(this.logger, 'human_nontext_takeover', {
      conv: conversation.id,
      chat: phoneNumber,
      type: contentType,
    });
    this.scheduleRetry(
      {
        tenantId,
        sessionKey,
        phoneNumber,
        botConfig,
        connectionId,
        conversationId: conversation.id,
      },
      Math.max(
        (botConfig.humanTakeoverMinutes ?? 10) * 60_000,
        OWNER_ACTIVE_DISCARD_MS,
      ) + 1000,
    );
  }

  async registerHumanMessage(
    message: WAMessage,
    botConfigId: string,
    connectionId: string,
    tenantId: string,
    classification: HumanMessageClassification = classifyHumanMessage(message),
  ): Promise<void> {
    const jid = message.key.remoteJidAlt ?? message.key.remoteJid;
    if (!jid || isIgnorableJid(jid)) return;

    // Reacciones, borrados, ediciones y votos no son «el equipo atiende»: no
    // deben cancelar el turno de la clienta (antes lo borraban).
    if (classification.kind === 'none') {
      this.replyMetrics.increment('humanSignalIgnored');
      this.logger.debug(
        `Señal del equipo sin efecto (${classification.contentType}) en ${maskChat(conversationAddress(jid))}`,
      );
      return;
    }

    const sessionKey = chatKey(connectionId, jid);
    this.debouncer.cancel(sessionKey);

    this.logger.debug(`Debounce cancelado por mensaje humano en ${sessionKey}`);

    const phoneNumber = conversationAddress(jid);
    const extracted = extractContent(message);
    const text = extracted.text ?? (extracted.hasImage ? '[imagen]' : null);
    if (!text) {
      if (classification.kind === 'activity') {
        await this.registerTeamActivity(
          sessionKey,
          phoneNumber,
          connectionId,
          botConfigId,
          tenantId,
          classification.contentType,
        );
      }
      return;
    }

    const botConfig = await this.botConfigService.getConfigForRouting(
      botConfigId,
      tenantId,
    );

    if (!botConfig) return;

    const conversation = await this.conversationService.findActiveByPhone(
      botConfig.id,
      phoneNumber,
    );

    if (!conversation) return;

    // Lo que el bot tenía listo y sin enviar ya no corresponde: el equipo habló.
    await this.processor.discardOutdatedReplies(conversation.id, phoneNumber);

    const saved = await this.conversationService.saveHumanOutbound(
      conversation.id,
      text,
    );
    const context = (conversation.context ?? {}) as Record<string, unknown>;
    const endsHandoff =
      this.conversationService.isBotPaused(context) && isHandoffPause(context);
    if (endsHandoff) {
      this.logger.log(
        `El equipo ya escribió en el chat de ${maskChat(phoneNumber)}: termina la pausa del traspaso y rige la espera normal tras su último mensaje.`,
      );
    }
    const handoffEnd = endsHandoff
      ? { botPausedUntil: null, botPauseReason: null, [HANDOFF_AT_KEY]: null }
      : {};
    const awaitingPhotoPrice =
      awaitsTeamAnswer(context) ||
      (photoRequestedRecently(context) &&
        (await this.conversationService.lastInboundIsImage(
          conversation.id,
          AWAITING_TEAM_MAX_MS,
        )));
    const continuesAnswer =
      (await this.conversationService.teamAnswerToResume(
        conversation.id,
        context,
        botConfig.humanTakeoverMinutes ?? 10,
      )) !== null;
    const answersPhoto = continuesAnswer || awaitingPhotoPrice;
    if (!answersPhoto && endsHandoff) {
      await this.conversationService.updateContext(conversation.id, {
        contextPatch: handoffEnd,
      });
    }
    if (answersPhoto) {
      await this.conversationService.updateContext(conversation.id, {
        contextPatch: {
          ...handoffEnd,
          [AWAITING_TEAM_KEY]: null,
          [AWAITING_ADVICE_KEY]: null,
          [TEAM_ANSWER_KEY]: saved.id,
        },
      });
      this.logger.log(
        `El equipo respondió la consulta de ${maskChat(phoneNumber)}: el bot sigue ${botConfig.humanTakeoverMinutes ?? 10} minutos después de su último mensaje.`,
      );
      this.scheduleRetry(
        {
          tenantId,
          sessionKey,
          phoneNumber,
          botConfig,
          connectionId,
          conversationId: conversation.id,
        },
        Math.max(
          (botConfig.humanTakeoverMinutes ?? 10) * 60_000,
          OWNER_ACTIVE_DISCARD_MS,
        ) + 1000,
      );
      return;
    }

    this.logger.debug(
      `Takeover humano registrado para ${maskPhone(phoneNumber)}`,
    );
  }

  private async markAsRead(
    message: WAMessage,
    connectionId: string,
  ): Promise<void> {
    try {
      if (!message.key.remoteJid) return;

      await this.channel.markRead(connectionId, [message.key]);
    } catch (err) {
      this.logger.debug(`no se puede marcar como leido: ${describeError(err)}`);
    }
  }
}
