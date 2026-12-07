import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from 'src/auth/decorators/current-user.decorator';
import type { JwtPayload } from 'src/auth/types/jwt.types';
import { CreateWhatsAppConnectionDto } from './dto/create-whatsapp-connection.dto';
import { AssignBotConfigDto } from './dto/assign-bot-config.dto';
import { WhatsAppConnectionService } from './WhatsAppConnection.service';
import { LineAdoptionService } from './LineAdoption.service';
import { WhatsAppConnectionOrchestrator } from './WhatsAppConnectionOrchestrator';
import { UpdateWarmupLevelDto } from './dto/update-warmup-level.dto';
import { ApiAuthGuard } from 'src/auth/guards/api-auth.guard';
import { UpdateCampaignPolicyDto } from './dto/update-campaign-policy.dto';
import { WhatsAppContactService } from 'src/shared/whatsapp/contacts/WhatsAppContactService';
import { OpsAlertService } from './alerts/OpsAlert.service';
import { Throttle } from '@nestjs/throttler';

@UseGuards(ApiAuthGuard)
@ApiTags('WhatsApp Connections')
@Controller('whatsapp/connections')
export class ConnectionController {
  constructor(
    private readonly connections: WhatsAppConnectionService,
    private readonly orchestrator: WhatsAppConnectionOrchestrator,
    private readonly contacts: WhatsAppContactService,
    private readonly adoption: LineAdoptionService,
    private readonly alerts: OpsAlertService,
  ) {}

  @Patch(':id/campaign-policy')
  @ApiOperation({
    summary:
      'A quién puede iniciar mensajes el negocio (INBOUND_ONLY: solo a quien escribió en la ventana)',
  })
  updateCampaignPolicy(
    @Param('id') id: string,
    @Body() dto: UpdateCampaignPolicyDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.connections.updateCampaignPolicy(
      id,
      user.tenantId,
      dto.campaignPolicy,
      dto.inboundLookbackDays,
    );
  }

  @Get(':id/contacts')
  @ApiOperation({ summary: 'Contactos que han escrito a esta conexión' })
  async listContacts(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
    @Query('search') search?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    await this.connections.findOne(id, user.tenantId);
    return this.contacts.list(id, {
      search: search?.replace(/\D/g, ''),
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Post()
  @ApiOperation({
    summary: 'Crear e iniciar una conexión de WhatsApp',
    description:
      'botConfigId es opcional. Sin él, la conexión queda operativa para envíos por API/campaña, sin bot respondiendo mensajes entrantes hasta que se le asigne uno.',
  })
  create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateWhatsAppConnectionDto,
  ) {
    return this.orchestrator.createAndStart(user.tenantId, dto);
  }

  @Get()
  @ApiOperation({ summary: 'Listar las conexiones de WhatsApp del tenant' })
  findAll(@CurrentUser() user: JwtPayload) {
    return this.connections.findAll(user.tenantId);
  }

  @Get('by-key/:key')
  @ApiOperation({ summary: 'Obtener una conexión por su clave estable' })
  findByKey(@Param('key') key: string, @CurrentUser() user: JwtPayload) {
    return this.connections.findByKey(key, user.tenantId);
  }

  @Post(':keepId/adopt/:retireId')
  @ApiOperation({
    summary:
      'Fusiona una conexión duplicada en la existente, conservando el id',
    description:
      'La conexión :keepId conserva su id, clave, bot, calentamiento y riesgo, y recibe las credenciales, contactos y bajas de :retireId, que se elimina. Ambas deben ser del mismo tenant y del mismo número. Todo ocurre en una transacción.',
  })
  adopt(
    @Param('keepId') keepId: string,
    @Param('retireId') retireId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.adoption.adopt(user.tenantId, keepId, retireId, user.sub);
  }

  @Get(':id/qr')
  @ApiOperation({ summary: 'Consultar el QR actual de una conexión' })
  async getQr(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    const connection = await this.connections.findOne(id, user.tenantId);
    return {
      id: connection.id,
      status: connection.status,
      lastQr: connection.lastQr,
    };
  }

  @Get(':id/health')
  @ApiOperation({
    summary:
      'Estado operativo de la conexión: nivel de riesgo anti-ban, warmup y tamaño de cola',
  })
  getHealth(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.orchestrator.getHealth(id, user.tenantId);
  }

  @Post(':id/test-alert')
  @Throttle({ short: { limit: 3, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Envía un aviso de prueba por los mismos canales que usa una caída de sesión',
  })
  async testAlert(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    const connection = await this.connections.findOne(id, user.tenantId);
    return this.alerts.sendTest(
      user.tenantId,
      `aviso de prueba de la línea "${connection.name}": si lo lees, las alertas llegan`,
    );
  }

  @Post(':id/connect')
  @ApiOperation({ summary: 'Iniciar una conexión de WhatsApp' })
  connect(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.orchestrator.connect(id, user.tenantId);
  }

  @Post(':id/disconnect')
  @ApiOperation({
    summary: 'Detener una conexión de WhatsApp sin borrar su sesión',
  })
  disconnect(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.orchestrator.disconnect(id, user.tenantId);
  }

  @Post(':id/reconnect')
  @ApiOperation({ summary: 'Reiniciar una conexión de WhatsApp' })
  reconnect(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.orchestrator.reconnect(id, user.tenantId);
  }

  @Post(':id/warmup-level')
  @ApiOperation({
    summary: 'Configura el nivel de calentamiento anti-ban de la conexión',
  })
  updateWarmupLevel(
    @Param('id') id: string,
    @Body() dto: UpdateWarmupLevelDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.orchestrator.updateWarmupLevel(
      id,
      user.tenantId,
      dto.warmupLevel,
    );
  }

  @Post(':id/assign-bot')
  @ApiOperation({
    summary: 'Asigna (o reasigna) un BotConfig a una conexión existente',
  })
  assignBotConfig(
    @Param('id') id: string,
    @Body() dto: AssignBotConfigDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.orchestrator.assignBotConfig(
      id,
      user.tenantId,
      dto.botConfigId,
    );
  }

  @Delete(':id/assign-bot')
  @ApiOperation({
    summary: 'Quita el bot asignado — la conexión sigue activa para envíos',
  })
  unassignBotConfig(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.orchestrator.unassignBotConfig(id, user.tenantId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Obtener una conexión de WhatsApp' })
  findOne(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.connections.findOne(id, user.tenantId);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Eliminar una conexión y sus credenciales' })
  delete(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.orchestrator.remove(id, user.tenantId);
  }
}
