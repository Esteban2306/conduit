import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { ConfigService } from '@nestjs/config';
import { Logger, ValidationPipe } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import { GlobalExceptionFilter } from './shared/filters/global-exception.filter';
import { describeError } from './shared/throttled-error-log';

function readPackageVersion(): string {
  try {
    const raw = readFileSync(
      join(__dirname, '..', '..', 'package.json'),
      'utf8',
    );
    return (JSON.parse(raw) as { version?: string }).version ?? 'desconocida';
  } catch {
    return 'desconocida';
  }
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
    logger:
      process.env.NODE_ENV === 'production'
        ? ['error', 'warn', 'log']
        : ['error', 'warn', 'log', 'debug', 'verbose'],
  });
  const config = app.get(ConfigService);
  const port = config.get<number>('app.port');
  const nodeEnv = config.get<string>('app.nodeEnv');

  // Detrás de un proxy (Railway) req.ip sería la IP del proxy y el límite por
  // IP contaría a todos los clientes juntos. Solo se activa si se configura.
  const trustProxyHops = config.get<number>('TRUST_PROXY_HOPS') ?? 0;
  if (trustProxyHops > 0) app.set('trust proxy', trustProxyHops);

  app.use(cookieParser());
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.enableCors({
    origin: config.get<string>('app.frontendUrl'),
    credentials: true,
  });

  app.useGlobalFilters(new GlobalExceptionFilter());

  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    // API de JSON: no debe renderizar nada. Swagger (solo desarrollo) usa scripts propios.
    if (nodeEnv !== 'development') {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; frame-ancestors 'none'",
      );
    }
    if (nodeEnv === 'production') {
      res.setHeader(
        'Strict-Transport-Security',
        'max-age=31536000; includeSubDomains',
      );
    }
    res.removeHeader('X-Powered-By');
    next();
  });

  app.setGlobalPrefix('api/v1');

  // Sin esto, SIGTERM (deploy, docker stop) mata el proceso sin ejecutar
  // onModuleDestroy: los workers no sueltan sus jobs y Baileys no cierra
  // el socket, lo que WhatsApp ve como una desconexión abrupta.
  app.enableShutdownHooks();

  if (nodeEnv === 'development') {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Conduit Messaging Service')
      .setDescription('Microservicio de mensajería personalizada multi-canal')
      .setVersion('1.0')
      .addApiKey({ type: 'apiKey', name: 'x-api-key', in: 'header' }, 'api-key')
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('docs', app, document, {
      swaggerOptions: {
        persistAuthorization: true,
      },
    });

    console.log(`Swagger: http://localhost:${port}/docs`);
  }

  await app.listen(process.env.PORT ?? 4123);
  // La versión solo va al log (el /health es público y no la expone).
  Logger.log(
    `Conduit v${readPackageVersion()} · commit ${(process.env.RAILWAY_GIT_COMMIT_SHA ?? 'desconocido').slice(0, 7)}`,
    'Bootstrap',
  );
}
bootstrap().catch((error: unknown) => {
  Logger.error(describeError(error), undefined, 'Bootstrap');
  process.exit(1);
});
