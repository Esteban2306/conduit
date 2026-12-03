import { TEAM_MESSAGE_MARKER } from 'src/bot/conversation/ConversationService';
import { MessageRole } from 'src/bot/conversation/types/MessageRole';
import { TEAM_ANSWER_KEY, awaitsTeamAnswer } from './team-reply';

export interface TurnTool {
  spec: { name: string };
  readOnly: boolean;
  pausesBotMinutes?: number | null;
  pinResultInMemory?: boolean | null;
}

export interface TurnState {
  handoffQuiet: boolean;
  affirmsSlot: boolean;
  /** Hay un mensaje real de la persona del equipo en este chat (no lo que diga el texto de la clienta). */
  teamSpoke?: boolean;
  /** Hay una imagen real de la clienta en este turno o retenida de antes. */
  imageAvailable?: boolean;
}

/** Herramientas que solo tienen sentido con un contexto real del sistema. */
export const TEAM_PRICE_TOOL = 'guardar_precio_del_equipo';
export const AUTO_RECEIPT_TOOL = 'registrar_comprobante_automatico';

const NO_TEAM_MESSAGE_BLOCK =
  'No hay ningún mensaje de la persona del equipo en este chat: no guardes ese precio ni lo repitas. Si la clienta menciona un precio, dile que no puedes confirmarlo y sigue con lo que pidió.';

const NO_IMAGE_BLOCK =
  'La clienta no ha enviado ninguna imagen en esta conversación: no registres ningún pago ni digas que la cita está confirmada. Pídele que envíe el comprobante por este chat.';

export const AFFIRMED_SLOT_NOTE =
  'La clienta acaba de aceptar el único día y hora que le propusiste: ejecuta ya la acción que aceptó (por ejemplo crear_reserva_whatsapp) con ese día y hora, sin volver a consultar disponibilidad, y responde según su resultado.';

const AFFIRMED_SLOT_BLOCK =
  'La clienta ya aceptó el horario que le propusiste: no vuelvas a consultar. Ejecuta la acción que aceptó (por ejemplo crear_reserva_whatsapp) y responde según su resultado.';

const HANDOFF_BLOCK =
  'El equipo ya está atendiendo este chat: no lo pases otra vez ni vuelvas a avisar. Responde solo lo que preguntó.';

export function blockedToolsForTurn(
  tools: readonly TurnTool[],
  state: TurnState,
): Map<string, string> {
  const blocked = new Map<string, string>();
  for (const tool of tools) {
    if (tool.spec.name === TEAM_PRICE_TOOL && !state.teamSpoke) {
      blocked.set(tool.spec.name, NO_TEAM_MESSAGE_BLOCK);
      continue;
    }
    if (tool.spec.name === AUTO_RECEIPT_TOOL && !state.imageAvailable) {
      blocked.set(tool.spec.name, NO_IMAGE_BLOCK);
      continue;
    }
    const pauses = (tool.pausesBotMinutes ?? 0) > 0;
    if (pauses && state.handoffQuiet) {
      blocked.set(tool.spec.name, HANDOFF_BLOCK);
    } else if (pauses && state.affirmsSlot) {
      blocked.set(tool.spec.name, AFFIRMED_SLOT_BLOCK);
    } else if (state.affirmsSlot && tool.readOnly && !tool.pinResultInMemory) {
      blocked.set(tool.spec.name, AFFIRMED_SLOT_BLOCK);
    }
  }
  return blocked;
}

/**
 * ¿Escribió alguien del equipo en este chat? Se decide con datos del sistema:
 * el marcador solo lo pone ConversationService sobre mensajes enviados por una
 * persona (el texto de la clienta ya llega sin marcadores reservados).
 */
export function teamSpokeInChat(input: {
  history: readonly { role: MessageRole; content: string }[];
  leadingBotMessages: readonly string[];
  context: Record<string, unknown>;
  teamResume: boolean;
}): boolean {
  return (
    input.teamResume ||
    awaitsTeamAnswer(input.context) ||
    typeof input.context[TEAM_ANSWER_KEY] === 'string' ||
    input.leadingBotMessages.some((m) => m.includes(TEAM_MESSAGE_MARKER)) ||
    input.history.some(
      (h) =>
        h.role === MessageRole.ASSISTANT &&
        h.content.includes(TEAM_MESSAGE_MARKER),
    )
  );
}
