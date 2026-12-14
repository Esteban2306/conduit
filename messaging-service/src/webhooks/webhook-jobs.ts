/**
 * Id del job de una entrega. BullMQ ignora un `add` con un id que aún
 * conserva (un job fallido se guarda 7 días), así que cada reenvío manual
 * usa uno distinto.
 */
export function deliveryJobId(
  deliveryId: string,
  redeliveries: number = 0,
): string {
  return redeliveries > 0
    ? `wh-${deliveryId}-r${redeliveries}`
    : `wh-${deliveryId}`;
}

/** A qué reenvío pertenece un job (0 = el original). */
export function redeliveryOfJob(jobId: string | undefined): number {
  const match = /-r(\d+)$/.exec(jobId ?? '');
  return match ? Number(match[1]) : 0;
}
