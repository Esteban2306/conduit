import { SetMetadata } from '@nestjs/common';

/**
 * Permisos de una API key. `admin` es acceso total (las keys anteriores a los
 * scopes lo conservan). Una ruta sin @RequireScope solo la abre `admin`.
 */
export const API_KEY_SCOPES = [
  'admin',
  'messages:send',
  'messages:read',
  'templates',
  'webhooks',
  'conversations:read',
  'bot:admin',
  'external',
  'ops',
] as const;

export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export const ADMIN_SCOPE: ApiKeyScope = 'admin';

export function isApiKeyScope(value: unknown): value is ApiKeyScope {
  return (
    typeof value === 'string' &&
    (API_KEY_SCOPES as readonly string[]).includes(value)
  );
}

/** Descarta scopes desconocidos guardados en la base: lo no reconocido no concede nada. */
export function knownScopes(stored: readonly string[]): ApiKeyScope[] {
  return stored.filter(isApiKeyScope);
}

export const REQUIRED_SCOPE_KEY = 'apiKeyRequiredScope';

/** Scope que una key necesita para llamar a esta ruta (en la clase o en el método). */
export const RequireScope = (scope: Exclude<ApiKeyScope, 'admin'>) =>
  SetMetadata(REQUIRED_SCOPE_KEY, scope);

/** Lo que ApiKeyGuard deja en request.user cuando la petición usa una API key. */
export interface ApiKeyPrincipal {
  sub: string;
  tenantId: string;
  role: string;
  scopes: ApiKeyScope[];
}
