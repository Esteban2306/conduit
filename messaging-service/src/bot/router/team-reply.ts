import { NO_REPLY_MARKER } from './stalled-reply';

export const AWAITING_TEAM_KEY = 'esperaRespuestaEquipo';
export const AWAITING_ADVICE_KEY = 'esperaConsejoEquipo';
export const TEAM_ANSWER_KEY = 'respuestaEquipo';
export const AWAITING_TEAM_MAX_MS = 3 * 60 * 60 * 1000;
export const PHOTO_REQUESTED_KEY = 'fotoPedidaEn';
export const SILENT_RESUME_KEY = 'retomaCallada';
export const ADVICE_WAIT_MS = 60 * 60 * 1000;
export const HAIR_PHOTO_NOTICE =
  'La clienta envió la foto de su cabello para que le digas el precio o qué le conviene. Búscala en el chat y respóndele por ahí: el bot espera tu respuesta y, unos minutos después de tu último mensaje, sigue con la cita con lo que le digas.';

export function awaitsTeamAnswer(
  context: Record<string, unknown>,
  now = Date.now(),
): boolean {
  const since = context[AWAITING_TEAM_KEY];
  if (typeof since !== 'string') return false;
  const at = new Date(since).getTime();
  return Number.isFinite(at) && now - at <= AWAITING_TEAM_MAX_MS;
}

export function adviceWaitEndsAt(
  context: Record<string, unknown>,
  now = Date.now(),
): Date | null {
  const since = context[AWAITING_ADVICE_KEY];
  if (typeof since !== 'string') return null;
  const end = new Date(since).getTime() + ADVICE_WAIT_MS;
  return Number.isFinite(end) && end > now ? new Date(end) : null;
}

const AMOUNT =
  /(?<![\d:/])(?<!\blas\s)\b\d{2,}(?:[.,]\d{3})*\b(?![:/]\d|\s*(?:h\b|horas?|min|a\.?\s?m|p\.?\s?m))/i;

export function answersWithAmount(text: string): boolean {
  return AMOUNT.test(text);
}

export function takeoverEndsAt(
  lastHuman: { createdAt: Date },
  takeoverMs: number,
  now = Date.now(),
): Date | null {
  const end = lastHuman.createdAt.getTime() + takeoverMs;
  return end > now ? new Date(end) : null;
}

export const TEAM_ANSWER_RESUME_MS = 60 * 60 * 1000;

const TEAM_WORD_RULES =
  'Lo que dijo la persona del equipo manda sobre el catálogo: nombra el servicio como ella lo nombró y respeta su precio; nunca digas que no existe o no está en el catálogo, ni des otro precio o rango, ni propongas otro servicio. Si no logras identificarlo en el catálogo, no guardes nada y solo pregúntale qué día le queda bien para eso.';

export const TEAM_ANSWER_TURN = `[aviso del sistema: la persona del equipo le escribió en este chat (sus mensajes son los últimos) y la clienta todavía no ha escrito nada nuevo. Lo que escribas lo lee la clienta: no contestes a este aviso ni le hables a nadie del equipo. Decide según lo que escribió el equipo:
A) Recomendó un servicio o producto (con o sin precio), o dio un precio y en la conversación ya se habló de un servicio (aunque la clienta lo llamara distinto o tú dijeras que no lo había): escríbele ahora, sin saludar ni repetir todo lo que dijo el equipo, y ofrécele agendarlo o pedirlo preguntándole qué día le queda bien. Si hay precio, guárdalo antes con la herramienta del precio del equipo, si la tienes. ${TEAM_WORD_RULES}
B) Solo pidió una foto o un dato, dijo que va a revisar, se despidió, habló de otro tema, o dio un precio sin que se sepa de qué: responde solo ${NO_REPLY_MARKER}
Si ella había preguntado algo que nadie le ha contestado, respóndelo.]`;

export function isHandoffPause(context: Record<string, unknown>): boolean {
  const reason = context.botPauseReason;
  return typeof reason === 'string' && reason.startsWith('Traspaso:');
}

export const TEAM_ANSWER_NOTE =
  'La persona del equipo ya le respondió en este chat (su último mensaje está en el historial). Tómalo como dato cierto: si es un precio, es el precio de su servicio; guárdalo con la herramienta del precio del equipo si la tienes, no lo cuestiones ni lo compares con el rango y sigue agendando con ese precio, sin pasar el chat a una persona por eso. Si recomendó un servicio, usa el nombre que ella usó y nunca digas que no existe ni propongas otro.';

const HAIR_PHOTO_REQUEST =
  /\b(?:envi[ae]|enviame|envianos|manda|mandame|mandanos|comparte|compartenos|compartime|adjunta)\b[^.?!\n]{0,80}\bfotos?\b[^.?!\n]{0,80}\b(?:cabello|pelo)\b/;

export function asksForHairPhoto(text: string): boolean {
  const plain = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  return HAIR_PHOTO_REQUEST.test(plain);
}

export function photoRequestedRecently(
  context: Record<string, unknown>,
  now = Date.now(),
): boolean {
  const at = context[PHOTO_REQUESTED_KEY];
  if (typeof at !== 'string') return false;
  const time = new Date(at).getTime();
  return Number.isFinite(time) && now - time <= AWAITING_TEAM_MAX_MS;
}

export function asksToAwaitTeam(body: unknown): boolean {
  return (
    !!body &&
    typeof body === 'object' &&
    (body as Record<string, unknown>).awaitTeamAnswer === true &&
    (body as Record<string, unknown>).teamNotified !== false
  );
}
