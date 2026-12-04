import { Injectable, Logger } from '@nestjs/common';
import type { RecordedOutcome } from 'src/bot/tools/tool-outcome';
import {
  claimedSentences,
  conversationTools,
  evaluateHits,
} from './claim-evaluator';
import type { ClaimVerdict } from './claim-types';
import { ClaimRuleRepository } from './ClaimRuleRepository.service';
import { EvidenceSource } from './EvidenceSource.service';

/**
 * Único punto que el router conoce del seguro "afirmación con evidencia":
 * carga las reglas del bot, reúne la evidencia y devuelve el veredicto.
 * Nunca lanza: si algo falla, el seguro se desactiva para ese turno.
 */
@Injectable()
export class ClaimGuardService {
  private readonly logger = new Logger(ClaimGuardService.name);

  constructor(
    private readonly rules: ClaimRuleRepository,
    private readonly evidence: EvidenceSource,
  ) {}

  async check(input: {
    botConfigId: string;
    conversationId: string;
    text: string;
    recorded: readonly RecordedOutcome[];
  }): Promise<ClaimVerdict> {
    try {
      const rules = await this.rules.forBot(input.botConfigId);
      if (rules.length === 0) return { ok: true, shadow: [] };
      const hits = claimedSentences(input.text, rules);
      if (hits.length === 0) return { ok: true, shadow: [] };
      const needed = conversationTools(hits);
      const snapshot = await this.evidence.snapshot({
        conversationId: input.conversationId,
        recorded: input.recorded,
        tools: needed.tools,
        withinMinutes: needed.withinMinutes,
      });
      return evaluateHits(hits, snapshot);
    } catch (error) {
      this.logger.error(
        `El seguro de afirmaciones falló y se omite este turno: ${error instanceof Error ? error.message : 'error'}`,
      );
      return { ok: true, shadow: [] };
    }
  }
}
