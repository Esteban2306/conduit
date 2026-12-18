import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { IS_PUBLIC_KEY } from 'src/api/middlewares/auth';

/** Método o clase de un controlador. */
export type AuthTarget = (...args: never[]) => unknown;

/**
 * ¿La ruta declara su autenticación? Sí si es `@Public()` (a propósito) o si
 * el método o el controlador llevan algún `@UseGuards`.
 */
export function declaresAuth(
  reflector: Reflector,
  targets: [AuthTarget, AuthTarget],
): boolean {
  if (reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets) === true) {
    return true;
  }
  const guards = reflector.getAllAndMerge<unknown[]>(GUARDS_METADATA, targets);
  return Array.isArray(guards) && guards.length > 0;
}

/**
 * Guardia global: cierra por defecto. Un controlador o ruta nueva sin
 * `@UseGuards(...)` ni `@Public()` responde 403 en vez de quedar abierta.
 * No autentica: la autenticación sigue siendo la del guard de cada ruta.
 */
@Injectable()
export class ExplicitAuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') return true;
    const targets: [AuthTarget, AuthTarget] = [
      context.getHandler() as unknown as AuthTarget,
      context.getClass() as unknown as AuthTarget,
    ];
    if (declaresAuth(this.reflector, targets)) return true;
    throw new ForbiddenException('Ruta sin autenticación declarada');
  }
}
