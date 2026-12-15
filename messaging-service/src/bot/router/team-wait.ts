import type { IntentRecord } from 'src/bot/intent/intent-types';

const MAX_NOTE_CHARS = 600;

/**
 * Regla `rule.team_wait`: mientras el equipo decide algo que la clienta espera
 * (una recomendación, un precio), el bot no calla: responde con la nota que
 * trae la regla. Sin regla activa el bot espera en silencio, como siempre.
 */
export function teamWaitRuleProblems(config: { reason?: unknown }): string[] {
  const note = config.reason;
  if (typeof note !== 'string' || note.trim() === '') {
    return ['config.reason (la nota mientras espera) es obligatoria'];
  }
  if (note.trim().length > MAX_NOTE_CHARS) {
    return [`config.reason no puede pasar de ${MAX_NOTE_CHARS} caracteres`];
  }
  return [];
}

export function teamWaitNoteFrom(
  record: Pick<IntentRecord, 'config' | 'mode'> | undefined,
): string | null {
  // Como las demás reglas: nace en SOMBRA y solo actúa en ACTIVO.
  if (record?.mode !== 'ACTIVE') return null;
  const note = record.config?.reason;
  return typeof note === 'string' && note.trim() !== ''
    ? note.trim().slice(0, MAX_NOTE_CHARS)
    : null;
}
