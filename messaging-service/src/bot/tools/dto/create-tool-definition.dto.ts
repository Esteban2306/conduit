import {
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { IsSafeOutboundUrl } from 'src/shared/security/is-safe-outbound-url.decorator';
import { ACCEPTABLE_TOOL_VERDICTS } from 'src/bot/specialists/constants';
import {
  STABLE_KEY_MAX_LENGTH,
  STABLE_KEY_PATTERN,
} from 'src/shared/stable-key';

export class CreateToolDefinitionDto {
  @IsString()
  @Matches(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/)
  name: string;

  @IsString()
  @IsNotEmpty()
  description: string;

  /** JSON Schema for the arguments the model is allowed to send. */
  @IsObject()
  parametersSchema: Record<string, unknown>;

  @IsSafeOutboundUrl()
  endpointUrl: string;

  @IsOptional()
  @IsIn(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
  httpMethod?: string;

  @IsOptional()
  @IsString()
  authHeaderName?: string;

  /** Stored encrypted and never returned by the API. */
  @IsOptional()
  @IsString()
  authSecret?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsBoolean()
  requiresImageAttachment?: boolean;

  @IsOptional()
  @IsString()
  imageParamName?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(25 * 1024 * 1024)
  maxImageSizeBytes?: number;

  /**
   * Campo que Conduit llena con el teléfono verificado del chat. Admite
   * rutas con punto para campos anidados (p. ej. "client.phone"). El
   * modelo no ve ese campo, así que no puede suplantar a otro cliente.
   */
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/)
  injectPhoneParamName?: string;

  /** Si la llamada sale bien, pausa el bot en la conversación estos minutos. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(7 * 24 * 60)
  pausesBotMinutes?: number;

  @IsOptional()
  @IsBoolean()
  pinResultInMemory?: boolean;

  /**
   * Herramienta de efecto: si sale bien, la confirmación para la clienta la
   * redacta el negocio en `confirmationPath` y el servidor la entrega tal
   * cual (ACTIVE) o solo la registra (SHADOW). Exige `confirmationPath`.
   */
  @IsOptional()
  @IsIn(['OFF', 'SHADOW', 'ACTIVE'])
  effectMode?: 'OFF' | 'SHADOW' | 'ACTIVE';

  /** Ruta con punto, dentro del cuerpo de respuesta, del texto de confirmación. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  @Matches(/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/)
  confirmationPath?: string;

  /**
   * Capacidad de verificación que debe aprobar el comprobante adjunto antes
   * de ejecutar la herramienta. Sin un veredicto aceptado, vigente y sin
   * usar para esa misma imagen, la herramienta se rechaza.
   */
  @IsOptional()
  @IsString()
  @MaxLength(STABLE_KEY_MAX_LENGTH)
  @Matches(STABLE_KEY_PATTERN)
  verificationCapability?: string;

  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsIn([...ACCEPTABLE_TOOL_VERDICTS], { each: true })
  acceptedVerdicts?: string[];

  /**
   * Campo del cuerpo donde Conduit coloca el pasaporte firmado, además de
   * las cabeceras. El modelo no ve ese campo.
   */
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/)
  verificationParamName?: string;

  /**
   * Ruta del parámetro -> variable verificada de la capacidad de la
   * herramienta. Conduit escribe el valor desde el registro verificado y
   * el modelo no ve esos campos.
   */
  @IsOptional()
  @IsObject()
  verifiedParams?: Record<string, string>;

  /**
   * Qué hacer si el análisis falló por motivos técnicos. `REFUSE` (por
   * defecto) rechaza; `PROCEED_UNVERIFIED` ejecuta sin pasaporte y lo avisa
   * al backend con una cabecera. Un INVALID o un resultado dudoso real nunca
   * se salta la puerta.
   */
  @IsOptional()
  @IsIn(['REFUSE', 'PROCEED_UNVERIFIED'])
  onTechnicalFailure?: 'REFUSE' | 'PROCEED_UNVERIFIED';
}
