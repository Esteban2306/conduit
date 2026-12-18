import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'isPublic';

/**
 * Marca una ruta como pública a propósito. La autenticación sigue siendo por
 * controlador o ruta (`@UseGuards`); `ExplicitAuthGuard` (global) responde 403
 * a cualquier ruta que no declare ni guard ni `@Public()`.
 */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
