import 'reflect-metadata';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { Reflector } from '@nestjs/core';
import {
  ExecutionContext,
  ForbiddenException,
  UseGuards,
} from '@nestjs/common';
import { METHOD_METADATA } from '@nestjs/common/constants';
import { Public } from 'src/api/middlewares/auth';
import {
  AuthTarget,
  ExplicitAuthGuard,
  declaresAuth,
} from 'src/auth/guards/explicit-auth.guard';

jest.mock('@whiskeysockets/baileys', () => ({}));

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return filesUnder(full);
    return full.endsWith('.ts') && !full.endsWith('.spec.ts') ? [full] : [];
  });
}

class SomeGuard {}

class Open {
  get() {}
}
@UseGuards(SomeGuard)
class OnClass {
  get() {}
}
class OnMethod {
  @UseGuards(SomeGuard)
  get() {}
}
class Marked {
  @Public()
  get() {}
}

describe('ExplicitAuthGuard (cierra por defecto)', () => {
  const reflector = new Reflector();
  const guard = new ExplicitAuthGuard(reflector);

  const ctx = (cls: { prototype: { get: () => void } }) =>
    ({
      getType: () => 'http',
      getHandler: () => cls.prototype.get,
      getClass: () => cls,
    }) as unknown as ExecutionContext;

  it('una ruta sin guard ni @Public responde 403', () => {
    expect(() => guard.canActivate(ctx(Open))).toThrow(ForbiddenException);
  });

  it('con @UseGuards en el controlador o en el método pasa', () => {
    expect(guard.canActivate(ctx(OnClass))).toBe(true);
    expect(guard.canActivate(ctx(OnMethod))).toBe(true);
  });

  it('con @Public pasa', () => {
    expect(guard.canActivate(ctx(Marked))).toBe(true);
  });

  it('todas las rutas reales declaran su autenticación', () => {
    const missing: string[] = [];
    let routes = 0;
    for (const file of filesUnder(join(__dirname, '../../../src'))) {
      if (!/@Controller\(/.test(readFileSync(file, 'utf8'))) continue;
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require(file) as Record<string, unknown>;
      for (const exported of Object.values(mod)) {
        if (typeof exported !== 'function') continue;
        const cls = exported as AuthTarget & { prototype: object };
        for (const name of Object.getOwnPropertyNames(cls.prototype)) {
          const handler = (cls.prototype as Record<string, unknown>)[name];
          if (
            typeof handler !== 'function' ||
            Reflect.getMetadata(METHOD_METADATA, handler) === undefined
          ) {
            continue;
          }
          routes++;
          if (!declaresAuth(reflector, [handler as AuthTarget, cls])) {
            missing.push(`${cls.name}.${name}`);
          }
        }
      }
    }
    // Si el escaneo no encontrara rutas, la prueba pasaría en vacío.
    expect(routes).toBeGreaterThan(50);
    expect(missing).toEqual([]);
  });
});
