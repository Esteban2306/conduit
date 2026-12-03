import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { Worker } from 'bullmq';
import { ConfigService } from '@nestjs/config';
import { QUEUE_NAMES, MessageJobPayload } from 'src/queue/queues';
import { MessageProcessor } from 'src/queue/processors/MessageProcessor';
import { SignedJobPayload } from 'src/queue/security/JobSigner';
import { closeWorkerGracefully } from 'src/queue/BullMQ/close-worker';
import { logWorkerConnectionErrors } from 'src/queue/BullMQ/worker-connection-log';

@Injectable()
export class MessageWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MessageWorker.name);
  private worker: Worker;

  constructor(
    private readonly config: ConfigService,
    private readonly processor: MessageProcessor,
  ) {}

  onModuleInit() {
    this.worker = new Worker<SignedJobPayload>(
      QUEUE_NAMES.MESSAGES,
      (job, token) => this.processor.process(job, token),
      {
        connection: {
          host: this.config.get<string>('redis.host'),
          port: this.config.get<number>('redis.port'),
          password: this.config.get<string>('redis.password'),
        },
        concurrency: 5,
      },
    );
    logWorkerConnectionErrors(this.worker, this.logger, 'mensajes');

    this.worker.on('completed', (job) => {
      this.logger.log(
        `Job completado: ${job.id} | messageId: ${job.data.messageId}`,
      );
    });

    this.worker.on('failed', (job, error) => {
      this.logger.error(`Job fallido: ${job?.id} | ${error.message}`);
    });
  }

  async onModuleDestroy() {
    await closeWorkerGracefully(this.worker);
  }
}
