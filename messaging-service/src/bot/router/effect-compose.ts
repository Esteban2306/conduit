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
  return placeBlock(modelPart, block);
}
