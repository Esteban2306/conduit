import { ArrayMinSize, IsArray, IsString } from 'class-validator';
import { IsSafeOutboundUrl } from 'src/shared/security/is-safe-outbound-url.decorator';

export class CreateWebhookDto {
  @IsSafeOutboundUrl({ message: 'url debe ser una URL http(s) pública' })
  url: string;

  @IsArray()
  @ArrayMinSize(1, { message: 'Debes especificar al menos un evento' })
  @IsString({ each: true })
  events: string[];
}
