import { sleep } from 'src/shared/utils/sleep';
import { maskPhone } from 'src/shared/security/mask-phone';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  stripTeamMarker,
  ConversationService,
} from 'src/bot/conversation/ConversationService';
import { WAMessage } from '@whiskeysockets/baileys';
import { ReasoningMode } from '@prisma/client';
import { EventBusService } from 'src/infra/events/event.service';
import { EVENT_TYPES } from 'src/infra/events/constants/event.types';
import { AiOrchestrator } from 'src/bot/ai/AiOrchestrator';
import { ChannelBridge } from './channel-bridge';
import { TurnToolRunner } from './TurnToolRunner';
import {
  isTooSimilar,
  systemBlocksOf,
  claimsCompleted,
  TEAM_RESUME_MIN_TOKENS,
  ACTION_PROPOSAL,
  slotConfirmedInstruction,
  RECONFIRMATION,
  UNCONFIRMED_ACTION_TEXT,
} from './turn-helpers';
import { ImageBundle, ImageTurnService } from './ImageTurnService';
import { PromptEngine } from 'src/bot/prompt/PromptEngine';
import {
  ResolvedTool,
  ToolDefinitionService,
} from 'src/bot/tools/ToolDefinitionService';
import { ToolExecutorService } from 'src/bot/tools/ToolExecutor.service';
import { HandoffService } from 'src/bot/handoff/Handoff.service';
import { FAILURE_STREAKS_KEY } from 'src/bot/handoff/handoff-defaults';
import {
  AWAITING_TEAM_KEY,
  TEAM_ANSWER_TURN,
  SILENT_RESUME_KEY,
  ADVICE_WAIT_MS,
  adviceWaitEndsAt,
  TEAM_ANSWER_NOTE,
  PHOTO_REQUESTED_KEY,
  photoRequestedRecently,
  awaitsTeamAnswer,
} from './team-reply';
import {
  PhotoRequestRule,
  REPEATED_PHOTO_INSTRUCTION,
  asksForPhotoRequest,
  loadPhotoRule,
  repeatsPhotoRequest,
} from './photo-request';
import { loadVocabulary } from './business-vocabulary';
import {
  SPANISH_ONLY_INSTRUCTION,
  withoutLeakedNarration,
} from './leaked-narration';
import {
  ALREADY_GREETED_NOTE,
  GREETED_WINDOW_MS,
  withoutRepeatedGreeting,
  withIntroduction,
} from './repeated-greeting';
import { promisesHumanContact } from 'src/bot/handoff/handoff-promise';
import { formatTurnLine, maskChat } from './turn-trace';
import { readDelayMs } from 'src/shared/whatsapp/human-timing';
import { IntentHandler } from 'src/bot/intent/IntentHandler';
import { IntentOutcome } from 'src/bot/intent/intent-turn';
import { proposesSingleSlot } from 'src/bot/intent/slot-proposal';
import { isAffirmation } from 'src/bot/intent/normalize';
import { findRepeatedQuestion } from './repeated-question';
import {
  announcesPendingCheck,
  isNoReply,
  mustReplyInstruction,
  NO_REPLY_CONFIRM_INSTRUCTION,
  quietNoReplyConfirmInstruction,
  askedDayInstruction,
  asksForDay,
  deniesOffer,
  uncheckedDenialInstruction,
  leaksInternals,
  scrubInternals,
  TECHNICAL_LEAK_INSTRUCTION,
  STALLED_REPLY_INSTRUCTION,
} from './stalled-reply';
import { composeWithEffects } from './effect-compose';
import { withNotices } from './notice-coverage';
import { MessageRole } from 'src/bot/conversation/types/MessageRole';
import { AiOutageDigestService } from 'src/bot/tools/AiOutageDigest.service';
import { ImagePrefetchService } from './ImagePrefetch.service';
import { BotEscalationService } from 'src/bot/tools/BotEscalation.service';
import { ConversationSummarizer } from 'src/bot/conversation/ConversationSummarizer';
import { acknowledgesOnly } from './acknowledgement';
import {
  handoffQuietNote,
  silenceNeedsCheck,
  looksLikeBusinessRequest,
  personalChatNote,
  personalChatPatch,
} from './chat-situation';
import { ClaimGuardService } from 'src/bot/claims/ClaimGuard.service';
import { buildClaimRetryInstruction } from 'src/bot/claims/claim-evaluator';
import { CLAIM_FALLBACK_TEXT } from 'src/bot/claims/claim-types';
import {
  AFFIRMED_SLOT_NOTE,
  blockedToolsForTurn,
  teamSpokeInChat,
} from './turn-tools';
import { isLidAddress, phoneToJid } from 'src/shared/whatsapp/jid.util';
import { maskError, maskSecrets } from 'src/shared/security/mask-secrets';
import {
  FailureStreaks,
  RecordedOutcome,
  unresolvedFailures,
} from 'src/bot/tools/tool-outcome';
import { cutAtSentence, isBlank } from './reply-guard';
import { ReplyMetricsService } from './reply-metrics.service';
import { botEvent } from './bot-event';
import {
  HumanPresenceService,
  Presence,
} from 'src/bot/presence/HumanPresence.service';

import { ReplyOptions, TurnContext } from './turn-types';
import { TurnRun } from './turn-run';
import { RETAINED_IMAGES, RetainedImages } from './retained-images';
import { describeError } from 'src/shared/throttled-error-log';
import { valueToText } from 'src/shared/utils/nested-value.util';

/**
 * Responde UN turno de una conversación: carga el estado, aplica las reglas
 * (pausas, traspasos, intenciones), llama a la IA, ejecuta herramientas, revisa
 * la respuesta y la envía. Extraído de BotRouter sin cambios de lógica; el
 * router conserva la entrada de mensajes, el debounce y el lock del turno.
 */
/** Resultado de las redes de seguridad; `replacedBy` distingue un texto de seguro que contradiría un efecto real. */
interface GuardedReply {
  content: string;
  replaced: boolean;
  replacedBy?: 'CLAIM_FALLBACK';
}

/** Si no se puede comprobar si el equipo atiende, se espera y se reintenta. */
const PRESENCE_CHECK_RETRY_MS = 30_000;

@Injectable()
export class TurnProcessor {
  private readonly logger = new Logger('BotRouter');

  /** Lecturas en curso por conversación: la respuesta espera a que termine «leído». */
  private readonly readGates = new Map<string, Promise<void>>();
  /** Cómo reagendar el turno en curso de cada conversación (lo registra answerPending). */
  private readonly retries = new Map<
    string,
    (turn: TurnContext, delayMs: number) => void
  >();
  private readonly TYPING_RETRY_MS = 6000;
  /** Tope de espera por un cliente que sigue escribiendo antes de enviarle la respuesta ya lista. */
  private readonly TYPING_HOLD_MAX_MS = 45_000;
  /** Margen tras dejar de escribir: puede retomar o enviar enseguida. */
  private readonly TYPING_SETTLE_MS = 2_500;
  private readonly TYPING_POLL_MS = 1_000;
  private readonly AI_FALLBACK_COOLDOWN_MS = 30 * 60 * 1000;
  private readonly MAX_REPLIES_PER_CONTACT_HOUR = 30;
  private readonly OWNER_DISCARD_RETRY_MS = 30_000;
  private static readonly TRUNCATED_RETRY_MAX_TOKENS = 2048;

  constructor(
    private readonly channel: ChannelBridge,
    private readonly conversationService: ConversationService,
    private readonly eventBus: EventBusService,
    private readonly aiOrchestrator: AiOrchestrator,
    private readonly images: ImageTurnService,
    private readonly promptEngine: PromptEngine,
    private readonly toolDefinitionService: ToolDefinitionService,
    private readonly toolExecutorService: ToolExecutorService,
    private readonly botEscalation: BotEscalationService,
    private readonly summarizer: ConversationSummarizer,
    private readonly replyMetrics: ReplyMetricsService,
    private readonly aiOutageDigest: AiOutageDigestService,
    private readonly intentHandler: IntentHandler,
    private readonly handoffService: HandoffService,
    private readonly imagePrefetch: ImagePrefetchService<ImageBundle>,
    @Inject(RETAINED_IMAGES)
    private readonly retainedImages: RetainedImages<WAMessage>,
    private readonly claimGuard: ClaimGuardService,
    private readonly presence: HumanPresenceService,
  ) {}

  /** El router lo llama al terminar el turno. */
  clearReadGate(conversationId: string): void {
    this.readGates.delete(conversationId);
    this.retries.delete(conversationId);
  }

  /**
   * Hay algo a medias que un reinicio rompería: un flujo reducido vigente o
   * una pausa del bot que todavía no vence (el equipo tiene el hilo).
   */
  private hasOpenThread(context: Record<string, unknown>): boolean {
    const now = Date.now();
    const until = (value: unknown): boolean =>
      typeof value === 'string' && new Date(value).getTime() > now;
    const flow = context.activeFlow as { until?: unknown } | null | undefined;
    return until(flow?.until) || until(context.botPausedUntil);
  }

  /**
   * La clienta tardó más de `minutes` en contestar el último mensaje del bot
   * y esa conversación todavía no se reinició después de él. Con un hilo
   * abierto (flujo vigente o pausa del bot) no se reinicia.
   */
  private isIdleSince(
    last: { at: Date } | null,
    minutes: number,
    context: Record<string, unknown>,
    wroteAt: Date = new Date(),
  ): boolean {
    if (
      !last ||
      wroteAt.getTime() - last.at.getTime() <= minutes * 60_000 ||
      this.hasOpenThread(context)
    ) {
      return false;
    }
    const closed = context.closedAt;
    return !(
      typeof closed === 'string' &&
      new Date(closed).getTime() >= last.at.getTime()
    );
  }

  /** El equipo no está atendiendo el chat (ni en memoria ni en la base de datos). */
  async teamIsAway(
    botConfig: {
      botResponseDelaySeconds?: number | null;
      humanTakeoverMinutes?: number | null;
    },
    sessionKey: string,
    conversationId: string,
  ): Promise<boolean> {
    try {
      const presence = await this.presence.check({
        conversationId,
        sessionKey,
        botConfig,
      });
      return !presence.active;
    } catch (error) {
      // Sin poder comprobarlo se asume que hay alguien: no se analiza la imagen.
      this.replyMetrics.increment('presenceCheckFailed');
      this.logger.warn(
        `No se pudo comprobar la presencia del equipo: ${describeError(error)}`,
      );
      return false;
    }
  }

  private async waitsForTeamUntil(
    conversationId: string,
    aiData: {
      context: Record<string, unknown>;
      pending: Array<{ hasImage: boolean; createdAt: Date }>;
    },
    waitMinutes: number,
    answersWhileWaiting = false,
  ): Promise<Date | null> {
    if (aiData.pending.length === 0) return null;
    const hasImage = aiData.pending.some((m) => m.hasImage);
    const adviceEnd = adviceWaitEndsAt(aiData.context);
    if (adviceEnd) return hasImage || answersWhileWaiting ? null : adviceEnd;
    if (!hasImage) return null;
    const answer = await this.conversationService.teamAnswerToResume(
      conversationId,
      aiData.context,
      waitMinutes,
    );
    if (!answer) return null;
    const photo = aiData.pending
      .filter((m) => m.hasImage && m.createdAt > answer.createdAt)
      .at(-1);
    if (!photo) return null;
    const end = photo.createdAt.getTime() + ADVICE_WAIT_MS;
    return end > Date.now() ? new Date(end) : null;
  }

  async answerPending(
    turn: TurnContext,
    scheduleRetry: (turn: TurnContext, delayMs: number) => void,
  ): Promise<void> {
    const r = new TurnRun(turn, scheduleRetry);
    this.retries.set(turn.conversationId, scheduleRetry);
    if (!(await this.passGates(r))) return;
    if (!(await this.loadTurn(r))) return;
    if (!(await this.applyPolicy(r))) return;
    if (!(await this.resolveIntent(r))) return;
    if (!(await this.prepareInput(r))) return;
    if (!(await this.buildPrompt(r))) return;
    if (!(await this.startModel(r))) return;
    if (!(await this.obtainReply(r))) return;
    if (!(await this.reconcileReply(r))) return;
    await this.deliverReply(r);
  }

  private async passGates(r: TurnRun): Promise<boolean> {
    const { sessionKey, phoneNumber, botConfig } = r.turn;
    const { turn } = r;
    const { scheduleRetry } = r;

    r.waitMinutes = botConfig.humanTakeoverMinutes ?? 10;

    let presence: Presence;
    try {
      presence = await this.presence.check({
        conversationId: turn.conversationId,
        sessionKey,
        botConfig,
      });
    } catch (error) {
      // Falla cerrado: sin saber si el equipo atiende, el bot no habla. Lo
      // pendiente sigue en la base de datos y el turno se reintenta.
      this.replyMetrics.increment('presenceCheckFailed');
      this.logger.warn(
        `No se pudo comprobar la presencia del equipo en ${maskPhone(phoneNumber)}: ${describeError(error)}. Se reintenta.`,
      );
      scheduleRetry(turn, PRESENCE_CHECK_RETRY_MS);
      return false;
    }
    if (presence.active) {
      this.logger.log(
        presence.source === 'memory'
          ? `Dueño activo en ${sessionKey}. Se responde lo pendiente cuando deje el chat.`
          : `Takeover humano para ${maskPhone(phoneNumber)}. Bot en pausa; si nadie del equipo contesta, lo pendiente se responde a las ${presence.until.toISOString()}.`,
      );
      scheduleRetry(turn, presence.retryInMs);
      return false;
    }

    if (this.channel.isTyping(sessionKey)) {
      this.logger.debug(
        `Cliente escribiendo en ${sessionKey}: se espera a que termine.`,
      );
      scheduleRetry(turn, this.TYPING_RETRY_MS);
      return false;
    }

    return true;
  }

  private async loadTurn(r: TurnRun): Promise<boolean> {
    const { phoneNumber, botConfig, conversationId } = r.turn;
    const { turn } = r;
    const { scheduleRetry } = r;

    turn.answeredUntil = null;
    r.aiData = await this.conversationService.getConversationForAI(
      conversationId,
      botConfig.maxHistoryMessages,
    );
    r.teamResume = false;
    const waitNote = adviceWaitEndsAt(r.aiData.context)
      ? await this.teamWaitNote(botConfig.id)
      : null;
    r.teamWaitNote = waitNote;
    r.vocabulary = await loadVocabulary(() =>
      this.intentHandler.businessVocabulary(botConfig.id),
    );
    const holdUntil = await this.waitsForTeamUntil(
      conversationId,
      r.aiData,
      r.waitMinutes,
      waitNote !== null,
    );
    if (holdUntil) {
      this.logger.log(
        `Se espera al equipo en el chat de ${maskChat(phoneNumber)} hasta ${holdUntil.toISOString()}.`,
      );
      scheduleRetry(turn, holdUntil.getTime() - Date.now() + 1000);
      return false;
    }
    if (r.aiData.pending.length === 0) {
      const answer = await this.conversationService.teamAnswerToResume(
        conversationId,
        r.aiData.context,
        r.waitMinutes,
      );
      if (!answer || r.aiData.context[SILENT_RESUME_KEY] === answer.id)
        return false;
      r.teamResume = true;
      r.aiData.pending = [
        {
          id: answer.id,
          content: TEAM_ANSWER_TURN,
          hasImage: false,
          waMessageId: null,
          createdAt: answer.createdAt,
        },
      ];
      this.logger.log(
        `El equipo respondió en el chat de ${maskChat(phoneNumber)}: el bot retoma la conversación desde ahí.`,
      );
    }
    turn.answeredUntil = this.lastInboundAt(r.aiData.pending);

    this.readGates.set(
      conversationId,
      this.markTurnRead(turn, r.aiData.pending),
    );

    r.lastBotMessage = await this.conversationService.lastOutbound(
      botConfig.id,
      phoneNumber,
    );
    r.freshStart =
      !r.teamResume &&
      this.isIdleSince(
        r.lastBotMessage,
        botConfig.conversationTimeoutMinutes ?? 60,
        r.aiData.context,
        r.aiData.pending[0]?.createdAt,
      );
    r.greetedEarlier =
      r.freshStart &&
      !!r.lastBotMessage &&
      Date.now() - r.lastBotMessage.at.getTime() < GREETED_WINDOW_MS;
    if (r.freshStart && r.lastBotMessage) {
      this.logger.log(
        `Conversación ${conversationId} sin respuesta del cliente por más de ${botConfig.conversationTimeoutMinutes ?? 60} min: se empieza de cero.`,
      );
      await this.conversationService.resetConversation(
        conversationId,
        r.lastBotMessage.at,
      );
      r.aiData = await this.conversationService.getConversationForAI(
        conversationId,
        botConfig.maxHistoryMessages,
      );
      if (r.aiData.pending.length === 0) return false;
      turn.answeredUntil = this.lastInboundAt(r.aiData.pending);
    }

    return true;
  }

  private async applyPolicy(r: TurnRun): Promise<boolean> {
    const { conversationId } = r.turn;
    const { turn } = r;

    r.handoffQuiet = false;
    if (this.conversationService.isBotPaused(r.aiData.context)) {
      const leaveToTeam =
        !this.handoffService.isActive(r.aiData.context) ||
        r.aiData.pending.some((m) => m.hasImage);
      if (leaveToTeam) {
        this.logger.debug(
          `Bot en pausa en ${conversationId} (${valueToText(r.aiData.context.botPauseReason ?? 'sin motivo')}); los mensajes quedan para el equipo.`,
        );
        return false;
      }
      if (r.aiData.pending.every((m) => acknowledgesOnly(m.content))) {
        this.replyMetrics.increment('silenced');
        this.logger.log(
          `Chat ${conversationId} ya traspasado al equipo: un agradecimiento o acuse no se responde.`,
        );
        await this.conversationService.ignorePending(
          r.aiData.pending.map((m) => m.id),
        );
        return false;
      }
      r.handoffQuiet = true;
    }

    if (await this.exceedsReplyBudget(turn, r.aiData.context)) return false;

    return true;
  }

  private async resolveIntent(r: TurnRun): Promise<boolean> {
    const { tenantId, phoneNumber, botConfig, connectionId, conversationId } =
      r.turn;
    const { turn } = r;

    r.intentText = r.aiData.pending
      .filter((m) => !m.hasImage)
      .map((m) => m.content)
      .join('\n');
    const intentOutcome: IntentOutcome =
      r.handoffQuiet || r.teamResume
        ? { handled: false }
        : await this.intentHandler.handle({
            tenantId,
            botConfigId: botConfig.id,
            conversationId,
            phoneNumber,
            connectionId,
            text: r.aiData.pending.some((m) => m.hasImage) ? '' : r.intentText,
            hasImage: r.aiData.pending.some((m) => m.hasImage),
            turnId: r.aiData.pending[r.aiData.pending.length - 1].id,
            context: r.aiData.context,
            pendingIds: r.aiData.pending.map((m) => m.id),
            lastBotMessage: r.freshStart ? null : r.lastBotMessage,
            loadTools: () =>
              this.toolDefinitionService.getActiveToolsForBot(botConfig.id),
            send: async (reply, options) => {
              this.publishResponseRequest(
                conversationId,
                botConfig.id,
                r.intentText,
                false,
              );
              // Las reglas fijas (baja, abuso…) ya dejaron su efecto: su
              // confirmación sale aunque el equipo atienda. Las plantillas no.
              return this.sendReply(turn, reply, 0, undefined, {
                mustDeliver: true,
                humanGate: options?.effect ? 'effect' : 'respect',
              });
            },
          });
    if (intentOutcome.handled) return false;
    r.slim = intentOutcome.slim;
    r.notices = [...(intentOutcome.notices ?? [])];

    return true;
  }

  private async prepareInput(r: TurnRun): Promise<boolean> {
    const {
      tenantId,
      sessionKey,
      phoneNumber,
      botConfig,
      connectionId,
      conversationId,
    } = r.turn;
    const { turn } = r;
    const { scheduleRetry } = r;

    if (!botConfig.aiModels || botConfig.aiModels.length === 0) {
      this.logger.error(
        `El bot "${botConfig.name}" (${botConfig.id}) está ACTIVE pero no tiene ` +
          `ningún modelo de IA activo configurado. Agrega al menos un AiModelConfig ` +
          `con role CONVERSATION desde el panel.`,
      );
      await this.handleAiUnavailable(
        turn,
        r.aiData.context,
        'Sin modelos de IA configurados',
      );
      return false;
    }

    r.turnId = r.aiData.pending[r.aiData.pending.length - 1].id;

    r.combinedText = r.aiData.pending
      .map((m) => m.content)
      .filter((c) => c !== '[imagen]')
      .join('\n');
    r.hasImage = r.aiData.pending.some((m) => m.hasImage);
    r.imageMessage = this.retainedImages.get(conversationId);
    r.imageAvailable = r.hasImage || !!r.imageMessage;

    r.userMessageForAI = r.combinedText || '[imagen recibida]';
    if (!r.hasImage && r.imageMessage && !r.teamResume) {
      r.userMessageForAI = `[el cliente ya envió una imagen en esta conversación y sigue disponible para registrarla]\n${r.userMessageForAI}`;
    }
    if (r.hasImage && photoRequestedRecently(r.aiData.context)) {
      if (!awaitsTeamAnswer(r.aiData.context)) {
        const context = r.aiData.context;
        const photoRule = await this.photoRule(botConfig.id);
        void this.handoffService
          .notifyTeam({
            tenantId,
            botConfigId: botConfig.id,
            conversationId,
            connectionId,
            phoneNumber,
            reason: photoRule.notice,
            context,
            loadTools: () =>
              this.toolDefinitionService.getActiveToolsForBot(botConfig.id),
          })
          .then((notified) => {
            if (!notified) {
              this.logger.warn(
                `No se pudo avisar al equipo de la foto pedida a ${maskChat(phoneNumber)}.`,
              );
            }
          })
          .catch(() => undefined);
      }
      const since = new Date().toISOString();
      r.aiData.context = {
        ...r.aiData.context,
        [AWAITING_TEAM_KEY]: since,
        [PHOTO_REQUESTED_KEY]: null,
      };
      await this.conversationService.updateContext(conversationId, {
        contextPatch: {
          [AWAITING_TEAM_KEY]: since,
          [PHOTO_REQUESTED_KEY]: null,
        },
      });
    }

    if (r.hasImage && r.imageMessage && botConfig.imageAnalysisEnabled) {
      const bundle = await this.images.resolveImageBundle(r.imageMessage, {
        botConfigId: botConfig.id,
        conversationId,
        tenantId,
        phoneNumber,
      });
      const applied = await this.images.applyImageBundle(bundle, {
        conversationId,
        phoneNumber,
        aiData: r.aiData,
      });
      if (applied.kind === 'REPLY') {
        await this.sendReply(turn, applied.text, 0, undefined, {
          mustDeliver: true,
        });
        return false;
      }
      r.imageVerified = applied.imageVerified;
      if (applied.prefix) {
        r.userMessageForAI = r.combinedText
          ? `${applied.prefix}\n${r.combinedText}`
          : applied.prefix;
      }
    }

    if (this.channel.isTyping(sessionKey)) {
      this.logger.debug(`Cliente escribiendo antes de llamar a la IA.`);
      scheduleRetry(turn, this.TYPING_RETRY_MS);
      return false;
    }

    this.publishResponseRequest(
      conversationId,
      botConfig.id,
      r.combinedText,
      r.hasImage,
    );

    return true;
  }

  private async buildPrompt(r: TurnRun): Promise<boolean> {
    const { slim } = r;
    const { phoneNumber, botConfig, conversationId } = r.turn;

    r.allTools = await this.toolDefinitionService.getActiveToolsForBot(
      botConfig.id,
    );
    const affirmsSlot =
      !r.freshStart &&
      r.lastBotMessage?.content.includes('?') === true &&
      ACTION_PROPOSAL.test(r.lastBotMessage.content) &&
      proposesSingleSlot(r.lastBotMessage.content) &&
      isAffirmation(r.intentText);
    r.tools = slim
      ? r.allTools.filter((t) => slim.tools.includes(t.spec.name))
      : r.allTools;
    r.blockedThisTurn = blockedToolsForTurn(r.tools, {
      handoffQuiet: r.handoffQuiet,
      affirmsSlot,
      teamSpoke: teamSpokeInChat({
        history: r.aiData.history,
        leadingBotMessages: r.aiData.leadingBotMessages,
        context: r.aiData.context,
        teamResume: r.teamResume,
      }),
      imageAvailable: r.imageAvailable,
    });
    r.toolByName = new Map(r.tools.map((t) => [t.spec.name, t]));
    r.readOnlyTools = new Set(
      r.tools.filter((t) => t.readOnly).map((t) => t.spec.name),
    );

    r.alreadyGreeted =
      r.greetedEarlier ||
      r.teamResume ||
      r.aiData.history.some((h) => h.role === MessageRole.ASSISTANT);
    const situation: string[] = [];
    if (r.greetedEarlier) situation.push(ALREADY_GREETED_NOTE);
    if (
      !r.teamResume &&
      (await this.conversationService.teamAnswerToResume(
        conversationId,
        r.aiData.context,
        r.waitMinutes,
      ))
    ) {
      situation.push(TEAM_ANSWER_NOTE);
    }
    if (r.handoffQuiet)
      situation.push(handoffQuietNote(r.aiData.context, r.vocabulary));
    if (r.teamWaitNote && !r.teamResume) situation.push(r.teamWaitNote);
    if (affirmsSlot) situation.push(AFFIRMED_SLOT_NOTE);
    r.personalNote = r.handoffQuiet ? null : personalChatNote(r.aiData.context);
    if (r.personalNote) situation.push(r.personalNote);
    r.firstContact =
      !r.handoffQuiet &&
      !r.personalNote &&
      !(await this.conversationService.assistantHasReplied(
        botConfig.id,
        phoneNumber,
      ));

    const promptInput = {
      userMessage: r.userMessageForAI,
      history: r.aiData.history,
      context: r.aiData.context,
      summary: r.aiData.summary,
      leadingBotMessages: r.aiData.leadingBotMessages,
      notices: r.notices.map((notice) => notice.text),
      situation,
      hasImage: r.hasImage,
      hasTools: r.tools.length > 0,
    };
    r.builtPrompt = slim
      ? await this.promptEngine.buildSlimPrompt(botConfig.id, slim, promptInput)
      : await this.promptEngine.buildConversationPrompt(
          botConfig.id,
          promptInput,
        );

    return true;
  }

  private async startModel(r: TurnRun): Promise<boolean> {
    const { tenantId, phoneNumber, botConfig, connectionId, conversationId } =
      r.turn;
    const { turn } = r;

    r.runner = new TurnToolRunner(
      this.toolExecutorService,
      this.conversationService,
      this.handoffService,
      {
        streaks: (r.aiData.context[FAILURE_STREAKS_KEY] ??
          {}) as FailureStreaks,
        toolByName: r.toolByName,
        blockedThisTurn: r.blockedThisTurn,
        readOnlyTools: r.readOnlyTools,
        imageAvailable: r.imageAvailable,
        imageMessage: r.imageMessage,
        aiData: r.aiData,
        conversationId,
        phoneNumber,
        turnId: r.turnId,
        tenantId,
        botConfig,
        connectionId,
        guardEffect: () => this.guardEffect(r),
      },
    );
    r.turnStartedAt = Date.now();
    const budget = r.runner.budget;
    const toolExecutorFn = r.tools.length ? r.runner.execute : undefined;

    r.generate = (
      overrides: {
        reasoningMode?: typeof r.builtPrompt.reasoningMode;
        maxTokens?: number;
        appendInstruction?: string;
      } = {},
    ) =>
      this.aiOrchestrator.generateResponse({
        botConfigId: botConfig.id,
        systemPrompt: overrides.appendInstruction
          ? `${r.builtPrompt.systemPrompt}\n\n${overrides.appendInstruction}`
          : r.builtPrompt.systemPrompt,
        systemBlocks: overrides.appendInstruction
          ? systemBlocksOf({
              ...r.builtPrompt,
              dynamicPrompt: `${r.builtPrompt.dynamicPrompt ?? ''}\n\n${overrides.appendInstruction}`,
            })
          : systemBlocksOf(r.builtPrompt),
        reasoningMode: overrides.reasoningMode ?? r.builtPrompt.reasoningMode,
        userMessage: r.userMessageForAI,
        history: r.aiData.history,
        context: r.aiData.context,
        summary: r.aiData.summary,
        maxTokens: overrides.maxTokens ?? r.builtPrompt.maxTokens,
        temperature: r.builtPrompt.temperature,
        tools: r.tools.length ? r.tools.map((t) => t.spec) : undefined,
        toolExecutor: toolExecutorFn,
        budget,
      });

    // Antes de gastar tokens: si el cliente ya escribió algo más, esta pasada
    // contestaría una versión vieja. Su mensaje dispara otra pasada con todo
    // junto, así se responde una sola vez y con lo más reciente.
    if (
      await this.conversationService.hasNewInboundSince(
        conversationId,
        turn.answeredUntil,
      )
    ) {
      this.replyMetrics.increment('superseded');
      this.logger.log(
        `El cliente escribió de nuevo antes de llamar a la IA en ${conversationId}: se espera para responder con todo junto.`,
      );
      return false;
    }

    return true;
  }

  private async obtainReply(r: TurnRun): Promise<boolean> {
    const { slim } = r;
    const { phoneNumber, conversationId } = r.turn;
    const { turn } = r;

    try {
      r.aiResult = await r.generate(
        r.teamResume
          ? {
              reasoningMode: 'AUTO',
              maxTokens: Math.max(
                r.builtPrompt.maxTokens ?? 0,
                TEAM_RESUME_MIN_TOKENS,
              ),
            }
          : {},
      );
    } catch (error) {
      const detail = maskError(error);
      this.logger.error(
        `IA no disponible para ${maskPhone(phoneNumber)}: ${detail}`,
      );
      if (r.teamResume) return false;
      await this.handleAiUnavailable(turn, r.aiData.context, detail);
      return false;
    }

    if (
      r.teamResume &&
      isNoReply(r.aiResult.content) &&
      !(r.aiResult.toolCallsExecuted ?? []).some(
        (call) => call.ok && !r.readOnlyTools.has(call.name),
      )
    ) {
      this.replyMetrics.increment('silenced');
      this.logger.log(
        `Nada que continuar tras la respuesta del equipo en ${conversationId}: el bot no escribe.`,
      );
      await this.conversationService.updateContext(conversationId, {
        contextPatch: { [SILENT_RESUME_KEY]: r.turnId },
      });
      return false;
    }

    if (
      isNoReply(r.aiResult.content) &&
      (r.aiResult.toolCallsExecuted ?? []).some(
        (call) => call.ok && !r.readOnlyTools.has(call.name),
      )
    ) {
      r.aiResult = { ...r.aiResult, content: '' };
    }

    if (
      isNoReply(r.aiResult.content) &&
      !silenceNeedsCheck(
        r.handoffQuiet,
        r.personalNote,
        r.combinedText,
        r.vocabulary,
      ) &&
      !looksLikeBusinessRequest(r.combinedText, r.vocabulary)
    ) {
      this.replyMetrics.increment('silenced');
      this.logger.log(
        `La IA juzgó que el mensaje de ${maskChat(phoneNumber)} no es para el negocio (${r.handoffQuiet ? 'chat ya traspasado y sin pregunta de citas' : 'sigue una charla personal'}): no se responde.`,
      );
      await this.silenceTurn(conversationId, r.aiData.pending, r.handoffQuiet);
      return false;
    }

    if (isNoReply(r.aiResult.content)) {
      this.replyMetrics.increment('silenceChecked');
      let second: typeof r.aiResult | null = null;
      try {
        second = await r.generate({
          appendInstruction: r.handoffQuiet
            ? quietNoReplyConfirmInstruction(r.vocabulary.topics)
            : NO_REPLY_CONFIRM_INSTRUCTION,
        });
      } catch (error) {
        this.logger.warn(
          `No se pudo confirmar el silencio para ${maskChat(phoneNumber)}: ${maskError(error)}`,
        );
      }
      if (
        (!second || isNoReply(second.content)) &&
        looksLikeBusinessRequest(r.combinedText, r.vocabulary)
      ) {
        try {
          second = await r.generate({
            appendInstruction: mustReplyInstruction(r.vocabulary.topics),
          });
        } catch (error) {
          this.logger.warn(
            `No se pudo forzar la respuesta para ${maskChat(phoneNumber)}: ${maskError(error)}`,
          );
          second = null;
        }
        if (!second || isNoReply(second.content)) {
          this.replyMetrics.increment('emptyFallback');
          await this.handleAiUnavailable(
            turn,
            r.aiData.context,
            'La IA se calló ante una solicitud del negocio',
          );
          return false;
        }
      }
      if (!second || isNoReply(second.content)) {
        this.replyMetrics.increment('silenced');
        this.logger.log(
          `La IA juzgó dos veces que el mensaje de ${maskChat(phoneNumber)} no es para el negocio: no se responde y queda para el equipo.`,
        );
        await this.silenceTurn(
          conversationId,
          r.aiData.pending,
          r.handoffQuiet,
        );
        return false;
      }
      this.replyMetrics.increment('silenceOverturned');
      r.aiResult = second;
    }

    // Con un efecto confirmado por el negocio no hay nada que regenerar: el
    // servidor entrega la confirmación y regenerar solo repetiría herramientas.
    if (isBlank(r.aiResult.content) && !this.hasActiveEffects(r)) {
      this.replyMetrics.increment('empty');
      this.logger.warn(
        `Respuesta vacía de la IA para ${maskPhone(phoneNumber)} (stop=${r.aiResult.stopReason ?? 'n/d'}); se reintenta sin razonamiento.`,
      );
      try {
        r.aiResult = await r.generate({ reasoningMode: 'OFF' });
      } catch (error) {
        const detail = maskError(error);
        this.replyMetrics.increment('emptyFallback');
        await this.handleAiUnavailable(turn, r.aiData.context, detail);
        return false;
      }
      if (isBlank(r.aiResult.content) || isNoReply(r.aiResult.content)) {
        this.replyMetrics.increment('emptyFallback');
        await this.handleAiUnavailable(
          turn,
          r.aiData.context,
          'La IA devolvió una respuesta vacía dos veces',
        );
        return false;
      }
      this.replyMetrics.increment('emptyRecovered');
    }

    if (r.aiResult.stopReason === 'max_tokens') {
      r.aiResult = await this.recoverTruncatedReply(
        r.aiResult,
        r.builtPrompt.maxTokens,
        phoneNumber,
        r.generate,
      );
    }

    if (slim?.hint && (slim.endsOnTools?.length ?? 0) > 0) {
      const ran = (r.aiResult.toolCallsExecuted ?? []).some(
        (call) => call.ok && slim.endsOnTools!.includes(call.name),
      );
      if (!ran) {
        this.replyMetrics.increment('confirmWithoutAction');
        this.logger.warn(
          `El cliente confirmó pero la IA no ejecutó la acción (${slim.endsOnTools!.join(', ')}); se reintenta una vez.`,
        );
        try {
          r.aiResult = await r.generate({
            appendInstruction: `ATENCIÓN: el cliente ya confirmó y en tu intento anterior no ejecutaste la acción (${slim.endsOnTools!.join(' o ')}). Ejecútala ahora con las herramientas. No digas que quedó hecha si la herramienta no lo confirma, y no pases a una persona por esto.`,
          });
        } catch (error) {
          this.logger.error(
            `Fallo el reintento de la acción confirmada: ${maskError(error)}`,
          );
        }
      }
    }

    return true;
  }

  private async reconcileReply(r: TurnRun): Promise<boolean> {
    const { slim } = r;
    const { phoneNumber } = r.turn;
    const { turn } = r;

    const confirmedProposal =
      !slim?.hint &&
      r.lastBotMessage?.content.includes('?') === true &&
      ACTION_PROPOSAL.test(r.lastBotMessage.content) &&
      isAffirmation(r.combinedText);
    r.wrote = (result: typeof r.aiResult) =>
      (result.toolCallsExecuted ?? []).some(
        (call) => call.ok && !r.readOnlyTools.has(call.name),
      );
    r.consistencyRetried = false;
    if (
      confirmedProposal &&
      claimsCompleted(r.aiResult.content) &&
      !r.wrote(r.aiResult)
    ) {
      r.consistencyRetried = true;
      this.replyMetrics.increment('confirmWithoutAction');
      this.logger.warn(
        `El cliente confirmó y la IA dijo que quedó hecho sin ejecutar ninguna acción para ${maskChat(phoneNumber)}; se reintenta una vez.`,
      );
      let retried: typeof r.aiResult | null = null;
      try {
        retried = await r.generate({
          appendInstruction:
            'ATENCIÓN: el cliente acaba de confirmar y en tu intento anterior dijiste que quedó hecho sin ejecutar ninguna herramienta, así que NO se hizo. Ejecuta ahora la herramienta que corresponde a lo que confirmó (por ejemplo crear_reserva_whatsapp) y responde según su resultado real. Si lo que confirmó no era una acción, responde sin decir que quedó hecho. No digas que quedó hecho si una herramienta no lo confirma.',
        });
      } catch (error) {
        this.logger.error(
          `Fallo el reintento de la acción confirmada: ${maskError(error)}`,
        );
      }
      r.aiResult =
        retried &&
        !isBlank(retried.content) &&
        (r.wrote(retried) || !claimsCompleted(retried.content))
          ? retried
          : {
              ...r.aiResult,
              content: UNCONFIRMED_ACTION_TEXT,
            };
    }

    if (
      !r.consistencyRetried &&
      confirmedProposal &&
      proposesSingleSlot(r.lastBotMessage?.content ?? '') &&
      !r.wrote(r.aiResult)
    ) {
      r.consistencyRetried = true;
      this.replyMetrics.increment('confirmWithoutAction');
      this.logger.warn(
        `El cliente aceptó el horario propuesto y la IA no ejecutó ninguna acción para ${maskChat(phoneNumber)}; se reintenta una vez.`,
      );
      try {
        const retried = await r.generate({
          appendInstruction: slotConfirmedInstruction(r.combinedText),
        });
        if (!isBlank(retried.content)) {
          r.aiResult =
            claimsCompleted(retried.content) && !r.wrote(retried)
              ? { ...retried, content: UNCONFIRMED_ACTION_TEXT }
              : retried;
        }
      } catch (error) {
        this.logger.error(
          `Fallo el reintento del horario aceptado: ${maskError(error)}`,
        );
      }
    }

    if (!r.consistencyRetried && !isBlank(r.aiResult.content)) {
      const asksAgain =
        confirmedProposal &&
        !r.wrote(r.aiResult) &&
        r.aiResult.content
          .split(/\n+/)
          .filter((bubble) => bubble.includes('?'))
          .some(
            (bubble) =>
              ACTION_PROPOSAL.test(bubble) || RECONFIRMATION.test(bubble),
          );
      const repeated = asksAgain
        ? null
        : findRepeatedQuestion(r.aiResult.content, [
            ...r.aiData.history.map((m) => ({
              fromBot: m.role === MessageRole.ASSISTANT,
              content: m.content,
            })),
            { fromBot: false, content: r.combinedText },
          ]);
      if (asksAgain || repeated) {
        this.replyMetrics.increment('repeatedQuestion');
        this.logger.warn(
          `La IA volvió a preguntar algo ya respondido para ${maskChat(phoneNumber)}${asksAgain ? ' (otra confirmación tras un sí)' : ''}; se reintenta una vez.`,
        );
        const instruction = asksAgain
          ? `ATENCIÓN: el cliente ya confirmó («${r.combinedText.slice(0, 200)}»). No le pidas otra confirmación: ejecuta ahora la acción con la herramienta que corresponde y responde según su resultado real. Si en tu propuesta anterior no le avisaste de los términos del servicio, menciónalo en esta misma respuesta.`
          : `ATENCIÓN: tu respuesta vuelve a preguntar algo que el cliente ya contestó (preguntaste «${repeated!.previous.slice(0, 200)}» y respondió «${repeated!.answer.slice(0, 200)}»). No repitas esa pregunta: usa lo que respondió y avanza. Si su respuesta no trae el dato que necesitas, pídelo de otra forma en una sola frase diciendo para qué es.`;
        try {
          const retried = await r.generate({ appendInstruction: instruction });
          if (!isBlank(retried.content)) {
            r.aiResult =
              claimsCompleted(retried.content) && !r.wrote(retried)
                ? { ...retried, content: UNCONFIRMED_ACTION_TEXT }
                : retried;
          }
        } catch (error) {
          this.logger.error(
            `Fallo el reintento por pregunta repetida: ${maskError(error)}`,
          );
        }
      }
    }

    if (
      !r.consistencyRetried &&
      (r.aiResult.toolCallsExecuted ?? []).length === 0 &&
      announcesPendingCheck(r.aiResult.content)
    ) {
      this.replyMetrics.increment('stalledReply');
      this.logger.warn(
        `La IA anunció que iba a revisar sin llamar herramientas para ${maskChat(phoneNumber)}; se reintenta una vez.`,
      );
      try {
        const retried = await r.generate({
          appendInstruction: STALLED_REPLY_INSTRUCTION,
        });
        if (!isBlank(retried.content)) {
          r.aiResult =
            claimsCompleted(retried.content) && !r.wrote(retried)
              ? { ...retried, content: UNCONFIRMED_ACTION_TEXT }
              : retried;
        }
      } catch (error) {
        this.logger.error(
          `Fallo el reintento por respuesta sin consulta: ${maskError(error)}`,
        );
      }
    }

    const narration = withoutLeakedNarration(r.aiResult.content);
    if (narration.dropped > 0) {
      this.replyMetrics.increment('leakedNarration');
      this.logger.warn(
        `La IA escribió ${narration.dropped} párrafo(s) que no eran para el cliente (razonamiento o inglés) en ${maskChat(phoneNumber)}: no se envían.`,
      );
      if (narration.content) {
        r.aiResult = { ...r.aiResult, content: narration.content };
      } else {
        let retried: typeof r.aiResult | null = null;
        try {
          retried = await r.generate({
            appendInstruction: SPANISH_ONLY_INSTRUCTION,
          });
        } catch (error) {
          this.logger.error(
            `Fallo el reintento en español: ${maskError(error)}`,
          );
        }
        const clean = retried
          ? withoutLeakedNarration(retried.content).content
          : '';
        if (!retried || isBlank(clean)) {
          await this.handleAiUnavailable(
            turn,
            r.aiData.context,
            'La IA respondió dos veces con su razonamiento en vez del mensaje',
          );
          return false;
        }
        r.aiResult = { ...retried, content: clean };
      }
    }

    return true;
  }

  private hasActiveEffects(r: TurnRun): boolean {
    return r.runner.confirmations.some((c) => c.mode === 'ACTIVE');
  }

  /** ¿El equipo atiende este chat ahora mismo? Un fallo al comprobarlo cuenta como que no. */
  private async teamIsPresent(turn: TurnContext): Promise<boolean> {
    try {
      const presence = await this.presence.check(
        {
          conversationId: turn.conversationId,
          sessionKey: turn.sessionKey,
          botConfig: turn.botConfig,
        },
        { considerPause: true },
      );
      return presence.active;
    } catch {
      return false;
    }
  }

  /** Avisa al equipo (sin pausar al bot: aviso y traspaso son responsabilidades separadas). */
  private alertTeam(r: TurnRun, reason: string): void {
    const { turn } = r;
    void this.handoffService
      .notifyTeam({
        tenantId: turn.tenantId,
        botConfigId: turn.botConfig.id,
        conversationId: turn.conversationId,
        connectionId: turn.connectionId,
        phoneNumber: turn.phoneNumber,
        turnId: r.turnId,
        reason,
        context: r.aiData.context,
        loadTools: () => Promise.resolve(r.allTools),
      })
      .catch((error: unknown) =>
        this.logger.warn(
          `No se pudo avisar al equipo en ${maskChat(turn.phoneNumber)}: ${describeError(error)}`,
        ),
      );
  }

  /** Pasada la IA: ¿hay que ceder el chat al equipo? Devuelve cuánto esperar, o null. */
  private async humanBlockAfterModel(
    r: TurnRun,
  ): Promise<{ source: string; retryInMs: number } | null> {
    let block: { source: string; retryInMs: number } | null = r.runner.halted
      ? { source: 'tool', retryInMs: this.OWNER_DISCARD_RETRY_MS }
      : null;
    try {
      const presence = await this.presence.check(
        {
          conversationId: r.turn.conversationId,
          sessionKey: r.turn.sessionKey,
          botConfig: r.turn.botConfig,
        },
        { considerPause: true },
      );
      if (presence.active) {
        block = { source: presence.source, retryInMs: presence.retryInMs };
      }
    } catch (error) {
      this.replyMetrics.increment('presenceCheckFailed');
      this.logger.warn(
        `No se pudo comprobar la presencia del equipo tras la IA: ${describeError(error)}`,
      );
      block ??= { source: 'unknown', retryInMs: PRESENCE_CHECK_RETRY_MS };
    }
    return block;
  }

  /**
   * El equipo atiende el chat y la IA ya terminó. Qué se hace depende de si el
   * turno dejó efectos (una reserva) o no:
   *  1. Efecto con confirmación del negocio: sale solo esa confirmación, sin
   *     saludo, promoción ni texto del modelo. La clienta debe enterarse.
   *  2. Escritura exitosa sin confirmación: no se habla; se avisa al equipo de
   *     lo que el bot hizo y lo pendiente se reintenta cuando termine.
   *  3. Traspaso del modelo: no sale su texto (la persona ya está en el chat);
   *     la pausa se mantiene.
   *  4. Nada que conservar: se descarta la respuesta y se reagenda.
   */
  private async deliverUnderHuman(
    r: TurnRun,
    block: { source: string; retryInMs: number },
    effects: Array<{ mode: string }>,
  ): Promise<void> {
    const { turn } = r;
    const { conversationId, phoneNumber } = turn;
    const wrote = r.runner.recorded.some(
      (rec) => !rec.readOnly && rec.outcome.kind === 'SUCCESS',
    );
    botEvent(this.logger, 'takeover_mid_turn', {
      conv: conversationId,
      chat: phoneNumber,
      source: block.source,
      effects: effects.length,
      wrote,
      handoff: r.runner.modelHandoff,
    });

    if (effects.length > 0) {
      this.replyMetrics.increment('takeoverEffectDelivered');
      await this.sendReply(
        turn,
        composeWithEffects(
          '',
          r.runner.confirmations.filter((c) => c.mode === 'ACTIVE'),
        ),
        r.aiResult.tokensUsed,
        r.imageVerified,
        { mustDeliver: true, humanGate: 'effect' },
      );
      if (r.runner.imageConsumed) {
        this.retainedImages.consume(conversationId);
        this.imagePrefetch.discard(conversationId);
      }
      // Una herramienta posterior quedó sin ejecutar y la confirmación deja lo
      // pendiente como respondido: el equipo debe saberlo.
      if (r.runner.halted) {
        this.alertTeam(
          r,
          'Mientras atendías el chat, el bot no pudo completar parte de lo que el cliente pidió. Revisa su última petición.',
        );
      }
      return;
    }

    // El traspaso del modelo es una herramienta de escritura más: se evalúa
    // antes para no mezclarlo con «el bot hizo algo» (handoff y aviso van
    // por separado y ya se avisó al equipo al traspasar).
    if (r.runner.modelHandoff) {
      this.replyMetrics.increment('takeoverHandoffDeferred');
      return;
    }

    if (wrote) {
      this.replyMetrics.increment('takeoverEffectAlerted');
      const done = r.runner.recorded
        .filter((rec) => !rec.readOnly && rec.outcome.kind === 'SUCCESS')
        .map((rec) => rec.tool)
        .join(', ');
      this.alertTeam(
        r,
        `Mientras atendías el chat, el bot ejecutó: ${done}. Confírmaselo al cliente.`,
      );
      r.scheduleRetry(turn, block.retryInMs);
      return;
    }

    this.replyMetrics.increment('takeoverReplyDiscarded');
    this.logger.log(
      `El equipo atiende ${maskChat(phoneNumber)} (${block.source}) mientras la IA procesaba. Respuesta descartada; se reintenta después.`,
    );
    r.scheduleRetry(turn, block.retryInMs);
  }

  private async deliverReply(r: TurnRun): Promise<void> {
    const { slim } = r;
    const { phoneNumber, botConfig, conversationId } = r.turn;
    const { turn } = r;

    const effects = r.runner.confirmations.filter((c) => c.mode === 'ACTIVE');
    // La IA tarda decenas de segundos: el equipo pudo entrar al chat mientras
    // tanto. Se consulta la presencia completa (memoria y base de datos), no
    // solo la actividad reciente en memoria.
    const humanBlock = await this.humanBlockAfterModel(r);
    if (humanBlock) {
      await this.deliverUnderHuman(r, humanBlock, effects);
      return;
    }

    const guarded: GuardedReply = await this.guardReply({
      turn,
      content: r.aiResult.content,
      recorded: r.runner.recorded,
      modelHandoff: r.runner.modelHandoff,
      context: r.aiData.context,
      turnId: r.turnId,
      loadTools: () => Promise.resolve(r.allTools),
      retry: (instruction) => r.generate({ appendInstruction: instruction }),
      allowClaimRetry: !r.consistencyRetried && !r.runner.budget.expired(),
    });
    if (
      JSON.stringify(r.runner.streaks) !==
      JSON.stringify(r.aiData.context[FAILURE_STREAKS_KEY] ?? {})
    ) {
      await this.conversationService.updateContext(conversationId, {
        contextPatch: { [FAILURE_STREAKS_KEY]: r.runner.streaks },
      });
    }

    const lastOutbound = r.aiData.history
      .filter((h) => h.role === MessageRole.ASSISTANT)
      .at(-1);

    const modelContent = isNoReply(guarded.content) ? '' : guarded.content;
    if (isNoReply(guarded.content) && effects.length === 0) {
      this.replyMetrics.increment('silenced');
      this.logger.log(
        `La IA marcó [NO_RESPONDER] tras un reintento para ${maskChat(phoneNumber)}: no se responde y queda para el equipo.`,
      );
      await this.silenceTurn(conversationId, r.aiData.pending, r.handoffQuiet);
      return;
    }

    let reply =
      r.alreadyGreeted && !guarded.replaced
        ? withoutRepeatedGreeting(modelContent)
        : modelContent;
    let tokensUsed = r.aiResult.tokensUsed;

    // Con una confirmación del negocio no se deduplica: esos reintentos salen
    // de la función antes de componer y perderían un hecho ya ocurrido.
    if (
      !guarded.replaced &&
      effects.length === 0 &&
      !isBlank(reply) &&
      lastOutbound &&
      isTooSimilar(reply, lastOutbound.content)
    ) {
      this.logger.warn(
        `Respuesta duplicada detectada para ${maskPhone(phoneNumber)}. Se genera otra.`,
      );
      try {
        const retryResult = await this.aiOrchestrator.generateResponse({
          botConfigId: botConfig.id,
          systemPrompt: r.builtPrompt.systemPrompt,
          systemBlocks: systemBlocksOf(r.builtPrompt),
          reasoningMode: r.builtPrompt.reasoningMode,
          userMessage: r.combinedText || r.userMessageForAI,
          history: [],
          context: r.aiData.context,
          summary: r.aiData.summary,
          maxTokens: r.builtPrompt.maxTokens,
          temperature: Math.min((r.builtPrompt.temperature ?? 0.7) + 0.3, 1.0),
        });

        if (isTooSimilar(retryResult.content, lastOutbound.content)) {
          this.logger.warn(
            `Reintento también similar para ${maskPhone(phoneNumber)}. Descartando para evitar spam.`,
          );
          return;
        }

        reply = retryResult.content;
        if (isBlank(reply)) {
          await this.handleAiUnavailable(
            turn,
            r.aiData.context,
            'El reintento por respuesta duplicada salió vacío',
          );
          return;
        }
        tokensUsed = retryResult.tokensUsed;
      } catch (retryErr) {
        this.logger.error(
          `Error en reintento de respuesta: ${describeError(retryErr)}`,
        );
        return;
      }
    }

    const slotTools = r.tools
      .map((t) => t.spec.name)
      .filter((name) => /disponib|availab|horario|slot/i.test(name));
    const calledSlots = (r.aiResult.toolCallsExecuted ?? []).some((call) =>
      slotTools.includes(call.name),
    );
    if (
      !guarded.replaced &&
      !r.consistencyRetried &&
      slotTools.length > 0 &&
      !calledSlots &&
      !r.wrote(r.aiResult) &&
      asksForDay(reply)
    ) {
      this.replyMetrics.increment('askedDayNotSlots');
      this.logger.warn(
        `La IA preguntó el día en vez de ofrecer cupos para ${maskChat(phoneNumber)}; se reintenta una vez.`,
      );
      try {
        const retried = await r.generate({
          appendInstruction: askedDayInstruction(slotTools),
        });
        if (
          !isBlank(retried.content) &&
          !isNoReply(retried.content) &&
          !(claimsCompleted(retried.content) && !r.wrote(retried))
        ) {
          reply = retried.content;
        }
      } catch (error) {
        this.logger.error(
          `Fallo el reintento para ofrecer cupos: ${maskError(error)}`,
        );
      }
    }

    if (
      !guarded.replaced &&
      r.tools.length > 0 &&
      (r.aiResult.toolCallsExecuted ?? []).length === 0 &&
      deniesOffer(reply)
    ) {
      this.replyMetrics.increment('uncheckedDenial');
      this.logger.warn(
        `La IA dijo que algo no existe sin revisarlo para ${maskChat(phoneNumber)}; se reintenta una vez.`,
      );
      try {
        const retried = await r.generate({
          appendInstruction: uncheckedDenialInstruction(
            r.tools
              .filter((t) => r.readOnlyTools.has(t.spec.name))
              .map((t) => t.spec.name),
          ),
        });
        if (
          !isBlank(retried.content) &&
          !isNoReply(retried.content) &&
          (retried.toolCallsExecuted ?? []).length > 0 &&
          !(claimsCompleted(retried.content) && !r.wrote(retried))
        ) {
          r.aiResult = retried;
          reply = retried.content;
        }
      } catch (error) {
        this.logger.error(
          `Fallo el reintento para revisar antes de negar: ${maskError(error)}`,
        );
      }
    }

    const toolNames = r.allTools.map((t) => t.spec.name);
    if (!guarded.replaced && leaksInternals(reply, toolNames)) {
      this.replyMetrics.increment('technicalLeak');
      this.logger.warn(
        `La respuesta para ${maskChat(phoneNumber)} mostraba detalles internos; se reescribe.`,
      );
      let rewritten: string | null = null;
      if (!r.wrote(r.aiResult)) {
        try {
          const retried = await r.generate({
            appendInstruction: TECHNICAL_LEAK_INSTRUCTION,
          });
          if (
            !isBlank(retried.content) &&
            !isNoReply(retried.content) &&
            !leaksInternals(retried.content, toolNames) &&
            !(claimsCompleted(retried.content) && !r.wrote(retried))
          ) {
            rewritten = retried.content;
          }
        } catch (error) {
          this.logger.error(
            `Fallo la reescritura sin detalles internos: ${maskError(error)}`,
          );
        }
      }
      reply = rewritten ?? scrubInternals(reply, toolNames);
      if (isBlank(reply) && effects.length === 0)
        reply = UNCONFIRMED_ACTION_TEXT;
    }

    // Última puerta: los reintentos de arriba regeneran texto sin pasar por
    // guardReply; si ese texto nuevo afirma algo sin respaldo, se reemplaza.
    let claimFallback = guarded.replacedBy === 'CLAIM_FALLBACK';
    if (!guarded.replaced && reply !== guarded.content) {
      const gate = await this.claimGuard.check({
        botConfigId: botConfig.id,
        conversationId,
        text: reply,
        recorded: r.runner.recorded,
      });
      if (!gate.ok) {
        this.replyMetrics.increment('claimReplaced');
        if (gate.violation.remedy.onExhausted === 'HANDOFF') {
          const handedOff = await this.handoffService.perform({
            tenantId: r.turn.tenantId,
            botConfigId: r.turn.botConfig.id,
            conversationId,
            connectionId: r.turn.connectionId,
            phoneNumber,
            turnId: r.turnId,
            reason: `Afirmación sin respaldo (${gate.violation.ruleKey})`,
            context: r.aiData.context,
            loadTools: () => Promise.resolve(r.allTools),
            teamIsPresent: () => this.teamIsPresent(r.turn),
          });
          reply = handedOff.text;
        } else {
          reply = gate.violation.remedy.fallbackText ?? CLAIM_FALLBACK_TEXT;
          claimFallback = true;
        }
      }
    }

    reply = stripTeamMarker(reply);
    // La confirmación de un hecho real la entrega el servidor siempre, aunque
    // la respuesta del modelo se haya reemplazado: «todavía no alcancé a dejarlo
    // hecho» contradiría el hecho, así que ese texto se descarta.
    const loopFallback = r.aiResult.toolLoopFallback === true;
    if (r.aiResult.toolLoopExhausted) {
      this.replyMetrics.increment('toolLoopExhausted');
    }
    if (effects.length > 0) {
      // Igual que con el texto de seguro: el respaldo neutro del bucle
      // («no alcancé a completar») contradiría un efecto ya hecho.
      reply = composeWithEffects(
        claimFallback || loopFallback ? '' : reply,
        effects,
      );
      this.replyMetrics.increment('effectConfirmed');
    }
    if (r.runner.confirmations.some((c) => c.mode === 'SHADOW')) {
      this.replyMetrics.increment('effectConfirmationShadow');
    }
    for (let i = 0; i < r.runner.effectConfirmationMissing; i++) {
      this.replyMetrics.increment('effectConfirmationMissing');
    }
    if (
      r.firstContact &&
      !r.teamResume &&
      !r.greetedEarlier &&
      !r.runner.modelHandoff &&
      (!guarded.replaced || effects.length > 0)
    ) {
      reply = withIntroduction(
        reply,
        await this.intentHandler.identity(botConfig.id),
      );
    }

    // Se espera el envío dentro del lock: la respuesta queda guardada antes
    // de la siguiente pasada, así lo ya respondido no vuelve a verse como
    // pendiente (evita contestar dos veces lo mismo).
    // Si el turno ya hizo algo con efectos (una reserva, un traspaso), el
    // cliente tiene que enterarse aunque haya escrito de nuevo.
    const deliverable =
      r.firstContact && r.runner.firstContactNotice && !r.runner.modelHandoff
        ? [
            ...r.notices,
            { key: 'first_contact', text: r.runner.firstContactNotice },
          ]
        : r.notices;
    if ((!guarded.replaced || effects.length > 0) && deliverable.length > 0) {
      reply = withNotices(
        reply,
        deliverable.map((notice) => notice.text),
      );
    }

    const mustDeliver =
      r.runner.modelHandoff ||
      r.runner.recorded.some(
        (rec) => !rec.readOnly && rec.outcome.kind === 'SUCCESS',
      );
    // Algo ya hecho (reserva, abono) no se descarta si el equipo entra justo
    // ahora: reintentar volvería a correr la IA y podría repetirlo. Un traspaso
    // del modelo sí cede el chat.
    const alreadyDone =
      effects.length > 0 ||
      (!r.runner.modelHandoff &&
        r.runner.recorded.some(
          (rec) => !rec.readOnly && rec.outcome.kind === 'SUCCESS',
        ));
    const sent = await this.sendReply(
      turn,
      reply,
      tokensUsed,
      r.imageVerified,
      {
        mustDeliver,
        humanGate: alreadyDone ? 'effect' : 'respect',
      },
    );
    if (
      sent &&
      asksForPhotoRequest(reply, await this.photoRule(turn.botConfig.id))
    ) {
      await this.conversationService.updateContext(conversationId, {
        contextPatch: { [PHOTO_REQUESTED_KEY]: new Date().toISOString() },
      });
    }
    if (sent && r.notices.length > 0) {
      await this.intentHandler.markNoticesDelivered(
        conversationId,
        r.notices.map((notice) => notice.key),
      );
    }
    this.logger.log(
      formatTurnLine({
        correlationId: r.turnId,
        chat: maskChat(phoneNumber),
        route: slim ? `ia-reducida:${slim.intentKey}` : 'ia-completa',
        model: r.aiResult.modelUsed,
        llmCalls: r.aiResult.llmCalls,
        input: r.aiResult.usage
          ? r.aiResult.usage.input +
            r.aiResult.usage.cacheRead +
            r.aiResult.usage.cacheWrite
          : undefined,
        cacheRead: r.aiResult.usage?.cacheRead,
        cacheWrite: r.aiResult.usage?.cacheWrite,
        output: r.aiResult.usage?.output,
        ms: Date.now() - r.turnStartedAt,
        tools: r.runner.toolTraces,
        flags: [
          ...(sent ? [] : ['descartada-desactualizada']),
          ...(guarded.replaced ? ['respuesta-reemplazada'] : []),
          ...(effects.length > 0
            ? [`confirmacion-servidor:${effects.length}`]
            : []),
          ...(r.aiResult.toolLoopExhausted ? ['bucle-agotado'] : []),
          ...(r.runner.modelHandoff ? ['traspaso'] : []),
          ...(r.aiResult.stopReason === 'max_tokens' ? ['cortada'] : []),
          ...(r.runner.toolTraces.some((t) => t.truncated)
            ? ['resultado-recortado']
            : []),
        ],
      }),
    );
    if (r.runner.imageConsumed) {
      this.retainedImages.consume(conversationId);
      this.imagePrefetch.discard(conversationId);
    }
    const okTools = (r.aiResult.toolCallsExecuted ?? [])
      .filter((call) => call.ok)
      .map((call) => call.name);
    // Una respuesta descartada no avanza el flujo; lo que sí se ejecutó, sí cuenta.
    if (slim && (sent || okTools.length > 0)) {
      await this.intentHandler.afterSlimTurn(conversationId, slim, okTools);
    }

    void this.summarizer.refreshIfNeeded(
      conversationId,
      botConfig.id,
      botConfig.maxHistoryMessages,
    );
  }

  /**
   * La IA no respondió (sin saldo, proveedor caído, sin modelos). La clienta
   * siempre recibe una respuesta: el aviso completo la primera vez y uno más
   * corto si vuelve a fallar dentro de la ventana. El equipo recibe un solo
   * aviso agrupado por bot (AiOutageDigestService), que reintenta si nadie
   * pudo ser notificado.
   * Los mensajes quedan guardados para cuando la IA vuelva.
   */
  private async handleAiUnavailable(
    turn: TurnContext,
    context: Record<string, unknown>,
    detail: string,
  ): Promise<void> {
    const now = Date.now();
    const windowStart =
      typeof context.aiFallbackAt === 'string'
        ? new Date(context.aiFallbackAt).getTime()
        : 0;
    const inWindow = now - windowStart < this.AI_FALLBACK_COOLDOWN_MS;

    const sent = await this.sendReply(
      turn,
      await this.handoffService.aiUnavailableText(turn.botConfig.id, inWindow),
      0,
      undefined,
      { mustDeliver: true },
    );
    // No salió (el equipo atiende): el aviso no se gasta; el turno se reintenta.
    if (!sent) return;

    const teamNotified = inWindow && context.aiFallbackNotified === true;
    if (!teamNotified) {
      this.aiOutageDigest.report(
        turn.tenantId,
        turn.botConfig.id,
        turn.phoneNumber,
        maskSecrets(detail),
      );
    }

    await this.conversationService.updateContext(turn.conversationId, {
      contextPatch: {
        aiFallbackAt: inWindow
          ? context.aiFallbackAt
          : new Date(now).toISOString(),
        aiFallbackNotified: true,
      },
    });
  }

  /**
   * Freno ante un chat desbocado (spam, un bot del otro lado, alguien
   * probando el sistema): protege el número de un volumen anómalo y el
   * costo de IA. Al superar el tope, un aviso, pausa de 1 h y alerta.
   */
  private async exceedsReplyBudget(
    turn: TurnContext,
    context: Record<string, unknown>,
  ): Promise<boolean> {
    const since = new Date(Date.now() - 60 * 60 * 1000);
    const replies = await this.conversationService.countBotRepliesSince(
      turn.conversationId,
      since,
    );
    if (replies < this.MAX_REPLIES_PER_CONTACT_HOUR) return false;

    const noticed =
      typeof context.abuseNoticeAt === 'string' &&
      new Date(context.abuseNoticeAt).getTime() > since.getTime();
    if (noticed) return true;

    this.logger.warn(
      `Tope de ${this.MAX_REPLIES_PER_CONTACT_HOUR} respuestas/hora alcanzado con ${maskPhone(turn.phoneNumber)}: bot en pausa 1 h.`,
    );
    const sent = await this.sendReply(
      turn,
      'Hemos recibido muchos mensajes seguidos. Para atenderte mejor, una persona del equipo continuará la conversación en breve. 🙏',
      0,
      undefined,
      { mustDeliver: true },
    );
    // El equipo ya atiende: ni se gasta el aviso ni se pausa; se reintenta.
    if (!sent) return true;
    await this.conversationService.updateContext(turn.conversationId, {
      contextPatch: { abuseNoticeAt: new Date().toISOString() },
    });
    await this.conversationService.pauseBot(
      turn.conversationId,
      60,
      'Tope de mensajes por hora',
      'rate_limit',
    );
    await this.botEscalation.notifyToolFailure(
      turn.tenantId,
      turn.botConfig.id,
      'TECHNICAL_ERROR',
      'tope de mensajes por cliente',
      turn.phoneNumber,
      `${replies} respuestas en la última hora`,
    );
    return true;
  }

  private async recoverTruncatedReply(
    truncated: Awaited<ReturnType<AiOrchestrator['generateResponse']>>,
    configuredMaxTokens: number,
    phoneNumber: string,
    generate: (overrides: {
      reasoningMode?: ReasoningMode;
      maxTokens?: number;
    }) => ReturnType<AiOrchestrator['generateResponse']>,
  ) {
    this.replyMetrics.increment('truncated');
    const ceiling = Math.min(
      configuredMaxTokens * 2,
      TurnProcessor.TRUNCATED_RETRY_MAX_TOKENS,
    );
    this.logger.warn(
      `Respuesta cortada por tope de tokens para ${maskPhone(phoneNumber)}; se regenera con ${ceiling}.`,
    );
    let result = truncated;
    try {
      const retry = await generate({
        reasoningMode: 'OFF',
        maxTokens: ceiling,
      });
      if (!isBlank(retry.content)) result = retry;
    } catch (error) {
      this.logger.warn(
        `No fue posible regenerar la respuesta cortada: ${maskError(error)}`,
      );
    }
    if (result.stopReason !== 'max_tokens') {
      this.replyMetrics.increment('truncatedRecovered');
      return result;
    }
    this.replyMetrics.increment('truncatedCut');
    return { ...result, content: cutAtSentence(result.content) };
  }

  /**
   * Único punto por el que sale una respuesta del bot. Devuelve `false` si se
   * descartó por quedar desactualizada (el cliente escribió de nuevo): en ese
   * caso nada se guarda ni se envía, los mensajes siguen pendientes y la
   * siguiente pasada los contesta todos juntos con lo más reciente.
   */
  /** ¿Actúa `rule.conversation_end` en este bot? Si no se puede leer, no: se responde como siempre. */
  async conversationEndActive(botConfigId: string): Promise<boolean> {
    try {
      return await this.intentHandler.conversationEndActive(botConfigId);
    } catch (error) {
      this.logger.warn(
        `No se pudo leer rule.conversation_end del bot ${botConfigId}: ${describeError(error)}. Se responde como siempre.`,
      );
      return false;
    }
  }

  /**
   * Regla del pedido de foto del bot. Cualquier fallo (base no disponible,
   * regla con datos inválidos) deja el respaldo de siempre: nunca debe romper
   * un turno ni apagar el aviso al equipo.
   */
  private photoRule(botConfigId: string): Promise<PhotoRequestRule> {
    return loadPhotoRule(() =>
      this.intentHandler.photoRequestRule(botConfigId),
    );
  }

  /** Nota de `rule.team_wait`; si falla leerla, el bot espera en silencio como antes. */
  private async teamWaitNote(botConfigId: string): Promise<string | null> {
    try {
      return await this.intentHandler.teamWaitNote(botConfigId);
    } catch {
      return null;
    }
  }

  /**
   * ¿El equipo atiende este chat justo ahora? Si sí, no se envía y se reagenda
   * para cuando termine. Si no se puede comprobar, se falla cerrado: lo
   * pendiente sigue en la base de datos y se reintenta.
   */
  private async humanBlocksSend(turn: TurnContext): Promise<boolean> {
    let retryInMs: number;
    try {
      const presence = await this.presence.check(
        {
          conversationId: turn.conversationId,
          sessionKey: turn.sessionKey,
          botConfig: turn.botConfig,
        },
        { considerPause: true },
      );
      if (!presence.active) return false;
      retryInMs = presence.retryInMs;
      botEvent(this.logger, 'takeover_reply_discarded', {
        conv: turn.conversationId,
        chat: turn.phoneNumber,
        source: presence.source,
        retryInMs,
      });
    } catch (error) {
      this.replyMetrics.increment('presenceCheckFailed');
      this.logger.warn(
        `No se pudo comprobar la presencia del equipo antes de enviar a ${maskPhone(turn.phoneNumber)}: ${describeError(error)}`,
      );
      retryInMs = PRESENCE_CHECK_RETRY_MS;
    }
    this.replyMetrics.increment('takeoverReplyDiscarded');
    this.retries.get(turn.conversationId)?.(turn, retryInMs);
    return true;
  }

  /** Para las herramientas con efectos: ¿se puede ejecutar o el equipo ya atiende? */
  private async guardEffect(r: TurnRun): Promise<'ok' | 'human' | 'unknown'> {
    // Sin reserva otra instancia puede estar contestando: nada de efectos nuevos.
    if (r.turn.lease?.isLost()) {
      this.replyMetrics.increment('leaseLost');
      botEvent(this.logger, 'lease_lost_tool_blocked', {
        conv: r.turn.conversationId,
        chat: r.turn.phoneNumber,
      });
      return 'unknown';
    }
    try {
      const presence = await this.presence.check(
        {
          conversationId: r.turn.conversationId,
          sessionKey: r.turn.sessionKey,
          botConfig: r.turn.botConfig,
        },
        { considerPause: true },
      );
      if (!presence.active) return 'ok';
      this.replyMetrics.increment('takeoverToolBlocked');
      botEvent(this.logger, 'takeover_tool_blocked', {
        conv: r.turn.conversationId,
        chat: r.turn.phoneNumber,
        source: presence.source,
      });
      return 'human';
    } catch (error) {
      this.replyMetrics.increment('presenceCheckFailed');
      this.logger.warn(
        `No se pudo comprobar la presencia del equipo antes de una herramienta: ${describeError(error)}`,
      );
      return 'unknown';
    }
  }

  private async sendReply(
    turn: TurnContext,
    content: string,
    tokensUsed: number,
    imageVerified?: boolean,
    options: ReplyOptions = {},
  ): Promise<boolean> {
    // Con la reserva perdida solo sale lo ya comprometido (confirmación de algo
    // hecho); lo demás lo contestará quien tenga ahora la conversación.
    if (turn.lease?.isLost()) {
      this.replyMetrics.increment(
        options.mustDeliver ? 'leaseLostWithEffects' : 'leaseLost',
      );
      botEvent(this.logger, 'lease_lost_send', {
        conv: turn.conversationId,
        chat: turn.phoneNumber,
        mustDeliver: options.mustDeliver === true,
      });
      if (!options.mustDeliver) return false;
    }
    if (isBlank(content)) {
      this.replyMetrics.increment('blockedEmpty');
      this.logger.error(
        `Se descartó un envío vacío para ${maskPhone(turn.phoneNumber)}; no se manda nada al canal.`,
      );
      return false;
    }
    await this.readGates.get(turn.conversationId);

    if (!options.mustDeliver && (await this.isOutdated(turn))) {
      this.replyMetrics.increment('superseded');
      this.logger.log(
        `Respuesta a ${maskPhone(turn.phoneNumber)} descartada: el cliente escribió de nuevo mientras se preparaba.`,
      );
      return false;
    }

    // Última puerta antes de salir: pasaron la IA y la espera de «escribiendo»,
    // y el equipo pudo entrar al chat. Solo la confirmación de un efecto ya
    // hecho sale igual.
    if (options.humanGate !== 'effect') {
      const blocked = await this.humanBlocksSend(turn);
      if (blocked) return false;
    }

    await this.eventBus.publishAsync(EVENT_TYPES.CHANNEL_SEND_REQUESTED, {
      phoneNumber: turn.phoneNumber,
      content,
      conversationId: turn.conversationId,
      connectionId: turn.connectionId,
      tenantId: turn.tenantId,
      tokensUsed,
      imageVerified,
      answeredUntil: turn.answeredUntil ?? null,
      supersedable: !options.mustDeliver,
    });
    return true;
  }

  /** Hora del último mensaje del cliente entre los pendientes. */

  private lastInboundAt(pending: Array<{ createdAt: Date }>): Date | null {
    return pending.reduce<Date | null>(
      (latest, m) => (!latest || m.createdAt > latest ? m.createdAt : latest),
      null,
    );
  }

  /**
   * ¿Esta respuesta ya quedó desactualizada? Lo está si el cliente escribió
   * algo después de lo que contesta. Si en este momento está escribiendo, se
   * espera (con tope) a ver si termina en un mensaje antes de decidir: así no
   * se responde dos veces ni se corrige sobre la marcha.
   */
  private async isOutdated(turn: TurnContext): Promise<boolean> {
    const deadline = Date.now() + this.TYPING_HOLD_MAX_MS;
    let held = false;
    for (;;) {
      if (
        await this.conversationService.hasNewInboundSince(
          turn.conversationId,
          turn.answeredUntil,
        )
      ) {
        return true;
      }
      if (this.channel.isTyping(turn.sessionKey)) {
        if (Date.now() >= deadline) return false;
        held = true;
        await sleep(this.TYPING_POLL_MS);
        continue;
      }
      if (held) {
        // Acaba de dejar de escribir: puede retomar o enviar enseguida.
        held = false;
        await sleep(this.TYPING_SETTLE_MS);
        continue;
      }
      return false;
    }
  }

  /**
   * El cliente escribió de nuevo: las respuestas de esta conversación que aún
   * no salieron quedan desactualizadas. Se descartan ya, para que la IA no las
   * dé por dichas y la próxima respuesta cubra todo lo que el cliente pidió.
   */
  async discardOutdatedReplies(
    conversationId: string,
    phoneNumber: string,
  ): Promise<void> {
    try {
      const discarded = await this.channel.supersedeUnsent(conversationId);
      if (discarded > 0) {
        this.replyMetrics.increment('superseded');
        this.logger.log(
          `${maskPhone(phoneNumber)} escribió de nuevo: ${discarded} respuesta(s) sin enviar descartada(s).`,
        );
      }
    } catch (error) {
      // Si falla, la respuesta sale como antes y el mensaje nuevo se contesta después.
      this.logger.warn(
        `No se pudieron descartar las respuestas pendientes de ${maskPhone(phoneNumber)}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Guarda el resultado real de una herramienta en la memoria de la conversación. */

  /**
   * Última red antes de enviar: el bot nunca promete algo que no ocurrió.
   * - Fallo técnico, de permiso o con siguiente paso "traspaso": traspaso real
   *   hecho por el servidor y texto fijo.
   * - Promesa de que una persona escribirá sin traspaso exitoso: traspaso real.
   * - Un fallo esperado de una acción de escritura no se disfraza de éxito.
   * Los fallos esperados (horario ocupado, reserva inexistente) NO escalan: el
   * modelo ofrece alternativas.
   */
  private async guardReply(input: {
    turn: TurnContext;
    content: string;
    recorded: RecordedOutcome[];
    modelHandoff: boolean;
    context: Record<string, unknown>;
    turnId: string;
    loadTools: () => Promise<ResolvedTool[]>;
    retry: (
      instruction: string,
    ) => ReturnType<AiOrchestrator['generateResponse']>;
    /** Falso en la segunda vuelta o si el turno ya gastó su reintento: el seguro solo reemplaza. */
    allowClaimRetry?: boolean;
  }): Promise<GuardedReply> {
    const { turn, recorded, modelHandoff } = input;
    const pending = unresolvedFailures(recorded);

    const handoff = async (reason: string, keepReply = false) => {
      const result = await this.handoffService.perform({
        tenantId: turn.tenantId,
        botConfigId: turn.botConfig.id,
        conversationId: turn.conversationId,
        connectionId: turn.connectionId,
        phoneNumber: turn.phoneNumber,
        turnId: input.turnId,
        reason,
        context: input.context,
        loadTools: input.loadTools,
        teamIsPresent: () => this.teamIsPresent(turn),
      });
      return keepReply && result.notified
        ? { content: input.content, replaced: false }
        : { content: result.text, replaced: true };
    };

    const fault = pending.find(
      (call) =>
        call.outcome.kind === 'TECHNICAL' ||
        call.outcome.kind === 'PERMISSION' ||
        (call.outcome.kind === 'EXPECTED' &&
          call.outcome.nextStep === 'HANDOFF'),
    );
    if (fault && !modelHandoff) {
      this.replyMetrics.increment('handoffForced');
      this.logger.warn(
        `Traspaso desde el servidor por "${fault.tool}" (${fault.outcome.kind}${fault.outcome.code ? ` ${fault.outcome.code}` : ''}) para ${maskPhone(turn.phoneNumber)}.`,
      );
      return handoff(
        `${fault.outcome.kind === 'EXPECTED' ? 'Requiere persona' : 'Fallo técnico'} en ${fault.tool}${fault.outcome.code ? ` (${fault.outcome.code})` : ''}`,
      );
    }

    const teamNotified = recorded.some((call) => call.teamNotified === true);
    if (
      !modelHandoff &&
      !teamNotified &&
      !awaitsTeamAnswer(input.context) &&
      !asksForPhotoRequest(
        input.content,
        await this.photoRule(turn.botConfig.id),
      ) &&
      promisesHumanContact(input.content)
    ) {
      this.replyMetrics.increment('promiseBlocked');
      this.logger.warn(
        `La IA prometió una persona sin traspaso para ${maskPhone(turn.phoneNumber)}; se hace el traspaso real.`,
      );
      return handoff(
        'La IA prometió que una persona escribiría sin haber hecho el traspaso',
        true,
      );
    }

    if (
      input.allowClaimRetry !== false &&
      !modelHandoff &&
      repeatsPhotoRequest(
        input.content,
        input.context,
        await this.photoRule(turn.botConfig.id),
      )
    ) {
      this.replyMetrics.increment('photoRepeatBlocked');
      this.logger.warn(
        `La IA volvió a pedir la foto a ${maskPhone(turn.phoneNumber)}; se le pide otra respuesta.`,
      );
      try {
        const second = await input.retry(REPEATED_PHOTO_INSTRUCTION);
        if (!isBlank(second.content)) {
          return this.guardReply({
            ...input,
            content: second.content,
            allowClaimRetry: false,
          });
        }
      } catch (error) {
        this.logger.error(
          `Falló el reintento por foto repetida: ${maskError(error)}`,
        );
      }
    }

    const writeFailure = pending.find(
      (call) => !call.readOnly && call.outcome.kind === 'EXPECTED',
    );
    if (writeFailure && claimsCompleted(input.content)) {
      this.replyMetrics.increment('successClaimBlocked');
      const { code, message, nextStep } = writeFailure.outcome;
      try {
        const second = await input.retry(
          `ATENCIÓN: ${writeFailure.tool} falló (${code ?? 'error'}: ${message ?? 'sin detalle'}) y NO se hizo. No digas que quedó hecho: explícaselo al cliente en una frase simple${nextStep ? ` y sigue este paso: ${nextStep}` : ' y ofrece una alternativa'}.`,
        );
        if (!claimsCompleted(second.content) && !isBlank(second.content)) {
          return this.claimStep(
            { ...input, content: second.content, allowClaimRetry: false },
            handoff,
          );
        }
      } catch (error) {
        this.logger.error(
          `Fallo el reintento por éxito falso: ${maskError(error)}`,
        );
      }
      return {
        content: `No pude completarlo: ${message ?? 'el sistema no lo permitió'}`,
        replaced: true,
      };
    }

    return this.claimStep(input, handoff);
  }

  /**
   * Seguro "afirmación con evidencia": si el texto afirma algo que ninguna
   * acción respalda, pide otra respuesta (una vez) y, si sigue igual, aplica
   * el remedio de la regla. Un solo camino para todas las salidas de guardReply.
   */
  private async claimStep(
    input: Parameters<TurnProcessor['guardReply']>[0],
    handoff: (reason: string, keepReply?: boolean) => Promise<GuardedReply>,
  ): Promise<GuardedReply> {
    const { turn, recorded } = input;
    const claim = await this.claimGuard.check({
      botConfigId: turn.botConfig.id,
      conversationId: turn.conversationId,
      text: input.content,
      recorded,
    });
    for (const shadow of claim.shadow) {
      this.replyMetrics.increment('claimShadow');
      this.logger.warn(
        `[SHADOW] ${shadow.ruleKey}: afirmación sin respaldo en ${maskPhone(turn.phoneNumber)}.`,
      );
    }
    if (!claim.ok) {
      const { violation } = claim;
      this.replyMetrics.increment('claimUnbacked');
      this.logger.warn(
        `Regla ${violation.ruleKey}: afirmación sin respaldo en ${maskPhone(turn.phoneNumber)}.`,
      );
      if (input.allowClaimRetry !== false) {
        try {
          this.replyMetrics.increment('claimRetried');
          const second = await input.retry(
            buildClaimRetryInstruction(violation),
          );
          if (!isBlank(second.content)) {
            return this.guardReply({
              ...input,
              content: second.content,
              allowClaimRetry: false,
            });
          }
        } catch (error) {
          this.logger.error(
            `Fallo el reintento por afirmación sin respaldo: ${maskError(error)}`,
          );
        }
      }
      this.replyMetrics.increment('claimReplaced');
      if (violation.remedy.onExhausted === 'HANDOFF') {
        return handoff(`Afirmación sin respaldo (${violation.ruleKey})`);
      }
      return {
        content: violation.remedy.fallbackText ?? CLAIM_FALLBACK_TEXT,
        replaced: true,
        replacedBy: 'CLAIM_FALLBACK',
      };
    }

    return { content: input.content, replaced: false };
  }

  private async silenceTurn(
    conversationId: string,
    pending: Array<{ id: string; content: string; hasImage: boolean }>,
    handoffQuiet: boolean,
  ): Promise<void> {
    await this.conversationService.ignorePending(pending.map((m) => m.id));
    if (handoffQuiet) return;
    const text = pending
      .filter((m) => !m.hasImage)
      .map((m) => m.content)
      .join('\n');
    if (text.trim() === '') return;
    await this.conversationService.updateContext(conversationId, {
      contextPatch: personalChatPatch(text),
    });
  }

  /**
   * Marca como leídos todos los mensajes del turno tras una pausa humana
   * (1–4 s), en paralelo con la IA. La respuesta espera a esta lectura
   * (`sendReply`), así que el orden es siempre leído → escribiendo → envío.
   */
  private async markTurnRead(
    turn: TurnContext,
    pending: Array<{ waMessageId: string | null }>,
  ): Promise<void> {
    try {
      const ids = pending
        .map((m) => m.waMessageId)
        .filter((id): id is string => !!id);
      if (ids.length === 0 || !this.channel.hasSession(turn.connectionId))
        return;

      await sleep(readDelayMs());
      const remoteJid = isLidAddress(turn.phoneNumber)
        ? turn.phoneNumber
        : phoneToJid(turn.phoneNumber);
      await this.channel.markRead(
        turn.connectionId,
        ids.map((id) => ({ remoteJid, id, fromMe: false })),
      );
    } catch (err) {
      this.logger.debug(
        `no se puede marcar como leído: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private publishResponseRequest(
    conversationId: string,
    botConfigId: string,
    text: string,
    hasImage: boolean,
  ) {
    this.eventBus.publish(EVENT_TYPES.BOT_RESPONSE_REQUESTED, {
      conversationId,
      botConfigId,
      userMessage: text,
      hasImage,
    });
  }
}
