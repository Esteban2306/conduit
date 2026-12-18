jest.mock('@whiskeysockets/baileys', () => ({
  __esModule: true,
  default: jest.fn(),
  DisconnectReason: { loggedOut: 401 },
}));

import { randomUUID } from 'crypto';
import { NotFoundException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { BotConfigService } from 'src/bot/config/BotConfigService';
import { ToolDefinitionService } from 'src/bot/tools/ToolDefinitionService';
import { IntentRepository } from 'src/bot/intent/IntentRepository.service';
import { ClaimRuleRepository } from 'src/bot/claims/ClaimRuleRepository.service';
import { WebhookService } from 'src/webhooks/Webhook.service';
import { MutedContactService } from 'src/bot/mute/MutedContact.service';
import { MutedContactsController } from 'src/bot/mute/MutedContacts.controller';
import { DeadLetterController } from 'src/queue/Orchestrator/deadletter/DeadLetter.controller';
import { isolatedInfra } from '../../helpers/isolated-env';
import { createTestPrisma } from '../../helpers/prisma.helper';

/**
 * C3.4: la empresa B no puede leer ni modificar lo de la empresa A.
 * Cada caso ataca con el id de un recurso de A, de dos maneras: con el bot de A
 * y con el bot propio de B, y después comprueba que lo de A quedó intacto.
 */
const infra = isolatedInfra();
const suite = infra ? describe : describe.skip;

suite('Aislamiento entre empresas contra la base aislada', () => {
  const run = randomUUID().slice(0, 8);
  const tenantA = `it-iso-a-${run}`;
  const tenantB = `it-iso-b-${run}`;
  const tenants = [tenantA, tenantB];
  const userB = { sub: 'user-b', tenantId: tenantB } as never;

  let prisma: PrismaClient;
  let bots: BotConfigService;
  let tools: ToolDefinitionService;
  let intents: IntentRepository;
  let claims: ClaimRuleRepository;
  let webhooks: WebhookService;
  let muted: MutedContactService;
  const enqueue = jest.fn();

  let botA: string;
  let botB: string;
  let modelA: string;
  let toolA: string;
  let webhookA: string;
  let deliveryA: string;
  let messageA: string;

  const notFound = (promise: Promise<unknown>) =>
    expect(promise).rejects.toBeInstanceOf(NotFoundException);

  beforeAll(async () => {
    prisma = createTestPrisma(infra!.databaseUrl);
    const encryption = { encrypt: (v: string) => v, decrypt: (v: string) => v };
    const config = { get: () => undefined };
    bots = new BotConfigService(
      prisma as never,
      config as never,
      encryption as never,
    );
    tools = new ToolDefinitionService(
      prisma as never,
      bots,
      encryption as never,
    );
    intents = new IntentRepository(prisma as never, bots, config as never);
    claims = new ClaimRuleRepository(prisma as never, bots);
    webhooks = new WebhookService(
      prisma as never,
      {
        getJob: jest.fn(),
        add: enqueue,
      } as never,
    );
    muted = new MutedContactService(prisma as never);

    for (const id of tenants) {
      await prisma.tenant.create({ data: { id, name: id, slug: id } });
    }
    botA = (
      await prisma.botConfig.create({
        data: { tenantId: tenantA, name: 'bot A', systemPrompt: 'a' },
      })
    ).id;
    botB = (
      await prisma.botConfig.create({
        data: { tenantId: tenantB, name: 'bot B', systemPrompt: 'b' },
      })
    ).id;
    modelA = (
      await prisma.aiModelConfig.create({
        data: {
          tenantId: tenantA,
          botConfigId: botA,
          provider: 'ANTHROPIC',
          model: 'm',
          apiKey: 'secreto-de-A',
          role: 'CONVERSATION',
          tier: 'PAID',
          priority: 1,
        },
      })
    ).id;
    toolA = (
      await prisma.toolDefinition.create({
        data: {
          tenantId: tenantA,
          botConfigId: botA,
          name: 'tool_a',
          description: 'd',
          parametersSchema: {},
          endpointUrl: 'https://a.example/tool',
        },
      })
    ).id;
    await prisma.botIntent.create({
      data: {
        tenantId: tenantA,
        botConfigId: botA,
        key: 'intent_a',
        name: 'i',
        handler: 'TEMPLATE',
      },
    });
    await prisma.botClaimRule.create({
      data: { tenantId: tenantA, botConfigId: botA, key: 'claim_a' },
    });
    await prisma.mutedContact.create({
      data: { tenantId: tenantA, botConfigId: botA, address: '573001112233' },
    });
    webhookA = (
      await prisma.webhookEndpoint.create({
        data: {
          tenantId: tenantA,
          url: 'https://a.example/hook',
          secret: 'secreto-hook-a',
        },
      })
    ).id;
    deliveryA = (
      await prisma.webhookDelivery.create({
        data: {
          tenantId: tenantA,
          webhookId: webhookA,
          eventType: 'message.sent',
          payload: { x: 1 },
          failedAt: new Date(),
        },
      })
    ).id;
    messageA = (
      await prisma.message.create({
        data: {
          tenantId: tenantA,
          channel: 'EMAIL',
          recipient: 'a@example.com',
          renderedSubject: 's',
        },
      })
    ).id;
    await prisma.deadLetterMessage.create({
      data: {
        tenantId: tenantA,
        messageId: messageA,
        reason: 'x',
        totalAttempts: 3,
      },
    });
  });

  afterAll(async () => {
    const messages = { message: { tenantId: { in: tenants } } };
    await prisma.deadLetterMessage.deleteMany({ where: messages });
    await prisma.webhookDelivery.deleteMany({
      where: { webhook: { tenantId: { in: tenants } } },
    });
    await prisma.webhookEndpoint.deleteMany({
      where: { tenantId: { in: tenants } },
    });
    await prisma.message.deleteMany({ where: { tenantId: { in: tenants } } });
    await prisma.mutedContact.deleteMany({
      where: { tenantId: { in: tenants } },
    });
    await prisma.botClaimRule.deleteMany({
      where: { botConfigId: { in: [botA, botB] } },
    });
    await prisma.botIntent.deleteMany({
      where: { botConfigId: { in: [botA, botB] } },
    });
    await prisma.toolDefinition.deleteMany({
      where: { botConfigId: { in: [botA, botB] } },
    });
    await prisma.aiModelConfig.deleteMany({
      where: { botConfigId: { in: [botA, botB] } },
    });
    await prisma.botConfig.deleteMany({ where: { tenantId: { in: tenants } } });
    await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
    await prisma.$disconnect();
  });

  describe('bots y modelos de IA', () => {
    it('B no ve ni lista el bot de A', async () => {
      await notFound(bots.findOne(botA, tenantB));
      const listed = await bots.findAll(tenantB);
      expect(listed.map((b: { id: string }) => b.id)).toEqual([botB]);
    });

    it('B no puede modificar el bot de A', async () => {
      await notFound(bots.update(botA, { name: 'robado' }, tenantB));
      const intact = await prisma.botConfig.findUnique({ where: { id: botA } });
      expect(intact?.name).toBe('bot A');
    });

    it('B no lista los modelos de A ni los borra (con el bot de A o con el suyo)', async () => {
      await notFound(bots.getAiModels(botA, tenantB));
      await notFound(bots.removeAiModel(botA, modelA, tenantB));
      await notFound(bots.removeAiModel(botB, modelA, tenantB));
      expect(await prisma.aiModelConfig.count({ where: { id: modelA } })).toBe(
        1,
      );
    });
  });

  describe('herramientas, intenciones y reglas', () => {
    it('B no lista ni borra las herramientas de A', async () => {
      await notFound(tools.list(botA, tenantB));
      await notFound(tools.remove(botA, toolA, tenantB));
      await notFound(tools.remove(botB, toolA, tenantB));
      expect(await prisma.toolDefinition.count({ where: { id: toolA } })).toBe(
        1,
      );
    });

    it('B no lee ni borra las intenciones de A', async () => {
      await notFound(intents.list(botA, tenantB));
      await notFound(intents.get(botA, tenantB, 'intent_a'));
      await notFound(intents.remove(botA, tenantB, 'intent_a'));
      await expect(
        intents.get(botB, tenantB, 'intent_a'),
      ).rejects.toBeDefined();
      expect(
        await prisma.botIntent.count({ where: { botConfigId: botA } }),
      ).toBe(1);
    });

    it('B no lee ni borra las reglas de afirmaciones de A', async () => {
      await notFound(claims.list(botA, tenantB));
      await notFound(claims.get(botA, tenantB, 'claim_a'));
      await notFound(claims.remove(botA, tenantB, 'claim_a'));
      expect(
        await prisma.botClaimRule.count({ where: { botConfigId: botA } }),
      ).toBe(1);
    });
  });

  describe('contactos silenciados', () => {
    const controller = () => new MutedContactsController(bots, muted);

    it('B no lista, silencia ni quita silencios en el bot de A', async () => {
      await notFound(controller().list(botA, userB));
      await notFound(controller().mute(botA, '573009998877', {}, userB));
      await notFound(controller().unmute(botA, '573001112233', userB));
      const rows = await prisma.mutedContact.findMany({
        where: { botConfigId: botA },
      });
      expect(rows.map((r) => r.address)).toEqual(['573001112233']);
    });
  });

  describe('webhooks', () => {
    it('B no ve, modifica, borra ni reenvía lo de A', async () => {
      expect(await webhooks.findAll(tenantB)).toEqual([]);
      await notFound(webhooks.update(webhookA, tenantB, { events: ['*'] }));
      await notFound(webhooks.getDeliveries(webhookA, tenantB));
      await notFound(webhooks.redeliver(webhookA, deliveryA, tenantB));
      await notFound(webhooks.remove(webhookA, tenantB));
      const intact = await prisma.webhookEndpoint.findUnique({
        where: { id: webhookA },
      });
      expect(intact?.isActive).toBe(true);
      expect(enqueue).not.toHaveBeenCalled();
    });
  });

  describe('mensajes fallidos', () => {
    const dlq = { requeue: jest.fn(), discard: jest.fn() };
    const controller = () =>
      new DeadLetterController(prisma as never, dlq as never);

    it('B no ve los fallidos de A', async () => {
      const result = (await controller().list(userB)) as {
        total?: number;
        data: unknown[];
      };
      expect(result.data).toEqual([]);
    });

    it('B no puede reintentar ni descartar un mensaje de A', async () => {
      await notFound(controller().requeue(messageA, userB));
      await notFound(controller().discard(messageA, userB));
      expect(dlq.requeue).not.toHaveBeenCalled();
      expect(dlq.discard).not.toHaveBeenCalled();
    });
  });

  describe('integridad en la base de datos (C3.1 D2)', () => {
    let conversationA: string;

    beforeAll(async () => {
      conversationA = (
        await prisma.conversation.create({
          data: {
            tenantId: tenantA,
            botConfigId: botA,
            phoneNumber: '573009990001',
          },
        })
      ).id;
    });

    afterAll(async () => {
      await prisma.botMessage.deleteMany({
        where: { conversationId: conversationA },
      });
      await prisma.conversation.delete({ where: { id: conversationA } });
    });

    const message = (tenantId: string) =>
      prisma.botMessage.create({
        data: {
          tenantId,
          conversationId: conversationA,
          direction: 'INBOUND',
          content: 'x',
        },
      });

    it('un mensaje de la empresa B no puede colgar de una conversación de A', async () => {
      await expect(message(tenantB)).rejects.toThrow();
      expect(
        await prisma.botMessage.count({
          where: { conversationId: conversationA },
        }),
      ).toBe(0);
    });

    it('con la empresa correcta el mismo mensaje se guarda', async () => {
      await expect(message(tenantA)).resolves.toBeDefined();
    });

    it('una intención o un modelo de B no pueden colgar del bot de A', async () => {
      await expect(
        prisma.botIntent.create({
          data: {
            tenantId: tenantB,
            botConfigId: botA,
            key: 'cruzada',
            name: 'x',
            handler: 'TEMPLATE',
          },
        }),
      ).rejects.toThrow();
      await expect(
        prisma.aiModelConfig.create({
          data: {
            tenantId: tenantB,
            botConfigId: botA,
            provider: 'ANTHROPIC',
            model: 'm',
            apiKey: 'k',
            role: 'CONVERSATION',
            tier: 'PAID',
            priority: 1,
          },
        }),
      ).rejects.toThrow();
    });

    it('tenantId ya no admite nulos', async () => {
      await expect(
        prisma.$executeRaw`UPDATE "BotIntent" SET "tenantId" = NULL WHERE "botConfigId" = ${botA}`,
      ).rejects.toThrow();
    });

    it('un INSERT sin tenantId lo hereda del padre (trigger)', async () => {
      await prisma.$executeRaw`INSERT INTO "BotMessage" ("id","conversationId","direction","content") VALUES (gen_random_uuid()::text, ${conversationA}, 'INBOUND', 'sin tenant')`;
      const row = await prisma.botMessage.findFirst({
        where: { conversationId: conversationA, content: 'sin tenant' },
        select: { tenantId: true },
      });
      expect(row?.tenantId).toBe(tenantA);
    });
  });
});
