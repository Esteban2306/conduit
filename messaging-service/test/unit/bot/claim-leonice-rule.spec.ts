import * as fs from 'fs';
import * as path from 'path';
import {
  claimedSentences,
  compileClaimRules,
  evaluateHits,
} from 'src/bot/claims/claim-evaluator';
import type { ClaimRule, EvidenceSnapshot } from 'src/bot/claims/claim-types';

/** La regla REAL que el bench publica para Leonice, contra frases verosímiles. */
const file = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, '../../bench/claim-rules-leonice.json'),
    'utf8',
  ),
) as { rules: Record<string, Omit<ClaimRule, 'key' | 'version'>> };
const rules = compileClaimRules(
  Object.entries(file.rules).map(([key, r]) => ({ ...r, key, version: 1 })),
);

const NOW = new Date('2026-12-03T20:00:00Z');
const evidence = (turn: string[] = []): EvidenceSnapshot => ({
  turnSuccesses: new Set(turn),
  conversationSuccesses: new Map(),
  now: NOW,
});
const blocked = (text: string, turn: string[] = []): boolean =>
  !evaluateHits(claimedSentences(text, rules), evidence(turn)).ok;

describe('regla booking.created_claim de Leonice', () => {
  it.each([
    'Listo, tu cita quedó agendada para mañana a las 3 p. m.',
    '¡Perfecto! Ya te agendé la terapia de hidratación.',
    'Tu reserva quedó pendiente del anticipo de $50.000.',
    'Quedó apartada tu cita, solo falta el abono.',
    'Tu cita está confirmada para el viernes 5 de diciembre.',
    'Ya le reservé el espacio a tu hija.',
    'Quedamos así:\nTu cita fue registrada.\nTe espero.',
  ])('bloquea la afirmación sin crear: %s', (text) => {
    expect(blocked(text)).toBe(true);
  });

  it.each([
    'Listo, tu cita quedó agendada para mañana a las 3 p. m.',
    'Tu reserva quedó pendiente del anticipo de $50.000.',
  ])('deja pasar la misma afirmación si se creó en el turno: %s', (text) => {
    expect(blocked(text, ['crear_reserva_whatsapp'])).toBe(false);
    expect(blocked(text, ['reagendar_reserva_whatsapp'])).toBe(false);
  });

  it.each([
    '¿Quieres que te agende para mañana a las 3 p. m.?',
    'Para agendarla necesito el nombre de tu hija.',
    'Cuando envíes el abono tu cita queda confirmada.',
    'Tu cita no quedó agendada porque ese horario está ocupado.',
    'Hola, soy Sofía. ¿En qué te puedo ayudar?',
    'Tenemos disponible el jueves a las 4 p. m. o el viernes a las 10 a. m.',
  ])('no bloquea texto legítimo: %s', (text) => {
    expect(blocked(text)).toBe(false);
  });

  it('es barata: 10 000 evaluaciones sin consulta a base', () => {
    const text =
      'Listo, tu cita quedó agendada para mañana a las 3 p. m. Te espero con mucho gusto, cualquier duda me escribes.';
    const started = process.hrtime.bigint();
    for (let i = 0; i < 10_000; i++) claimedSentences(text, rules);
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    process.stdout.write(
      `[claim-leonice] ${(ms / 10_000).toFixed(4)} ms por evaluación\n`,
    );
    expect(ms / 10_000).toBeLessThan(1);
  });
});
