/**
 * Mantiene viva una reserva (lease) mientras el trabajo dura más que su plazo.
 * Sin esto, un turno largo pierde el lock a los 120 s y otra instancia podría
 * tomarlo y contestar la misma conversación por segunda vez.
 *
 * `renew` devuelve false cuando otro dueño ya tiene el lock; en ese caso se
 * avisa una vez con `onLost` y se deja de renovar.
 */
export function startLeaseHeartbeat(
  renew: () => Promise<boolean>,
  intervalMs: number,
  onLost: () => void,
): () => void {
  let stopped = false;
  const timer = setInterval(() => {
    renew()
      .then((held) => {
        if (held || stopped) return;
        stopped = true;
        clearInterval(timer);
        onLost();
      })
      .catch(() => {
        // Un fallo transitorio de la base no cuenta como lock perdido: se reintenta.
      });
  }, intervalMs);
  timer.unref?.();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
