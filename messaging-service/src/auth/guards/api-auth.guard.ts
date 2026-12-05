import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { JwtGuard } from './jwt-auth.guard';
import { ApiKeyGuard } from 'src/auth/api/ApiKeyGuard';
import {
  ADMIN_SCOPE,
  ApiKeyPrincipal,
  ApiKeyScope,
  REQUIRED_SCOPE_KEY,
} from 'src/auth/api/api-key-scopes';

@Injectable()
export class ApiAuthGuard implements CanActivate {
  constructor(
    private readonly jwtGuard: JwtGuard,
    private readonly apiKeyGuard: ApiKeyGuard,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const hasApiKey = Boolean(request.headers['x-api-key']);

    if (!hasApiKey) {
      return this.jwtGuard.canActivate(context) as Promise<boolean>;
    }

    await this.apiKeyGuard.canActivate(context);
    this.assertScope(context, request);
    return true;
  }

  /**
   * Una key con `admin` pasa siempre. Si no, la ruta debe declarar el scope
   * que exige (@RequireScope) y la key debe tenerlo: una ruta sin declarar
   * es solo para `admin`. Los usuarios con JWT se rigen por su rol.
   */
  private assertScope(context: ExecutionContext, request: Request): void {
    const principal = (request as Request & { user?: ApiKeyPrincipal }).user;
    const scopes: ApiKeyScope[] = principal?.scopes ?? [];
    if (scopes.includes(ADMIN_SCOPE)) return;

    const required = this.reflector.getAllAndOverride<ApiKeyScope | undefined>(
      REQUIRED_SCOPE_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!required || !scopes.includes(required)) {
      throw new ForbiddenException(
        'La API key no tiene permiso para esta operación.',
      );
    }
  }
}
