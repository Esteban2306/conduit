import 'reflect-metadata';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash } from 'node:crypto';
import { ApiAuthGuard } from 'src/auth/guards/api-auth.guard';
import { TenantAdminGuard } from 'src/auth/guards/tenant-admin.guard';
import { ApiKeyController } from 'src/auth/api-key.controller';
import { ApiKeyService } from 'src/auth/api/ApiKeyService';
import {
  ApiKeyPrincipal,
  ApiKeyScope,
  RequireScope,
} from 'src/auth/api/api-key-scopes';

class Plain {
  open() {}
  @RequireScope('messages:send')
  send() {}
}

@RequireScope('bot:admin')
class ClassScoped {
  admin() {}
  @RequireScope('conversations:read')
  read() {}
}

function contextFor(
  target: new () => object,
  method: string,
  headers: Record<string, string>,
): { context: ExecutionContext; request: Record<string, unknown> } {
  const request: Record<string, unknown> = { headers };
  const context = {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => (target.prototype as Record<string, () => void>)[method],
    getClass: () => target,
  } as unknown as ExecutionContext;
  return { context, request };
}

function guardWith(scopes: ApiKeyScope[] | 'jwt') {
  const jwt = { canActivate: jest.fn(() => Promise.resolve(true)) };
  const apiKey = {
    canActivate: jest.fn((ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<Record<string, unknown>>();
      const principal: ApiKeyPrincipal = {
        sub: 'apikey:1',
        tenantId: 't1',
        role: 'ADMIN',
        scopes: scopes === 'jwt' ? [] : scopes,
      };
      req.user = principal;
      return Promise.resolve(true);
    }),
  };
  const guard = new ApiAuthGuard(
    jwt as never,
    apiKey as never,
    new Reflector(),
  );
  const headers: Record<string, string> =
    scopes === 'jwt' ? {} : { 'x-api-key': 'ck_x' };
  return { guard, jwt, headers };
}

describe('ApiAuthGuard: scopes de las API keys', () => {
  it('una key admin pasa incluso en una ruta sin scope declarado', async () => {
    const { guard, headers } = guardWith(['admin']);
    const { context } = contextFor(Plain, 'open', headers);
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it('una key con scope limitado NO pasa en una ruta sin scope declarado', async () => {
    const { guard, headers } = guardWith(['messages:send']);
    const { context } = contextFor(Plain, 'open', headers);
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('pasa solo si la key tiene el scope que exige la ruta', async () => {
    const allowed = guardWith(['messages:send']);
    await expect(
      allowed.guard.canActivate(
        contextFor(Plain, 'send', allowed.headers).context,
      ),
    ).resolves.toBe(true);

    const denied = guardWith(['messages:read']);
    await expect(
      denied.guard.canActivate(
        contextFor(Plain, 'send', denied.headers).context,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('el scope del método tiene prioridad sobre el de la clase', async () => {
    const reader = guardWith(['conversations:read']);
    await expect(
      reader.guard.canActivate(
        contextFor(ClassScoped, 'read', reader.headers).context,
      ),
    ).resolves.toBe(true);
    await expect(
      reader.guard.canActivate(
        contextFor(ClassScoped, 'admin', reader.headers).context,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    const botAdmin = guardWith(['bot:admin']);
    await expect(
      botAdmin.guard.canActivate(
        contextFor(ClassScoped, 'admin', botAdmin.headers).context,
      ),
    ).resolves.toBe(true);
  });

  it('los usuarios con JWT no se rigen por scopes', async () => {
    const { guard, jwt, headers } = guardWith('jwt');
    const { context } = contextFor(Plain, 'open', headers);
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(jwt.canActivate).toHaveBeenCalled();
  });
});

describe('ApiKeyService: scopes', () => {
  function service(row: Record<string, unknown> | null) {
    const prisma = {
      apiKey: {
        findFirst: jest.fn(() => Promise.resolve(row)),
        update: jest.fn(() => Promise.resolve({})),
        create: jest.fn(() => Promise.resolve({})),
      },
    };
    return { svc: new ApiKeyService(prisma as never), prisma };
  }

  it('descarta los scopes desconocidos guardados en la base', async () => {
    const raw = 'ck_' + 'a'.repeat(48);
    const { svc } = service({
      id: 'k1',
      tenantId: 't1',
      keyHash: createHash('sha256').update(raw).digest('hex'),
      scopes: ['messages:send', 'inventado', 'superadmin'],
    });
    const result = await svc.validate(raw);
    expect(result?.scopes).toEqual(['messages:send']);
  });

  it('sin scopes la key nueva es admin (compatibilidad)', async () => {
    const { svc, prisma } = service(null);
    await svc.create('t1', 'integración');
    const [call] = prisma.apiKey.create.mock.calls as unknown as Array<
      [{ data: { scopes: string[] } }]
    >;
    expect(call[0].data.scopes).toEqual(['admin']);
  });
});

describe('Gestión de API keys', () => {
  it('solo propietario/administrador pueden crear, listar o revocar keys', () => {
    const guards = Reflect.getMetadata('__guards__', ApiKeyController) as
      | unknown[]
      | undefined;
    expect(guards).toContain(TenantAdminGuard);
  });
});

describe('Cobertura de scopes en los controladores', () => {
  // Rutas que a propósito solo abre una key `admin`: entregan secretos,
  // controlan sesiones de WhatsApp o apagan el bot de todo el tenant.
  const ADMIN_ONLY = [
    'src/channels/whatsapp/Connection.controller.ts',
    'src/external/integrations/ExternalIntegration.controller.ts',
    'src/bot/pause/SystemPause.controller.ts',
  ];

  const files = execSync('grep -rl "UseGuards(ApiAuthGuard" src')
    .toString()
    .split('\n')
    .filter(Boolean);

  it('encuentra los controladores protegidos con ApiAuthGuard', () => {
    expect(files.length).toBeGreaterThan(15);
  });

  it.each(files)(
    '%s declara su scope (o es admin-only a propósito)',
    (file) => {
      const source = readFileSync(file, 'utf8');
      if (ADMIN_ONLY.includes(file)) {
        expect(source).not.toContain('@RequireScope');
        return;
      }
      expect(source).toContain('@RequireScope(');
      // Si el guard va por método (ExternalData), cada método necesita su scope.
      const perMethod = (
        source.match(/^ {2}@UseGuards\(ApiAuthGuard\)/gm) ?? []
      ).length;
      if (perMethod > 0) {
        const scoped = (source.match(/^ {2}@RequireScope\(/gm) ?? []).length;
        expect(scoped).toBeGreaterThanOrEqual(perMethod);
      }
    },
  );
});
