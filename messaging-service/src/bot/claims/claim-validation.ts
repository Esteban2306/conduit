import { checkPattern, MAX_PATTERNS } from 'src/bot/intent/intent-validation';
import { leaksInternals } from 'src/bot/router/stalled-reply';
import type { ClaimRuleMode, EvidenceSpec } from './claim-types';

export const MAX_RETRY_INSTRUCTION_CHARS = 600;
export const MAX_FALLBACK_CHARS = 300;
export const MAX_TEXT_FIELD_CHARS = 1000;
export const MAX_EVIDENCE_SPECS = 10;
export const MAX_WITHIN_MINUTES = 10_080;
const KEY_FORMAT = /^[a-z][a-z0-9_.-]{1,62}$/;
const MODES: ClaimRuleMode[] = ['OFF', 'SHADOW', 'ACTIVE'];

export interface ClaimRuleInput {
  description?: string;
  mode?: ClaimRuleMode;
  priority?: number;
  claimPatterns?: unknown;
  denyPatterns?: unknown;
  ignoreQuestions?: boolean;
  evidence?: unknown;
  remedy?: {
    retryInstruction?: string;
    onExhausted?: string;
    fallbackText?: string;
  };
  notes?: string;
}

function checkPatterns(
  label: string,
  value: unknown,
  required: boolean,
): string[] {
  if (!Array.isArray(value) || value.length > MAX_PATTERNS) {
    return [`${label} debe ser una lista de hasta ${MAX_PATTERNS}`];
  }
  if (required && value.length === 0) {
    return [`${label} necesita al menos un patrón`];
  }
  return value.flatMap((p) => {
    const problem = checkPattern(p);
    if (problem) return [problem];
    // Los patrones se aplican al texto normalizado: minúsculas, sin tildes ni signos.
    const literal = (p as string).replace(/\\./g, '');
    return /[A-Z\u0080-\uFFFF]/.test(literal)
      ? [
          `el patrón "${(p as string).slice(0, 60)}" se aplica sobre texto normalizado (minúsculas, sin tildes ni signos): nunca casaría`,
        ]
      : [];
  });
}

/** Problemas de forma de una regla ya guardada (sin mirar las herramientas): las que fallan no se cargan. */
export function storedRuleProblems(rule: {
  claimPatterns: unknown;
  denyPatterns: unknown;
  evidence: unknown;
}): string[] {
  return [
    ...checkPatterns('claimPatterns', rule.claimPatterns, true),
    ...checkPatterns('denyPatterns', rule.denyPatterns, false),
    ...checkEvidence(rule.evidence, null),
  ];
}

function checkEvidence(
  value: unknown,
  knownTools: ReadonlySet<string> | null,
): string[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > MAX_EVIDENCE_SPECS
  ) {
    return [
      `evidence debe ser una lista de 1 a ${MAX_EVIDENCE_SPECS} elementos`,
    ];
  }
  const problems: string[] = [];
  for (const spec of value as Array<Partial<EvidenceSpec>>) {
    if (spec?.kind !== 'tool') {
      problems.push('evidence: solo se admite kind "tool"');
      continue;
    }
    if (
      !Array.isArray(spec.tools) ||
      spec.tools.length === 0 ||
      spec.tools.some((t) => typeof t !== 'string')
    ) {
      problems.push('evidence.tools debe ser una lista de nombres');
      continue;
    }
    for (const tool of spec.tools) {
      if (knownTools && !knownTools.has(tool))
        problems.push(
          `evidence: la herramienta "${tool}" no existe activa en este bot (publícala antes que la regla)`,
        );
    }
    if (spec.scope === 'conversation') {
      const minutes = (spec as { withinMinutes?: unknown }).withinMinutes;
      if (
        typeof minutes !== 'number' ||
        !Number.isInteger(minutes) ||
        minutes < 1 ||
        minutes > MAX_WITHIN_MINUTES
      )
        problems.push(
          `evidence.withinMinutes debe ser un entero entre 1 y ${MAX_WITHIN_MINUTES}`,
        );
    } else if (spec.scope !== 'turn') {
      problems.push('evidence.scope debe ser "turn" o "conversation"');
    }
  }
  return problems;
}

/** Devuelve los problemas; lista vacía = válida. `knownTools` son las herramientas activas del bot. */
export function validateClaimRuleInput(
  key: string,
  input: ClaimRuleInput,
  knownTools: ReadonlySet<string>,
): string[] {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return ['el cuerpo debe ser un objeto'];
  }
  const problems: string[] = [];
  if (!KEY_FORMAT.test(key)) {
    problems.push('key: minúsculas, números, "_", "." o "-" (2 a 63)');
  }
  if (input.mode !== undefined && !MODES.includes(input.mode)) {
    problems.push('mode debe ser OFF, SHADOW o ACTIVE');
  }
  if (
    input.priority !== undefined &&
    (!Number.isInteger(input.priority) ||
      input.priority < 0 ||
      input.priority > 10_000)
  ) {
    problems.push('priority debe ser un entero entre 0 y 10000');
  }
  problems.push(...checkPatterns('claimPatterns', input.claimPatterns, true));
  problems.push(
    ...checkPatterns('denyPatterns', input.denyPatterns ?? [], false),
  );
  problems.push(...checkEvidence(input.evidence, knownTools));

  if (
    input.ignoreQuestions !== undefined &&
    typeof input.ignoreQuestions !== 'boolean'
  ) {
    problems.push('ignoreQuestions debe ser true o false');
  }
  for (const field of ['description', 'notes'] as const) {
    const text = input[field];
    if (
      text !== undefined &&
      (typeof text !== 'string' || text.length > MAX_TEXT_FIELD_CHARS)
    ) {
      problems.push(
        `${field}: texto de hasta ${MAX_TEXT_FIELD_CHARS} caracteres`,
      );
    }
  }
  if (
    input.remedy !== undefined &&
    (input.remedy === null ||
      typeof input.remedy !== 'object' ||
      Array.isArray(input.remedy))
  ) {
    return [...problems, 'remedy debe ser un objeto'];
  }
  const remedy = input.remedy ?? {};
  if (input.mode === 'ACTIVE' && !remedy.fallbackText) {
    problems.push(
      'una regla ACTIVE necesita remedy.fallbackText: Conduit no asume el texto de tu negocio',
    );
  }
  const onExhausted = remedy.onExhausted ?? 'REPLACE';
  if (onExhausted !== 'REPLACE' && onExhausted !== 'HANDOFF') {
    problems.push('remedy.onExhausted debe ser REPLACE o HANDOFF');
  }
  if (
    remedy.retryInstruction !== undefined &&
    (typeof remedy.retryInstruction !== 'string' ||
      remedy.retryInstruction.length > MAX_RETRY_INSTRUCTION_CHARS)
  ) {
    problems.push(
      `remedy.retryInstruction: texto de hasta ${MAX_RETRY_INSTRUCTION_CHARS} caracteres`,
    );
  }
  if (remedy.fallbackText !== undefined) {
    if (
      typeof remedy.fallbackText !== 'string' ||
      remedy.fallbackText.length > MAX_FALLBACK_CHARS
    ) {
      problems.push(
        `remedy.fallbackText: texto de hasta ${MAX_FALLBACK_CHARS} caracteres`,
      );
    } else if (leaksInternals(remedy.fallbackText, [...knownTools])) {
      problems.push(
        'remedy.fallbackText no puede mencionar términos ni herramientas internas',
      );
    }
  }
  return problems;
}
