import type { WAMessage } from '@whiskeysockets/baileys';

/**
 * Qué significa para el bot un mensaje que la dueña o el equipo envía desde el
 * celular (`fromMe` que no es del bot).
 *
 * - `text`: contenido que se guarda como mensaje humano (texto, imagen,
 *   documento, audio). Es el comportamiento de siempre.
 * - `activity`: el equipo está atendiendo (sticker, video, ubicación, contacto,
 *   encuesta) pero no hay texto que guardar. Se registra como actividad sin
 *   crear un mensaje saliente: un OUTBOUND daría por respondida a la clienta.
 * - `none`: señal sin significado de atención (reacción, voto de encuesta,
 *   borrado/edición, ajustes). No cancela el turno de la clienta ni pausa.
 */
export type HumanMessageKind = 'text' | 'activity' | 'none';

export interface HumanMessageClassification {
  kind: HumanMessageKind;
  /** Nombre del tipo de contenido (para logs y métricas). */
  contentType: string;
  cancelsDebounce: boolean;
  marksActive: boolean;
  takeover: 'text' | 'activity' | null;
}

type Content = Record<string, unknown>;

const WRAPPERS = [
  'ephemeralMessage',
  'viewOnceMessage',
  'viewOnceMessageV2',
  'viewOnceMessageV2Extension',
  'documentWithCaptionMessage',
  'editedMessage',
] as const;

const TEXT_TYPES = [
  'conversation',
  'extendedTextMessage',
  'imageMessage',
  'documentMessage',
  'audioMessage',
] as const;

const ACTIVITY_TYPES = [
  'stickerMessage',
  'videoMessage',
  'ptvMessage',
  'locationMessage',
  'liveLocationMessage',
  'contactMessage',
  'contactsArrayMessage',
  'pollCreationMessage',
  'pollCreationMessageV2',
  'pollCreationMessageV3',
] as const;

const asContent = (value: unknown): Content | null =>
  value && typeof value === 'object' ? (value as Content) : null;

/** Desenvuelve los contenedores (efímero, ver una vez…) hasta el contenido real. */
export function unwrapContent(message: WAMessage): Content | null {
  let content = asContent(message.message);
  for (let depth = 0; content && depth < 5; depth++) {
    const wrapper = WRAPPERS.find((name) => asContent(content?.[name]));
    if (!wrapper) return content;
    content = asContent(asContent(content[wrapper])?.message);
  }
  return content;
}

/** ¿Es una edición, aunque venga dentro de un contenedor (efímero…)? */
function wrapsEdit(message: WAMessage): boolean {
  let content = asContent(message.message);
  for (let depth = 0; content && depth < 5; depth++) {
    if (content.editedMessage) return true;
    const wrapper = WRAPPERS.find((name) => asContent(content?.[name]));
    if (!wrapper) return false;
    content = asContent(asContent(content[wrapper])?.message);
  }
  return false;
}

export function classifyHumanMessage(
  message: WAMessage,
): HumanMessageClassification {
  const content = unwrapContent(message);
  const none = (contentType: string): HumanMessageClassification => ({
    kind: 'none',
    contentType,
    cancelsDebounce: false,
    marksActive: false,
    takeover: null,
  });
  if (!content) return none('empty');

  // Una edición lleva el texto nuevo dentro de `editedMessage`, pero quien edita
  // ya había escrito antes: no es un mensaje nuevo del equipo.
  if (wrapsEdit(message)) return none('edited');

  const text = TEXT_TYPES.find((type) => content[type] !== undefined);
  if (text) {
    return {
      kind: 'text',
      contentType: text,
      cancelsDebounce: true,
      marksActive: true,
      takeover: 'text',
    };
  }
  const activity = ACTIVITY_TYPES.find((type) => content[type] !== undefined);
  if (activity) {
    return {
      kind: 'activity',
      contentType: activity,
      cancelsDebounce: true,
      marksActive: true,
      takeover: 'activity',
    };
  }
  const known = Object.keys(content).find(
    (key) => content[key] !== undefined && key !== 'messageContextInfo',
  );
  return none(known ?? 'empty');
}
