import { Module } from '@nestjs/common';
import { PromptEngine } from './PromptEngine';
import { PromptService } from './Prompt.service';
import { PromptController } from './Prompt.controller';
import { TemplateRepository } from './repositories/TemplateRepository';
import { SettingsRepository } from './repositories/SettingsRepository';
import { VariableResolver } from './VariableResolver';
import { ContextBuilder } from './ContextBuilder';
import { PromptRenderer } from './PromptRenderer';
import { PrismaService } from 'src/shared/prisma.service';
import { KnowledgeAssembler } from 'src/bot/knowledge/KnowledgeAssembler';
import { ExternalDataModule } from 'src/external/ExternalData.module';
import { BotConfigModule } from 'src/bot/config/BotConfig.module';
import { AuthModule } from 'src/auth/auth.module';

@Module({
  imports: [ExternalDataModule, BotConfigModule, AuthModule],
  controllers: [PromptController],
  providers: [
    PrismaService,
    TemplateRepository,
    SettingsRepository,
    VariableResolver,
    ContextBuilder,
    PromptRenderer,
    PromptEngine,
    PromptService,
    KnowledgeAssembler,
  ],
  exports: [PromptEngine, KnowledgeAssembler],
})
export class PromptModule {}
