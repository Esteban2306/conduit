import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
} from 'class-validator';

/** La URL no se cambia: redirigiría entregas ya congeladas a otro destino. */
export class UpdateWebhookDto {
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1, { message: 'Debes especificar al menos un evento' })
  @IsString({ each: true })
  events?: string[];

  @IsOptional()
  @IsIn([1, 2])
  payloadVersion?: number;

  @IsOptional()
  @IsBoolean()
  includeContactData?: boolean;
}
