import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'isPublic';

/**
 * Marca documental: la autenticación es por controlador (`@UseGuards`), y
 * ningún guard global lee esta marca. Una ruta es pública simplemente porque
 * no lleva guard; el decorador deja explícito que es a propósito.
 */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
