import { IntentRepository } from 'src/bot/intent/IntentRepository.service';
import { DEFAULT_PHOTO_REQUEST } from 'src/bot/router/photo-request';
import { SPA_SEEDS } from './fixture';

/** Argumentos con los que el repositorio llama a `botIntent.upsert`. */
interface UpsertArgs {
  create: { key: string; mode: string; [field: string]: unknown };
}

function build(existing: Array<{ key: string; handler: string }> = []) {
  const saved: UpsertArgs[] = [];
  const prisma = {
    botIntent: {
      findMany: jest.fn((): Promise<unknown[]> => Promise.resolve([])),
      findUnique: jest.fn(
        ({ where }: { where: { botConfigId_key: { key: string } } }) =>
          Promise.resolve(
            existing.find((e) => e.key === where.botConfigId_key.key) ?? null,
          ),
      ),
      upsert: jest.fn((args: UpsertArgs) => {
        saved.push(args);
        return Promise.resolve({
          id: 'i1',
          botConfigId: 'bot',
          version: 1,
          ...args.create,
        });
      }),
    },
    botAiSettings: {
      findUnique: jest.fn(() =>
        Promise.resolve({ agentName: 'Sofía', companyName: 'Leonice' }),
      ),
    },
  };
  const repo = new IntentRepository(
    prisma as never,
    { findOne: jest.fn(() => Promise.resolve({})) } as never,
    { get: () => 'America/Bogota' } as never,
  );
  (repo as unknown as { logger: object }).logger = {
    warn: jest.fn(),
    error: jest.fn(),
  };
  return { repo, prisma, saved };
}

const template = {
  name: 'Promo',
  handler: 'TEMPLATE',
  patterns: ['^promo$'],
  variants: { default: ['Hola {{agente}}'] },
};

describe('IntentRepository', () => {
  it('guarda una definición válida; una intención nueva nace en SOMBRA', async () => {
    const { repo, saved } = build();
    const out = await repo.upsert('bot', 't', 'promo', template);
    expect(saved[0].create.mode).toBe('SHADOW');
    expect(out.key).toBe('promo');
  });

  it('rechaza definiciones inválidas con la lista de problemas', async () => {
    const { repo, saved } = build();
    await expect(
      repo.upsert('bot', 't', 'promo', { ...template, patterns: ['(a+)+$'] }),
    ).rejects.toMatchObject({
      response: { problems: expect.any(Array) as unknown },
    });
    expect(saved).toHaveLength(0);
  });

  it('fallbackTo debe apuntar a una intención LLM_SLIM existente', async () => {
    const seed = SPA_SEEDS.find((s) => s.key === 'treatment_info');
    if (!seed) throw new Error('El catálogo de ejemplo no trae treatment_info');
    const { lockedMode, ...definition } = seed;
    void lockedMode;
    const missing = build();
    await expect(
      missing.repo.upsert('bot', 't', 'treatment_info', definition),
    ).rejects.toThrow(/fallbackTo/);

    const wrong = build([{ key: 'treatment_question', handler: 'TEMPLATE' }]);
    await expect(
      wrong.repo.upsert('bot', 't', 'treatment_info', definition),
    ).rejects.toThrow(/fallbackTo/);

    const ok = build([{ key: 'treatment_question', handler: 'LLM_SLIM' }]);
    await expect(
      ok.repo.upsert('bot', 't', 'treatment_info', definition),
    ).resolves.toBeDefined();
  });

  it('forBot arma el conjunto con identidad, modo por clave y sin las apagadas', async () => {
    const { repo, prisma } = build();
    (prisma.botIntent.findMany as jest.Mock).mockResolvedValueOnce([
      {
        id: '1',
        key: 'a',
        name: 'A',
        description: '',
        handler: 'TEMPLATE',
        mode: 'ACTIVE',
        priority: 1,
        patterns: ['^a$'],
        denyPatterns: [],
        maxTokens: 5,
        respectsOpenFlow: false,
        allowsQuestion: true,
        negationOk: false,
        fixedConfidence: null,
        aiClassifiable: false,
        config: {},
        variants: { default: ['x'] },
        cooldownSeconds: 0,
        schedule: null,
        notes: null,
        version: 1,
      },
      {
        id: '2',
        key: 'b',
        name: 'B',
        description: '',
        handler: 'TEMPLATE',
        mode: 'OFF',
        priority: 2,
        patterns: ['^b$'],
        denyPatterns: [],
        maxTokens: 5,
        respectsOpenFlow: false,
        allowsQuestion: true,
        negationOk: false,
        fixedConfidence: null,
        aiClassifiable: false,
        config: {},
        variants: { default: ['x'] },
        cooldownSeconds: 0,
        schedule: null,
        notes: null,
        version: 1,
      },
    ]);
    const set = await repo.forBot('bot');
    expect(set.compiled.map((c) => c.record.key)).toEqual(['a']);
    expect(set.modeOf('a')).toBe('ACTIVE');
    expect(set.modeOf('desconocida')).toBe('SHADOW');
    expect(set.agent).toBe('Sofía');
    await repo.forBot('bot');
    expect(prisma.botIntent.findMany).toHaveBeenCalledTimes(1);
  });

  it('si la tabla no existe (migración pendiente) no rompe: no clasifica', async () => {
    const { repo, prisma } = build();
    (prisma.botIntent.findMany as jest.Mock).mockRejectedValueOnce(
      new Error('relation does not exist'),
    );
    const set = await repo.forBot('bot');
    expect(set.compiled).toEqual([]);
  });

  describe('regla del pedido de foto', () => {
    it('sin regla, o si la base falla, rige el respaldo de siempre', async () => {
      const { repo, prisma } = build();
      expect(await repo.photoRequestRule('bot')).toEqual(DEFAULT_PHOTO_REQUEST);
      prisma.botIntent.findMany.mockRejectedValueOnce(new Error('sin base'));
      repo.invalidate('bot');
      expect(await repo.photoRequestRule('bot')).toEqual(DEFAULT_PHOTO_REQUEST);
    });

    it.each(['OFF', 'SHADOW'])('una regla en %s no actúa', async (mode) => {
      const { repo, prisma } = build();
      prisma.botIntent.findMany.mockResolvedValueOnce([
        {
          id: 'r',
          botConfigId: 'bot',
          key: 'rule.photo_request',
          name: 'Pedido de foto',
          description: '',
          handler: 'HANDOFF',
          mode,
          priority: 100,
          patterns: [],
          denyPatterns: [],
          maxTokens: 12,
          respectsOpenFlow: false,
          allowsQuestion: true,
          negationOk: false,
          fixedConfidence: null,
          aiClassifiable: false,
          config: { reason: 'Aviso propio' },
          variants: { subjects: ['uñas'] },
          cooldownSeconds: 0,
          schedule: null,
          notes: null,
          version: 1,
        },
      ] as never);
      expect(await repo.photoRequestRule('bot')).toEqual(DEFAULT_PHOTO_REQUEST);
    });

    it('con regla del bot usa sus palabras y su aviso', async () => {
      const { repo, prisma } = build();
      prisma.botIntent.findMany.mockResolvedValueOnce([
        {
          id: 'r',
          botConfigId: 'bot',
          key: 'rule.photo_request',
          name: 'Pedido de foto',
          description: '',
          handler: 'HANDOFF',
          mode: 'ACTIVE',
          priority: 100,
          patterns: [],
          denyPatterns: [],
          maxTokens: 12,
          respectsOpenFlow: false,
          allowsQuestion: true,
          negationOk: false,
          fixedConfidence: null,
          aiClassifiable: false,
          config: { reason: 'Aviso propio' },
          variants: { subjects: ['uñas'] },
          cooldownSeconds: 0,
          schedule: null,
          notes: null,
          version: 1,
        },
      ] as never);
      expect(await repo.photoRequestRule('bot')).toEqual({
        subjects: ['unas'],
        notice: 'Aviso propio',
      });
    });
  });

  describe('regla de espera del equipo', () => {
    it('sin regla, o si la base falla, el bot espera en silencio', async () => {
      const { repo, prisma } = build();
      expect(await repo.teamWaitNote('bot')).toBeNull();
      prisma.botIntent.findMany.mockRejectedValueOnce(new Error('sin base'));
      repo.invalidate('bot');
      expect(await repo.teamWaitNote('bot')).toBeNull();
    });

    it('en SOMBRA no actúa', async () => {
      const { repo, prisma } = build();
      prisma.botIntent.findMany.mockResolvedValueOnce([
        {
          id: 'w',
          botConfigId: 'bot',
          key: 'rule.team_wait',
          name: 'Espera del equipo',
          description: '',
          handler: 'TEMPLATE',
          mode: 'SHADOW',
          priority: 100,
          patterns: [],
          denyPatterns: [],
          maxTokens: 12,
          respectsOpenFlow: false,
          allowsQuestion: true,
          negationOk: false,
          fixedConfidence: null,
          aiClassifiable: false,
          config: { reason: 'Nota de espera' },
          variants: {},
          cooldownSeconds: 0,
          schedule: null,
          notes: null,
          version: 1,
        },
      ] as never);
      expect(await repo.teamWaitNote('bot')).toBeNull();
    });

    it('activa entrega su nota', async () => {
      const { repo, prisma } = build();
      prisma.botIntent.findMany.mockResolvedValueOnce([
        {
          id: 'w',
          botConfigId: 'bot',
          key: 'rule.team_wait',
          name: 'Espera del equipo',
          description: '',
          handler: 'TEMPLATE',
          mode: 'ACTIVE',
          priority: 100,
          patterns: [],
          denyPatterns: [],
          maxTokens: 12,
          respectsOpenFlow: false,
          allowsQuestion: true,
          negationOk: false,
          fixedConfidence: null,
          aiClassifiable: false,
          config: { reason: 'Nota de espera' },
          variants: {},
          cooldownSeconds: 0,
          schedule: null,
          notes: null,
          version: 1,
        },
      ] as never);
      expect(await repo.teamWaitNote('bot')).toBe('Nota de espera');
    });
  });

  describe('regla de cierre de conversación', () => {
    it('sin regla o con la base caída no actúa', async () => {
      const { repo, prisma } = build();
      expect(await repo.conversationEndActive('bot')).toBe(false);
      prisma.botIntent.findMany.mockRejectedValueOnce(new Error('sin base'));
      repo.invalidate('bot');
      expect(await repo.conversationEndActive('bot')).toBe(false);
    });

    it.each([
      ['OFF', false],
      ['SHADOW', false],
      ['ACTIVE', true],
    ])('en %s actúa: %s', async (mode, expected) => {
      const { repo, prisma } = build();
      prisma.botIntent.findMany.mockResolvedValueOnce([
        {
          id: 'c',
          botConfigId: 'bot',
          key: 'rule.conversation_end',
          name: 'Cierre de conversación',
          description: '',
          handler: 'TEMPLATE',
          mode,
          priority: 100,
          patterns: [],
          denyPatterns: [],
          maxTokens: 12,
          respectsOpenFlow: false,
          allowsQuestion: true,
          negationOk: false,
          fixedConfidence: null,
          aiClassifiable: false,
          config: {},
          variants: {},
          cooldownSeconds: 0,
          schedule: null,
          notes: null,
          version: 1,
        },
      ] as never);
      expect(await repo.conversationEndActive('bot')).toBe(expected);
    });
  });
});
