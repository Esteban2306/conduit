import {
  storedRuleProblems,
  validateClaimRuleInput,
} from 'src/bot/claims/claim-validation';
import { ClaimGuardService } from 'src/bot/claims/ClaimGuard.service';
import { EvidenceSource } from 'src/bot/claims/EvidenceSource.service';
import type { CompiledClaimRule } from 'src/bot/claims/claim-types';
import { compileClaimRules } from 'src/bot/claims/claim-evaluator';
import type { RecordedOutcome } from 'src/bot/tools/tool-outcome';

const TOOLS = new Set(['crear_x', 'reagendar_x']);
const valid = {
  mode: 'SHADOW' as const,
  claimPatterns: ['\\bcita\\b.{0,30}\\bagendad[ao]\\b'],
  evidence: [{ kind: 'tool', tools: ['crear_x'], scope: 'turn' }],
};

describe('validateClaimRuleInput', () => {
  it('acepta una regla correcta', () => {
    expect(validateClaimRuleInput('booking.claim', valid, TOOLS)).toEqual([]);
  });

  it.each([
    ['key inválida', 'Booking Claim', valid],
    ['sin patrones', 'k1', { ...valid, claimPatterns: [] }],
    [
      'patrón con cuantificadores anidados',
      'k1',
      { ...valid, claimPatterns: ['(a+)+b'] },
    ],
    ['patrón que no compila', 'k1', { ...valid, claimPatterns: ['(['] }],
    ['sin evidencia', 'k1', { ...valid, evidence: [] }],
    [
      'herramienta inexistente',
      'k1',
      {
        ...valid,
        evidence: [{ kind: 'tool', tools: ['no_existe'], scope: 'turn' }],
      },
    ],
    [
      'ventana fuera de rango',
      'k1',
      {
        ...valid,
        evidence: [
          {
            kind: 'tool',
            tools: ['crear_x'],
            scope: 'conversation',
            withinMinutes: 99999,
          },
        ],
      },
    ],
    [
      'kind no soportado',
      'k1',
      { ...valid, evidence: [{ kind: 'probe', tool: 'crear_x' }] },
    ],
    ['ACTIVE sin fallbackText', 'k1', { ...valid, mode: 'ACTIVE' as const }],
    [
      'patrón con tilde (nunca casaría)',
      'k1',
      { ...valid, claimPatterns: ['cita quedó'] },
    ],
    ['patrón con mayúscula', 'k1', { ...valid, claimPatterns: ['Cita'] }],
    ['remedy que no es objeto', 'k1', { ...valid, remedy: 'abc' }],
    ['cuerpo nulo', 'k1', null],
    ['ignoreQuestions no booleano', 'k1', { ...valid, ignoreQuestions: 'si' }],
    ['modo inválido', 'k1', { ...valid, mode: 'LOUD' as never }],
    [
      'retryInstruction muy larga',
      'k1',
      {
        ...valid,
        remedy: { onExhausted: 'REPLACE', retryInstruction: 'x'.repeat(601) },
      },
    ],
    [
      'fallbackText que filtra internos',
      'k1',
      {
        ...valid,
        remedy: {
          onExhausted: 'REPLACE',
          fallbackText: 'Falló crear_x en el backend',
        },
      },
    ],
  ])('rechaza: %s', (_label, key, input) => {
    expect(
      validateClaimRuleInput(key, input as never, TOOLS).length,
    ).toBeGreaterThan(0);
  });
});

describe('reglas guardadas con forma inválida', () => {
  it('storedRuleProblems detecta evidencia vacía, sin tools y patrones lentos', () => {
    const base = {
      claimPatterns: ['cita'],
      denyPatterns: [],
      evidence: [{ kind: 'tool', tools: ['x'], scope: 'turn' }],
    };
    expect(storedRuleProblems(base)).toEqual([]);
    expect(
      storedRuleProblems({ ...base, evidence: [] }).length,
    ).toBeGreaterThan(0);
    expect(
      storedRuleProblems({
        ...base,
        evidence: [{ kind: 'tool', scope: 'turn' }],
      }).length,
    ).toBeGreaterThan(0);
    expect(
      storedRuleProblems({ ...base, claimPatterns: ['(a+)+b'] }).length,
    ).toBeGreaterThan(0);
  });
});

describe('ClaimGuardService', () => {
  const rule = compileClaimRules([
    {
      key: 'k',
      mode: 'ACTIVE',
      priority: 1,
      claimPatterns: ['\\bcita\\b.{0,30}\\bagendad[ao]\\b'],
      denyPatterns: [],
      ignoreQuestions: true,
      evidence: [
        {
          kind: 'tool',
          tools: ['crear_x'],
          scope: 'conversation',
          withinMinutes: 60,
        },
      ],
      remedy: { onExhausted: 'REPLACE' },
      version: 1,
    },
  ]);
  const ok = (tool: string): RecordedOutcome => ({
    tool,
    readOnly: false,
    outcome: { kind: 'SUCCESS' } as never,
  });
  const make = (rules: CompiledClaimRule[], rows: unknown[] = []) => {
    const findMany = jest.fn().mockResolvedValue(rows);
    const evidence = new EvidenceSource({
      toolInvocation: { findMany },
    } as never);
    const guard = new ClaimGuardService(
      { forBot: () => Promise.resolve(rules) } as never,
      evidence,
    );
    return { guard, findMany };
  };
  const input = (text: string, recorded: RecordedOutcome[] = []) => ({
    botConfigId: 'b',
    conversationId: 'c',
    text,
    recorded,
  });

  it('sin reglas o sin afirmación no toca la base', async () => {
    const a = make([]);
    expect((await a.guard.check(input('Tu cita quedó agendada'))).ok).toBe(
      true,
    );
    const b = make(rule);
    expect((await b.guard.check(input('Hola, ¿qué servicio?'))).ok).toBe(true);
    expect(a.findMany).not.toHaveBeenCalled();
    expect(b.findMany).not.toHaveBeenCalled();
  });

  it('si el turno ya trae el éxito no consulta la conversación', async () => {
    const { guard, findMany } = make(rule);
    expect(
      (await guard.check(input('Tu cita quedó agendada', [ok('crear_x')]))).ok,
    ).toBe(true);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('consulta la conversación y acepta un éxito reciente', async () => {
    const { guard, findMany } = make(rule, [
      { createdAt: new Date(), toolDefinition: { name: 'crear_x' } },
    ]);
    expect((await guard.check(input('Tu cita quedó agendada'))).ok).toBe(true);
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it('sin éxito en el turno ni en la conversación → violación', async () => {
    const { guard } = make(rule, []);
    const verdict = await guard.check(input('Tu cita quedó agendada'));
    expect(verdict.ok).toBe(false);
  });

  it('si la base falla, el seguro se omite y no tumba la respuesta', async () => {
    const guard = new ClaimGuardService(
      { forBot: () => Promise.reject(new Error('db caída')) } as never,
      {} as never,
    );
    expect((await guard.check(input('Tu cita quedó agendada'))).ok).toBe(true);
  });
});
