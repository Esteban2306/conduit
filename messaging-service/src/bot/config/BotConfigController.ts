import { RequireScope } from 'src/auth/api/api-key-scopes';
import { UpdateBotConfigDto } from 'src/bot/dto/update-bot-config.dto';
import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  Patch,
  Delete,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { BotConfigService } from './BotConfigService';
import { CreateBotConfigDto } from 'src/bot/dto/create-bot-config.dto';
import { CreateAiModelDto } from 'src/bot/dto/create-ai-model.dto';
import { CurrentUser } from 'src/auth/decorators/current-user.decorator';
import type { JwtPayload } from 'src/auth/types/jwt.types';
import { ApiAuthGuard } from 'src/auth/guards/api-auth.guard';

@UseGuards(ApiAuthGuard)
@RequireScope('bot:admin')
@ApiTags('Bot Config')
@Controller('bot/config')
export class BotConfigController {
  constructor(private readonly botConfigService: BotConfigService) {}

  @Post()
  @ApiOperation({ summary: 'Crear configuración del bot' })
  create(@CurrentUser() user: JwtPayload, @Body() dto: CreateBotConfigDto) {
    return this.botConfigService.create(user.tenantId, dto);
  }

  @Post(':id/models')
  @ApiOperation({ summary: 'Añadir un modelo de IA al bot' })
  addModel(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: CreateAiModelDto,
  ) {
    return this.botConfigService.addAiModel(id, dto, user.tenantId);
  }

  @Get()
  @ApiOperation({ summary: 'Listar todas las configuraciones' })
  findAll(@CurrentUser() user: JwtPayload) {
    return this.botConfigService.findAll(user.tenantId);
  }

  @Get('by-key/:key')
  @ApiOperation({ summary: 'Obtener una configuración por su clave estable' })
  findByKey(@Param('key') key: string, @CurrentUser() user: JwtPayload) {
    return this.botConfigService.findByKey(key, user.tenantId);
  }

  @Get(':id/models')
  @ApiOperation({
    summary: 'Ver modelos de IA configurados y su estado de uso',
  })
  getModels(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.botConfigService.getAiModels(id, user.tenantId);
  }

  @Delete(':id/models/:modelId')
  @ApiOperation({ summary: 'Eliminar un modelo de IA del bot' })
  removeModel(
    @Param('id') id: string,
    @Param('modelId') modelId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.botConfigService.removeAiModel(id, modelId, user.tenantId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Obtener una configuración por ID' })
  findOne(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.botConfigService.findOne(id, user.tenantId);
  }

  @Put(':id')
  @ApiOperation({ summary: 'Actualizar configuración del bot' })
  update(
    @Param('id') id: string,
    @Body() dto: UpdateBotConfigDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.botConfigService.update(id, dto, user.tenantId);
  }

  @Patch(':id/toggle')
  @ApiOperation({ summary: 'Activar o desactivar el bot' })
  toggle(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.botConfigService.toggle(id, user.tenantId);
  }
}
