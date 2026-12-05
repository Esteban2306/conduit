import { BadRequestException } from '@nestjs/common';
import { ClaimRuleController } from 'src/bot/claims/Claim.controller';
import { ClaimRuleRepository } from 'src/bot/claims/ClaimRuleRepository.service';

const row = (over: Record<string, unknown> = {}) => ({
  id: '1',
  botConfigId: 'b',
  key: 'booking.claim',
  description: '',
  mode: 'ACTIVE',
  priority: 10,
  claimPatterns: ['\\bcita\\b.{0,30}\\bagendad[ao]\\b'],
  denyPatterns: [],
  ignoreQuestions: true,
  evidence: [{ kind: 'tool', tools: ['crear_x'], scope: 'turn' }],
  remedy: { onExhausted: 'REPLACE' },
  notes: null,
  version: 1,
  ...over,
});

function make(rows: unknown[] = [row()]) {
  const prisma = {
    botClaimRule: {
      findMany: jest.fn().mockResolvedValue(rows),
      upsert: jest
        .fn()
        .mockImplementation(({ create }) =>
          Promise.resolve({ ...row(), ...create }),
        ),
    },
    toolDefinition: {
      findMany: jest.fn().mockResolvedValue([{ name: 'crear_x' }]),
    },
  };
  const bots = { findOne: jest.fn().mockResolvedValue({ id: 'b' }) };
  const repo = new ClaimRuleRepository(prisma as never, bots as never);
  return { repo, prisma, bots };
}

describe('ClaimRuleRepository', () => {
  it('upsert rechaza una regla con herramienta que el bot no tiene y no escribe', async () => {
    const { repo, prisma } = make();
    await expect(
      repo.upsert('b', 't', 'booking.claim', {
        claimPatterns: ['cita'],
        evidence: [{ kind: 'tool', tools: ['otra'], scope: 'turn' }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.botClaimRule.upsert).not.toHaveBeenCalled();
  });

  it('upsert válida guarda en SHADOW por defecto e invalida la caché', async () => {
    const { repo, prisma } = make();
    await repo.forBot('b');
    await repo.forBot('b');
    expect(prisma.botClaimRule.findMany).toHaveBeenCalledTimes(1);
    await repo.upsert('b', 't', 'booking.claim', {
      claimPatterns: ['cita'],
      evidence: [{ kind: 'tool', tools: ['crear_x'], scope: 'turn' }],
    });
    const [call] = prisma.botClaimRule.upsert.mock.calls as Array<
      [{ create: { mode: string } }]
    >;
    expect(call[0].create.mode).toBe('SHADOW');
    await repo.forBot('b');
    expect(prisma.botClaimRule.findMany).toHaveBeenCalledTimes(2);
  });

  it('forBot omite una fila corrupta y ordena por prioridad', async () => {
    const { repo } = make([
      row({ key: 'b', priority: 50 }),
      row({ key: 'rota', claimPatterns: ['(['] }),
      row({ key: 'a', priority: 5 }),
    ]);
    expect((await repo.forBot('b')).map((r) => r.rule.key)).toEqual(['a', 'b']);
  });

  it('forBot no carga reglas con evidencia vacía (el default del esquema)', async () => {
    const { repo } = make([row({ evidence: [] }), row({ key: 'ok' })]);
    expect((await repo.forBot('b')).map((x) => x.rule.key)).toEqual(['ok']);
  });

  it('el endpoint de prueba rechaza un cuerpo mal formado', async () => {
    const { repo } = make();
    const controller = new ClaimRuleController(repo, {} as never);
    const user = { tenantId: 't' } as never;
    await expect(
      controller.test('b', { text: 'x'.repeat(5000) }, user),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      controller.test(
        'b',
        { text: 'hola', turnTools: 'crear_x' as never },
        user,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('el endpoint de prueba devuelve la violación sin enviar nada', async () => {
    const { repo, prisma } = make();
    prisma.botClaimRule.findMany.mockResolvedValue([row()]);
    const controller = new ClaimRuleController(repo, {} as never);
    const user = { tenantId: 't' } as never;
    const bad = await controller.test(
      'b',
      { text: 'Tu cita quedó agendada' },
      user,
    );
    expect(bad.ok).toBe(false);
    expect(bad.violation?.ruleKey).toBe('booking.claim');
    const good = await controller.test(
      'b',
      { text: 'Tu cita quedó agendada', turnTools: ['crear_x'] },
      user,
    );
    expect(good.ok).toBe(true);
  });
});
