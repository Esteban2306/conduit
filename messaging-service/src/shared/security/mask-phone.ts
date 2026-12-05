/**
 * Teléfono o JID para logs: deja solo los últimos 4 dígitos. Suficiente para
 * distinguir un chat al depurar sin dejar el número completo del cliente en
 * los registros del servidor.
 */
export function maskPhone(value: string | null | undefined): string {
  if (!value) return '***';
  const digits = value.replace(/\D/g, '');
  return digits.length <= 4 ? '***' : `***${digits.slice(-4)}`;
}
