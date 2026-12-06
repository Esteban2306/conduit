import { placeBlock } from './notice-coverage';

/**
 * Compone lo que ve la clienta cuando hubo efectos con confirmación del
 * negocio: la confirmación va primero (tras la burbuja de saludo, si la hay) y
 * luego lo que escribió el modelo (el siguiente paso). Nunca decide por
 * cobertura difusa: una confirmación de un hecho real no se omite.
 */
export function composeWithEffects(
  modelPart: string,
  confirmations: ReadonlyArray<{ text: string }>,
): string {
  if (confirmations.length === 0) return modelPart;
  const block = confirmations.map((c) => c.text).join('\n\n');
  return placeBlock(dropRestatements(modelPart), block);
}

const UNIT_END =
  /(?<=[.!?…])\s+|(?<=\p{Extended_Pictographic}\uFE0F?)\s+(?=[A-ZÁÉÍÓÚÑ¡¿])/u;
const MAX_RESTATEMENT_CHARS = 180;
/** Dice que la cita quedó hecha o cambiada ("quedó movida", "se reagendó"). */
const SAYS_DONE =
  /\b(qued(?:ó|aron|a)\s+(?:\w+\s+){0,2}(?:reservad|reagendad|agendad|apartad|movid|cancelad|confirmad)|se\s+(?:movió|reagendó|agendó|reservó|canceló)|ya\s+te\s+(?:envi|mand)[eé]\s+la\s+confirmación)/i;
/** Lo que aún falta por decir: nunca se descarta. */
const HAS_NEXT_STEP =
  /[?¿$]|anticipo|abono|comprobante|nequi|transferencia|pago/i;

/**
 * La confirmación del hecho ya la entrega el servidor. Si el modelo, aun así,
 * vuelve a decir que quedó hecho ("Listo 🌿 Tu cita quedó movida…"), esa frase
 * sobra. Conservador: solo se quita una oración corta que afirma el hecho y
 * que no lleva pregunta, monto ni siguiente paso; el resto del texto se queda.
 */
export function dropRestatements(modelPart: string): string {
  const kept = modelPart
    .split(/\n\s*\n/)
    .map((paragraph) => {
      if (paragraph.includes('\n')) return paragraph;
      return paragraph
        .split(UNIT_END)
        .filter(
          (unit) =>
            !(
              unit.length <= MAX_RESTATEMENT_CHARS &&
              SAYS_DONE.test(unit) &&
              !HAS_NEXT_STEP.test(unit)
            ),
        )
        .join(' ')
        .trim();
    })
    .filter((paragraph) => paragraph !== '');
  return kept.join('\n\n');
}
