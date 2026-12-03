import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { RedisService } from './redis';
import { AppLogger } from './logger';
import { SharedCoordination } from './shared-coordination';

@Global()
@Module({
  providers: [PrismaService, RedisService, AppLogger, SharedCoordination],
  exports: [PrismaService, RedisService, AppLogger, SharedCoordination],
})
export class SharedModule {}
