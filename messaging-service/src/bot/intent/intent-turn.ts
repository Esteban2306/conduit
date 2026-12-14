import type { ResolvedTool } from 'src/bot/tools/ToolDefinitionService';
import type { SlimConfig } from './intent-types';

export interface IntentTurn {
  tenantId: string;
  botConfigId: string;
  conversationId: string;
  connectionId: string;
  phoneNumber: string;
  text: string;
  hasImage: boolean;
  turnId: string;
  /** Ids de los mensajes entrantes sin responder (para ignorarlos si el turno se resuelve en silencio). */
  pendingIds?: string[];
  context: Record<string, unknown>;
  lastBotMessage: { content: string; at: Date } | null;
  loadTools: () => Promise<ResolvedTool[]>;
  /**
   * Envía el texto. Devuelve false si no salió (el equipo atiende el chat): la
   * plantilla no cuenta como entregada y el turno se reintenta después.
   * `effect: true` marca un texto que confirma algo ya hecho (baja, abuso…).
   */
  send: (
    text: string,
    options?: { effect?: boolean },
  ) => Promise<boolean | void>;
}

/** El turno sigue a la IA con prompt y herramientas reducidos. */
export interface SlimPlan extends SlimConfig {
  intentKey: string;
  /** confirmHint resuelto para este turno (la clienta acaba de confirmar). */
  hint?: string;
  via: 'rules' | 'ai' | 'flow' | 'fallback';
}

export type IntentOutcome =
  | { handled: true }
  | { handled: false; slim?: SlimPlan; notices?: TurnNotice[] };

export interface TurnNotice {
  key: string;
  text: string;
}

export const ACTIVE_FLOW_KEY = 'activeFlow';
export const OPTED_OUT_KEY = 'optedOutAt';
/** Prefijo de las claves del contexto donde se guarda cuándo salió cada plantilla o aviso (enfriamiento que sobrevive a reinicios). */
export const FIRED_AT_PREFIX = 'disparoEn:';

export const TASK_DONE_KEY = 'taskDoneAt';
/** Tras terminar el agendamiento, el relleno (gracias, ok…) no recibe respuesta durante este tiempo. */
export const TASK_DONE_QUIET_MS = 30 * 60 * 1000;

export function isTaskDone(
  context: Record<string, unknown> | null | undefined,
  now: number = Date.now(),
): boolean {
  const at = context?.[TASK_DONE_KEY];
  return (
    typeof at === 'string' && now - new Date(at).getTime() < TASK_DONE_QUIET_MS
  );
}
