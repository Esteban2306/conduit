/**
 * Mantiene viva una reserva (lease) mientras el trabajo dura más que su plazo.
 * Sin esto, un turno largo pierde el lock a los 120 s y otra instancia podría
 * tomarlo y contestar la misma conversación por segunda vez.
 *
 * `renew` devuelve false cuando otro dueño ya tiene el lock; en ese caso se
 * avisa una vez con `onLost` y se deja de renovar.
 */
/**
 * Estado de la reserva visible para quien trabaja bajo ella (herramientas y
 * envíos). Se considera perdida si otro dueño la tomó o si no se pudo renovar
 * en todo su plazo (la base caída también la deja expirar).
 */
export class LeaseState {
  private taken = false;
  private lastRenewAt: number;

  constructor(
    private readonly leaseMs = 120_000,
    now = Date.now(),
  ) {
    this.lastRenewAt = now;
  }

  renewed(now = Date.now()): void {
    this.lastRenewAt = now;
  }

  takenByOther(): void {
    this.taken = true;
  }

  isLost(now = Date.now()): boolean {
    return this.taken || now - this.lastRenewAt >= this.leaseMs;
  }
}

export function startLeaseHeartbeat(
  renew: () => Promise<boolean>,
  intervalMs: number,
  onLost: () => void,
  lease?: LeaseState,
): () => void {
  let stopped = false;
  const timer = setInterval(() => {
    renew()
      .then((held) => {
        if (held) {
          lease?.renewed();
          return;
        }
        if (stopped) return;
        stopped = true;
        lease?.takenByOther();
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
