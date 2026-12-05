import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import { ThrottledErrorLog } from './throttled-error-log';

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private client: Redis;
  private readonly errorLog = new ThrottledErrorLog(this.logger, 'Redis');

  constructor(private readonly config: ConfigService) {}

  onModuleInit() {
    this.client = new Redis({
      host: this.config.get<string>('REDIS_HOST') ?? 'localhost',
      port: this.config.get<number>('REDIS_PORT') ?? 6379,
      password: this.config.get<string>('REDIS_PASSWORD') || undefined,
      lazyConnect: true,
      enableOfflineQueue: false,
      // Backoff acotado: tras reiniciar Redis (o Docker) reconecta en segundos
      // sin martillar el puerto mientras está caído.
      retryStrategy: (attempt) => Math.min(attempt * 200, 5_000),
    });

    this.client.on('connect', () => this.logger.log('Redis connected'));
    this.client.on('ready', () => this.errorLog.recovered());
    this.client.on('error', (err) => this.errorLog.error(err));
  }

  async onModuleDestroy() {
    await this.client.quit();
  }

  getClient(): Redis {
    return this.client;
  }

  async ping(): Promise<{
    status: string;
    latencyMs?: number;
    error?: string;
  }> {
    const start = Date.now();
    try {
      const result = await this.client.ping();
      if (result !== 'PONG') throw new Error('Respuesta inesperada de Redis');
      return { status: 'ok', latencyMs: Date.now() - start };
    } catch (error) {
      return {
        status: 'error',
        error: error instanceof Error ? error.message : 'Unknown Redis error',
      };
    }
  }
}
