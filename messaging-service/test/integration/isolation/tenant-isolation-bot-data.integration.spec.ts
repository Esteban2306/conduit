jest.mock('@whiskeysockets/baileys', () => ({
  __esModule: true,
  default: jest.fn(),
  DisconnectReason: { loggedOut: 401 },
}));

import { randomUUID } from 'crypto';
import { NotFoundException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { BotConfigService } from 'src/bot/config/BotConfigService';
import { PromptService } from 'src/bot/prompt/Prompt.service';
import { TemplateRepository } from 'src/bot/prompt/repositories/TemplateRepository';
import { SettingsRepository } from 'src/bot/prompt/repositories/SettingsRepository';
import { ExternalDataService } from 'src/external/ExternalData.service';
import { VariableStore } from 'src/external/VariableStore';
import { MappingRepository } from 'src/external/MappingRepository';
import { ConversationAdminController } from 'src/bot/admin/ConversationAdmin.controller';
import { isolatedInfra } from '../../helpers/isolated-env';
import { createTestPrisma } from '../../helpers/prisma.helper';

/**
 * C3.4 (segunda tanda): prompts y ajustes, variables y mapeos externos,
 * contactos de escalamiento y conversaciones. La empresa B ataca con ids de A,
 * con el bot de A y con el bot propio, y después se comprueba que A quedó intacta.
 */
const infra = isolatedInfra();
const suite = infra ? describe : describe.skip;

suite('Aislamiento entre empresas: datos del bot (C3.4, 2ª tanda)', () => {
  const run = randomUUID().slice(0, 8);
  const tenantA = `it-iso2-a-${run}`;
  const tenantB = `it-iso2-b-${run}`;
  const tenants = [tenantA, tenantB];
  const user = (tenantId: string) => ({ sub: 'u', tenantId }) as never;
  const PHONE = '573001230000';

  let prisma: PrismaClient;
  let prompts: PromptService;
  let external: ExternalDataService;
  let admin: ConversationAdminController;
  const conversationsSvc = {
    pauseBot: jest.fn(),
    close: jest.fn(),
    getMessagesPage: jest.fn(),
  };
  const router = { resumeConversation: jest.fn() };

  let botA: string;
  let botB: string;
  let connectionA: string;
  let conversationA: string;
  let conversationB: string;
  let contactA: string;

  const notFound = (promise: Promise<unknown>) =>
    expect(promise).rejects.toBeInstanceOf(NotFoundException);

  beforeAll(async () => {
    prisma = createTestPrisma(infra!.databaseUrl);
    const encryption = { encrypt: (v: string) => v, decrypt: (v: string) => v };
    const bots = new BotConfigService(
      prisma as never,
      { get: () => undefined } as never,
      encryption as never,
    );
    prompts = new PromptService(
      {} as never,
      new TemplateRepository(prisma as never),
      new SettingsRepository(prisma as never),
      bots,
      prisma as never,
    );
    external = new ExternalDataService(
      prisma as never,
      { publish: jest.fn() } as never,
      {} as never,
      new VariableStore(prisma as never),
      new MappingRepository(prisma as never),
      bots,
      {} as never,
      {} as never,
      {} as never,
    );
    admin = new ConversationAdminController(
      prisma as never,
      bots,
      conversationsSvc as never,
      router as never,
      { publish: jest.fn() } as never,
    );

    for (const id of tenants) {
      await prisma.tenant.create({ data: { id, name: id, slug: id } });
    }
    const bot = async (tenantId: string, name: string) =>
      (
        await prisma.botConfig.create({
          data: { tenantId, name, systemPrompt: name },
        })
      ).id;
    botA = await bot(tenantA, 'bot A');
    botB = await bot(tenantB, 'bot B');
    connectionA = (
      await prisma.whatsAppConnection.create({
        data: { tenantId: tenantA, botConfigId: botA, name: 'línea A' },
      })
    ).id;

    // Lo de A que B intentará leer o tocar
    await prompts.update(
      botA,
      'IMAGE_ANALYSIS',
      'prompt secreto de A',
      tenantA,
    );
    await prompts.updateSettings(botA, { agentName: 'Agente A' }, tenantA);
    await external.injectDirect(
      botA,
      { clave: 'valor-de-A' },
      'MANUAL',
      tenantA,
    );
    await external.upsertMapping(
      botA,
      'evento.a',
      { 'vars.x': 'data.x' },
      tenantA,
    );
    await prisma.externalDataEvent.create({
      data: {
        tenantId: tenantA,
        botConfigId: botA,
        eventType: 'evento.a',
        idempotencyKey: `k-${run}`,
        payload: {},
        source: 'webhook',
      },
    });
    contactA = (
      await prisma.botEscalationContact.create({
        data: {
          tenantId: tenantA,
          botConfigId: botA,
          label: 'Contacto A',
          phoneNumber: '573009990000',
        },
      })
    ).id;
    // Mismo teléfono en las dos empresas: dos conversaciones independientes
    conversationA = (
      await prisma.conversation.create({
        data: { tenantId: tenantA, botConfigId: botA, phoneNumber: PHONE },
      })
    ).id;
    conversationB = (
      await prisma.conversation.create({
        data: { tenantId: tenantB, botConfigId: botB, phoneNumber: PHONE },
      })
    ).id;
    await prisma.botMessage.create({
      data: {
        tenantId: tenantA,
        conversationId: conversationA,
        direction: 'INBOUND',
        content: 'mensaje privado de A',
      },
    });
  });

  afterAll(async () => {
    const ids = { in: [botA, botB] };
    await prisma.botMessage.deleteMany({
      where: { conversationId: { in: [conversationA, conversationB] } },
    });
    await prisma.conversation.deleteMany({ where: { botConfigId: ids } });
    await prisma.botEscalationContact.deleteMany({
      where: { botConfigId: ids },
    });
    await prisma.externalDataEvent.deleteMany({ where: { botConfigId: ids } });
    await prisma.webhookMapping.deleteMany({ where: { botConfigId: ids } });
    await prisma.externalVariable.deleteMany({ where: { botConfigId: ids } });
    await prisma.botPromptTemplate.deleteMany({ where: { botConfigId: ids } });
    await prisma.botAiSettings.deleteMany({ where: { botConfigId: ids } });
    await prisma.whatsAppConnection.deleteMany({
      where: { tenantId: { in: tenants } },
    });
    await prisma.botConfig.deleteMany({ where: { tenantId: { in: tenants } } });
    await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
    await prisma.$disconnect();
  });

  describe('prompts y ajustes', () => {
    it('B no lee ni lista los prompts ni los ajustes de A', async () => {
      await notFound(prompts.listAll(botA, tenantB));
      await notFound(prompts.getOne(botA, 'IMAGE_ANALYSIS', tenantB));
      await notFound(prompts.getSettings(botA, tenantB));
      await notFound(prompts.preview(botA, 'IMAGE_ANALYSIS', tenantB));
    });

    it('B no modifica los prompts ni los ajustes de A', async () => {
      await notFound(
        prompts.update(botA, 'IMAGE_ANALYSIS', 'hackeado', tenantB),
      );
      await notFound(
        prompts.updateSettings(botA, { agentName: 'Hackeado' }, tenantB),
      );
      const template = await prisma.botPromptTemplate.findFirst({
        where: { botConfigId: botA, isActive: true },
      });
      expect(template?.content).toBe('prompt secreto de A');
      const settings = await prisma.botAiSettings.findUnique({
        where: { botConfigId: botA },
      });
      expect(settings?.agentName).toBe('Agente A');
    });

    it('lo que B guarda en su propio bot queda con su tenant', async () => {
      await prompts.update(botB, 'IMAGE_ANALYSIS', 'prompt de B', tenantB);
      const row = await prisma.botPromptTemplate.findFirst({
        where: { botConfigId: botB },
      });
      expect(row?.tenantId).toBe(tenantB);
    });
  });

  describe('variables, mapeos y eventos externos', () => {
    it('B no lee las variables, los mapeos ni los eventos de A', async () => {
      await notFound(external.getVariables(botA, tenantB));
      await notFound(external.getAllMappings(botA, tenantB));
      await notFound(external.getEventHistory(botA, tenantB));
    });

    it('B no escribe ni borra variables o mapeos de A', async () => {
      await notFound(
        external.injectDirect(botA, { clave: 'x' }, 'MANUAL', tenantB),
      );
      await notFound(external.deleteVariables(botA, tenantB));
      await notFound(external.upsertMapping(botA, 'evento.b', {}, tenantB));
      await notFound(external.deleteMapping(botA, 'evento.a', tenantB));

      const variable = await prisma.externalVariable.findFirst({
        where: { botConfigId: botA, key: 'clave' },
      });
      expect(variable?.value).toBe('valor-de-A');
      expect(
        await prisma.webhookMapping.count({ where: { botConfigId: botA } }),
      ).toBe(1);
      expect(
        await prisma.externalDataEvent.count({ where: { botConfigId: botA } }),
      ).toBe(1);
    });

    it('un webhook de B no cae en el bot de A: el mapeo de B queda en B', async () => {
      await external.upsertMapping(botB, 'evento.b', {}, tenantB);
      const row = await prisma.webhookMapping.findFirst({
        where: { botConfigId: botB },
      });
      expect(row?.tenantId).toBe(tenantB);
    });
  });

  describe('contactos de escalamiento', () => {
    it('B no lista, crea ni borra contactos del bot de A', async () => {
      await notFound(admin.listEscalation(botA, user(tenantB)));
      await notFound(
        admin.createEscalation(
          botA,
          { label: 'intruso', phoneNumber: '573001111111' },
          user(tenantB),
        ),
      );
      await notFound(admin.removeEscalation(botA, contactA, user(tenantB)));
    });

    it('B no borra el contacto de A usando su propio bot', async () => {
      await notFound(admin.removeEscalation(botB, contactA, user(tenantB)));
      expect(
        await prisma.botEscalationContact.count({ where: { id: contactA } }),
      ).toBe(1);
    });

    it('B no puede ligar un contacto propio a la línea de A', async () => {
      await notFound(
        admin.createEscalation(
          botB,
          {
            label: 'cruzado',
            phoneNumber: '573002222222',
            connectionId: connectionA,
          },
          user(tenantB),
        ),
      );
      expect(
        await prisma.botEscalationContact.count({
          where: { botConfigId: botB },
        }),
      ).toBe(0);
    });
  });

  describe('conversaciones y mensajes', () => {
    it('B no lista las conversaciones de A, y el mismo teléfono no se mezcla', async () => {
      await notFound(admin.list(botA, user(tenantB)));
      const withPhone = await prisma.conversation.findMany({
        where: { phoneNumber: PHONE, tenantId: { in: tenants } },
        select: { id: true, tenantId: true, botConfigId: true },
      });
      expect(withPhone).toHaveLength(2);
      expect(withPhone.find((c) => c.id === conversationB)?.botConfigId).toBe(
        botB,
      );
      expect(withPhone.find((c) => c.id === conversationA)?.tenantId).toBe(
        tenantA,
      );
    });

    it('B no lee ni opera la conversación de A, con el bot de A o con el suyo', async () => {
      for (const bot of [botA, botB]) {
        await notFound(admin.messages(bot, conversationA, user(tenantB)));
        await notFound(
          admin.pause(bot, conversationA, { minutes: 60 }, user(tenantB)),
        );
        await notFound(admin.resume(bot, conversationA, user(tenantB)));
        await notFound(admin.close(bot, conversationA, user(tenantB)));
        await notFound(
          admin.reply(bot, conversationA, { text: 'intruso' }, user(tenantB)),
        );
      }
      expect(conversationsSvc.pauseBot).not.toHaveBeenCalled();
      expect(conversationsSvc.close).not.toHaveBeenCalled();
      expect(conversationsSvc.getMessagesPage).not.toHaveBeenCalled();
      expect(router.resumeConversation).not.toHaveBeenCalled();

      const intact = await prisma.conversation.findUnique({
        where: { id: conversationA },
      });
      expect(intact?.status).toBe('ACTIVE');
      expect(intact?.context).not.toHaveProperty('botPausedUntil');
    });

    it('el dueño sí lee su conversación (control positivo)', async () => {
      conversationsSvc.getMessagesPage.mockResolvedValueOnce({ data: [] });
      await expect(
        admin.messages(botA, conversationA, user(tenantA)),
      ).resolves.toBeDefined();
    });
  });
});
