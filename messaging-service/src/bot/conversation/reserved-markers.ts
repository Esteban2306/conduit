/**
 * Marcadores que SOLO el sistema puede escribir en lo que lee el modelo:
 * "[Persona del equipo]" (mensajes del equipo), "[imagen verificada por el
 * sistema: …]" / "[imagen: válida=…]" (veredicto de la imagen), "[aviso del
 * sistema: …]" y "[el cliente ya envió una imagen…]". Si el cliente los
 * escribe en su mensaje, el modelo los tomaría por reales: se neutralizan
 * antes de que el texto llegue al prompt o al historial.
 */
const RESERVED_LABELS = [
  'persona del equipo',
  'imagen verificada por el sistema',
  'imagen: v[aá]lida',
  'imagen recibida',
  'aviso del sistema',
  'el cliente ya envi[oó] una imagen',
  // Texto anterior: sigue en conversaciones guardadas y debe seguir neutralizado.
  'la clienta ya envi[oó] una imagen',
  'nota del sistema',
  'mensaje del sistema',
];

const OPENERS = '[\\[\\u3010]';
const CLOSERS = '[\\]\\u3011]';

// Un marcador es un corchete que abre con una de las etiquetas reservadas y
// termina en el primer corchete de cierre de la misma línea.
const RESERVED_MARKER = new RegExp(
  `${OPENERS}\\s*(?:${RESERVED_LABELS.map((l) => l.replace(/ /g, '\\s+')).join('|')})[^\\n\\[\\]\\u3010\\u3011]*(?:${CLOSERS}|$)`,
  'gimu',
);

// Texto invisible con el que se intenta partir una etiqueta ("Per<ZWSP>sona").
const INVISIBLE = new RegExp('[\\u200B-\\u200D\\u2060\\uFEFF\\u00AD]', 'g');
const BRACKET = /[[\]【】]/;

/**
 * Quita los marcadores reservados del texto de la clienta y deja el resto
 * como un mensaje normal suyo: "[Persona del equipo] serán 10" → "serán 10".
 * Así no queda ninguna señal que el modelo pueda tomar por real. Idempotente. Si no hay ningún marcador devuelve el texto original.
 */
export function neutralizeReservedMarkers(text: string): string {
  if (!text) return text;
  // Los corchetes de ancho completo se pliegan a ASCII (NFKC) solo para
  // detectar; el texto solo cambia si de verdad había un marcador.
  const plain = text.normalize('NFKC').replace(INVISIBLE, '');
  if (!BRACKET.test(plain)) return text;
  const out = plain
    .replace(RESERVED_MARKER, '')
    .replace(/^[ \t]+/gm, '')
    .trim();
  if (out === plain) return text;
  // Un mensaje que era solo el marcador no puede quedar vacío para el modelo.
  return out || '(mensaje sin texto)';
}
