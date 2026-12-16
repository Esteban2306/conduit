import { normalizeText } from 'src/bot/intent/normalize';
import { ACK_EMOJIS, CORE, FILLER, squash } from './acknowledgement';

/**
 * Cierre de conversación: mensajes que despiden o dan por terminado el tema y
 * no piden nada ("eso es todo", "nos vemos", "bendiciones"). Amplía el acuse
 * de recibo de `acknowledgement.ts` sin cambiar su regla de oro: ante la duda
 * se responde, porque ignorar una respuesta real es peor que gastar una más.
 */
const CLOSING_CORE = new Set(
  [
    'todo',
    'luego',
    'pronto',
    'vemos',
    'bendiciones',
    'igualmente',
    'feliz',
    'cuidate',
    'cuidese',
    'atenta',
    'atento',
    'estare',
    'estaremos',
    'estes',
    'amable',
  ].map(squash),
);

const CLOSING_FILLER = new Set(
  [
    'es',
    'eso',
    'mas',
    'por',
    'ahora',
    'nos',
    'ahi',
    'que',
    'te',
    'quedo',
    'muy',
  ].map(squash),
);

/** Quien contesta esto a "¿algo más?" sí quiere algo más: nunca es un cierre. */
const AFFIRMING = new Set(['si', 'sii', 'claro', 'dale', 'vale'].map(squash));

/** A "¿algo más?" solo se ignora lo que dice que no hay más; un "ok" suelto se responde. */
const FAREWELL_OR_NEGATIVE = new Set(
  [
    'no',
    'nada',
    'todo',
    'gracias',
    'thanks',
    'ty',
    'bye',
    'adios',
    'chao',
    'ciao',
    'hasta',
    'bendiciones',
  ].map(squash),
);

const MAX_CLOSING_WORDS = 7;
const MAX_CLOSING_CHARS = 40;

/**
 * Despedidas con día u hora: solo valen completas. Sueltas, "mañana" o "el
 * viernes" junto a un "ok" confirman un horario y hay que responderlas.
 */
const DAY = '(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo|manana)';
const CLOSING_PHRASES: RegExp[] = [
  new RegExp(`^(?:ahi )?nos vemos(?: (?:el|este|pronto|luego))?(?: ${DAY})?$`),
  new RegExp(`^hasta (?:luego|pronto|${DAY})$`),
  /^feliz (?:dia|tarde|noche|semana|fin de semana)$/,
  /^(?:que )?(?:tengas|pases) (?:un |una )?(?:buen|buena|feliz|lindo|linda) (?:dia|tarde|noche|semana|fin de semana)$/,
  /^buen fin de semana$/,
];

/** Preguntas de cortesía del bot: no dejan nada abierto. */
const COURTESY_QUESTION =
  /\b(?:algo mas (?:en que|con que|que (?:te|le) pueda|que necesites)|necesitas algo mas|en que mas|alguna (?:otra )?(?:duda|pregunta|consulta|inquietud)|otra (?:duda|pregunta|consulta)|te puedo ayudar en algo mas)\b|^\s*algo mas\s*$/;

function sentencesOf(text: string): string[] {
  return text.split(/(?<=[.!?])\s+|\n+/).filter((s) => s.trim() !== '');
}

const courtesy = (sentence: string) =>
  COURTESY_QUESTION.test(normalizeText(sentence));

/** El último mensaje del bot dejó una pregunta real (no de cortesía). */
export function leavesRealQuestion(lastBotMessage: string | null): boolean {
  if (!lastBotMessage) return false;
  return sentencesOf(lastBotMessage).some(
    (sentence) => /[?¿]/.test(sentence) && !courtesy(sentence),
  );
}

function endsWithCourtesyQuestion(lastBotMessage: string | null): boolean {
  if (!lastBotMessage) return false;
  return sentencesOf(lastBotMessage).some(
    (sentence) => /[?¿]/.test(sentence) && courtesy(sentence),
  );
}

/**
 * ¿Es un cierre que no merece respuesta? Solo en una conversación en curso
 * (el bot ya habló), sin pregunta real abierta, sin números ni preguntas.
 */
export function isClosingMessage(
  text: string,
  lastBotMessage: string | null,
): boolean {
  if (!lastBotMessage || leavesRealQuestion(lastBotMessage)) return false;
  if (text.length > MAX_CLOSING_CHARS || /[?¿\d]/.test(text)) return false;

  const emojis = text.match(/\p{Extended_Pictographic}/gu) ?? [];
  if (emojis.some((emoji) => !ACK_EMOJIS.has(emoji))) return false;

  const normalized = normalizeText(text).replace(/\bde una\b/g, 'dale');
  const words = (normalized === '' ? [] : normalized.split(' ')).map(squash);
  if (words.length === 0) return emojis.length > 0;
  if (words.length > MAX_CLOSING_WORDS) return false;

  // "no es todo" y "eso no es todo" anuncian más, no cierran.
  if (words.includes('no') && (words.includes('es') || words.includes('eso'))) {
    return false;
  }

  const isAck = (w: string) => CORE.has(w) || FILLER.has(w);
  const byVocabulary =
    words.every(
      (w) => isAck(w) || CLOSING_CORE.has(w) || CLOSING_FILLER.has(w),
    ) && words.some((w) => CORE.has(w) || CLOSING_CORE.has(w));
  // "gracias, nos vemos el viernes": lo que sobra tras quitar los acuses.
  const rest = words.filter((w) => !isAck(w) || w === 'hasta').join(' ');
  const byPhrase = CLOSING_PHRASES.some((phrase) => phrase.test(rest));
  if (!byVocabulary && !byPhrase) return false;

  if (endsWithCourtesyQuestion(lastBotMessage)) {
    return (
      !words.some((w) => AFFIRMING.has(w)) &&
      words.some((w) => FAREWELL_OR_NEGATIVE.has(w))
    );
  }
  // "si no…" no es un cierre: suele ser el inicio de una condición.
  const polarity = words.filter((w) => w === 'si' || w === 'sii' || w === 'no');
  return !(polarity.length > 1 && new Set(polarity).size > 1);
}
