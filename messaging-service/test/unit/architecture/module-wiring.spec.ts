// Baileys es solo ESM; aquí no se abre ninguna sesión de WhatsApp.
jest.mock('@whiskeysockets/baileys', () => ({
  __esModule: true,
  default: jest.fn(),
  downloadMediaMessage: jest.fn(),
  DisconnectReason: { loggedOut: 401 },
  fetchLatestBaileysVersion: jest.fn(),
  BufferJSON: {},
  initAuthCreds: jest.fn(),
  proto: {},
}));

import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { getQueueToken } from '@nestjs/bullmq';
import { execSync } from 'node:child_process';
import { QUEUE_NAMES } from 'src/queue/queues';
import { BotModule } from 'src/bot/bot.module';
import { ChannelsModule } from 'src/channels/channels.module';
import { BotRouter } from 'src/bot/router/BotRouter';
import { ChannelBridge } from 'src/bot/router/channel-bridge';
import { PrismaService } from 'src/shared/prisma.service';
import { RedisService } from 'src/shared/redis';
import { AppLogger } from 'src/shared/logger';
import { SharedCoordination } from 'src/shared/shared-coordination';
import { Global, Module } from '@nestjs/common';

function importsOf(module: object): unknown[] {
  return (Reflect.getMetadata('imports', module) as unknown[]) ?? [];
}

describe('Arquitectura: bot y channels', () => {
  it('BotModule no depende de ChannelsModule (la dependencia va solo de canales a bot)', () => {
    const imports = importsOf(BotModule).map((i) =>
      typeof i === 'function' ? i.name : JSON.stringify(i),
    );
    expect(imports).not.toContain('ChannelsModule');
  });

  it('ChannelsModule importa BotModule directamente, sin forwardRef', () => {
    expect(importsOf(ChannelsModule)).toContain(BotModule);
  });

  it('ningún archivo del bot importa de src/channels', () => {
    const found = execSync(
      'grep -rln "from \'src/channels" src/bot || true',
    ).toString();
    expect(found.trim()).toBe('');
  });
});

@Global()
@Module({
  providers: [
    { provide: PrismaService, useValue: {} },
    { provide: RedisService, useValue: {} },
    { provide: AppLogger, useValue: {} },
    { provide: SharedCoordination, useValue: {} },
  ],
  exports: [PrismaService, RedisService, AppLogger, SharedCoordination],
})
class FakeSharedModule {}

describe('Arquitectura: el contenedor de DI resuelve el grafo', () => {
  // JwtStrategy exige un secreto al construirse. El test ignora el .env, así
  // que fija un valor de prueba para no depender del entorno (CI no lo tiene).
  const previousJwtSecret = process.env.JWT_SECRET;
  beforeAll(() => {
    process.env.JWT_SECRET = 'test-secret-solo-para-pruebas-unitarias';
  });
  afterAll(() => {
    if (previousJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousJwtSecret;
  });

  it('compila BotModule + ChannelsModule sin ciclos y enlaza el puente', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          // Valores falsos solo para el test: el entorno de CI no trae ninguno.
          load: [() => ({ resend: { apiKey: 're_test_key_solo_pruebas' } })],
        }),
        FakeSharedModule,
        BotModule,
        ChannelsModule,
      ],
    })
      .overrideProvider(getQueueToken(QUEUE_NAMES.MESSAGES))
      .useValue({})
      .overrideProvider(getQueueToken(QUEUE_NAMES.MESSAGES_SCHEDULED))
      .useValue({})
      .overrideProvider(getQueueToken(QUEUE_NAMES.DEAD_LETTER))
      .useValue({})
      .compile();

    expect(moduleRef.get(BotRouter)).toBeDefined();
    expect(moduleRef.get(ChannelBridge)).toBeDefined();
    await moduleRef.close();
  }, 30_000);
});
