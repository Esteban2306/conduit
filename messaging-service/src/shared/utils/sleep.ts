/** Espera `ms` milisegundos. Usa `setTimeout` en cada llamada, así que respeta los fake timers de Jest. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
