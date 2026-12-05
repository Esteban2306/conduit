import { RequireScope } from 'src/auth/api/api-key-scopes';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiAuthGuard } from 'src/auth/guards/api-auth.guard';
import { CurrentUser } from 'src/auth/decorators/current-user.decorator';
import type { JwtPayload } from 'src/auth/types/jwt.types';
import { BotConfigService } from 'src/bot/config/BotConfigService';
import {
  claimedSentences,
  compileClaimRules,
  evaluateHits,
} from './claim-evaluator';
import type { ClaimRuleInput } from './claim-validation';
import {
  ClaimRuleRepository,
  toClaimRule,
} from './ClaimRuleRepository.service';

const MAX_TEST_TEXT_CHARS = 4000;

@UseGuards(ApiAuthGuard)
@RequireScope('bot:admin')
@Controller('bots/:botId/claim-rules')
export class ClaimRuleController {
  constructor(
    private readonly rules: ClaimRuleRepository,
    private readonly botConfigService: BotConfigService,
  ) {}

  @Get()
  list(@Param('botId') botId: string, @CurrentUser() user: JwtPayload) {
    return this.rules.list(botId, user.tenantId);
  }

  /** Prueba las reglas del bot sobre un texto y las herramientas que "tuvieron éxito", sin enviar nada. */
  @Post('test')
  async test(
    @Param('botId') botId: string,
    @Body() body: { text: string; turnTools?: string[] },
    @CurrentUser() user: JwtPayload,
  ) {
    if (
      typeof body?.text !== 'string' ||
      body.text.length > MAX_TEST_TEXT_CHARS ||
      (body.turnTools !== undefined &&
        (!Array.isArray(body.turnTools) ||
          body.turnTools.length > 50 ||
          body.turnTools.some((t) => typeof t !== 'string')))
    ) {
      throw new BadRequestException(
        `text (hasta ${MAX_TEST_TEXT_CHARS} caracteres) es obligatorio y turnTools debe ser una lista de nombres`,
      );
    }
    const rows = await this.rules.list(botId, user.tenantId);
    const compiled = compileClaimRules(rows.map(toClaimRule));
    const hits = claimedSentences(body.text, compiled);
    const verdict = evaluateHits(hits, {
      turnSuccesses: new Set(body.turnTools ?? []),
      conversationSuccesses: new Map(),
      now: new Date(),
    });
    return {
      matched: hits.map((h) => ({
        rule: h.compiled.rule.key,
        sentence: h.sentence,
      })),
      ok: verdict.ok,
      violation: verdict.ok ? null : verdict.violation,
      shadow: verdict.shadow,
    };
  }

  @Get(':key')
  get(
    @Param('botId') botId: string,
    @Param('key') key: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.rules.get(botId, user.tenantId, key);
  }

  @Put(':key')
  upsert(
    @Param('botId') botId: string,
    @Param('key') key: string,
    @Body() body: ClaimRuleInput,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.rules.upsert(botId, user.tenantId, key, body);
  }

  @Delete(':key')
  remove(
    @Param('botId') botId: string,
    @Param('key') key: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.rules.remove(botId, user.tenantId, key);
  }
}
