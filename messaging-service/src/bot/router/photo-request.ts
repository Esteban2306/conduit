import type { IntentRecord } from 'src/bot/intent/intent-types';
import { photoRequestedRecently } from './team-reply';

/**
 * Pedido de una foto por parte del bot ("envíame una foto de tu …"): la
 * estructura (verbo de envío, la palabra foto, el tema, ventanas de 80
 * caracteres) es de Conduit; el tema y el aviso al equipo los define cada bot
 * en su regla `rule.photo_request`.
 */
export interface PhotoRequestRule {
  /** Palabras del tema de la foto, ya sin tildes y en minúsculas. */
  subjects: string[];
  /** Aviso que recibe el equipo cuando llega la foto pedida. */
  notice: string;
}

/**
 * Respaldo neutro cuando el bot no tiene una regla `rule.photo_request`
 * activa: sin temas no se reconoce ningún pedido de foto (no se asume cuál
 * pide un negocio, y así tampoco se confunde con otras fotos como un
 * comprobante), y el aviso es genérico.
 */
export const DEFAULT_PHOTO_REQUEST: PhotoRequestRule = {
  subjects: [],
  notice:
    'El cliente envió la foto que le pidió el bot. Búscala en el chat y respóndele por ahí: el bot espera tu respuesta y, unos minutos después de tu último mensaje, sigue atendiendo con lo que le digas.',
};

const MAX_SUBJECTS = 6;
const SUBJECT_FORMAT = /^[a-z0-9]+(?: [a-z0-9]+){0,2}$/;
const MAX_SUBJECT_CHARS = 30;
const MAX_NOTICE_CHARS = 600;

export function plainText(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/** Normaliza como el texto que se compara; descarta lo que no sea palabras simples. */
export function sanitizeSubjects(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const word = plainText(item).replace(/\s+/g, ' ').trim();
    if (
      word.length > MAX_SUBJECT_CHARS ||
      !SUBJECT_FORMAT.test(word) ||
      out.includes(word)
    ) {
      continue;
    }
    out.push(word);
    if (out.length === MAX_SUBJECTS) break;
  }
  return out;
}

/** Lo que se rechaza al guardar la regla, para que nada se descarte en silencio al leerla. */
export function photoRequestRuleProblems(
  subjects: unknown,
  config: { reason?: unknown },
): string[] {
  const problems: string[] = [];
  if (!Array.isArray(subjects) || subjects.length === 0) {
    problems.push(
      'variants.subjects requerido: las palabras del tema de la foto',
    );
  } else if (sanitizeSubjects(subjects).length !== subjects.length) {
    problems.push(
      `variants.subjects: cada tema es de 1 a 3 palabras sin símbolos (hasta ${MAX_SUBJECT_CHARS} caracteres), sin repetidos y máximo ${MAX_SUBJECTS}`,
    );
  }
  if (
    typeof config.reason === 'string' &&
    config.reason.trim().length > MAX_NOTICE_CHARS
  ) {
    problems.push(`config.reason supera ${MAX_NOTICE_CHARS} caracteres`);
  }
  return problems;
}

export function photoRequestRuleFrom(
  record: Pick<IntentRecord, 'variants' | 'config'> | undefined,
): PhotoRequestRule {
  const subjects = sanitizeSubjects(record?.variants?.subjects);
  const reason =
    typeof record?.config?.reason === 'string'
      ? record.config.reason.trim()
      : '';
  return {
    subjects,
    notice:
      reason !== ''
        ? reason.slice(0, MAX_NOTICE_CHARS)
        : DEFAULT_PHOTO_REQUEST.notice,
  };
}

const SEND_VERBS =
  'envi[ae]|enviame|envianos|manda|mandame|mandanos|comparte|compartenos|compartime|adjunta';

// Sin temas no hay pedido de foto que reconocer: una expresión que nunca coincide.
const NEVER_MATCHES = /(?!)/;

export function photoRequestPattern(subjects: readonly string[]): RegExp {
  if (subjects.length === 0) return NEVER_MATCHES;
  const subject = subjects
    .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+'))
    .join('|');
  return new RegExp(
    String.raw`\b(?:${SEND_VERBS})\b[^.?!\n]{0,80}\bfotos?\b[^.?!\n]{0,80}\b(?:${subject})\b`,
  );
}

/**
 * Carga la regla del bot. Cualquier fallo (base no disponible, regla
 * inválida, dependencia ausente) deja el respaldo de siempre: nunca debe
 * romper un turno ni apagar el aviso al equipo.
 */
export async function loadPhotoRule(
  load: () => Promise<PhotoRequestRule | undefined>,
): Promise<PhotoRequestRule> {
  try {
    return (await load()) ?? DEFAULT_PHOTO_REQUEST;
  } catch {
    return DEFAULT_PHOTO_REQUEST;
  }
}

export function asksForPhotoRequest(
  text: string,
  rule: PhotoRequestRule = DEFAULT_PHOTO_REQUEST,
): boolean {
  return photoRequestPattern(rule.subjects).test(plainText(text));
}

/**
 * La clienta ya recibió el pedido de foto y no la ha enviado, y la respuesta
 * nueva se la pide otra vez. Es el bucle "mándame la foto" que nunca avisa al
 * equipo: pedirla de nuevo no avanza nada.
 */
export function repeatsPhotoRequest(
  reply: string,
  context: Record<string, unknown>,
  rule: PhotoRequestRule = DEFAULT_PHOTO_REQUEST,
  now = Date.now(),
): boolean {
  return (
    photoRequestedRecently(context, now) && asksForPhotoRequest(reply, rule)
  );
}

export const REPEATED_PHOTO_INSTRUCTION =
  'ATENCIÓN: ya le pediste la foto hace poco y todavía no la envió. No se la pidas otra vez. Si ya contó lo que necesita, avisa al equipo con la herramienta que corresponda y dile en una línea que le responden aquí; si preguntó otra cosa, respóndela.';
