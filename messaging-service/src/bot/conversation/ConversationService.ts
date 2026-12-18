import { warningsOf } from './image-warning';
import { neutralizeReservedMarkers } from './reserved-markers';
import { maskPhone } from 'src/shared/security/mask-phone';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from 'src/shared/prisma.service';
import { CreateConversationDto } from './dto/CreateConversation.dto';
import { ConversationStatus, Prisma } from '@prisma/client';
import { MessageDirection, MessageRole } from './types/MessageRole';
import {
  HistoryMessage,
  ConversationHistory,
} from './interfaces/ConversationHistory';
import { ConversationContext } from './interfaces/ConversationContext';
import { UpdateContextDto } from './dto/UpdateContext.dto';
import { EventBusService } from 'src/infra/events/event.service';
import { EVENT_TYPES } from 'src/infra/events/constants/event.types';
import { PINNED_MEMORY_KEY, pinEntry } from './pinned-memory';
import {
  AWAITING_ADVICE_KEY,
  AWAITING_TEAM_KEY,
  AWAITING_TEAM_MAX_MS,
  SILENT_RESUME_KEY,
  TEAM_ANSWER_KEY,
  TEAM_ANSWER_RESUME_MS,
} from 'src/bot/router/team-reply';

const CLOSED_STATUSES: ConversationStatus[] = [
  ConversationStatus.COMPLETED,
  ConversationStatus.ABANDONED,
];

export function currentSummary(conversation: {
  summary: string | null;
  context: unknown;
}): string | null {
  const context = (conversation.context ?? {}) as ConversationContext;
  const closedAt = closedAtOf(context);
  if (!closedAt || !conversation.summary) return conversation.summary;
  const upTo =
    typeof context.resumenHasta === 'string'
      ? new Date(context.resumenHasta)
      : null;
  return upTo && upTo > closedAt ? conversation.summary : null;
}

/** Última actividad del equipo en el chat que no dejó mensaje (sticker, ubicación…). */
export const TEAM_ACTIVITY_KEY = 'actividadEquipoEn';

function parseIso(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function closedAtOf(context: ConversationContext | null): Date | null {
  const value = context?.closedAt;
  if (typeof value !== 'string') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Mínimo de mensajes recientes que el modelo ve completos. */
export const MIN_HISTORY_WINDOW = 12;
export const IGNORED_INBOUND = 'ignored';
export const EXPIRED_REPLY = 'expired_reply';
const NOT_PENDING_MARKERS = [IGNORED_INBOUND, EXPIRED_REPLY];
/** Recorte por mensaje: suficiente para listas de horarios o precios. */
const MAX_MESSAGE_CHARS = 1500;
/** Acciones (llamadas a herramientas) que se recuerdan por conversación. */
const MAX_ACTION_MEMORY = 8;

export interface ActionMemoryEntry {
  herramienta: string;
  parametros: string;
  estado: string;
  resultado: string;
  en: string;
}

/**
 * Dónde queda una respuesta del bot en la línea de tiempo de la conversación:
 * justo después del último mensaje del cliente que contesta, no cuando se
 * generó o salió. Así lo que el cliente escribe mientras la respuesta se
 * prepara o espera turno sigue contando como pendiente (si no, quedaría
 * "respondido" sin que nadie lo haya leído). Sin ese dato, la hora real.
 */
export function replyPosition(row: {
  createdAt: Date;
  answeredUntil?: Date | null;
}): Date {
  return row.answeredUntil
    ? new Date(row.answeredUntil.getTime() + 1)
    : row.createdAt;
}

export interface ConversationForAI {
  context: ConversationContext;
  currentStep: string | null;
  lastIntent: string | null;
  /** Mensajes ya respondidos, en orden, empezando por un turno del cliente. */
  history: HistoryMessage[];
  /** Mensajes del negocio previos al primer turno del cliente en la ventana. */
  leadingBotMessages: string[];
  /** Lo que el cliente escribió desde la última respuesta: lo que hay que responder. */
  pending: {
    id: string;
    content: string;
    hasImage: boolean;
    waMessageId: string | null;
    createdAt: Date;
  }[];
  summary: string | null;
}

export const TEAM_MESSAGE_MARKER = '[Persona del equipo]';

export function markTeamMessage(content: string): string {
  return `${TEAM_MESSAGE_MARKER} ${content}`;
}

export function stripTeamMarker(text: string): string {
  return text
    .split(TEAM_MESSAGE_MARKER)
    .join('')
    .replace(/^\s*:\s*/, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}
import {
  HANDOFF_AT_KEY,
  HANDOFF_REASON_KEY,
} from 'src/bot/handoff/handoff-defaults';
import { WebhookDispatcher } from 'src/webhooks/WebhookDispatcher';
import type { DomainEventType } from 'src/webhooks/webhook-events';

/** Quién pausó el bot fuera de un traspaso (código, nunca texto libre). */
export type PauseSource = 'panel' | 'abuse' | 'spam' | 'rate_limit';

/** Un traspaso más viejo que esto ya no se da por «tomado». */
const CLAIM_WINDOW_MS = 24 * 60 * 60_000;
/** Menos de esto sin responder es el ritmo normal (debounce, «escribiendo»). */
const STALLED_MIN_AGE_MS = 10 * 60_000;

@Injectable()
export class ConversationService {
  private readonly logger = new Logger(ConversationService.name);

  private readonly LOCK_TIMEOUT_MS = 30000;

  constructor(
    private readonly prisma: PrismaService,
    private readonly eventBus: EventBusService,
    @Optional() private readonly webhooks?: WebhookDispatcher,
  ) {}

  async getOrCreate(dto: CreateConversationDto) {
    // (botConfigId, phoneNumber) es único: una conversación cerrada se
    // reabre en vez de intentar crear otra (que fallaría por la restricción).
    const existing = await this.prisma.conversation.findFirst({
      where: {
        botConfigId: dto.botConfigId,
        phoneNumber: dto.phoneNumber,
      },
    });

    if (existing) {
      if (existing.status === ConversationStatus.ACTIVE) return existing;
      const reopened = await this.prisma.conversation.update({
        where: { id: existing.id },
        data: {
          status: ConversationStatus.ACTIVE,
          lastMessageAt: new Date(),
          ...(dto.connectionId && { lastConnectionId: dto.connectionId }),
        },
      });
      if (
        existing.status === ConversationStatus.COMPLETED ||
        existing.status === ConversationStatus.ABANDONED
      ) {
        await this.emitEvent(existing.id, 'conversation.opened', {
          reason: 'reopened',
        });
      }
      return reopened;
    }

    this.logger.log(
      `Nueva conversación: ${maskPhone(dto.phoneNumber)} → bot ${dto.botConfigId}`,
    );

    const conversation = await this.prisma.conversation.create({
      data: {
        tenantId: dto.tenantId,
        botConfigId: dto.botConfigId,
        phoneNumber: dto.phoneNumber,
        lastConnectionId: dto.connectionId ?? null,
        status: ConversationStatus.ACTIVE,
        context: (dto.initialContext ?? {}) as Prisma.InputJsonValue,
        lastMessageAt: new Date(),
      },
    });

    await this.emitEvent(conversation.id, 'conversation.opened', {
      reason: 'new',
    });
    this.eventBus.publish(
      EVENT_TYPES.CONVERSATION_CREATED,
      {
        conversationId: conversation.id,
        botConfigId: conversation.botConfigId,
        tenantId: conversation.tenantId,
        phoneNumber: conversation.phoneNumber,
      },
      {
        tenantId: conversation.tenantId,
      },
    );

    return conversation;
  }

  /**
   * Estado durable de presencia del equipo en una conversación: cuándo fue lo
   * último que hizo una persona (mensaje humano o actividad sin texto) y hasta
   * cuándo está pausado el bot. Respeta el reinicio de la conversación
   * (`closedAt`): lo anterior ya no cuenta.
   */
  async humanPresenceState(
    conversationId: string,
    since: Date,
    now = Date.now(),
  ): Promise<{
    lastHumanAt: Date | null;
    pausedUntil: Date | null;
    /** La pausa no es un traspaso del bot: la puso una persona (panel). */
    pausedByTeam: boolean;
  }> {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { context: true },
    });
    if (!conversation)
      return { lastHumanAt: null, pausedUntil: null, pausedByTeam: false };

    const context = (conversation.context ?? {}) as ConversationContext;
    const closedAt = closedAtOf(context);
    const floor = closedAt && closedAt > since ? closedAt : since;

    const message = await this.prisma.botMessage.findFirst({
      where: {
        conversationId,
        direction: 'OUTBOUND',
        processedBy: 'human',
        createdAt: { gte: floor },
      },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    const activityAt = parseIso(context[TEAM_ACTIVITY_KEY]);

    let lastHumanAt: Date | null = message?.createdAt ?? null;
    if (activityAt && activityAt >= floor) {
      if (!lastHumanAt || activityAt > lastHumanAt) lastHumanAt = activityAt;
    }
    const pausedUntil = parseIso(context.botPausedUntil);
    const paused =
      pausedUntil && pausedUntil.getTime() > now ? pausedUntil : null;
    return {
      lastHumanAt,
      pausedUntil: paused,
      // Mismo criterio que `applyPolicy`: con traspaso del bot activo el bot
      // sigue atendiendo en modo callado; sin él, una pausa es del equipo.
      pausedByTeam: paused !== null && typeof context.handoffAt !== 'string',
    };
  }

  /** Actividad del equipo sin texto que guardar (sticker, ubicación…): solo la marca. */
  async recordTeamActivity(conversationId: string, at: Date): Promise<void> {
    await this.updateContext(conversationId, {
      contextPatch: { [TEAM_ACTIVITY_KEY]: at.toISOString() },
    });
    await this.claimHandoff(conversationId);
  }

  async teamAnswerToResume(
    conversationId: string,
    context: ConversationContext,
    waitMinutes: number,
    now = Date.now(),
  ): Promise<{ id: string; content: string; createdAt: Date } | null> {
    const id = context[TEAM_ANSWER_KEY];
    if (typeof id !== 'string') return null;
    const answer = await this.prisma.botMessage.findFirst({
      where: {
        id,
        conversationId,
        direction: MessageDirection.OUTBOUND,
        processedBy: 'human',
        createdAt: {
          gte: new Date(now - waitMinutes * 60_000 - TEAM_ANSWER_RESUME_MS),
        },
      },
      select: { id: true, content: true, createdAt: true },
    });
    if (!answer) return null;
    const answeredAfter = await this.prisma.botMessage.count({
      where: {
        conversationId,
        direction: MessageDirection.OUTBOUND,
        processedBy: { not: 'human' },
        createdAt: { gt: answer.createdAt },
      },
    });
    return answeredAfter === 0 ? answer : null;
  }

  async lastInboundIsImage(
    conversationId: string,
    withinMs: number,
    now = Date.now(),
  ): Promise<boolean> {
    const last = await this.prisma.botMessage.findFirst({
      where: { conversationId, direction: MessageDirection.INBOUND },
      orderBy: { createdAt: 'desc' },
      select: { hasImage: true, createdAt: true },
    });
    return (
      !!last && last.hasImage && now - last.createdAt.getTime() <= withinMs
    );
  }

  async restoreIgnoredSinceLastReply(conversationId: string): Promise<number> {
    const lastReply = await this.prisma.botMessage.findFirst({
      where: { conversationId, direction: MessageDirection.OUTBOUND },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    const restored = await this.prisma.botMessage.updateMany({
      where: {
        conversationId,
        direction: MessageDirection.INBOUND,
        processedBy: IGNORED_INBOUND,
        ...(lastReply && { createdAt: { gt: lastReply.createdAt } }),
      },
      data: { processedBy: 'user' },
    });
    return restored.count;
  }

  async saveHumanOutbound(
    conversationId: string,
    content: string,
    connectionId?: string,
  ) {
    const message = await this.prisma.$transaction(async (tx) => {
      const conversation = await this.touchActivity(
        conversationId,
        connectionId,
        tx,
      );
      return tx.botMessage.create({
        data: {
          tenantId: conversation.tenantId,
          conversationId,
          connectionId: connectionId ?? null,
          direction: MessageDirection.OUTBOUND,
          content,
          processedBy: 'human',
        },
      });
    });
    await this.claimHandoff(conversationId);

    return message;
  }

  async findById(id: string) {
    const conv = await this.prisma.conversation.findUnique({
      where: { id },
    });

    if (!conv) throw new NotFoundException(`Conversación ${id} no encontrada`);
    return conv;
  }

  async findActiveByPhone(botConfigId: string, phoneNumber: string) {
    return this.prisma.conversation.findFirst({
      where: {
        botConfigId,
        phoneNumber,
        status: ConversationStatus.ACTIVE,
      },
    });
  }

  async findAllByBot(botConfigId: string, status?: ConversationStatus) {
    return this.prisma.conversation.findMany({
      where: {
        botConfigId,
        ...(status && { status }),
      },
      orderBy: { lastMessageAt: 'desc' },
      select: {
        id: true,
        phoneNumber: true,
        status: true,
        context: true,
        lastConnectionId: true,
        lastMessageAt: true,
        createdAt: true,
        _count: { select: { messages: true } },
      },
    });
  }

  touchActivity(
    conversationId: string,
    connectionId?: string,
    client: Prisma.TransactionClient = this.prisma,
  ) {
    return client.conversation.update({
      where: { id: conversationId },
      data: {
        lastMessageAt: new Date(),
        updatedAt: new Date(),
        ...(connectionId && { lastConnectionId: connectionId }),
      },
    });
  }

  /**
   * Respuestas ya decididas que esperan salir por la bandeja de salida: para
   * el modelo y para "qué falta por responder" ya cuentan como dichas, así un
   * mensaje nuevo no provoca una segunda respuesta a lo mismo.
   */
  private async queuedReplies(conversationId: string) {
    const rows = await this.prisma.outboundReply.findMany({
      where: {
        conversationId,
        status: { in: ['PENDING', 'SENDING'] },
      },
      orderBy: [{ createdAt: 'asc' }, { seq: 'asc' }],
      select: {
        groupId: true,
        content: true,
        createdAt: true,
        answeredUntil: true,
      },
    });
    const groups = new Map<string, { content: string[]; createdAt: Date }>();
    for (const row of rows) {
      const group = groups.get(row.groupId);
      if (group) group.content.push(row.content);
      else
        groups.set(row.groupId, {
          content: [row.content],
          createdAt: replyPosition(row),
        });
    }
    return [...groups.entries()].map(([groupId, g]) => ({
      id: groupId,
      direction: MessageDirection.OUTBOUND,
      content: g.content.join('\n\n'),
      hasImage: false,
      processedBy: 'bot',
      waMessageId: null as string | null,
      createdAt: g.createdAt,
    }));
  }

  async saveInbound(
    conversationId: string,
    content: string,
    hasImage = false,
    connectionId?: string,
    options: { waMessageId?: string; processedBy?: string } = {},
  ): Promise<{ created: boolean; message: { id: string } | null }> {
    const row = {
      conversationId,
      connectionId: connectionId ?? null,
      direction: MessageDirection.INBOUND,
      content,
      hasImage,
      processedBy: options.processedBy ?? 'user',
      waMessageId: options.waMessageId ?? null,
    };
    let message: { id: string };
    let deliveries: string[] = [];
    try {
      [message, deliveries] = await this.withEvent(
        async (tx) => {
          const conversation = await this.touchActivity(
            conversationId,
            connectionId,
            tx,
          );
          const saved = await tx.botMessage.create({
            data: { ...row, tenantId: conversation.tenantId },
          });
          const recorded = await this.webhooks!.recordInTx(tx, {
            type: 'message.received',
            tenantId: conversation.tenantId,
            conversationId,
            data: {
              messageId: saved.id,
              channel: 'whatsapp',
              hasImage,
              contact: conversation.phoneNumber,
              text: content,
            },
          });
          return [saved, recorded] as const;
        },
        async () => {
          const saved = await this.prisma.$transaction(async (tx) => {
            const conversation = await this.touchActivity(
              conversationId,
              connectionId,
              tx,
            );
            return tx.botMessage.create({
              data: { ...row, tenantId: conversation.tenantId },
            });
          });
          return [saved, [] as string[]] as const;
        },
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        return { created: false, message: null };
      }
      throw error;
    }

    // Sin esperar: con Redis lento no se retrasa el turno.
    void this.webhooks?.enqueue(deliveries);
    this.eventBus.publish(EVENT_TYPES.MESSAGE_RECEIVED, {
      conversationId,
      messageId: message.id,
      content,
      hasImage,
    });

    return { created: true, message };
  }

  /**
   * ¿El cliente escribió algo que pide respuesta después de `after`? Los
   * acuses ignorados y lo recibido con el bot apagado no cuentan: no cambian
   * lo que hay que contestar. Sin `after` no hay con qué comparar.
   */
  async hasNewInboundSince(
    conversationId: string,
    after: Date | null | undefined,
  ): Promise<boolean> {
    if (!after) return false;
    const newer = await this.prisma.botMessage.findFirst({
      where: {
        conversationId,
        direction: MessageDirection.INBOUND,
        createdAt: { gt: after },
        processedBy: { notIn: NOT_PENDING_MARKERS },
      },
      select: { id: true },
    });
    return newer !== null;
  }

  async findConversationsWithPending(
    botConfigId: string,
    connectionId: string,
    since: Date,
    now = new Date(),
    takeoverMinutes = 10,
  ): Promise<Array<{ id: string; phoneNumber: string }>> {
    const nowIso = now.toISOString();
    const teamSince = new Date(
      now.getTime() - takeoverMinutes * 60_000,
    ).toISOString();
    return this.prisma.$queryRaw<Array<{ id: string; phoneNumber: string }>>`
      SELECT c.id, c."phoneNumber"
      FROM "Conversation" c
      JOIN LATERAL (
        SELECT m.direction, m."createdAt"
        FROM "BotMessage" m
        WHERE m."conversationId" = c.id
          AND NOT (m.direction = ${MessageDirection.INBOUND} AND m."processedBy" IN (${Prisma.join(NOT_PENDING_MARKERS)}))
        ORDER BY m."createdAt" DESC
        LIMIT 1
      ) last ON true
      WHERE c."botConfigId" = ${botConfigId}
        AND c."lastConnectionId" = ${connectionId}
        AND last.direction = ${MessageDirection.INBOUND}
        AND last."createdAt" > ${since}
        -- Pausa puesta por una persona (sin traspaso del bot): el bot no contesta.
        AND NOT (
          COALESCE(c.context->>'botPausedUntil', '') > ${nowIso}
          AND c.context->>'handoffAt' IS NULL
        )
        -- Equipo atendiendo sin texto (sticker, ubicación…): ventana de atención.
        AND COALESCE(c.context->>'actividadEquipoEn', '') <= ${teamSince}
        AND NOT EXISTS (
          SELECT 1 FROM "OutboundReply" o
          WHERE o."conversationId" = c.id AND o.status::text IN ('PENDING', 'SENDING')
        )
      ORDER BY last."createdAt" ASC
    `;
  }

  /**
   * Conversaciones donde el equipo respondió una consulta y el bot debe
   * retomar la conversación. El último mensaje es del equipo, por eso
   * `findConversationsWithPending` no las encuentra. Un reinicio las perdía.
   * Es una lista de candidatas: `teamAnswerToResume` decide si el bot
   * realmente continúa.
   */
  async findConversationsWithTeamResume(
    botConfigId: string,
    connectionId: string,
    since: Date,
    waitMinutes: number,
    now = Date.now(),
  ): Promise<Array<{ id: string; phoneNumber: string }>> {
    // Misma ventana que `teamAnswerToResume`: una respuesta más vieja ya no se retoma.
    const windowStart = new Date(
      Math.max(
        since.getTime(),
        now - waitMinutes * 60_000 - TEAM_ANSWER_RESUME_MS,
      ),
    );
    return this.prisma.$queryRaw<Array<{ id: string; phoneNumber: string }>>`
      SELECT c.id, c."phoneNumber"
      FROM "Conversation" c
      JOIN "BotMessage" m ON m.id = c.context->>(${TEAM_ANSWER_KEY}::text)
      WHERE c."botConfigId" = ${botConfigId}
        AND c."lastConnectionId" = ${connectionId}
        AND m."conversationId" = c.id
        AND m.direction = ${MessageDirection.OUTBOUND}
        AND m."processedBy" = 'human'
        AND m."createdAt" > ${windowStart}
        AND COALESCE(c.context->>(${SILENT_RESUME_KEY}::text), '') <> m.id
        AND NOT EXISTS (
          SELECT 1 FROM "BotMessage" b
          WHERE b."conversationId" = c.id
            AND b.direction = ${MessageDirection.OUTBOUND}
            AND b."processedBy" <> 'human'
            AND b."createdAt" > m."createdAt"
        )
        AND NOT EXISTS (
          SELECT 1 FROM "OutboundReply" o
          WHERE o."conversationId" = c.id AND o.status::text IN ('PENDING', 'SENDING')
        )
      ORDER BY m."createdAt" ASC
    `;
  }

  async saveOutbound(
    conversationId: string,
    content: string,
    options?: {
      intent?: string;
      tokensUsed?: number;
      imageVerified?: boolean;
      connectionId?: string;
      /** Ver `replyPosition`: la respuesta se ubica tras el último mensaje que contesta. */
      answeredUntil?: Date | null;
    },
  ) {
    const message = await this.prisma.$transaction(async (tx) => {
      const conversation = await this.touchActivity(
        conversationId,
        options?.connectionId,
        tx,
      );
      return tx.botMessage.create({
        data: {
          tenantId: conversation.tenantId,
          conversationId,
          connectionId: options?.connectionId ?? null,
          direction: MessageDirection.OUTBOUND,
          content,
          processedBy: 'bot',
          intent: options?.intent,
          tokenUsed: options?.tokensUsed,
          imageVerfied: options?.imageVerified,
          ...(options?.answeredUntil && {
            createdAt: replyPosition({
              createdAt: new Date(),
              answeredUntil: options.answeredUntil,
            }),
          }),
        },
      });
    });

    this.eventBus.publish(EVENT_TYPES.MESSAGE_GENERATED, {
      conversationId,
      messageId: message.id,
      content,
      intent: options?.intent,
    });

    return message;
  }

  /**
   * Arma la memoria que ve el modelo:
   * - `pending`: todo lo que el cliente escribió desde la última respuesta
   *   (lo que hay que contestar ahora; nunca se pierde aunque llegue en
   *   varios lotes o mientras el bot estaba ocupado).
   * - `history`: los últimos mensajes ya respondidos, completos.
   * - `summary` y `context.memoriaAcciones`: lo anterior a la ventana y los
   *   resultados reales de las herramientas, para no perder el objetivo.
   */
  async getConversationForAI(
    conversationId: string,
    maxMessages: number,
  ): Promise<ConversationForAI> {
    const conversation = await this.findById(conversationId);
    const window = Math.max(maxMessages ?? 0, MIN_HISTORY_WINDOW);

    const recent = (
      await this.prisma.botMessage.findMany({
        where: { conversationId },
        orderBy: { createdAt: 'desc' },
        take: window + 30,
        select: {
          id: true,
          direction: true,
          content: true,
          hasImage: true,
          processedBy: true,
          waMessageId: true,
          createdAt: true,
        },
      })
    ).reverse();
    recent.push(...(await this.queuedReplies(conversationId)));
    recent.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const closedAt = closedAtOf(conversation.context as ConversationContext);

    let lastOutbound = -1;
    for (let i = recent.length - 1; i >= 0; i--) {
      if (recent[i].direction === MessageDirection.OUTBOUND) {
        lastOutbound = i;
        break;
      }
    }

    const pending = recent
      .slice(lastOutbound + 1)
      .filter(
        (m) =>
          m.direction === MessageDirection.INBOUND &&
          !NOT_PENDING_MARKERS.includes(m.processedBy) &&
          (!closedAt || m.createdAt > closedAt),
      )
      .map((m) => ({
        id: m.id,
        content: neutralizeReservedMarkers(m.content),
        hasImage: m.hasImage,
        waMessageId: m.waMessageId,
        createdAt: m.createdAt,
      }));

    const answered = recent
      .slice(0, lastOutbound + 1)
      .filter((m) => !closedAt || m.createdAt > closedAt)
      .slice(-window);
    const merged = this.mergeConsecutive(
      answered.map((msg) => ({
        role:
          msg.direction === MessageDirection.INBOUND
            ? MessageRole.USER
            : MessageRole.ASSISTANT,
        content: this.truncateChars(
          msg.processedBy === 'human'
            ? markTeamMessage(msg.content)
            : msg.direction === MessageDirection.INBOUND
              ? neutralizeReservedMarkers(msg.content)
              : msg.content,
          MAX_MESSAGE_CHARS,
        ),
      })),
    );

    // Algunos proveedores exigen que el historial empiece por el cliente
    // (Gemini descarta lo anterior, Anthropic lo rechaza): los mensajes del
    // negocio que quedan al inicio (p. ej. un recordatorio) se pasan aparte
    // para que el bot sepa qué está contestando el cliente.
    const leadingBotMessages: string[] = [];
    while (merged.length > 0 && merged[0].role === MessageRole.ASSISTANT) {
      leadingBotMessages.push(merged.shift()!.content);
    }

    return {
      context: (conversation.context ?? {}) as ConversationContext,
      currentStep: conversation.currentStep,
      lastIntent: conversation.lastIntent,
      history: merged,
      leadingBotMessages,
      pending,
      summary: currentSummary(conversation),
    };
  }

  /**
   * Pausa el bot en una conversación (traspaso a una persona, abuso, IA
   * caída). Los mensajes del cliente se siguen guardando; al reanudar, el
   * bot responde lo pendiente.
   */
  async pauseBot(
    conversationId: string,
    minutes: number,
    reason: string,
    source?: PauseSource,
  ): Promise<Date> {
    const until = new Date(Date.now() + minutes * 60_000);
    const contextPatch = {
      botPausedUntil: until.toISOString(),
      botPauseReason: reason,
    };
    if (!source) {
      await this.updateContext(conversationId, { contextPatch });
      return until;
    }
    await this.writeWithEvent(
      conversationId,
      'bot.paused',
      {
        source,
        pausedUntil: until.toISOString(),
        // El motivo escrito en el panel es texto libre: va donde se redacta.
        ...(source === 'panel' && { text: reason }),
      },
      (client) => this.applyContext(client, conversationId, contextPatch),
    );
    return until;
  }

  async resumeBot(conversationId: string, source?: 'panel'): Promise<void> {
    const contextPatch = {
      botPausedUntil: null,
      botPauseReason: null,
      handoffAt: null,
      handoffReason: null,
    };
    const wasPaused =
      !!source &&
      (await this.webhooks?.tracksDomainEvents()) === true &&
      this.isBotPaused(
        (await this.findById(conversationId)).context as ConversationContext,
      );
    if (!wasPaused) {
      await this.updateContext(conversationId, { contextPatch });
      return;
    }
    await this.writeWithEvent(
      conversationId,
      'bot.resumed',
      { source },
      (client) => this.applyContext(client, conversationId, contextPatch),
    );
  }

  isBotPaused(context: ConversationContext): boolean {
    const until = context.botPausedUntil;
    return typeof until === 'string' && new Date(until).getTime() > Date.now();
  }

  async countBotRepliesSince(
    conversationId: string,
    since: Date,
  ): Promise<number> {
    return this.prisma.botMessage.count({
      where: {
        conversationId,
        direction: MessageDirection.OUTBOUND,
        processedBy: 'bot',
        createdAt: { gte: since },
      },
    });
  }

  /** Listado paginado para el panel. */
  async listForAdmin(
    botConfigId: string,
    options: {
      status?: ConversationStatus;
      search?: string;
      page?: number;
      limit?: number;
    },
  ) {
    const page = Math.max(options.page ?? 1, 1);
    const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
    const where: Prisma.ConversationWhereInput = {
      botConfigId,
      ...(options.status && { status: options.status }),
      ...(options.search && { phoneNumber: { contains: options.search } }),
    };

    const [rows, total] = await Promise.all([
      this.prisma.conversation.findMany({
        where,
        orderBy: { lastMessageAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          phoneNumber: true,
          status: true,
          context: true,
          summary: true,
          lastConnectionId: true,
          lastMessageAt: true,
          createdAt: true,
          messages: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { direction: true, content: true, processedBy: true },
          },
        },
      }),
      this.prisma.conversation.count({ where }),
    ]);

    const data = rows.map(({ context, messages, ...row }) => {
      const ctx = (context ?? {}) as ConversationContext;
      return {
        ...row,
        botPaused: this.isBotPaused(ctx),
        botPausedUntil: this.isBotPaused(ctx) ? ctx.botPausedUntil : null,
        botPauseReason: this.isBotPaused(ctx) ? ctx.botPauseReason : null,
        warnings: warningsOf(ctx),
        closedAt: typeof ctx.closedAt === 'string' ? ctx.closedAt : null,
        lastMessage: messages[0] ?? null,
        // Esperando respuesta: el último mensaje es del cliente.
        awaitingReply:
          !CLOSED_STATUSES.includes(row.status) &&
          messages[0]?.direction === MessageDirection.INBOUND,
      };
    });

    return { data, meta: { total, page, limit } };
  }

  async getMessagesPage(
    conversationId: string,
    options: { before?: Date; limit?: number },
  ) {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    const rows = await this.prisma.botMessage.findMany({
      where: {
        conversationId,
        ...(options.before && { createdAt: { lt: options.before } }),
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        direction: true,
        content: true,
        hasImage: true,
        processedBy: true,
        createdAt: true,
      },
    });
    return rows.reverse();
  }

  /** Último mensaje enviado al cliente (bot, humano o proactivo). */
  async lastOutbound(
    botConfigId: string,
    phoneNumber: string,
  ): Promise<{ content: string; at: Date } | null> {
    const message = await this.prisma.botMessage.findFirst({
      where: {
        direction: MessageDirection.OUTBOUND,
        conversation: { botConfigId, phoneNumber },
      },
      orderBy: { createdAt: 'desc' },
      select: { content: true, createdAt: true },
    });
    return message ? { content: message.content, at: message.createdAt } : null;
  }

  async assistantHasReplied(
    botConfigId: string,
    phoneNumber: string,
  ): Promise<boolean> {
    const message = await this.prisma.botMessage.findFirst({
      where: {
        direction: MessageDirection.OUTBOUND,
        processedBy: 'bot',
        conversation: { botConfigId, phoneNumber },
      },
      select: { id: true },
    });
    return message !== null;
  }

  async lastOutboundContent(
    botConfigId: string,
    phoneNumber: string,
  ): Promise<string | null> {
    const message = await this.prisma.botMessage.findFirst({
      where: {
        direction: MessageDirection.OUTBOUND,
        conversation: { botConfigId, phoneNumber },
      },
      orderBy: { createdAt: 'desc' },
      select: { content: true },
    });
    return message?.content ?? null;
  }

  /**
   * Guarda en la memoria de la conversación el resultado real de una
   * herramienta. Debe llamarse con el lock de la conversación tomado.
   */
  async appendActionMemory(
    conversationId: string,
    entry: ActionMemoryEntry,
    options: { pin?: boolean } = {},
  ): Promise<void> {
    const context = await this.getContext(conversationId);
    const previous = Array.isArray(context.memoriaAcciones)
      ? (context.memoriaAcciones as ActionMemoryEntry[])
      : [];
    const pinned =
      options.pin && entry.estado === 'SUCCESS'
        ? pinEntry(context[PINNED_MEMORY_KEY], entry)
        : undefined;

    await this.updateContext(conversationId, {
      contextPatch: {
        memoriaAcciones: [...previous, entry].slice(-MAX_ACTION_MEMORY),
        ...(pinned && { [PINNED_MEMORY_KEY]: pinned }),
      },
    });
  }

  /**
   * Mensajes que salieron de la ventana del historial y aún no están en el
   * resumen. Devuelve vacío mientras no haya suficientes para resumir.
   */
  async getMessagesToSummarize(
    conversationId: string,
    maxMessages: number,
    minBatch = 6,
  ): Promise<{ lines: string[]; upTo: Date } | null> {
    const conversation = await this.findById(conversationId);
    const window = Math.max(maxMessages ?? 0, MIN_HISTORY_WINDOW);
    const context = (conversation.context ?? {}) as ConversationContext;
    const summarized =
      typeof context.resumenHasta === 'string'
        ? new Date(context.resumenHasta)
        : new Date(0);
    const closedAt = closedAtOf(context);
    const coveredUntil =
      closedAt && closedAt > summarized ? closedAt : summarized;

    const candidates = await this.prisma.botMessage.findMany({
      where: { conversationId, createdAt: { gt: coveredUntil } },
      orderBy: { createdAt: 'asc' },
      select: { direction: true, content: true, createdAt: true },
    });

    const outsideWindow = candidates.slice(
      0,
      Math.max(0, candidates.length - window),
    );
    if (outsideWindow.length < minBatch) return null;

    return {
      lines: outsideWindow.map(
        (m) =>
          `${m.direction === MessageDirection.INBOUND ? 'Cliente' : 'Negocio'}: ${this.truncateChars(m.content, 500)}`,
      ),
      upTo: outsideWindow[outsideWindow.length - 1].createdAt,
    };
  }

  async saveSummary(
    conversationId: string,
    summary: string,
    upTo: Date,
  ): Promise<void> {
    await this.prisma.conversation.update({
      where: { id: conversationId },
      data: { summary },
    });
    await this.updateContext(conversationId, {
      contextPatch: { resumenHasta: upTo.toISOString() },
    });
  }

  /**
   * Registra en la conversación un mensaje que el negocio envió por fuera
   * del bot (recordatorio, aviso). Así, cuando el cliente responda "sí" o
   * "quiero reagendar", el bot sabe a qué está respondiendo.
   */
  async recordProactiveOutbound(params: {
    tenantId: string;
    botConfigId: string;
    phoneNumber: string;
    connectionId: string;
    content: string;
  }): Promise<void> {
    const conversation = await this.getOrCreate({
      tenantId: params.tenantId,
      botConfigId: params.botConfigId,
      phoneNumber: params.phoneNumber,
      connectionId: params.connectionId,
    });

    await this.prisma.$transaction(async (tx) => {
      await this.touchActivity(conversation.id, params.connectionId, tx);
      await tx.botMessage.create({
        data: {
          tenantId: conversation.tenantId,
          conversationId: conversation.id,
          connectionId: params.connectionId,
          direction: MessageDirection.OUTBOUND,
          content: params.content,
          processedBy: 'system',
        },
      });
    });
  }

  private mergeConsecutive(messages: HistoryMessage[]): HistoryMessage[] {
    const merged: HistoryMessage[] = [];
    for (const msg of messages) {
      const last = merged[merged.length - 1];
      if (last && last.role === msg.role) {
        if (
          this.normalizeContent(last.content) !==
          this.normalizeContent(msg.content)
        ) {
          last.content = `${last.content}\n${msg.content}`;
        }
      } else {
        merged.push({ ...msg });
      }
    }
    return merged;
  }

  private truncateChars(content: string, maxChars: number): string {
    if (content.length <= maxChars) return content;
    return content.slice(0, maxChars) + '…';
  }

  async getHistory(
    conversationId: string,
    maxMessage: number,
  ): Promise<ConversationHistory> {
    const conversation = await this.findById(conversationId);

    const rawMessage = await this.prisma.botMessage.findMany({
      where: { conversationId },
      orderBy: { createdAt: 'desc' },
      take: maxMessage,
      select: {
        direction: true,
        content: true,
      },
    });

    const totalMessages = await this.prisma.botMessage.count({
      where: { conversationId },
    });

    const messages: HistoryMessage[] = rawMessage.reverse().map((msg) => ({
      role:
        msg.direction === MessageDirection.INBOUND
          ? MessageRole.USER
          : MessageRole.ASSISTANT,
      content: msg.content,
    }));

    return {
      conversationId,
      phoneNumber: conversation.phoneNumber,
      messages,
      context: conversation.context as Record<string, unknown>,
      totalMessages,
    };
  }

  async getContext(conversationId: string): Promise<ConversationContext> {
    const conv = await this.findById(conversationId);
    return (conv.context ?? {}) as ConversationContext;
  }

  async updateContext(
    conversationId: string,
    dto: UpdateContextDto,
  ): Promise<void> {
    const affectedRows = await this.writeContext(
      this.prisma,
      conversationId,
      dto,
    );

    this.eventBus.publish(EVENT_TYPES.CONTEXT_UPDATED, {
      conversationId,
      step: dto.step,
      intent: dto.intent,
    });

    if (affectedRows === 0) {
      throw new NotFoundException(
        `Conversación ${conversationId} no encontrada`,
      );
    }
  }

  private writeContext(
    client: Prisma.TransactionClient,
    conversationId: string,
    dto: UpdateContextDto,
  ): Promise<number> {
    const patch = dto.contextPatch ?? {};
    return client.$executeRaw`
    UPDATE "Conversation"
    SET
      context =
        COALESCE(context::jsonb, '{}'::jsonb)
        || ${JSON.stringify(patch)}::jsonb,

      "lastIntent" =
        COALESCE(${dto.intent ?? null}, "lastIntent"),

      "currentStep" =
        COALESCE(${dto.step ?? null}, "currentStep"),

      "updatedAt" = NOW()

    WHERE id = ${conversationId}
  `;
  }

  /**
   * Deja constancia de un traspaso: con `pauseMinutes`, la pausa y la marca se
   * escriben a la vez que el evento; sin él, el bot sigue activo y solo se
   * avisa del hecho.
   */
  async recordHandoff(
    conversationId: string,
    handoff: {
      reason: string;
      teamNotified: boolean;
      pauseMinutes?: number;
    },
  ): Promise<void> {
    const paused = handoff.pauseMinutes !== undefined;
    const until = paused
      ? new Date(Date.now() + handoff.pauseMinutes! * 60_000).toISOString()
      : null;
    const data = {
      reason: handoff.reason,
      teamNotified: handoff.teamNotified,
      paused,
      pausedUntil: until,
    };
    if (!paused) {
      return this.emitEvent(conversationId, 'handoff.requested', data);
    }

    await this.writeWithEvent(
      conversationId,
      'handoff.requested',
      data,
      (client) =>
        this.applyContext(client, conversationId, {
          botPausedUntil: until,
          botPauseReason: `Traspaso: ${handoff.reason}`,
          [HANDOFF_AT_KEY]: new Date().toISOString(),
          [HANDOFF_REASON_KEY]: handoff.reason,
        }),
    );
  }

  /**
   * Primera actividad del equipo tras un traspaso reciente: un evento por
   * traspaso, marcado en el contexto en la misma transacción.
   */
  async claimHandoff(conversationId: string): Promise<void> {
    const since = new Date(Date.now() - CLAIM_WINDOW_MS).toISOString();
    await this.emitEvent(
      conversationId,
      'handoff.claimed',
      { by: 'team_activity' },
      (tx) => tx.$executeRaw`
        UPDATE "Conversation"
        SET context = context::jsonb
          || jsonb_build_object('handoffClaimedFor', context->>'handoffAt')
        WHERE id = ${conversationId}
          AND context->>'handoffAt' >= ${since}
          AND context->>'handoffClaimedFor'
            IS DISTINCT FROM context->>'handoffAt'
      `,
    );
  }

  /**
   * El barrido agotó sus intentos y hay un mensaje de la clienta sin respuesta
   * desde hace rato. No cuenta si el silencio es intencional (pausa, baja,
   * equipo atendiendo o consultado). Un evento por episodio, identificado por
   * la última respuesta que salió: hasta que no salga otra no se repite.
   */
  async reportStalled(
    conversationId: string,
    attempts: number,
    takeoverMinutes: number,
  ): Promise<void> {
    const now = Date.now();
    const iso = (msAgo: number) => new Date(now - msAgo).toISOString();
    const nowIso = iso(0);
    const teamSince = iso(takeoverMinutes * 60_000);
    const teamAskedSince = iso(AWAITING_TEAM_MAX_MS);
    const unansweredSince = iso(STALLED_MIN_AGE_MS);
    // Las columnas de fecha no llevan zona y guardan UTC.
    await this.emitEvent(
      conversationId,
      'conversation.stalled',
      { attempts },
      (tx) => tx.$executeRaw`
        WITH last_reply AS (
          SELECT o.id, o."createdAt" FROM "BotMessage" o
          WHERE o."conversationId" = ${conversationId}
            AND o.direction::text = ${MessageDirection.OUTBOUND}
          ORDER BY o."createdAt" DESC
          LIMIT 1
        )
        UPDATE "Conversation" c
        SET context = c.context::jsonb || jsonb_build_object(
          'stalledAfter', COALESCE((SELECT id FROM last_reply), 'none'))
        WHERE c.id = ${conversationId}
          AND c.context->>'stalledAfter' IS DISTINCT FROM
            COALESCE((SELECT id FROM last_reply), 'none')
          AND COALESCE(c.context->>'botPausedUntil', '') <= ${nowIso}
          AND c.context->>'optedOutAt' IS NULL
          AND COALESCE(c.context->>'actividadEquipoEn', '') <= ${teamSince}
          AND COALESCE(c.context->>${AWAITING_TEAM_KEY}, '') <= ${teamAskedSince}
          AND COALESCE(c.context->>${AWAITING_ADVICE_KEY}, '') <= ${teamAskedSince}
          AND NOT EXISTS (
            SELECT 1 FROM "BotMessage" h
            WHERE h."conversationId" = c.id AND h."processedBy" = 'human'
              AND h."createdAt" > (${teamSince}::timestamptz AT TIME ZONE 'UTC')
          )
          AND EXISTS (
            SELECT 1 FROM "BotMessage" i
            WHERE i."conversationId" = c.id
              AND i.direction::text = ${MessageDirection.INBOUND}
              AND i."processedBy" NOT IN (${Prisma.join(NOT_PENDING_MARKERS)})
              AND i."createdAt" <= (${unansweredSince}::timestamptz AT TIME ZONE 'UTC')
              AND i."createdAt" > COALESCE(
                (SELECT "createdAt" FROM last_reply), '-infinity')
          )
      `,
    );
  }

  private async applyContext(
    client: Prisma.TransactionClient,
    conversationId: string,
    contextPatch: Record<string, unknown>,
  ): Promise<void> {
    // Fuera de una transacción es la escritura de siempre.
    if (client === this.prisma) {
      await this.updateContext(conversationId, { contextPatch });
      return;
    }
    const affected = await this.writeContext(client, conversationId, {
      contextPatch,
    });
    if (affected === 0) {
      throw new NotFoundException(
        `Conversación ${conversationId} no encontrada`,
      );
    }
    this.eventBus.publish(EVENT_TYPES.CONTEXT_UPDATED, { conversationId });
  }

  /** `write` y su evento juntos; ver `withEvent`. */
  private async writeWithEvent<T>(
    conversationId: string,
    type: DomainEventType,
    data: Record<string, unknown>,
    write: (client: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    const [result, deliveries] = await this.withEvent(
      async (tx) => {
        const written = await write(tx);
        const recorded = await this.recordEvent(tx, conversationId, type, data);
        return [written, recorded] as const;
      },
      async () => [await write(this.prisma), [] as string[]] as const,
    );
    void this.webhooks?.enqueue(deliveries);
    return result;
  }

  /**
   * El hecho y su evento en la misma transacción. Si nadie escucha, o si
   * registrar el evento falla, se escribe el hecho solo: avisar fuera nunca
   * puede costar un mensaje de la clienta ni una pausa.
   */
  private async withEvent<T>(
    atomic: (tx: Prisma.TransactionClient) => Promise<T>,
    plain: () => Promise<T>,
  ): Promise<T> {
    if (!(await this.webhooks?.tracksDomainEvents())) return plain();
    try {
      return await this.prisma.$transaction(atomic, {
        maxWait: 10_000,
        timeout: 10_000,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw error;
      }
      new Logger(ConversationService.name).warn(
        `No se pudo registrar el evento; se guarda sin él: ${error instanceof Error ? error.message : String(error)}`,
      );
      return plain();
    }
  }

  /** Evento sin escritura propia. Nunca lanza: avisar no puede frenar al bot. */
  async emitEvent(
    conversationId: string,
    type: DomainEventType,
    data: Record<string, unknown>,
    onlyIf?: (tx: Prisma.TransactionClient) => PromiseLike<number>,
  ): Promise<void> {
    if (!this.webhooks) return;
    try {
      if (!(await this.webhooks.tracksDomainEvents())) return;
      const deliveries = await this.prisma.$transaction(async (tx) => {
        if (onlyIf && (await onlyIf(tx)) !== 1) return [];
        return this.recordEvent(tx, conversationId, type, data);
      });
      void this.webhooks.enqueue(deliveries);
    } catch (error) {
      new Logger(ConversationService.name).warn(
        `No se pudo registrar ${type} de la conversación ${conversationId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async recordEvent(
    tx: Prisma.TransactionClient,
    conversationId: string,
    type: DomainEventType,
    data: Record<string, unknown>,
  ): Promise<string[]> {
    if (!this.webhooks) return [];
    const conversation = await tx.conversation.findUnique({
      where: { id: conversationId },
      select: { tenantId: true, phoneNumber: true },
    });
    if (!conversation) return [];
    return this.webhooks.recordInTx(tx, {
      type,
      tenantId: conversation.tenantId,
      conversationId,
      data: { contact: conversation.phoneNumber, ...data },
    });
  }

  async resetContext(conversationId: string) {
    return this.prisma.conversation.update({
      where: { id: conversationId },
      data: {
        context: {},
        updatedAt: new Date(),
      },
    });
  }

  async close(conversationId: string, status: ConversationStatus) {
    const validClosingStatuses: ConversationStatus[] = [
      ConversationStatus.COMPLETED,
      ConversationStatus.ABANDONED,
    ];

    if (!validClosingStatuses.includes(status)) {
      throw new BadRequestException(`Estado de cierre inválido: ${status}`);
    }

    this.logger.log(`Cerrando conversación ${conversationId} → ${status}`);

    const conversation = await this.writeWithEvent(
      conversationId,
      'conversation.closed',
      { status },
      async (client) => {
        const closed = await client.conversation.update({
          where: { id: conversationId },
          data: {
            status,
            summary: null,
            updatedAt: new Date(),
            // El lock del turno no es asunto del cierre: poner `lockedUntil`
            // en NULL sin tocar `processing` dejaba la conversación muda para
            // siempre si el dueño del turno moría antes de soltarlo (NULL <
            // NOW() no es verdadero, así que `acquireLock` nunca volvía a
            // entrar).
          },
        });
        await this.applyContext(client, conversationId, {
          closedAt: new Date().toISOString(),
          botPausedUntil: null,
          botPauseReason: null,
          memoriaAcciones: [],
          [PINNED_MEMORY_KEY]: null,
          resumenHasta: null,
        });
        return closed;
      },
    );

    this.eventBus.publish(EVENT_TYPES.CONVERSATION_CLOSED, {
      conversationId,
      status,
    });

    return conversation;
  }

  /**
   * Empieza de cero con la clienta sin cerrar la conversación: lo anterior a
   * `since` (el último mensaje del bot) deja de verse, y se limpian el flujo,
   * la memoria de acciones y el resumen. Pausas y opt-out se conservan. La
   * memoria fija también, pero solo se presenta mientras tenga menos de 24 h
   * (`freshPinnedEntries`): un resultado viejo no se da por vigente.
   */
  async resetConversation(conversationId: string, since: Date): Promise<void> {
    await this.writeWithEvent(
      conversationId,
      'conversation.restarted',
      { reason: 'inactivity' },
      async (client) => {
        await this.applyContext(client, conversationId, {
          closedAt: since.toISOString(),
          activeFlow: null,
          taskDoneAt: null,
          failureStreaks: null,
          memoriaAcciones: [],
        });
        await client.conversation.update({
          where: { id: conversationId },
          data: { summary: null },
        });
      },
    );
  }

  /** Marca mensajes entrantes como ignorados: no cuentan como pendientes. */
  async ignorePending(messageIds: string[]): Promise<void> {
    if (messageIds.length === 0) return;
    await this.prisma.botMessage.updateMany({
      where: { id: { in: messageIds }, direction: MessageDirection.INBOUND },
      data: { processedBy: IGNORED_INBOUND },
    });
  }

  async updateSummary(conversationId: string, summary: string) {
    return this.prisma.conversation.update({
      where: { id: conversationId },
      data: {
        summary,
        updatedAt: new Date(),
      },
    });
  }

  async setWaitingPayment(conversationId: string) {
    return this.prisma.conversation.update({
      where: { id: conversationId },
      data: {
        status: ConversationStatus.WAITING_PAYMENT,
        updatedAt: new Date(),
      },
    });
  }

  async reopen(botConfigId: string, phoneNumber: string) {
    const conv = await this.prisma.conversation.findFirst({
      where: { botConfigId, phoneNumber },
      orderBy: { createdAt: 'desc' },
    });

    if (!conv) return null;

    this.logger.log(`Reabriendo conversación: ${maskPhone(phoneNumber)}`);

    return this.prisma.conversation.update({
      where: { id: conv.id },
      data: {
        status: ConversationStatus.ACTIVE,
        lastMessageAt: new Date(),
        updatedAt: new Date(),
      },
    });
  }

  async closeExpired(
    botConfigId: string,
    timeoutMinutes: number,
  ): Promise<number> {
    const cutoff = new Date(Date.now() - timeoutMinutes * 60 * 1000);

    const result = await this.prisma.conversation.updateMany({
      where: {
        botConfigId,
        status: ConversationStatus.ACTIVE,
        lastMessageAt: { lt: cutoff },
      },
      data: {
        status: ConversationStatus.ABANDONED,
        updatedAt: new Date(),
      },
    });

    if (result.count > 0) {
      this.logger.log(
        `Cerradas ${result.count} conversaciones expiradas (bot: ${botConfigId}, timeout: ${timeoutMinutes}min)`,
      );
    }

    return result.count;
  }

  async getStats(botConfigId: string) {
    const [active, waitingPayment, completed, abandoned] = await Promise.all([
      this.prisma.conversation.count({
        where: { botConfigId, status: ConversationStatus.ACTIVE },
      }),
      this.prisma.conversation.count({
        where: { botConfigId, status: ConversationStatus.WAITING_PAYMENT },
      }),
      this.prisma.conversation.count({
        where: { botConfigId, status: ConversationStatus.COMPLETED },
      }),
      this.prisma.conversation.count({
        where: { botConfigId, status: ConversationStatus.ABANDONED },
      }),
    ]);

    return { active, waitingPayment, completed, abandoned };
  }

  /**
   * Toma el lock del turno. `owner` identifica a quien lo toma: solo ese dueño
   * podrá renovarlo o liberarlo (evita que un turno vencido libere el lock de
   * otro). Sin `owner` se comporta como antes.
   */
  async acquireLock(conversationId: string, owner?: string): Promise<boolean> {
    try {
      const result = await this.prisma.$executeRaw`
      UPDATE "Conversation"
      SET 
        processing = true,
        "lockedUntil" = NOW() + INTERVAL '120 seconds',
        "lockOwner" = ${owner ?? null},
        "updatedAt" = NOW()
      WHERE 
        id = ${conversationId}
        AND (processing = false OR "lockedUntil" < NOW())
    `;
      return result > 0;
    } catch (error) {
      // Sin este registro un fallo de la base (p. ej. migración sin aplicar)
      // se vería como «bloqueada por otro proceso» y el bot callaría sin pista.
      this.logger.error(
        `No se pudo tomar el lock de la conversación ${conversationId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  /** Extiende el plazo del lock si `owner` aún lo tiene. */
  async renewLock(conversationId: string, owner: string): Promise<boolean> {
    const result = await this.prisma.$executeRaw`
      UPDATE "Conversation"
      SET "lockedUntil" = NOW() + INTERVAL '120 seconds'
      WHERE id = ${conversationId}
        AND processing = true
        AND "lockOwner" = ${owner}
    `;
    return result > 0;
  }

  /** Con `owner`, libera solo si el lock sigue siendo suyo. */
  async releaseLock(conversationId: string, owner?: string): Promise<void> {
    await this.prisma.conversation.updateMany({
      where: owner
        ? { id: conversationId, lockOwner: owner }
        : { id: conversationId },
      data: {
        processing: false,
        lockedUntil: null,
        lockOwner: null,
      },
    });
  }

  // ejecutar cada minuto con cron por si la conversacion muere
  async releaseExpiredLocks(): Promise<number> {
    const result = await this.prisma.conversation.updateMany({
      where: {
        processing: true,
        lockedUntil: {
          lt: new Date(),
        },
      },
      data: {
        processing: false,
        lockedUntil: null,
        lockOwner: null,
      },
    });

    return result.count;
  }

  private normalizeContent(content: string): string {
    return content.toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 200);
  }
}
