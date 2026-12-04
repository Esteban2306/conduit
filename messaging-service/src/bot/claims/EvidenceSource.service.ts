import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/shared/prisma.service';
import type { RecordedOutcome } from 'src/bot/tools/tool-outcome';
import type { EvidenceSnapshot } from './claim-types';

/** Evidencia de acciones ya ocurridas: lo grabado en el turno y lo exitoso en la conversación. */
@Injectable()
export class EvidenceSource {
  constructor(private readonly prisma: PrismaService) {}

  /** Solo consulta la base si hace falta evidencia de conversación (`tools` no vacío). */
  async snapshot(input: {
    conversationId: string;
    recorded: readonly RecordedOutcome[];
    tools: string[];
    withinMinutes: number;
    now?: Date;
  }): Promise<EvidenceSnapshot> {
    const now = input.now ?? new Date();
    const turnSuccesses = new Set(
      input.recorded
        .filter((c) => c.outcome.kind === 'SUCCESS')
        .map((c) => c.tool),
    );
    const conversationSuccesses = new Map<string, Date>();
    const missing = input.tools.filter((t) => !turnSuccesses.has(t));
    if (missing.length > 0 && input.withinMinutes > 0) {
      const rows = await this.prisma.toolInvocation.findMany({
        where: {
          conversationId: input.conversationId,
          status: 'SUCCESS',
          createdAt: {
            gte: new Date(now.getTime() - input.withinMinutes * 60_000),
          },
          toolDefinition: { name: { in: missing } },
        },
        select: { createdAt: true, toolDefinition: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
      });
      for (const row of rows) {
        if (!conversationSuccesses.has(row.toolDefinition.name))
          conversationSuccesses.set(row.toolDefinition.name, row.createdAt);
      }
    }
    return { turnSuccesses, conversationSuccesses, now };
  }
}
