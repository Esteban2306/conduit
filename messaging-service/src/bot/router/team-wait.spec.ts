import { teamWaitNoteFrom, teamWaitRuleProblems } from './team-wait';

describe('regla de espera del equipo', () => {
  it('exige la nota y limita su largo al guardar', () => {
    expect(teamWaitRuleProblems({})).toHaveLength(1);
    expect(teamWaitRuleProblems({ reason: '   ' })).toHaveLength(1);
    expect(teamWaitRuleProblems({ reason: 'x'.repeat(601) })).toHaveLength(1);
    expect(teamWaitRuleProblems({ reason: 'Espera a la profesional' })).toEqual(
      [],
    );
  });

  it('solo actúa en modo ACTIVE', () => {
    const config = { reason: ' Nota de espera ' };
    expect(teamWaitNoteFrom({ mode: 'ACTIVE', config })).toBe('Nota de espera');
    expect(teamWaitNoteFrom({ mode: 'SHADOW', config })).toBeNull();
    expect(teamWaitNoteFrom({ mode: 'OFF', config })).toBeNull();
    expect(teamWaitNoteFrom(undefined)).toBeNull();
  });

  it('una regla activa sin nota no cambia el comportamiento', () => {
    expect(teamWaitNoteFrom({ mode: 'ACTIVE', config: {} })).toBeNull();
  });
});
