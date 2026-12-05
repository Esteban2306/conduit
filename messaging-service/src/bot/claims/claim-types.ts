/**
 * Seguro "afirmación con evidencia": si la respuesta del bot afirma que algo
 * ocurrió (claim), tiene que haber una acción que lo respalde (evidence). Las
 * reglas son datos que publica cada negocio; Conduit solo ve cadenas: no
 * conoce herramientas ni verbos de ningún negocio.
 */
export type ClaimRuleMode = 'OFF' | 'SHADOW' | 'ACTIVE';

export type EvidenceSpec =
  | { kind: 'tool'; tools: string[]; scope: 'turn' }
  | {
      kind: 'tool';
      tools: string[];
      scope: 'conversation';
      withinMinutes: number;
    };
// Extensión futura sin romper el contrato: { kind: 'probe'; tool } | { kind: 'effect'; key }

export interface ClaimRemedy {
  /** Se añade a un marco fijo de Conduit al pedir otra respuesta al modelo. */
  retryInstruction?: string;
  /** Qué hacer si el reintento sigue afirmando sin respaldo. */
  onExhausted: 'REPLACE' | 'HANDOFF';
  fallbackText?: string;
}

export interface ClaimRule {
  key: string;
  mode: ClaimRuleMode;
  priority: number;
  claimPatterns: string[];
  denyPatterns: string[];
  ignoreQuestions: boolean;
  evidence: EvidenceSpec[];
  remedy: ClaimRemedy;
  version: number;
}

export interface CompiledClaimRule {
  rule: ClaimRule;
  claim: RegExp[];
  deny: RegExp[];
}

export interface EvidenceSnapshot {
  /** Herramientas con al menos un éxito en este turno. */
  turnSuccesses: ReadonlySet<string>;
  /** Herramienta → último éxito en la conversación. */
  conversationSuccesses: ReadonlyMap<string, Date>;
  now: Date;
}

export interface ClaimViolation {
  ruleKey: string;
  mode: ClaimRuleMode;
  sentence: string;
  expected: string[];
  remedy: ClaimRemedy;
}

export type ClaimVerdict =
  | { ok: true; shadow: ClaimViolation[] }
  | { ok: false; violation: ClaimViolation; shadow: ClaimViolation[] };

export const CLAIM_FALLBACK_TEXT =
  'Perdona, todavía no alcancé a dejarlo hecho. ¿Me confirmas los datos para hacerlo ahora?';
