import { Logger } from '@nestjs/common';
import { ConversationService } from 'src/bot/conversation/ConversationService';
import { downloadMediaMessage, WAMessage } from '@whiskeysockets/baileys';
import { FACTS_KEY, markConsumed } from 'src/bot/specialists/facts';
import { ConversationContext } from 'src/bot/conversation/interfaces/ConversationContext';
import { compactJson } from './turn-helpers';
import { ResolvedTool } from 'src/bot/tools/ToolDefinitionService';
import {
  ToolExecutorService,
  AttachedImage,
} from 'src/bot/tools/ToolExecutor.service';
import { HandoffService } from 'src/bot/handoff/Handoff.service';
import {
  AWAITING_TEAM_KEY,
  AWAITING_ADVICE_KEY,
  asksToAwaitTeam,
} from './team-reply';
import { TurnBudget } from 'src/bot/ai/turn-budget';
import { canonicalJson } from 'src/bot/tools/json-path.util';
import { limitToolData } from 'src/bot/tools/tool-result-limit';
import {
  EFFECT_MODEL_NOTE,
  MAX_CONFIRMATIONS_PER_TURN,
  extractConfirmation,
  modelViewWithout,
} from 'src/bot/tools/effect-confirmation';
import { ToolTrace } from './turn-trace';
import { firstContactNoticeOf } from './chat-situation';
import { isLidAddress } from 'src/shared/whatsapp/jid.util';
import { maskSecrets } from 'src/shared/security/mask-secrets';
import {
  EXPECTED_FAILURES_BEFORE_OFFER,
  FailureStreaks,
  RecordedOutcome,
  classifyOutcome,
  nextStreaks,
  reportsTeamNotified,
} from 'src/bot/tools/tool-outcome';
import { describeError } from 'src/shared/throttled-error-log';

/** Confirmación que el negocio redactó para un efecto exitoso (la entrega el servidor). */
export interface EffectConfirmation {
  tool: string;
  invocationId: string | null;
  /** Parámetros canónicos: misma herramienta y mismos parámetros son el mismo efecto. */
  argsKey: string;
  text: string;
  mode: 'SHADOW' | 'ACTIVE';
}

/** Lo que el runner necesita saber del turno; todo se decide antes de la llamada a la IA. */
export interface TurnToolRunnerInput {
  streaks: FailureStreaks;
  toolByName: Map<string, ResolvedTool>;
  blockedThisTurn: Map<string, string>;
  readOnlyTools: Set<string>;
  imageAvailable: boolean;
  imageMessage: WAMessage | undefined;
  aiData: { context: ConversationContext };
  conversationId: string;
  phoneNumber: string;
  turnId: string;
  tenantId: string;
  botConfig: { id: string };
  connectionId: string;
  /**
   * Se consulta antes de cada herramienta con efectos. Si no devuelve 'ok' la
   * herramienta no se ejecuta: el equipo atiende el chat ('human') o no se pudo
   * comprobar ('unknown', se falla cerrado).
   */
  guardEffect?: () => Promise<'ok' | 'human' | 'unknown'>;
}

/**
 * Ejecuta las herramientas que pide la IA durante UN turno y recuerda lo que
 * pasó (resultados, trazas, rachas de fallos, traspaso). Extraído de
 * BotRouter.answerPending sin cambios de lógica: las variables locales que el
 * cierre original compartía con el resto del turno ahora son campos públicos.
 */
export class TurnToolRunner {
  private readonly logger = new Logger('BotRouter');
  readonly budget = new TurnBudget();
  streaks: FailureStreaks;
  readonly recorded: RecordedOutcome[] = [];
  readonly toolTraces: ToolTrace[] = [];
  modelHandoff = false;
  /** Por qué se cortaron las herramientas con efectos de este turno, si se cortaron. */
  halted: 'human' | 'unknown' | null = null;
  imageConsumed = false;
  firstContactNotice: string | null = null;
  /** Confirmaciones de efectos exitosos de este turno, sin duplicados, en orden de ejecución. */
  readonly confirmations: EffectConfirmation[] = [];
  /** Efectos exitosos en ACTIVE/SHADOW cuya confirmación no se pudo extraer. */
  effectConfirmationMissing = 0;

  constructor(
    private readonly toolExecutorService: ToolExecutorService,
    private readonly conversationService: ConversationService,
    private readonly handoffService: HandoffService,
    private readonly input: TurnToolRunnerInput,
  ) {
    this.streaks = input.streaks;
  }

  private record(
    tool: string,
    outcome: ReturnType<typeof classifyOutcome>,
    body?: unknown,
  ): void {
    this.recorded.push({
      tool,
      readOnly: this.input.readOnlyTools.has(tool),
      outcome,
      teamNotified: outcome.kind === 'SUCCESS' && reportsTeamNotified(body),
    });
    const notice =
      outcome.kind === 'SUCCESS' ? firstContactNoticeOf(body) : null;
    if (notice) this.firstContactNotice = notice;
  }

  readonly execute = async (req: {
    name: string;
    arguments: Record<string, unknown>;
  }) => {
    const {
      toolByName,
      blockedThisTurn,
      imageAvailable,
      imageMessage,
      aiData,
      conversationId,
      phoneNumber,
      turnId,
      tenantId,
      botConfig,
      connectionId,
    } = this.input;
    if (this.budget.expired()) {
      return {
        ok: false,
        content: {
          error: true,
          status: 'TURN_TIMEOUT',
          message: 'Se agotó el tiempo del turno; no se ejecutó la acción.',
        },
      };
    }
    const resolved = toolByName.get(req.name);
    if (!resolved) {
      this.record(req.name, { kind: 'EXPECTED', httpStatus: null });
      return {
        ok: false,
        content: { error: true, message: 'Tool desconocida.' },
      };
    }
    const blocked = blockedThisTurn.get(req.name);
    if (blocked) {
      this.record(req.name, {
        kind: 'EXPECTED',
        httpStatus: null,
        code: 'NOT_ALLOWED_THIS_TURN',
      });
      return {
        ok: false,
        content: {
          error: true,
          status: 'NOT_ALLOWED_THIS_TURN',
          message: blocked,
        },
      };
    }

    if (this.input.guardEffect && !this.input.readOnlyTools.has(req.name)) {
      // Ya se cortó este turno: sin otra consulta, las demás escrituras también.
      const verdict = this.halted ?? (await this.input.guardEffect());
      if (verdict !== 'ok') {
        this.halted = verdict;
        // Se registra como esperado y sin tocar las rachas de fallo: una racha
        // acabaría en un traspaso y el bot se pausaría a sí mismo.
        this.record(req.name, {
          kind: 'EXPECTED',
          httpStatus: null,
          code: 'HUMAN_ACTIVE',
        });
        return {
          ok: false,
          content: {
            error: true,
            status: 'HUMAN_ACTIVE',
            message:
              'Una persona del equipo está atendiendo este chat: la acción no se ejecutó. No afirmes que se hizo.',
          },
        };
      }
    }

    let attachedImage: AttachedImage | undefined;

    if (resolved.requiresImageAttachment) {
      if (!imageAvailable || !imageMessage) {
        this.record(req.name, {
          kind: 'EXPECTED',
          httpStatus: null,
          code: 'MISSING_ATTACHMENT',
        });
        return {
          ok: false,
          content: {
            error: true,
            status: 'MISSING_ATTACHMENT',
            message:
              'La clienta no ha enviado ninguna imagen reciente en esta conversación. Pídele que la envíe por este chat.',
          },
        };
      }

      try {
        const buffer = await downloadMediaMessage(imageMessage, 'buffer', {});

        attachedImage = {
          dataUri: `data:image/jpeg;base64,${buffer.toString('base64')}`,
          mimeType: 'image/jpeg',
          sizeBytes: buffer.length,
        };
      } catch (err) {
        this.logger.error(
          `Error descargando imagen para tool "${req.name}": ${describeError(err)}`,
        );
        this.record(req.name, { kind: 'TECHNICAL', httpStatus: null });
        return {
          ok: false,
          content: {
            error: true,
            status: 'IMAGE_DOWNLOAD_FAILED',
            message:
              'No fue posible descargar la imagen enviada por el cliente.',
          },
        };
      }
    }

    const toolStartedAt = Date.now();
    const outcome = await this.toolExecutorService.execute({
      toolDefinitionId: resolved.definitionId,
      conversationId,
      params: req.arguments,
      attachedImage,
      imageParamName: resolved.imageParamName ?? undefined,
      maxImageSizeBytes: resolved.maxImageSizeBytes ?? undefined,
      // Un LID no es un teléfono: no se inyecta para que el backend no
      // busque ni cree un cliente con un número falso.
      injectedPhone:
        resolved.injectPhoneParamName && !isLidAddress(phoneNumber)
          ? phoneNumber
          : undefined,
      phoneParamName: resolved.injectPhoneParamName ?? undefined,
      contactAddress: phoneNumber,
      turnId,
      deadlineAt: this.budget.deadlineAt,
    });

    if (resolved.requiresImageAttachment && outcome.status === 'SUCCESS')
      this.imageConsumed = true;
    if (resolved.verificationCapability && outcome.status === 'SUCCESS') {
      await this.markFactConsumed(
        conversationId,
        resolved.verificationCapability,
        aiData,
      );
    }
    const modelBody = this.captureConfirmation(
      req.name,
      req.arguments,
      resolved,
      outcome,
    );
    const limited = limitToolData(modelBody);
    this.toolTraces.push({
      name: req.name,
      ok: outcome.status === 'SUCCESS',
      ms: Date.now() - toolStartedAt,
      bytes: limited.chars,
      truncated: limited.truncated,
    });

    await this.rememberAction(
      conversationId,
      req,
      outcome,
      resolved.pinResultInMemory,
    );

    const classified = classifyOutcome(
      outcome.status,
      outcome.httpStatus,
      outcome.responseBody,
    );
    this.record(req.name, classified, outcome.responseBody);
    const streak = nextStreaks(this.streaks, req.name, classified);
    this.streaks = streak.streaks;

    if (outcome.status === 'SUCCESS' && asksToAwaitTeam(outcome.responseBody)) {
      const since = new Date().toISOString();
      const waiting = {
        [AWAITING_TEAM_KEY]: since,
        [AWAITING_ADVICE_KEY]: since,
      };
      aiData.context = { ...aiData.context, ...waiting };
      await this.conversationService.updateContext(conversationId, {
        contextPatch: waiting,
      });
    }

    if (outcome.status === 'SUCCESS' && resolved.pausesBotMinutes) {
      // Traspaso a una persona: el bot deja de responder en este chat
      // (esta última respuesta sí sale), pero solo si el aviso al equipo
      // quedó verificado.
      this.modelHandoff = await this.handoffService.afterModelHandoff(
        {
          tenantId,
          botConfigId: botConfig.id,
          conversationId,
          connectionId,
          phoneNumber,
          turnId,
          reason: `Traspaso solicitado (${req.name})`,
          context: aiData.context,
        },
        outcome.responseBody,
        resolved.pausesBotMinutes,
      );
    }

    return {
      ok: outcome.status === 'SUCCESS',
      content: {
        status: outcome.status,
        data: limited.data,
        error: outcome.status !== 'SUCCESS',
        errorDetail: outcome.errorDetail,
        ...(classified.kind === 'EXPECTED' && {
          expected: true,
          code: classified.code,
          nextStep:
            streak.count >= EXPECTED_FAILURES_BEFORE_OFFER
              ? 'OFFER_HANDOFF'
              : classified.nextStep,
          alternatives: classified.alternatives,
        }),
      },
    };
  };

  /**
   * Toma la confirmación que el negocio redactó (antes de recortar el
   * resultado). En ACTIVE el modelo ve el cuerpo sin ese campo y con una nota;
   * en SHADOW no cambia nada. Si no se puede extraer, no se inventa nada.
   */
  private captureConfirmation(
    tool: string,
    args: Record<string, unknown>,
    resolved: ResolvedTool,
    outcome: {
      status: string;
      responseBody: unknown;
      invocationId: string | null;
    },
  ): unknown {
    const { effectMode, confirmationPath } = resolved;
    if (
      effectMode === 'OFF' ||
      !confirmationPath ||
      outcome.status !== 'SUCCESS'
    ) {
      return outcome.responseBody;
    }
    const extracted = extractConfirmation(
      outcome.responseBody,
      confirmationPath,
    );
    if (!extracted.ok) {
      this.effectConfirmationMissing += 1;
      this.logger.error(
        `Herramienta de efecto "${tool}" sin confirmación utilizable (${extracted.reason}).`,
      );
      return outcome.responseBody;
    }
    const argsKey = canonicalJson(args);
    const duplicate = this.confirmations.some((c) =>
      outcome.invocationId
        ? c.invocationId === outcome.invocationId
        : c.tool === tool && c.argsKey === argsKey,
    );
    if (!duplicate && this.confirmations.length >= MAX_CONFIRMATIONS_PER_TURN) {
      // Pasado el tope no se oculta nada: el modelo sigue confirmando ese efecto.
      this.effectConfirmationMissing += 1;
      return outcome.responseBody;
    }
    if (!duplicate) {
      this.confirmations.push({
        tool,
        invocationId: outcome.invocationId,
        argsKey,
        text: extracted.text,
        mode: effectMode,
      });
    }
    return effectMode === 'ACTIVE'
      ? modelViewWithout(
          outcome.responseBody,
          confirmationPath,
          EFFECT_MODEL_NOTE,
        )
      : outcome.responseBody;
  }

  private async markFactConsumed(
    conversationId: string,
    capability: string,
    aiData: { context: ConversationContext },
  ): Promise<void> {
    const facts = markConsumed(aiData.context[FACTS_KEY], capability);
    if (!facts) return;
    aiData.context = { ...aiData.context, [FACTS_KEY]: facts };
    try {
      await this.conversationService.updateContext(conversationId, {
        contextPatch: { [FACTS_KEY]: facts },
      });
    } catch (error: unknown) {
      this.logger.warn(
        `No se pudo marcar la verificación como utilizada: ${maskSecrets(error instanceof Error ? error.message : String(error))}`,
      );
    }
  }

  private async rememberAction(
    conversationId: string,
    req: { name: string; arguments: Record<string, unknown> },
    outcome: {
      status: string;
      responseBody: unknown;
      errorDetail: string | null;
    },
    pin = false,
  ): Promise<void> {
    try {
      await this.conversationService.appendActionMemory(
        conversationId,
        {
          herramienta: req.name,
          parametros: compactJson(req.arguments, 200),
          estado: outcome.status,
          resultado:
            outcome.status === 'SUCCESS'
              ? compactJson(outcome.responseBody, 600)
              : (outcome.errorDetail ?? compactJson(outcome.responseBody, 300)),
          en: new Date().toISOString(),
        },
        { pin },
      );
    } catch (error) {
      this.logger.warn(
        `No fue posible guardar la memoria de la acción "${req.name}": ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
