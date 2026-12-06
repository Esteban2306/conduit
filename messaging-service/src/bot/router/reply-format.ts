/**
 * Pulido de formato de la respuesta del bot antes de partirla en burbujas.
 * Son arreglos mecánicos (no cambian lo que dice, solo cómo se ve en WhatsApp):
 *
 *  - Markdown de otros chats (`**x**`, `# título`, `- item`) a WhatsApp.
 *  - Horas sin cero a la izquierda ("8:00 a. m.", no "08:00 a. m.").
 *  - Fecha y hora en negritas pegadas ("*Sábado 5* a las *7:00*") en una sola.
 *  - Sin punto suelto detrás de un emoji.
 *  - La pregunta que cierra, en su propio párrafo (su propia burbuja).
 *  - Un párrafo largo de tres o más oraciones, en dos.
 */

const SENTENCE_END = /(?<=[.!?…])\s+(?=[A-ZÁÉÍÓÚÑ¿¡])/u;
const LONG_PARAGRAPH = 240;
const MIN_BEFORE_QUESTION = 40;

function toWhatsappMarkdown(text: string): string {
  return text
    .replace(/\*\*([^*\n]+)\*\*/g, '*$1*')
    .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
    .replace(/^[ \t]*[-–][ \t]+(?=\S)/gm, '• ')
    .replace(/^[ \t]*\*[ \t]+(?=\S)/gm, '• ');
}

/** "…hidratación 🌿." termina con un punto suelto detrás del emoji. */
function dropDotAfterEmoji(text: string): string {
  return text.replace(/(\p{Extended_Pictographic}\uFE0F?)\.(?=\s|$)/gu, '$1');
}

function trimHourZero(text: string): string {
  return text.replace(/\b0([1-9]):([0-5]\d)(?=\s?[ap]\.\s?m\.)/gi, '$1:$2');
}

/** Solo fecha + hora ("*Sábado 5* a las *7:00*"): una lista con comas no se toca. */
const BOLD_JOINER = /\*([^*\n]+)\*(\s+(?:a las|a la|de|del)\s+)\*([^*\n]+)\*/;

function mergeAdjacentBold(text: string): string {
  let current = text;
  for (let i = 0; i < 6 && BOLD_JOINER.test(current); i++) {
    current = current.replace(BOLD_JOINER, '*$1$2$3*');
  }
  return current;
}

/** Separa la pregunta final si va pegada a varias oraciones. */
function splitClosingQuestion(paragraph: string): string[] {
  if (paragraph.includes('\n')) return [paragraph];
  const at = paragraph.lastIndexOf('¿');
  if (at < MIN_BEFORE_QUESTION) return [paragraph];
  const head = paragraph.slice(0, at).trimEnd();
  const tail = paragraph.slice(at);
  const endsSentence =
    /[.!…)*]$/.test(head) || /\p{Extended_Pictographic}$/u.test(head);
  const tailIsOneQuestion = (tail.match(/\?/g) ?? []).length === 1;
  if (!endsSentence || !tailIsOneQuestion) return [paragraph];
  return [head, tail];
}

/** Parte un párrafo largo en dos, en la frontera de oración más cercana al medio. */
function splitLongParagraph(paragraph: string): string[] {
  if (paragraph.includes('\n') || paragraph.length <= LONG_PARAGRAPH) {
    return [paragraph];
  }
  const sentences = paragraph.split(SENTENCE_END);
  if (sentences.length < 3) return [paragraph];
  let best = -1;
  let bestGap = Infinity;
  let sum = 0;
  for (let i = 0; i < sentences.length - 1; i++) {
    sum += sentences[i].length + 1;
    const gap = Math.abs(sum - paragraph.length / 2);
    if (gap < bestGap) {
      bestGap = gap;
      best = i;
    }
  }
  if (best < 0) return [paragraph];
  return [
    sentences.slice(0, best + 1).join(' '),
    sentences.slice(best + 1).join(' '),
  ];
}

export function polishReply(text: string): string {
  const base = dropDotAfterEmoji(
    mergeAdjacentBold(trimHourZero(toWhatsappMarkdown(text))),
  )
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const paragraphs = base.split(/\n\s*\n/);
  const last = paragraphs.length - 1;
  return paragraphs
    .flatMap((paragraph, index) => {
      const pieces = splitLongParagraph(paragraph);
      if (index !== last) return pieces;
      const tail = pieces[pieces.length - 1];
      return [...pieces.slice(0, -1), ...splitClosingQuestion(tail)];
    })
    .join('\n\n');
}
