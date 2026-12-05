/**
 * Cierre del bucle de herramientas, común a todos los proveedores.
 *
 * Antes, al agotar el tope de vueltas el proveedor devolvía un texto fijo que
 * prometía contacto humano ("Un miembro del equipo te contactará pronto"). Ese
 * texto no lo escribía el modelo y activaba la guarda de promesas, que forzaba
 * un traspaso real y pausaba el bot sin que nadie lo hubiera pedido.
 *
 * Ahora la última vuelta (la que antes se desperdiciaba: su petición de
 * herramientas se descartaba) se envía con las herramientas presentes pero sin
 * permiso para usarlas (`tool_choice: none`), así el modelo redacta una
 * respuesta real con lo que ya consultó. No se añaden llamadas ni se quitan
 * las definiciones de herramientas (el historial ya contiene bloques de
 * herramienta que la API exige poder interpretar).
 */

/**
 * Último recurso si el proveedor ignora la orden de no usar herramientas o la
 * respuesta final llega vacía. Neutro a propósito: no promete contacto humano,
 * no afirma que algo quedó hecho y pide a la clienta repetir su solicitud.
 */
export const TOOL_LOOP_FALLBACK_TEXT =
  'Todavía no alcancé a completar tu solicitud. ¿Me la confirmas de nuevo para continuar?';

/**
 * Aviso que acompaña la última vuelta. `tool_choice: none` solo prohíbe pedir
 * herramientas; medido con el modelo real, sin este aviso la respuesta puede
 * llegar vacía. Es genérico (no nombra negocio ni herramientas).
 */
export const FINAL_ROUND_NOTE =
  '[Aviso del sistema] Ya no puedes usar más herramientas en este turno. Responde ahora a la clienta con lo que ya consultaste: dile con claridad qué encontraste y qué falta, o pregúntale lo que necesites. No afirmes que algo quedó hecho si no lo ejecutaste.';

/** La vuelta en la que ya no se permite pedir herramientas. */
export function isFinalToolRound(
  iteration: number,
  maxIterations: number,
): boolean {
  return iteration >= maxIterations;
}

/** Campos del resultado cuando se usó el texto neutro de respaldo. */
export const FALLBACK_FIELDS = {
  content: TOOL_LOOP_FALLBACK_TEXT,
  toolLoopExhausted: true,
  toolLoopFallback: true,
} as const;

/**
 * Contenido y banderas del resultado según la vuelta. Solo en la última vuelta
 * y habiendo usado herramientas: `toolLoopExhausted` indica que se llegó al
 * tope (no que la respuesta fuera recortada) y una respuesta vacía se
 * sustituye por el texto neutro, marcado con `toolLoopFallback` para que nadie
 * tenga que comparar textos.
 */
export function closeFinalRound(
  finalRound: boolean,
  text: string,
  toolsExecuted: number,
):
  | { content: string }
  | { content: string; toolLoopExhausted: true }
  | typeof FALLBACK_FIELDS {
  if (!finalRound || toolsExecuted === 0) return { content: text };
  if (text.trim() === '') return FALLBACK_FIELDS;
  return { content: text, toolLoopExhausted: true };
}
