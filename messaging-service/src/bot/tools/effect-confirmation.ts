import { neutralizeReservedMarkers } from 'src/bot/conversation/reserved-markers';
import { cutAtSentence } from 'src/bot/router/reply-guard';
import { getByPath } from './json-path.util';

/**
 * Herramientas "de efecto": cuando salen bien, la confirmación para la clienta
 * la redacta el negocio (en el cuerpo de respuesta) y el servidor la entrega
 * tal cual. El modelo deja de ser quien afirma que algo quedó hecho. Conduit
 * no conoce ninguna herramienta ni ningún verbo del negocio: solo una ruta.
 */
export const MAX_CONFIRMATION_CHARS = 700;
export const MAX_CONFIRMATIONS_PER_TURN = 3;

export type ExtractedConfirmation =
  | { ok: true; text: string }
  | { ok: false; reason: 'MISSING' | 'NOT_TEXT' | 'EMPTY' };

export function sanitizeConfirmation(raw: string): string {
  const clean = neutralizeReservedMarkers(
    raw
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .replace(/\r\n?/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
  );
  return clean.length > MAX_CONFIRMATION_CHARS
    ? cutAtSentence(clean.slice(0, MAX_CONFIRMATION_CHARS))
    : clean;
}

export function extractConfirmation(
  body: unknown,
  path: string,
): ExtractedConfirmation {
  let value: unknown;
  try {
    value = getByPath(body, path);
  } catch {
    return { ok: false, reason: 'MISSING' };
  }
  if (value === undefined || value === null)
    return { ok: false, reason: 'MISSING' };
  if (typeof value !== 'string') return { ok: false, reason: 'NOT_TEXT' };
  const text = sanitizeConfirmation(value);
  return text === '' ? { ok: false, reason: 'EMPTY' } : { ok: true, text };
}

/** Copia del cuerpo sin la ruta (el modelo no ve la confirmación) y con una nota. */
export function modelViewWithout(
  body: unknown,
  path: string,
  note: string,
): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const parts = path.split('.');
  const root: Record<string, unknown> = {
    ...(body as Record<string, unknown>),
  };
  let node = root;
  for (const key of parts.slice(0, -1)) {
    const next = node[key];
    if (!next || typeof next !== 'object' || Array.isArray(next)) return body;
    node[key] = { ...(next as Record<string, unknown>) };
    node = node[key] as Record<string, unknown>;
  }
  delete node[parts[parts.length - 1]];
  root.sistemaConfirmaALaClienta = note;
  return root;
}

/**
 * Nota fija y agnóstica: el modelo sabe que el sistema confirma el hecho. Medido
 * con el modelo real, la versión corta ("no la repitas") se ignoraba: el bot
 * seguía abriendo con "Tu cita quedó reservada…" o repitiendo fecha y hora. Por
 * eso dice qué no escribir (que la acción quedó hecha y sus datos) y qué sí.
 */
export const EFFECT_MODEL_NOTE =
  'La acción se realizó y el sistema YA le envió a la clienta la confirmación completa, con sus datos. No escribas que quedó hecha ni repitas esos datos (qué, cuándo, dónde ni el estado); no abras con "Listo" ni con una frase de confirmación. Escribe solo lo que aún falta; si no falta nada, una despedida breve.';
