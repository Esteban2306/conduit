import type { IntentRecord } from 'src/bot/intent/intent-types';
import { normalizeText } from 'src/bot/intent/normalize';

/**
 * Vocabulario del negocio de cada bot (regla `rule.business_vocabulary`):
 * las palabras que distinguen un mensaje "del negocio" de una charla personal,
 * y la lista de temas que el bot menciona en sus instrucciones. La estructura
 * (qué hacer con un mensaje del negocio) es de Conduit; las palabras son del bot.
 */
export interface BusinessVocabulary {
  /** Palabras o raíces (`agend*`) ya sin tildes y en minúsculas. */
  words: string[];
  /** Temas del negocio en una frase, para las instrucciones al modelo. */
  topics: string;
}

/** Respaldo neutro: sirve a cualquier sector y no menciona ningún negocio concreto. */
export const DEFAULT_VOCABULARY: BusinessVocabulary = {
  words: [],
  topics: 'servicios, productos, precios u horarios',
};

export const MAX_WORDS = 40;
const MAX_WORD_CHARS = 24;
const MAX_TOPICS_CHARS = 200;
const WORD_FORMAT = /^[a-z0-9]+\*?$/;

export function sanitizeVocabularyWords(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const word = item
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();
    if (
      word.length > MAX_WORD_CHARS ||
      !WORD_FORMAT.test(word) ||
      normalizeText(word.replace('*', '')) !== word.replace('*', '') ||
      out.includes(word)
    ) {
      continue;
    }
    out.push(word);
    if (out.length === MAX_WORDS) break;
  }
  return out;
}

/** Lo que se rechaza al guardar la regla, para que nada se descarte en silencio al leerla. */
export function vocabularyRuleProblems(
  words: unknown,
  config: { reason?: unknown },
): string[] {
  const problems: string[] = [];
  if (!Array.isArray(words) || words.length === 0) {
    problems.push(
      'variants.words requerido: las palabras del negocio (raíces con * al final)',
    );
  } else if (sanitizeVocabularyWords(words).length !== words.length) {
    problems.push(
      `variants.words: cada palabra va sin espacios ni símbolos (hasta ${MAX_WORD_CHARS} caracteres, * solo al final), sin repetidas y máximo ${MAX_WORDS}`,
    );
  }
  const topics = config.reason;
  if (topics !== undefined && topics !== null) {
    if (typeof topics !== 'string' || topics.trim().length > MAX_TOPICS_CHARS) {
      problems.push(
        `config.reason (los temas del negocio) es texto de hasta ${MAX_TOPICS_CHARS} caracteres`,
      );
    }
  }
  return problems;
}

export function vocabularyFrom(
  record: Pick<IntentRecord, 'variants' | 'config' | 'mode'> | undefined,
): BusinessVocabulary {
  // Como las demás reglas: nace en SOMBRA y solo actúa en ACTIVO.
  if (record?.mode !== 'ACTIVE') return DEFAULT_VOCABULARY;
  const topics =
    typeof record.config?.reason === 'string'
      ? record.config.reason.trim().slice(0, MAX_TOPICS_CHARS)
      : '';
  return {
    words: sanitizeVocabularyWords(record.variants?.words),
    topics: topics !== '' ? topics : DEFAULT_VOCABULARY.topics,
  };
}

/** Cualquier fallo al leer la regla deja el respaldo neutro: nunca rompe un turno. */
export async function loadVocabulary(
  load: () => Promise<BusinessVocabulary | undefined>,
): Promise<BusinessVocabulary> {
  try {
    return (await load()) ?? DEFAULT_VOCABULARY;
  } catch {
    return DEFAULT_VOCABULARY;
  }
}

/** Palabras comunes a cualquier negocio que vende o agenda algo. */
const COMMON_REQUEST =
  'precio|precios|cuanto (?:cuesta|vale|es)|costo|servicio|servicios|producto\\w*|promoci\\w*|disponib\\w*|agend\\w*|reserv\\w*|reagend\\w*';
const COMMON_QUIET =
  'precio|precios|valor|cuanto|costo|cuesta|horario|horarios|servicio|servicios|producto\\w*|promoci\\w*|disponib\\w*|agend\\w*|reserv\\w*|reagend\\w*|cancel\\w*';
const TIME_WORDS =
  'hoy|manana|lunes|martes|miercoles|jueves|viernes|sabado|domingo|semana|hora|dia';

function own(words: readonly string[]): string {
  return words
    .map((w) => (w.endsWith('*') ? `${w.slice(0, -1)}\\w*` : w))
    .join('|');
}

function join(...parts: string[]): string {
  return parts.filter((p) => p !== '').join('|');
}

/** ¿Pide algo del negocio (reservar, precio, producto…)? */
export function matchesBusinessRequest(
  text: string,
  vocabulary: BusinessVocabulary = DEFAULT_VOCABULARY,
): boolean {
  return new RegExp(
    String.raw`\b(?:${join(COMMON_REQUEST, own(vocabulary.words))})\b`,
  ).test(normalizeText(text));
}

/** Versión amplia para un chat ya traspasado: incluye días y horas ("a las 7 está bien"). */
export function matchesQuietBusiness(
  text: string,
  vocabulary: BusinessVocabulary = DEFAULT_VOCABULARY,
): boolean {
  return new RegExp(
    String.raw`\b(?:${join(COMMON_QUIET, TIME_WORDS, own(vocabulary.words))})\b|\b(?:a las|las|a la) \d{1,2}\b|\b\d{1,2}(?::\d{2})?\s*(?:am|pm|a m|p m)\b`,
  ).test(normalizeText(text));
}
