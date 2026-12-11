import { GUARDS_METADATA } from '@nestjs/common/constants';
import { TenantAdminGuard } from 'src/auth/guards/tenant-admin.guard';
import { ApiAuthGuard } from 'src/auth/guards/api-auth.guard';
import { SpecialistController } from 'src/bot/specialists/admin/Specialist.controller';

const guardsOf = (target: object): unknown[] =>
  (Reflect.getMetadata(GUARDS_METADATA, target) as unknown[] | undefined) ?? [];

const proto = SpecialistController.prototype as unknown as Record<
  string,
  object
>;

describe('SpecialistController: permisos', () => {
  it('toda la clase exige autenticación', () => {
    expect(guardsOf(SpecialistController)).toContain(ApiAuthGuard);
  });

  it.each(['create', 'update', 'restore', 'archive', 'unarchive'])(
    '%s exige además ser propietario o administrador',
    (method) => {
      expect(guardsOf(proto[method])).toContain(TenantAdminGuard);
    },
  );

  it.each(['list', 'getByKey', 'get', 'listVersions', 'getVersion'])(
    '%s solo exige autenticación (es de consulta)',
    (method) => {
      expect(guardsOf(proto[method])).not.toContain(TenantAdminGuard);
    },
  );
});

describe('SpecialistController: delegación con el tenant del token', () => {
  const service = {
    list: jest.fn(),
    getByKey: jest.fn(),
    get: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    restore: jest.fn(),
    archive: jest.fn(),
    unarchive: jest.fn(),
    listVersions: jest.fn(),
    getVersion: jest.fn(),
  };
  const settings = { get: jest.fn() };
  const controller = new SpecialistController(
    service as never,
    settings as never,
  );
  const user = { sub: 'user-1', tenantId: 'tenant-del-token', role: 'ADMIN' };

  beforeEach(() => jest.clearAllMocks());

  it('create pasa el tenant y el autor del token', async () => {
    await controller.create(user, { name: 'x' });
    expect(service.create).toHaveBeenCalledWith('tenant-del-token', 'user-1', {
      name: 'x',
    });
  });

  it('update y restore pasan tenant, autor e id', async () => {
    await controller.update(user, 'id-1', { name: 'y' });
    expect(service.update).toHaveBeenCalledWith(
      'tenant-del-token',
      'user-1',
      'id-1',
      { name: 'y' },
    );
    await controller.restore(user, 'id-1', 3, {});
    expect(service.restore).toHaveBeenCalledWith(
      'tenant-del-token',
      'user-1',
      'id-1',
      3,
      {},
    );
  });

  it('las consultas usan solo el tenant del token', async () => {
    await controller.list(user, {});
    await controller.get(user, 'id-1');
    await controller.getByKey(user, 'clave');
    await controller.listVersions(user, 'id-1');
    await controller.getVersion(user, 'id-1', 2);
    for (const call of [
      service.list.mock.calls[0],
      service.get.mock.calls[0],
      service.getByKey.mock.calls[0],
      service.listVersions.mock.calls[0],
      service.getVersion.mock.calls[0],
    ]) {
      expect((call as unknown[])[0]).toBe('tenant-del-token');
    }
  });

  it('archive y unarchive usan el tenant del token', async () => {
    await controller.archive(user, 'id-1');
    await controller.unarchive(user, 'id-1');
    expect(service.archive).toHaveBeenCalledWith('tenant-del-token', 'id-1');
    expect(service.unarchive).toHaveBeenCalledWith('tenant-del-token', 'id-1');
  });

  it.each([
    [true, true],
    [false, false],
    [undefined, false],
    ['true', false],
  ])(
    'runtime con specialists.enabled=%j informa enabled=%j',
    (value, enabled) => {
      settings.get.mockReturnValue(value);
      expect(controller.runtime()).toEqual({ enabled });
      expect(settings.get).toHaveBeenCalledWith('specialists.enabled');
      expect(service.get).not.toHaveBeenCalled();
    },
  );
});
