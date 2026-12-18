import { ConversationContext } from 'src/bot/conversation/interfaces/ConversationContext';
import { HANDOFF_REASON_KEY } from 'src/bot/handoff/handoff-defaults';
import { NO_REPLY_MARKER } from './stalled-reply';
import {
  DEFAULT_VOCABULARY,
  matchesBusinessRequest,
  matchesQuietBusiness,
  type BusinessVocabulary,
} from './business-vocabulary';

export const PERSONAL_CHAT_AT_KEY = 'personalChatAt';
export const PERSONAL_CHAT_TEXT_KEY = 'personalChatText';

const PERSONAL_CHAT_WINDOW_MS = 12 * 60 * 60 * 1000;
const PERSONAL_TEXT_MAX = 200;

const MAX_FIRST_CONTACT_NOTICE = 300;

export function firstContactNoticeOf(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const notice = (body as Record<string, unknown>).firstContactNotice;
  return typeof notice === 'string' && notice.trim() !== ''
    ? notice.trim().slice(0, MAX_FIRST_CONTACT_NOTICE)
    : null;
}

export function handoffQuietNote(
  context: ConversationContext,
  vocabulary: BusinessVocabulary = DEFAULT_VOCABULARY,
): string {
  const reason = context[HANDOFF_REASON_KEY];
  const motive =
    typeof reason === 'string' && reason.trim() !== ''
      ? ` (motivo: ${reason.trim().slice(0, 200)})`
      : '';
  return `Este chat ya se pasó al equipo${motive} y una persona lo atenderá. Si pregunta por ${vocabulary.topics}, o responde a algo que tú le propusiste (elige una opción: "a las 7 está bien"; confirma: "sí, hazlo"), respóndele con normalidad y sigue con lo que estaban haciendo y con las herramientas, como a cualquier cliente: eso nunca se calla. A todo lo demás (agradecimientos, despedidas o el tema que se pasó al equipo) responde solo ${NO_REPLY_MARKER}. No vuelvas a pasar el chat ni repitas que una persona escribirá.`;
}

export function personalChatPatch(
  pendingText: string,
  now = new Date(),
): Record<string, string> {
  return {
    [PERSONAL_CHAT_AT_KEY]: now.toISOString(),
    [PERSONAL_CHAT_TEXT_KEY]: pendingText.trim().slice(0, PERSONAL_TEXT_MAX),
  };
}

export function personalChatNote(
  context: ConversationContext,
  now = Date.now(),
): string | null {
  const at = context[PERSONAL_CHAT_AT_KEY];
  const text = context[PERSONAL_CHAT_TEXT_KEY];
  if (typeof at !== 'string' || typeof text !== 'string' || text === '') {
    return null;
  }
  const elapsed = now - new Date(at).getTime();
  if (!Number.isFinite(elapsed) || elapsed < 0) return null;
  if (elapsed > PERSONAL_CHAT_WINDOW_MS) return null;
  return `Hace poco no respondiste un mensaje de esta persona porque era personal y no del negocio: «${text}». Si lo nuevo sigue esa charla personal, responde solo ${NO_REPLY_MARKER}; si pregunta por el negocio, atiéndela.`;
}

export function looksLikeBusinessRequest(
  text: string,
  vocabulary: BusinessVocabulary = DEFAULT_VOCABULARY,
): boolean {
  return matchesBusinessRequest(text, vocabulary);
}

export function silenceNeedsCheck(
  handoffQuiet: boolean,
  personalNote: string | null,
  text: string,
  vocabulary: BusinessVocabulary = DEFAULT_VOCABULARY,
): boolean {
  if (handoffQuiet) return matchesQuietBusiness(text, vocabulary);
  return personalNote === null;
}
