import { WebhookModule } from 'src/webhooks/webhook.module';
import { Module } from '@nestjs/common';
import { BotConfigModule } from './config/BotConfig.module';
import { AiModelSelectorService } from './ai/AiModelSelectorService';
import { AiProviderFactory } from './ai/AiProviderFactory';
import { AiOrchestrator } from './ai/AiOrchestrator';
import { AiModelController } from './ai/AiModel.controller';
import { AnthropicProvider } from './ai/providers/AnthropicProvider';
import { OpenAIProvider } from './ai/providers/OpenAIProvider';
import { GeminiProvider } from './ai/providers/GeminiProvider';
import { GroqProvider } from './ai/providers/GroqProvider';
import { MistralProvider } from './ai/providers/MistralProvider';
import { CustomProvider } from './ai/providers/CustomProvider';
import { ConversationService } from './conversation/ConversationService';
import { ConversationSummarizer } from './conversation/ConversationSummarizer';
import { ProactiveMessageRecorder } from './conversation/ProactiveMessageRecorder';
import { BotRouter } from './router/BotRouter';
import { ChannelBridge } from './router/channel-bridge';
import { ImageTurnService } from './router/ImageTurnService';
import { TurnProcessor } from './router/TurnProcessor';
import { RETAINED_IMAGES, RetainedImages } from './router/retained-images';
import { ImageAnalysisService } from './ai/ImageAnalysisService';
import { AudioTranscriptionService } from './ai/AudioTranscriptionService';
import { LegacyImageUsageService } from './ai/LegacyImageUsage.service';
import { LegacyImageUsageController } from './ai/LegacyImageUsage.controller';
import { SpecialistRuntime } from './specialists/SpecialistRuntime';
import { VerificationLedger } from './specialists/VerificationLedger';
import { GroundingResolver } from './specialists/GroundingResolver';
import { SpecialistAdminService } from './specialists/admin/SpecialistAdminService';
import { SpecialistController } from './specialists/admin/Specialist.controller';
import { SpecialistModelService } from './specialists/admin/SpecialistModelService';
import { SpecialistModelController } from './specialists/admin/SpecialistModel.controller';
import { SpecialistBindingService } from './specialists/admin/SpecialistBindingService';
import { SpecialistBindingController } from './specialists/admin/SpecialistBinding.controller';
import { SpecialistVerificationService } from './specialists/admin/SpecialistVerificationService';
import { SpecialistMetricsService } from './specialists/admin/SpecialistMetricsService';
import { SpecialistVerificationController } from './specialists/admin/SpecialistVerification.controller';
import { MessageDebouncer } from './router/MessageDebouncer';
import { TURN_SCHEDULER } from './router/turn-scheduler';
import { QueueTurnScheduler } from './router/QueueTurnScheduler';
import { BotTurnWorker } from './router/BotTurnWorker';
import { ConfigService } from '@nestjs/config';
import { RedisService } from 'src/shared/redis';
import { ReplyMetricsService } from './router/reply-metrics.service';
import { BotMetricsController } from './router/BotMetrics.controller';
import { HumanPresenceService } from './presence/HumanPresence.service';
import { ImagePrefetchService } from './router/ImagePrefetch.service';
import { OpenRouterProvider } from './ai/providers/OpenRouterProvider';
import { PromptModule } from './prompt/Prompt.module';
import { ToolDefinitionService } from './tools/ToolDefinitionService';
import { ToolExecutorService } from './tools/ToolExecutor.service';
import { HandoffService } from './handoff/Handoff.service';
import { HardRulesService } from './intent/HardRules.service';
import { IntentAiClassifier } from './intent/IntentAiClassifier';
import { IntentRepository } from './intent/IntentRepository.service';
import { IntentHandler } from './intent/IntentHandler';
import { IntentResolver } from './intent/IntentResolver';
import { IntentMetricsService } from './intent/intent-metrics.service';
import { IntentController } from './intent/Intent.controller';
import { ClaimRuleController } from './claims/Claim.controller';
import { ClaimRuleRepository } from './claims/ClaimRuleRepository.service';
import { ClaimGuardService } from './claims/ClaimGuard.service';
import { EvidenceSource } from './claims/EvidenceSource.service';
import { AiOutageDigestService } from './tools/AiOutageDigest.service';
import { BotEscalationService } from './tools/BotEscalation.service';
import { SecurityModule } from 'src/shared/security/security.module';
import { WhatsAppContactModule } from 'src/shared/whatsapp/contacts/whatsapp-contact.module';
import { OrchestratorModule } from 'src/core/orchestrator/orchestrator.module';
import { AiErrorClassifier } from './ai/AiErrorClassifier';
import { ToolDefinitionController } from './tools/ToolDefinition.controller';
import { ConversationAdminController } from './admin/ConversationAdmin.controller';
import { MutedContactsController } from './mute/MutedContacts.controller';
import { MutedContactService } from './mute/MutedContact.service';
import { SystemPauseController } from './pause/SystemPause.controller';
import { SystemPauseService } from './pause/SystemPause.service';

@Module({
  imports: [
    BotConfigModule,
    PromptModule,
    SecurityModule,
    OrchestratorModule,
    WhatsAppContactModule,
    WebhookModule,
  ],
  controllers: [
    BotMetricsController,
    AiModelController,
    ToolDefinitionController,
    ConversationAdminController,
    MutedContactsController,
    IntentController,
    ClaimRuleController,
    SystemPauseController,
    SpecialistController,
    SpecialistModelController,
    SpecialistBindingController,
    SpecialistVerificationController,
    LegacyImageUsageController,
  ],
  providers: [
    MutedContactService,
    SystemPauseService,
    ConversationService,
    ConversationSummarizer,
    ProactiveMessageRecorder,
    BotRouter,
    ChannelBridge,
    ImageTurnService,
    TurnProcessor,
    {
      provide: RETAINED_IMAGES,
      useFactory: () => new RetainedImages(),
    },
    AiModelSelectorService,
    AiProviderFactory,
    AiOrchestrator,
    AnthropicProvider,
    OpenAIProvider,
    GeminiProvider,
    GroqProvider,
    OpenRouterProvider,
    MistralProvider,
    CustomProvider,
    ImageAnalysisService,
    AudioTranscriptionService,
    LegacyImageUsageService,
    SpecialistRuntime,
    VerificationLedger,
    GroundingResolver,
    SpecialistAdminService,
    SpecialistModelService,
    SpecialistBindingService,
    SpecialistVerificationService,
    SpecialistMetricsService,
    MessageDebouncer,
    // La cola de turnos solo existe si BOT_TURNS_QUEUE_ENABLED=true; apagada,
    // no se crea ninguna conexión ni worker y el debounce es el de memoria.
    {
      provide: QueueTurnScheduler,
      useFactory: (
        config: ConfigService,
        redis: RedisService,
        memory: MessageDebouncer,
      ) =>
        config.get<boolean>('botTurns.enabled')
          ? new QueueTurnScheduler(config, redis, memory)
          : null,
      inject: [ConfigService, RedisService, MessageDebouncer],
    },
    {
      provide: TURN_SCHEDULER,
      useFactory: (
        queue: QueueTurnScheduler | null,
        memory: MessageDebouncer,
      ) => queue ?? memory,
      inject: [QueueTurnScheduler, MessageDebouncer],
    },
    {
      provide: BotTurnWorker,
      useFactory: (
        config: ConfigService,
        queue: QueueTurnScheduler | null,
        channel: ChannelBridge,
      ) => (queue ? new BotTurnWorker(config, queue, channel) : null),
      inject: [ConfigService, QueueTurnScheduler, ChannelBridge],
    },
    ReplyMetricsService,
    HumanPresenceService,
    ImagePrefetchService,
    ToolDefinitionService,
    ToolExecutorService,
    BotEscalationService,
    AiOutageDigestService,
    IntentResolver,
    IntentRepository,
    ClaimRuleRepository,
    EvidenceSource,
    ClaimGuardService,
    HardRulesService,
    HandoffService,
    IntentAiClassifier,
    IntentMetricsService,
    IntentHandler,
    AiErrorClassifier,
  ],
  exports: [
    BotConfigModule,
    ConversationService,
    BotRouter,
    ChannelBridge,
    AiOrchestrator,
    AiModelSelectorService,
    SpecialistRuntime,
    VerificationLedger,
    MessageDebouncer,
    ReplyMetricsService,
    IntentMetricsService,
  ],
})
export class BotModule {}
