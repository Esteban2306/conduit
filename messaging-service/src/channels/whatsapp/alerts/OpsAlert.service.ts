import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MessageOrchestrator } from 'src/core/orchestrator/MessageOrchestrator';
import { WebhookDispatcher } from 'src/webhooks/WebhookDispatcher';

export type OpsAlertKind = 'connection' | 'undelivered' | 'capacity';

interface Batch {
  tenantId: string;
  kind: OpsAlertKind;
  lines: Map<string, number>;
  timer?: NodeJS.Timeout;
}

const DIGEST_WINDOW_MS = 60_000;
const DEDUPE_MS = 10 * 60_000;
const TITLES: Record<OpsAlertKind, string> = {
  connection: 'WhatsApp: problema con la conexión',
  undelivered: 'WhatsApp: mensajes sin responder o respuestas sin entregar',
  capacity: 'Conduit: capacidad y salud del servicio',
};

/**
 * Avisos para el equipo por canales que no dependen de WhatsApp (que es lo
 * que puede estar caído): webhook `ops.alert` a los endpoints del tenant y
 * correo a OPS_ALERT_EMAILS. Los avisos de varias líneas se agrupan en un
 * solo mensaje; los críticos salen de inmediato y no se repiten en 10 min.
 */
@Injectable()
export class OpsAlertService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OpsAlertService.name);
  private readonly batches = new Map<string, Batch>();
  private readonly lastSent = new Map<string, number>();

  constructor(
    private readonly config: ConfigService,
    private readonly webhooks: WebhookDispatcher,
    private readonly orchestrator: MessageOrchestrator,
  ) {}

  onModuleInit(): void {
    if (!this.emails().length) {
      this.logger.warn(
        'OPS_ALERT_EMAILS está vacío: si la sesión de WhatsApp se cae, el aviso solo llegará por un webhook suscrito a ops.alert (o a ningún lado).',
      );
    }
  }

  /**
   * Envía un aviso de prueba ya mismo y dice por cuántos canales salió.
   * "emails" cuenta correos puestos en cola, no entregados.
   */
  async sendTest(
    tenantId: string,
    line: string,
  ): Promise<{ webhooks: number; emails: number }> {
    return this.deliver(tenantId, 'connection', [`[PRUEBA] ${line}`]);
  }

  /** Devuelve false si el aviso se descartó por repetido. */
  report(
    tenantId: string,
    kind: OpsAlertKind,
    line: string,
    options: {
      immediate?: boolean;
      dedupeKey?: string;
      dedupeMs?: number;
    } = {},
  ): boolean {
    const key = options.dedupeKey ?? `${kind}:${line}`;
    const last = this.lastSent.get(`${tenantId}:${key}`) ?? 0;
    if (
      options.immediate &&
      Date.now() - last < (options.dedupeMs ?? DEDUPE_MS)
    )
      return false;
    if (options.immediate) this.lastSent.set(`${tenantId}:${key}`, Date.now());

    const batchKey = `${tenantId}:${kind}`;
    let batch = this.batches.get(batchKey);
    if (!batch) {
      batch = { tenantId, kind, lines: new Map() };
      this.batches.set(batchKey, batch);
    }
    batch.lines.set(line, (batch.lines.get(line) ?? 0) + 1);

    if (options.immediate) {
      void this.flush(batchKey);
    } else if (!batch.timer) {
      batch.timer = setTimeout(
        () => void this.flush(batchKey),
        DIGEST_WINDOW_MS,
      );
      batch.timer.unref?.();
    }
    return true;
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([...this.batches.keys()].map((key) => this.flush(key)));
  }

  private async flush(batchKey: string): Promise<void> {
    const batch = this.batches.get(batchKey);
    if (!batch) return;
    this.batches.delete(batchKey);
    if (batch.timer) clearTimeout(batch.timer);

    const lines = [...batch.lines.entries()].map(([text, count]) =>
      count > 1 ? `${text} (x${count})` : text,
    );
    await this.deliver(batch.tenantId, batch.kind, lines);
  }

  private async deliver(
    tenantId: string,
    kind: OpsAlertKind,
    lines: string[],
  ): Promise<{ webhooks: number; emails: number }> {
    const subject = TITLES[kind];
    const body = `${subject}\n\n${lines.map((l) => `• ${l}`).join('\n')}`;

    const webhooks = await this.webhooks.dispatchSystem(tenantId, 'ops.alert', {
      kind,
      subject,
      lines,
    });
    const emails = await this.email(tenantId, subject, body);
    if (webhooks === 0 && emails === 0) {
      this.logger.error(
        `Aviso "${subject}" sin canal de entrega (sin webhook suscrito a ops.alert ni OPS_ALERT_EMAILS): ${lines.join(' | ')}`,
      );
    }
    return { webhooks, emails };
  }

  private emails(): string[] {
    return this.config.get<string[]>('alerts.opsEmails') ?? [];
  }

  private async email(
    tenantId: string,
    subject: string,
    body: string,
  ): Promise<number> {
    const addresses = this.emails();
    let sent = 0;
    for (const address of addresses) {
      try {
        await this.orchestrator.dispatch(tenantId, {
          recipient: { channel: 'EMAIL', address },
          template: { inline: { subject, body } },
          variables: {},
          options: { priority: 'high' },
        });
        sent++;
      } catch (error) {
        this.logger.error(
          `No fue posible enviar el correo de alerta a ${address}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return sent;
  }
}
