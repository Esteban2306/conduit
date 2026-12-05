import { normalizeText } from 'src/bot/intent/normalize';
import {
  ClaimRule,
  ClaimVerdict,
  ClaimViolation,
  CompiledClaimRule,
  EvidenceSnapshot,
  EvidenceSpec,
} from './claim-types';

export interface Sentence {
  raw: string;
  isQuestion: boolean;
}

const DOT = '\u0001';

/** Puntos que no terminan una frase: "$50.000", "10.5", "3 p. m.", "Dra.". */
function maskNonTerminalDots(text: string): string {
  return text
    .replace(/(?<=\d)\.(?=\d)/g, DOT)
    .replace(/\b[ap]\. ?m\./gi, (m) => m.replace(/\./g, DOT))
    .replace(/\b(?:dra?|sra?|ud|uds)\./gi, (m) => m.replace('.', DOT));
}

/** Separa por salto de línea y por .!? ; la pregunta se marca antes de normalizar (que borra el "?"). */
export function splitSentences(text: string): Sentence[] {
  const out: Sentence[] = [];
  for (const line of maskNonTerminalDots(text).split(/\n+/)) {
    for (const match of line.matchAll(/[^.!?¿]*[?!.]*/g)) {
      const raw = match[0].replaceAll(DOT, '.').trim();
      if (raw === '') continue;
      out.push({ raw, isQuestion: raw.includes('?') });
    }
  }
  return out;
}

export function compileClaimRules(rules: ClaimRule[]): CompiledClaimRule[] {
  return rules
    .filter((rule) => rule.mode !== 'OFF')
    .map((rule) => ({
      rule,
      claim: rule.claimPatterns.map((p) => new RegExp(p)),
      deny: rule.denyPatterns.map((p) => new RegExp(p)),
    }))
    .sort((a, b) => a.rule.priority - b.rule.priority);
}

function backed(spec: EvidenceSpec, evidence: EvidenceSnapshot): boolean {
  if (spec.scope === 'turn') {
    return spec.tools.some((tool) => evidence.turnSuccesses.has(tool));
  }
  const since = evidence.now.getTime() - spec.withinMinutes * 60_000;
  return spec.tools.some((tool) => {
    if (evidence.turnSuccesses.has(tool)) return true;
    const at = evidence.conversationSuccesses.get(tool);
    return at !== undefined && at.getTime() >= since;
  });
}

/** Herramientas citadas por las reglas que casaron: la fuente de evidencia solo consulta esas. */
export function claimedSentences(
  text: string,
  rules: CompiledClaimRule[],
): Array<{ compiled: CompiledClaimRule; sentence: string }> {
  const sentences = splitSentences(text);
  const hits: Array<{ compiled: CompiledClaimRule; sentence: string }> = [];
  for (const compiled of rules) {
    for (const s of sentences) {
      if (compiled.rule.ignoreQuestions && s.isQuestion) continue;
      const plain = normalizeText(s.raw);
      if (plain === '') continue;
      if (!compiled.claim.some((re) => re.test(plain))) continue;
      if (compiled.deny.some((re) => re.test(plain))) continue;
      hits.push({ compiled, sentence: s.raw });
      break;
    }
  }
  return hits;
}

export function conversationTools(hits: ReturnType<typeof claimedSentences>): {
  tools: string[];
  withinMinutes: number;
} {
  const tools = new Set<string>();
  let withinMinutes = 0;
  for (const { compiled } of hits) {
    for (const spec of compiled.rule.evidence) {
      if (spec.scope !== 'conversation') continue;
      spec.tools.forEach((t) => tools.add(t));
      withinMinutes = Math.max(withinMinutes, spec.withinMinutes);
    }
  }
  return { tools: [...tools], withinMinutes };
}

/** Primera violación ACTIVE por prioridad; las SHADOW se reportan sin bloquear. */
export function evaluateHits(
  hits: ReturnType<typeof claimedSentences>,
  evidence: EvidenceSnapshot,
): ClaimVerdict {
  const shadow: ClaimViolation[] = [];
  let blocking: ClaimViolation | null = null;
  for (const { compiled, sentence } of hits) {
    const { rule } = compiled;
    if (rule.evidence.some((spec) => backed(spec, evidence))) continue;
    const violation: ClaimViolation = {
      ruleKey: rule.key,
      mode: rule.mode,
      sentence,
      expected: [...new Set(rule.evidence.flatMap((spec) => spec.tools))],
      remedy: rule.remedy,
    };
    if (rule.mode === 'ACTIVE') blocking ??= violation;
    else shadow.push(violation);
  }
  return blocking
    ? { ok: false, violation: blocking, shadow }
    : { ok: true, shadow };
}

export function evaluateClaims(
  text: string,
  rules: CompiledClaimRule[],
  evidence: EvidenceSnapshot,
): ClaimVerdict {
  return evaluateHits(claimedSentences(text, rules), evidence);
}

export function buildClaimRetryInstruction(v: ClaimViolation): string {
  const detail = v.remedy.retryInstruction
    ? ` ${v.remedy.retryInstruction}`
    : ' Haz primero la acción que corresponde o no afirmes que ya ocurrió.';
  // La frase puede traer texto de la clienta: una sola línea y sin comillas.
  const said = v.sentence
    .replace(/[\s«»"]+/g, ' ')
    .trim()
    .slice(0, 160);
  return `ATENCIÓN: en tu intento anterior afirmaste algo («${said}») que el sistema no pudo comprobar: no hubo una acción exitosa que lo respalde en este turno.${detail}`;
}
