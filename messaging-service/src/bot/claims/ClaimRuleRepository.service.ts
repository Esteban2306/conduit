import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { BotConfigService } from 'src/bot/config/BotConfigService';
import { PrismaService } from 'src/shared/prisma.service';
import { compileClaimRules } from './claim-evaluator';
import {
  ClaimRuleInput,
  storedRuleProblems,
  validateClaimRuleInput,
} from './claim-validation';
import type {
  ClaimRemedy,
  ClaimRule,
  CompiledClaimRule,
  EvidenceSpec,
} from './claim-types';

const CACHE_MS = 30_000;

type Row = Awaited<
  ReturnType<PrismaService['botClaimRule']['findMany']>
>[number];

export function toClaimRule(row: Row): ClaimRule {
  return {
    key: row.key,
    mode: row.mode,
    priority: row.priority,
    claimPatterns: row.claimPatterns as string[],
    denyPatterns: row.denyPatterns as string[],
    ignoreQuestions: row.ignoreQuestions,
    evidence: row.evidence as unknown as EvidenceSpec[],
    remedy: row.remedy as unknown as ClaimRemedy,
    version: row.version,
  };
}

/** Reglas "afirmación con evidencia" por bot, como datos validados y cacheados 30 s. */
@Injectable()
export class ClaimRuleRepository {
  private readonly cache = new Map<
    string,
    { at: number; rules: CompiledClaimRule[] }
  >();

  constructor(
    private readonly prisma: PrismaService,
    private readonly botConfigService: BotConfigService,
  ) {}

  /** Reglas compiladas para el turno. Una fila corrupta se omite: el seguro nunca tumba la respuesta. */
  async forBot(botConfigId: string): Promise<CompiledClaimRule[]> {
    const cached = this.cache.get(botConfigId);
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.rules;
    const rows = await this.prisma.botClaimRule.findMany({
      where: { botConfigId, mode: { not: 'OFF' } },
    });
    const rules: CompiledClaimRule[] = [];
    for (const row of rows) {
      try {
        if (storedRuleProblems(row).length > 0) continue;
        rules.push(...compileClaimRules([toClaimRule(row)]));
      } catch {
        continue;
      }
    }
    rules.sort((a, b) => a.rule.priority - b.rule.priority);
    this.cache.set(botConfigId, { at: Date.now(), rules });
    return rules;
  }

  invalidate(botConfigId: string): void {
    this.cache.delete(botConfigId);
  }

  async list(botId: string, tenantId: string) {
    await this.botConfigService.findOne(botId, tenantId);
    return this.prisma.botClaimRule.findMany({
      where: { botConfigId: botId },
      orderBy: [{ priority: 'asc' }, { key: 'asc' }],
    });
  }

  async get(botId: string, tenantId: string, key: string) {
    await this.botConfigService.findOne(botId, tenantId);
    const row = await this.prisma.botClaimRule.findUnique({
      where: { botConfigId_key: { botConfigId: botId, key } },
    });
    if (!row) throw new NotFoundException(`Regla "${key}" no existe`);
    return row;
  }

  async upsert(
    botId: string,
    tenantId: string,
    key: string,
    input: ClaimRuleInput,
  ) {
    await this.botConfigService.findOne(botId, tenantId);
    const tools = await this.prisma.toolDefinition.findMany({
      where: { botConfigId: botId, isActive: true },
      select: { name: true },
    });
    const problems = validateClaimRuleInput(
      key,
      input,
      new Set(tools.map((t) => t.name)),
    );
    if (problems.length > 0) throw new BadRequestException(problems);

    const data = {
      description: input.description ?? '',
      mode: input.mode ?? 'SHADOW',
      priority: input.priority ?? 100,
      claimPatterns: input.claimPatterns as Prisma.InputJsonValue,
      denyPatterns: (input.denyPatterns ?? []) as Prisma.InputJsonValue,
      ignoreQuestions: input.ignoreQuestions ?? true,
      evidence: input.evidence as Prisma.InputJsonValue,
      remedy: {
        ...input.remedy,
        onExhausted: input.remedy?.onExhausted ?? 'REPLACE',
      } as Prisma.InputJsonValue,
      notes: input.notes ?? null,
    };
    const row = await this.prisma.botClaimRule.upsert({
      where: { botConfigId_key: { botConfigId: botId, key } },
      create: { tenantId, botConfigId: botId, key, ...data },
      update: { ...data, version: { increment: 1 } },
    });
    this.invalidate(botId);
    return row;
  }

  async remove(botId: string, tenantId: string, key: string) {
    await this.get(botId, tenantId, key);
    await this.prisma.botClaimRule.delete({
      where: { botConfigId_key: { botConfigId: botId, key } },
    });
    this.invalidate(botId);
    return { deleted: key };
  }
}
