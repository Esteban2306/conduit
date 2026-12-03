import { LegacyImageUsageService } from 'src/bot/ai/LegacyImageUsage.service';
import { maskPhone } from 'src/shared/security/mask-phone';
import {
  IMAGE_NOT_ANALYZED,
  IMAGE_WARNING_KEY,
  ImageNotAnalyzedReason,
} from 'src/bot/conversation/image-warning';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConversationService } from 'src/bot/conversation/ConversationService';
import { WAMessage } from '@whiskeysockets/baileys';
import {
  ImageAnalysisResult,
  ImageAnalysisService,
} from 'src/bot/ai/ImageAnalysisService';
import {
  PreparedImage,
  SpecialistRunOutcome,
  SpecialistRuntime,
  prepareImage,
} from 'src/bot/specialists/SpecialistRuntime';
import { MAX_TIMEOUT_MS } from 'src/bot/specialists/contracts';
import {
  IMAGE_ANALYSIS_CAPABILITY,
  SPECIALIST_BLOCK_TEXT,
} from 'src/bot/specialists/constants';
import { FACTS_KEY, buildFact, mergeFacts } from 'src/bot/specialists/facts';
import { ConversationContext } from 'src/bot/conversation/interfaces/ConversationContext';
import { AWAITING_TEAM_KEY } from './team-reply';
import { TurnBudget } from 'src/bot/ai/turn-budget';
import { ImagePrefetchService } from './ImagePrefetch.service';
import { BotEscalationService } from 'src/bot/tools/BotEscalation.service';
import { maskSecrets } from 'src/shared/security/mask-secrets';
import { shownOutcomes } from './image-outcomes';

export type CapabilityOutcome = Extract<
  SpecialistRunOutcome,
  { executed: true }
> & {
  capability: string;
};

export type ImageBundle =
  | { kind: 'LEGACY'; result: ImageAnalysisResult }
  | { kind: 'ACTIVE'; outcomes: CapabilityOutcome[] }
  | { kind: 'UNANALYZED' }
  | { kind: 'SKIPPED' };

export interface ImageJob {
  botConfigId: string;
  systemPrompt: string;
  conversationId: string;
  tenantId: string;
  phoneNumber: string;
}

export type ImageApplication =
  | { kind: 'REPLY'; text: string }
  | { kind: 'CONTINUE'; prefix: string | null; imageVerified?: boolean };

const TEAM_REVIEW_VERDICTS = new Set<string>(['VALID', 'NEEDS_REVIEW']);

/**
 * Análisis de la imagen del cliente (flujo heredado o especialistas) y la
 * advertencia que queda en el contexto de la conversación. Extraído de
 * BotRouter sin cambios de lógica: no guarda estado propio por conversación.
 */
@Injectable()
export class ImageTurnService {
  private readonly logger = new Logger(ImageTurnService.name);

  constructor(
    private readonly conversationService: ConversationService,
    private readonly imageAnalysisService: ImageAnalysisService,
    private readonly botEscalation: BotEscalationService,
    private readonly specialistRuntime: SpecialistRuntime,
    private readonly imagePrefetch: ImagePrefetchService<ImageBundle>,
    @Optional() private readonly legacyUsage?: LegacyImageUsageService,
  ) {}

  async resolveImageBundle(
    message: WAMessage,
    job: ImageJob,
  ): Promise<ImageBundle> {
    const messageId = message.key.id;
    if (messageId) {
      const waitMs =
        this.imagePrefetch.downloadTimeoutMs() + MAX_TIMEOUT_MS + 3000;
      const taken = await this.imagePrefetch.take(
        job.conversationId,
        messageId,
        waitMs,
      );
      if (taken.status === 'READY' && taken.value.kind !== 'SKIPPED') {
        if (taken.waitedMs > 0) {
          this.logger.debug(
            `Análisis de imagen adelantado: se esperó ${taken.waitedMs} ms para completarlo.`,
          );
        }
        return taken.value;
      }
      if (taken.status === 'TIMEOUT') {
        this.logger.warn(
          `El análisis adelantado de la imagen no terminó tras ${taken.waitedMs} ms: se sigue sin analizarla.`,
        );
        return { kind: 'UNANALYZED' };
      }
    }
    return this.buildImageBundle({ ...job, message });
  }

  async buildImageBundle(
    job: ImageJob & { message: WAMessage },
  ): Promise<ImageBundle> {
    const { message } = job;
    const bindings = await this.specialistRuntime.findBindings(
      job.tenantId,
      job.botConfigId,
    );
    const active = bindings.filter((binding) => binding.mode === 'ACTIVE');
    const shadow = bindings.filter((binding) => binding.mode === 'SHADOW');

    const legacyOnly = (): Promise<ImageBundle> => {
      this.countLegacyImage(job);
      return this.imageAnalysisService
        .analyzeFromMessage(message, job.botConfigId, job.systemPrompt)
        .then((result) => ({ kind: 'LEGACY' as const, result }));
    };

    if (bindings.length === 0) return legacyOnly();

    let original: Buffer;
    try {
      original = await new TurnBudget(
        this.imagePrefetch.downloadTimeoutMs(),
      ).race(this.imageAnalysisService.downloadOriginal(message));
    } catch {
      return active.length > 0 ? { kind: 'UNANALYZED' } : legacyOnly();
    }

    const prepared = prepareImage(original);
    prepared.catch(() => undefined);

    if (active.length === 0) {
      this.countLegacyImage(job);
      const legacy = this.imageAnalysisService.analyzeBuffer(
        original,
        job.botConfigId,
      );
      this.launchShadows(job, shadow, original, prepared, legacy);
      return { kind: 'LEGACY', result: await legacy };
    }

    this.launchShadows(job, shadow, original, prepared);

    const settled = await Promise.all(
      active.map(async (binding) => {
        try {
          const outcome = await this.specialistRuntime.run({
            tenantId: job.tenantId,
            botConfigId: job.botConfigId,
            conversationId: job.conversationId,
            capability: binding.capability,
            image: original,
            prepared,
            contactAddress: job.phoneNumber,
          });
          return { capability: binding.capability, outcome, failed: false };
        } catch (error: unknown) {
          this.logger.warn(
            `La verificación con especialista (${binding.capability}) falló: ${maskSecrets(error instanceof Error ? error.message : String(error))}`,
          );
          return {
            capability: binding.capability,
            outcome: null,
            failed: true,
          };
        }
      }),
    );

    const outcomes: CapabilityOutcome[] = [];
    for (const entry of settled) {
      if (entry.outcome?.executed) {
        outcomes.push({ ...entry.outcome, capability: entry.capability });
      }
    }
    for (const outcome of outcomes) this.alertPendingReview(job, outcome);

    if (outcomes.length > 0) return { kind: 'ACTIVE', outcomes };
    if (settled.some((entry) => entry.failed)) return { kind: 'UNANALYZED' };

    return {
      kind: 'LEGACY',
      result: await this.imageAnalysisService.analyzeBuffer(
        original,
        job.botConfigId,
      ),
    };
  }

  private alertPendingReview(job: ImageJob, outcome: CapabilityOutcome): void {
    const { result } = outcome;
    if (
      outcome.mode !== 'ACTIVE' ||
      outcome.capability !== IMAGE_ANALYSIS_CAPABILITY ||
      (result.verdict !== 'NEEDS_REVIEW' && result.verdict !== 'ERROR')
    ) {
      return;
    }
    try {
      void this.botEscalation
        .notifyVerificationReview({
          tenantId: job.tenantId,
          botConfigId: job.botConfigId,
          conversationId: job.conversationId,
          contactAddress: job.phoneNumber,
          verdict: result.verdict,
          reasonCodes: result.reasonCodes,
          recordId: outcome.recordId,
        })
        .catch(() => undefined);
    } catch {
      this.logger.warn(
        'No se pudo avisar de una imagen pendiente de revisión.',
      );
    }
  }

  private launchShadows(
    job: ImageJob,
    shadows: Array<{ capability: string }>,
    image: Buffer,
    prepared: Promise<PreparedImage>,
    legacyResult?: Promise<ImageAnalysisResult>,
  ): void {
    const verdict = legacyResult?.then(
      (result) =>
        result.status === 'SUCCESS'
          ? { valid: result.valid, confidence: result.confidence }
          : undefined,
      () => undefined,
    );
    for (const binding of shadows) {
      void this.specialistRuntime
        .run({
          tenantId: job.tenantId,
          botConfigId: job.botConfigId,
          conversationId: job.conversationId,
          capability: binding.capability,
          image,
          prepared,
          contactAddress: job.phoneNumber,
          ...(binding.capability === IMAGE_ANALYSIS_CAPABILITY && verdict
            ? { legacy: verdict }
            : {}),
        })
        .catch((error: unknown) => {
          this.logger.warn(
            `Especialista en SHADOW falló sin afectar la respuesta: ${maskSecrets(error instanceof Error ? error.message : String(error))}`,
          );
        });
    }
  }

  /** El conteo nunca puede afectar al turno. */
  private countLegacyImage(job: ImageJob): void {
    try {
      this.legacyUsage?.record(job.tenantId, job.botConfigId);
    } catch (error: unknown) {
      this.logger.warn(
        `No se pudo contar el uso del camino antiguo: ${maskSecrets(error instanceof Error ? error.message : String(error))}`,
      );
    }
  }

  private warningOf(reason: ImageNotAnalyzedReason) {
    return { code: IMAGE_NOT_ANALYZED, reason, at: new Date().toISOString() };
  }

  /** Limpia la advertencia solo si había una, para no escribir de más. */
  private clearedWarning(ctx: {
    aiData: { context: ConversationContext };
  }): Record<string, null> {
    return ctx.aiData.context[IMAGE_WARNING_KEY]
      ? { [IMAGE_WARNING_KEY]: null }
      : {};
  }

  private async setImageWarning(
    ctx: { conversationId: string },
    warning: { reason: ImageNotAnalyzedReason },
  ): Promise<void> {
    try {
      await this.conversationService.updateContext(ctx.conversationId, {
        contextPatch: {
          [IMAGE_WARNING_KEY]: this.warningOf(warning.reason),
        },
      });
    } catch (error: unknown) {
      this.logger.warn(
        `No se pudo guardar la advertencia de imagen sin analizar: ${maskSecrets(error instanceof Error ? error.message : String(error))}`,
      );
    }
  }

  async applyImageBundle(
    bundle: ImageBundle,
    ctx: {
      conversationId: string;
      phoneNumber: string;
      aiData: { context: ConversationContext };
    },
  ): Promise<ImageApplication> {
    const unanalyzed: ImageApplication = {
      kind: 'CONTINUE',
      prefix: '[imagen recibida, no analizada]',
    };
    // Un fallo del análisis nunca corta el turno: la conversación sigue, la
    // imagen llega al panel como siempre y la conversación queda marcada con
    // una advertencia que el panel muestra.
    const notAnalyzed = async (
      reason: ImageNotAnalyzedReason,
    ): Promise<ImageApplication> => {
      await this.setImageWarning(ctx, { reason });
      return unanalyzed;
    };

    if (bundle.kind === 'UNANALYZED' || bundle.kind === 'SKIPPED') {
      return notAnalyzed('NOT_RUN');
    }

    if (bundle.kind === 'LEGACY') {
      const analysis = bundle.result;
      if (analysis.status === 'SUCCESS') {
        await this.conversationService.updateContext(ctx.conversationId, {
          contextPatch: {
            imageVerified: analysis.valid,
            lastImageDetails: analysis.details?.slice(0, 100),
            ...this.clearedWarning(ctx),
          },
        });
        return {
          kind: 'CONTINUE',
          imageVerified: analysis.valid,
          prefix: `[imagen: válida=${analysis.valid}, confianza=${analysis.confidence}${analysis.details ? `, ${analysis.details.slice(0, 80)}` : ''}]`,
        };
      }
      this.logger.warn(
        `Análisis de imagen no disponible (${analysis.status}) para ${maskPhone(ctx.phoneNumber)}. Continuando sin contexto de imagen.`,
      );
      return notAnalyzed(
        analysis.status === 'PROVIDER_UNAVAILABLE'
          ? 'PROVIDER_UNAVAILABLE'
          : 'ANALYSIS_ERROR',
      );
    }

    let facts: unknown = ctx.aiData.context[FACTS_KEY];
    for (const outcome of bundle.outcomes) {
      facts = mergeFacts(
        facts,
        outcome.capability,
        buildFact(
          outcome.result,
          outcome.recordId,
          new Date(outcome.validUntil),
          outcome.exposedVariables,
        ),
      );
    }
    ctx.aiData.context = { ...ctx.aiData.context, [FACTS_KEY]: facts };

    const shown = shownOutcomes(bundle.outcomes);
    const verdicts = shown.map((outcome) => outcome.result.verdict);
    const imageVerified = verdicts.includes('INVALID')
      ? false
      : verdicts.every((verdict) => verdict === 'VALID')
        ? true
        : undefined;
    const hasError = verdicts.includes('ERROR');
    const details = shown
      .map((outcome) => outcome.result.humanSummary)
      .join(' | ')
      .slice(0, 100);

    const forTeam = shown.some(
      (outcome) =>
        outcome.capability !== IMAGE_ANALYSIS_CAPABILITY &&
        TEAM_REVIEW_VERDICTS.has(outcome.result.verdict),
    );
    if (forTeam) {
      ctx.aiData.context = {
        ...ctx.aiData.context,
        [AWAITING_TEAM_KEY]: new Date().toISOString(),
      };
    }
    try {
      await this.conversationService.updateContext(ctx.conversationId, {
        contextPatch: {
          [FACTS_KEY]: facts,
          ...(forTeam && { [AWAITING_TEAM_KEY]: new Date().toISOString() }),
          ...(imageVerified !== undefined && { imageVerified }),
          lastImageDetails: details,
          ...(hasError
            ? { imageAnalysisWarning: this.warningOf('SPECIALIST_ERROR') }
            : this.clearedWarning(ctx)),
        },
      });
    } catch (error: unknown) {
      this.logger.warn(
        `No se pudo guardar el resultado de la verificación en la conversación: ${maskSecrets(error instanceof Error ? error.message : String(error))}`,
      );
    }

    const blocking = bundle.outcomes.find(
      (outcome) =>
        outcome.result.verdict === 'ERROR' && outcome.onFailure === 'BLOCK',
    );
    if (blocking) {
      this.logger.warn(
        `Verificación no disponible para ${maskPhone(ctx.phoneNumber)} y el vínculo exige bloquear: se responde el texto de espera.`,
      );
      return {
        kind: 'REPLY',
        text: blocking.blockMessage ?? SPECIALIST_BLOCK_TEXT,
      };
    }

    const lines = shown.map((outcome) => {
      const codes =
        outcome.result.reasonCodes.length > 0
          ? `, ${outcome.result.reasonCodes.join(',')}`
          : '';
      const label =
        shown.length === 1 && outcome.capability === IMAGE_ANALYSIS_CAPABILITY
          ? ''
          : ` · ${outcome.capability}`;
      return `[imagen verificada por el sistema${label}: ${outcome.result.verdict}${codes}]`;
    });
    return { kind: 'CONTINUE', imageVerified, prefix: lines.join('\n') };
  }
}
