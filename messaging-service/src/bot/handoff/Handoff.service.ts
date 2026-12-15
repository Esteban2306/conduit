import { Injectable, Logger } from '@nestjs/common';
import { ConversationService } from 'src/bot/conversation/ConversationService';
import { IntentRepository } from 'src/bot/intent/IntentRepository.service';
import { BotEscalationService } from 'src/bot/tools/BotEscalation.service';
import { ResolvedTool } from 'src/bot/tools/ToolDefinitionService';
import { ToolExecutorService } from 'src/bot/tools/ToolExecutor.service';
import { isLidAddress } from 'src/shared/whatsapp/jid.util';
import {
  DEFAULT_AI_UNAVAILABLE_AGAIN_TEXT,
  DEFAULT_AI_UNAVAILABLE_TEXT,
  DEFAULT_HANDOFF_FAILED_TEXT,
  DEFAULT_HANDOFF_TEXT,
  HANDOFF_AT_KEY,
  HANDOFF_PAUSE_MINUTES,
} from './handoff-defaults';

export interface HandoffRequest {
  tenantId: string;
  botConfigId: string;
  conversationId: string;
  connectionId: string;
  phoneNumber: string;
  turnId?: string;
  reason: string;
  summary?: string;
  context: Record<string, unknown>;
  loadTools: () => Promise<ResolvedTool[]>;
  /** Herramienta de traspaso preferida; si no, la que tenga `pausesBotMinutes`. */
  toolName?: string;
  /**
   * ¿El equipo ya atiende este chat? Si sí, el aviso sale igual pero el bot no
   * se pausa: un traspaso tardío no debe volver a pausar 4 h un chat que una
   * persona ya está atendiendo. Si no se pasa, se pausa como siempre.
   */
  teamIsPresent?: () => Promise<boolean>;
}

export interface HandoffResult {
  /** Alguien del equipo quedó avisado (herramienta del backend o contacto de escalamiento). */
  notified: boolean;
  alreadyHandedOff: boolean;
  /** El equipo ya atendía el chat: se avisó pero no se pausó el bot. */
  deferredToHuman?: boolean;
  /** Texto fijo para la clienta: promete una persona solo si el aviso se verificó. */
  text: string;
}

/**
 * Traspaso hecho por Conduit desde el servidor: llama a la herramienta de
 * traspaso del backend y, si no confirma que avisó a alguien, avisa por los
 * contactos de escalamiento propios. Solo pausa el bot y promete una persona
 * si el aviso se verificó; es idempotente hasta que el bot se reanude.
 */
@Injectable()
export class HandoffService {
  private readonly logger = new Logger(HandoffService.name);
  private readonly inFlight = new Set<string>();

  constructor(
    private readonly toolExecutor: ToolExecutorService,
    private readonly botEscalation: BotEscalationService,
    private readonly conversationService: ConversationService,
    private readonly repository: IntentRepository,
  ) {}

  isActive(context: Record<string, unknown>, now = Date.now()): boolean {
    const at = context[HANDOFF_AT_KEY];
    const until = context.botPausedUntil;
    return (
      typeof at === 'string' &&
      typeof until === 'string' &&
      new Date(until).getTime() > now
    );
  }

  async perform(request: HandoffRequest): Promise<HandoffResult> {
    const text = (notified: boolean) =>
      this.textFor(request.botConfigId, notified);

    if (
      this.isActive(request.context) ||
      this.inFlight.has(request.conversationId)
    ) {
      return {
        notified: true,
        alreadyHandedOff: true,
        text: await text(true),
      };
    }

    this.inFlight.add(request.conversationId);
    try {
      const tools = await request.loadTools();
      const preferred =
        request.toolName ??
        (await this.defaultHandoffTool(request.botConfigId));
      const tool =
        tools.find((t) => t.spec.name === preferred) ??
        tools.find((t) => (t.pausesBotMinutes ?? 0) > 0);

      let notified = false;
      if (tool) notified = await this.viaBackend(request, tool);
      if (!notified) notified = await this.viaContacts(request);

      const teamPresent =
        notified && request.teamIsPresent
          ? await request.teamIsPresent().catch(() => false)
          : false;
      if (teamPresent) {
        await this.conversationService.recordHandoff(request.conversationId, {
          reason: request.reason,
          teamNotified: true,
        });
        this.logger.warn(
          `Traspaso avisado (${request.reason}) en ${request.conversationId}, pero el equipo ya atiende el chat: no se pausa el bot.`,
        );
        return {
          notified: true,
          alreadyHandedOff: false,
          deferredToHuman: true,
          text: await text(true),
        };
      }
      if (notified) {
        await this.conversationService.recordHandoff(request.conversationId, {
          reason: request.reason,
          teamNotified: true,
          pauseMinutes: tool?.pausesBotMinutes ?? HANDOFF_PAUSE_MINUTES,
        });
      } else {
        await this.conversationService.recordHandoff(request.conversationId, {
          reason: request.reason,
          teamNotified: false,
        });
        this.logger.error(
          `Traspaso sin nadie a quien avisar (${request.reason}) en ${request.conversationId}: no se pausa el bot ni se promete una persona.`,
        );
      }
      return { notified, alreadyHandedOff: false, text: await text(notified) };
    } finally {
      this.inFlight.delete(request.conversationId);
    }
  }

  async notifyTeam(request: HandoffRequest): Promise<boolean> {
    const tools = await request.loadTools();
    const preferred =
      request.toolName ?? (await this.defaultHandoffTool(request.botConfigId));
    const tool =
      tools.find((t) => t.spec.name === preferred) ??
      tools.find((t) => (t.pausesBotMinutes ?? 0) > 0);
    const notified =
      (tool ? await this.viaBackend(request, tool) : false) ||
      (await this.viaContacts(request));
    // Aviso sin pausa: es un hecho distinto del traspaso.
    await this.conversationService.emitEvent(
      request.conversationId,
      'team.notified',
      { reason: request.reason, teamNotified: notified },
    );
    return notified;
  }

  /**
   * La propia IA llamó a la herramienta de traspaso: se verifica el aviso y
   * se deja constancia. Devuelve si el bot debe pausarse.
   */
  async afterModelHandoff(
    request: Omit<HandoffRequest, 'loadTools' | 'summary'>,
    responseBody: unknown,
    pauseMinutes: number,
  ): Promise<boolean> {
    const body =
      responseBody && typeof responseBody === 'object'
        ? (responseBody as Record<string, unknown>)
        : {};
    let notified = body.teamNotified !== false;
    if (!notified) notified = await this.viaContacts(request);
    await this.conversationService.recordHandoff(request.conversationId, {
      reason: request.reason,
      teamNotified: notified,
      ...(notified && { pauseMinutes }),
    });
    return notified;
  }

  private async defaultHandoffTool(
    botConfigId: string,
  ): Promise<string | undefined> {
    try {
      const set = await this.repository.forBot(botConfigId);
      const intent = (set.all ?? []).find(
        (r) =>
          r.handler === 'HANDOFF' &&
          r.mode !== 'OFF' &&
          typeof r.config?.tool === 'string',
      );
      return intent?.config.tool;
    } catch {
      return undefined;
    }
  }

  private async viaBackend(
    request: HandoffRequest,
    tool: ResolvedTool,
  ): Promise<boolean> {
    try {
      const needsPhone = tool.injectPhoneParamName !== null;
      if (needsPhone && isLidAddress(request.phoneNumber)) return false;
      const outcome = await this.toolExecutor.execute({
        toolDefinitionId: tool.definitionId,
        conversationId: request.conversationId,
        params: {
          reason: request.reason.slice(0, 300),
          summary: (request.summary ?? request.reason).slice(0, 1000),
        },
        injectedPhone: needsPhone ? request.phoneNumber : undefined,
        phoneParamName: tool.injectPhoneParamName ?? undefined,
        contactAddress: request.phoneNumber,
        turnId: request.turnId,
      });
      if (outcome.status !== 'SUCCESS') return false;
      const body = outcome.responseBody as { teamNotified?: boolean } | null;
      return body?.teamNotified !== false;
    } catch (error) {
      this.logger.error(
        `Falló la herramienta de traspaso: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  private async viaContacts(
    request: Pick<
      HandoffRequest,
      'tenantId' | 'botConfigId' | 'phoneNumber' | 'reason'
    >,
  ): Promise<boolean> {
    try {
      return await this.botEscalation.notifyContacts(
        request.tenantId,
        request.botConfigId,
        'TECHNICAL_ERROR',
        `⚠️ Traspaso a una persona\n\nChat: ${request.phoneNumber}\nMotivo: ${request.reason}`,
        'traspaso',
      );
    } catch (error) {
      this.logger.error(
        `No fue posible avisar por los contactos de escalamiento: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  aiUnavailableText(botConfigId: string, again: boolean): Promise<string> {
    return this.repository.ruleText(
      botConfigId,
      'rule.ai_unavailable',
      again ? DEFAULT_AI_UNAVAILABLE_AGAIN_TEXT : DEFAULT_AI_UNAVAILABLE_TEXT,
      again ? 'again' : 'default',
    );
  }

  private textFor(botConfigId: string, notified: boolean): Promise<string> {
    return notified
      ? this.repository.ruleText(
          botConfigId,
          'rule.handoff',
          DEFAULT_HANDOFF_TEXT,
        )
      : this.repository.ruleText(
          botConfigId,
          'rule.handoff_failed',
          DEFAULT_HANDOFF_FAILED_TEXT,
        );
  }
}
