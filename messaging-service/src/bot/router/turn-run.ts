import {
  DEFAULT_VOCABULARY,
  type BusinessVocabulary,
} from './business-vocabulary';
import type { WAMessage } from '@whiskeysockets/baileys';
import type { AiOrchestrator } from 'src/bot/ai/AiOrchestrator';
import type { ConversationService } from 'src/bot/conversation/ConversationService';
import type { IntentOutcome } from 'src/bot/intent/intent-turn';
import type { BuiltPrompt } from 'src/bot/prompt/PromptEngine';
import type {
  ResolvedTool,
  ToolDefinitionService,
} from 'src/bot/tools/ToolDefinitionService';
import type { blockedToolsForTurn } from './turn-tools';
import type { TurnContext } from './turn-types';
import type { TurnToolRunner } from './TurnToolRunner';

type Generated = Awaited<ReturnType<AiOrchestrator['generateResponse']>>;
type Unhandled = Extract<IntentOutcome, { handled: false }>;

/** Una nueva respuesta de la IA, con ajustes opcionales sobre el prompt. */
export type GenerateFn = (overrides?: {
  reasoningMode?: BuiltPrompt['reasoningMode'];
  maxTokens?: number;
  appendInstruction?: string;
}) => ReturnType<AiOrchestrator['generateResponse']>;

/**
 * Estado de UN turno mientras TurnProcessor lo responde, etapa por etapa.
 *
 * Antes eran variables locales de un método de ~1000 líneas; ahora cada etapa
 * lee y escribe aquí lo que las siguientes necesitan. Los campos se asignan
 * en orden (cada comentario dice qué etapa los produce) y nada vive más allá
 * del turno.
 */
export class TurnRun {
  constructor(
    readonly turn: TurnContext,
    readonly scheduleRetry: (turn: TurnContext, delayMs: number) => void,
  ) {}

  // passGates
  waitMinutes!: number;

  // loadTurn
  aiData!: Awaited<ReturnType<ConversationService['getConversationForAI']>>;
  teamResume!: boolean;
  lastBotMessage!: Awaited<ReturnType<ConversationService['lastOutbound']>>;
  freshStart!: boolean;
  greetedEarlier!: boolean;

  // applyPolicy
  handoffQuiet!: boolean;
  /** Nota de la regla `rule.team_wait` cuando el bot responde mientras espera al equipo. */
  teamWaitNote: string | null = null;

  /** Vocabulario del negocio (`rule.business_vocabulary`); neutro si el bot no lo define. */
  vocabulary: BusinessVocabulary = DEFAULT_VOCABULARY;

  // resolveIntent
  intentText!: string;
  slim!: Unhandled['slim'];
  notices!: NonNullable<Unhandled['notices']>;

  // prepareInput
  turnId!: string;
  combinedText!: string;
  hasImage!: boolean;
  imageMessage!: WAMessage | undefined;
  imageAvailable!: boolean;
  userMessageForAI!: string;
  imageVerified!: boolean | undefined;

  // buildPrompt
  allTools!: Awaited<ReturnType<ToolDefinitionService['getActiveToolsForBot']>>;
  tools!: ResolvedTool[];
  blockedThisTurn!: ReturnType<typeof blockedToolsForTurn>;
  toolByName!: Map<string, ResolvedTool>;
  readOnlyTools!: Set<string>;
  alreadyGreeted!: boolean;
  personalNote!: string | null;
  firstContact!: boolean;
  builtPrompt!: BuiltPrompt;

  // startModel
  runner!: TurnToolRunner;
  turnStartedAt!: number;
  generate!: GenerateFn;

  // obtainReply
  aiResult!: Generated;

  // reconcileReply
  wrote!: (result: Generated) => boolean;
  consistencyRetried!: boolean;
}
