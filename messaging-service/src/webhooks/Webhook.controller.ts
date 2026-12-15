import { RequireScope } from 'src/auth/api/api-key-scopes';
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from 'src/auth/decorators/current-user.decorator';
import type { JwtPayload } from 'src/auth/types/jwt.types';
import { WebhookService } from './Webhook.service';
import { CreateWebhookDto } from './dto/CreateWebhook.dto';
import { UpdateWebhookDto } from './dto/UpdateWebhook.dto';
import { ApiAuthGuard } from 'src/auth/guards/api-auth.guard';

@UseGuards(ApiAuthGuard)
@RequireScope('webhooks')
@Controller('webhooks')
export class WebhookController {
  constructor(private readonly service: WebhookService) {}

  @Post()
  create(@Body() dto: CreateWebhookDto, @CurrentUser() user: JwtPayload) {
    return this.service.createWebhook(user.tenantId, dto);
  }

  @Get()
  findAll(@CurrentUser() user: JwtPayload) {
    return this.service.findAll(user.tenantId);
  }

  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateWebhookDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.update(id, user.tenantId, dto);
  }

  @Post(':id/deliveries/:deliveryId/redeliver')
  redeliver(
    @Param('id') id: string,
    @Param('deliveryId') deliveryId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.redeliver(id, deliveryId, user.tenantId);
  }

  @Delete(':id')
  remove(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.service.remove(id, user.tenantId);
  }

  @Get(':id/deliveries')
  getDeliveries(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.service.getDeliveries(id, user.tenantId);
  }
}
