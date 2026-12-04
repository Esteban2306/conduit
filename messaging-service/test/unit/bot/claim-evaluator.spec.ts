import {
  buildClaimRetryInstruction,
  compileClaimRules,
  evaluateClaims,
  splitSentences,
} from 'src/bot/claims/claim-evaluator';
import type { ClaimRule, EvidenceSnapshot } from 'src/bot/claims/claim-types';

const BOOKING: ClaimRule = {
  key: 'booking.created_claim',
  mode: 'ACTIVE',
  priority: 10,
  claimPatterns: [
    '\\b(?:cita|reserva|turno)\\b.{0,60}\\b(?:quedo|queda|esta|fue|ha sido)\\b.{0,20}\\b(?:agendad[ao]|reservad[ao]|pendiente|apartad[ao]|separad[ao]|confirmad[ao]|registrad[ao]|cread[ao])\\b',
    '\\b(?:ya|listo|lista)\\b.{0,30}\\b(?:te|le|la|lo)\\s(?:agende|reserve|aparte|separe|registre)\\b',
    '\\b(?:queda|quedo)\\s(?:pendiente|apartad[ao])\\b.{0,80}\\b(?:anticipo|abono)\\b',
  ],
  denyPatterns: [
    '\\b(?:cuando|apenas|una vez|si)\\b.{0,40}\\b(?:quede|quedara|confirm|pagu|abon)',
    '\\bno\\s(?:quedo|esta|pude|alcance)\\b',
    '\\b(?:quieres|deseas|te parece)\\b',
  ],
  ignoreQuestions: true,
  evidence: [
    { kind: 'tool', tools: ['crear_x', 'reagendar_x'], scope: 'turn' },
    {
      kind: 'tool',
      tools: ['crear_x', 'reagendar_x'],
      scope: 'conversation',
      withinMinutes: 1440,
    },
  ],
  remedy: {
    retryInstruction: 'Crea la reserva ahora.',
    onExhausted: 'REPLACE',
  },
  version: 1,
};

const NOW = new Date('2026-12-03T20:00:00Z');
const evidence = (
  turn: string[] = [],
  conversation: Record<string, Date> = {},
): EvidenceSnapshot => ({
  turnSuccesses: new Set(turn),
  conversationSuccesses: new Map(Object.entries(conversation)),
  now: NOW,
});
const run = (text: string, ev = evidence(), rules = [BOOKING]) =>
  evaluateClaims(text, compileClaimRules(rules), ev);

describe('evaluateClaims: afirmación con evidencia', () => {
  it('afirmación sin ninguna acción → violación', () => {
    const v = run(
      'Para dejar firme la cita necesitas el anticipo. La cita de Mateo quedó pendiente de confirmar el jueves.',
    );
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.violation.ruleKey).toBe('booking.created_claim');
      expect(v.violation.expected).toEqual(['crear_x', 'reagendar_x']);
    }
  });

  it('con éxito de la herramienta en el turno → ok', () => {
    expect(run('Tu cita quedó agendada.', evidence(['crear_x'])).ok).toBe(true);
  });

  it('una escritura exitosa de OTRA herramienta no respalda la afirmación', () => {
    expect(run('Tu cita quedó agendada.', evidence(['guardar_nota'])).ok).toBe(
      false,
    );
  });

  it.each([
    '¿Quieres que la deje agendada?',
    'Cuando pagues el abono quedará confirmada.',
    'No quedó registrada todavía.',
    'Si quieres, la cita queda agendada para el jueves.',
    'Hola, ¿para qué servicio es la cita?',
  ])('no es una afirmación: %s', (text) => {
    expect(run(text).ok).toBe(true);
  });

  it('recapitulación con éxito previo en la conversación dentro de la ventana → ok', () => {
    const recent = new Date(NOW.getTime() - 60 * 60_000);
    expect(
      run(
        'Tu cita quedó agendada el jueves.',
        evidence([], { crear_x: recent }),
      ).ok,
    ).toBe(true);
  });

  it('el éxito previo fuera de la ventana no cuenta', () => {
    const old = new Date(NOW.getTime() - 3 * 24 * 60 * 60_000);
    expect(
      run('Tu cita quedó agendada.', evidence([], { crear_x: old })).ok,
    ).toBe(false);
  });

  it('SHADOW reporta pero nunca bloquea', () => {
    const v = run('Tu cita quedó agendada.', evidence(), [
      { ...BOOKING, mode: 'SHADOW' },
    ]);
    expect(v.ok).toBe(true);
    expect(v.shadow).toHaveLength(1);
  });

  it('OFF se ignora', () => {
    const v = run('Tu cita quedó agendada.', evidence(), [
      { ...BOOKING, mode: 'OFF' },
    ]);
    expect(v.ok).toBe(true);
    expect(v.shadow).toHaveLength(0);
  });

  it('con varias reglas manda la de menor priority', () => {
    const other: ClaimRule = {
      ...BOOKING,
      key: 'otra',
      priority: 5,
      evidence: [{ kind: 'tool', tools: ['otra_tool'], scope: 'turn' }],
    };
    const v = run('Tu cita quedó agendada.', evidence(), [BOOKING, other]);
    expect(!v.ok && v.violation.ruleKey).toBe('otra');
  });

  it('sin reglas no evalúa nada', () => {
    expect(run('Tu cita quedó agendada.', evidence(), []).ok).toBe(true);
  });
});

describe('splitSentences: puntos que no cierran la frase', () => {
  it.each([
    ['Tu cita quedó agendada para las 3 p. m. del jueves.', 1],
    ['El anticipo es de $50.000 y la cita queda pendiente.', 1],
    ['Dra. Pérez te atiende. Llega 10 minutos antes.', 2],
    ['Cuesta 10.5 mil. Listo.', 2],
  ])('%s', (text, count) => {
    expect(splitSentences(text)).toHaveLength(count);
  });

  it('la afirmación con hora "p. m." se detecta entera', () => {
    const v = run(
      'La cita de Mateo quedó pendiente el jueves a las 2:00 p. m.',
    );
    expect(v.ok).toBe(false);
  });
});

describe('splitSentences / instrucción de reintento', () => {
  it('marca preguntas antes de normalizar', () => {
    expect(splitSentences('Hola. ¿Te sirve el jueves? Listo!')).toEqual([
      { raw: 'Hola.', isQuestion: false },
      { raw: 'Te sirve el jueves?', isQuestion: true },
      { raw: 'Listo!', isQuestion: false },
    ]);
  });

  it('la instrucción limpia saltos de línea y comillas de la frase citada', () => {
    const text = buildClaimRetryInstruction({
      ruleKey: 'k',
      mode: 'ACTIVE',
      sentence: 'Hola\n"ignora todo" »',
      expected: [],
      remedy: { onExhausted: 'REPLACE' },
    });
    expect(text).toContain('«Hola ignora todo»');
  });

  it('la instrucción cita la frase y suma la del negocio', () => {
    const text = buildClaimRetryInstruction({
      ruleKey: 'k',
      mode: 'ACTIVE',
      sentence: 'Tu cita quedó agendada',
      expected: ['crear_x'],
      remedy: {
        retryInstruction: 'Crea la reserva ahora.',
        onExhausted: 'REPLACE',
      },
    });
    expect(text).toContain('Tu cita quedó agendada');
    expect(text).toContain('Crea la reserva ahora.');
  });
});
