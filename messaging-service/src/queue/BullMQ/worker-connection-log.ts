import { Logger } from '@nestjs/common';
import type { Worker } from 'bullmq';
import { ThrottledErrorLog } from 'src/shared/throttled-error-log';

/**
 * Sin un listener de 'error', BullMQ imprime cada fallo de conexión en bruto.
 * Con Redis caído son decenas de líneas idénticas por minuto.
 */
export function logWorkerConnectionErrors(
  worker: Worker,
  logger: Logger,
  label: string,
): void {
  const errorLog = new ThrottledErrorLog(logger, `Redis (${label})`);
  worker.on('error', (err) => errorLog.error(err));
  worker.on('ready', () => errorLog.recovered());
}
