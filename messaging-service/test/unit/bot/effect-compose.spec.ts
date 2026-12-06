import {
  composeWithEffects,
  dropRestatements,
} from 'src/bot/router/effect-compose';

describe('dropRestatements · el modelo no vuelve a decir que quedó hecho', () => {
  it.each([
    [
      'Listo, Natalia 🌿 Tu cita quedó movida para el miércoles 9 a las 8:00 a. m. ✨',
    ],
    ['Listo, tu cita quedó movida. ¡Te esperamos el miércoles! 🌿'],
    ['Tu cita quedó reservada, Laura 🌿'],
    ['Listo, Natalia 🌿 Ya te envié la confirmación con tu nueva hora.'],
  ])('quita la frase que repite el hecho: %s', (text) => {
    const out = dropRestatements(text);
    expect(out).not.toMatch(/qued[óo]|confirmación/i);
  });

  it('de «Listo, tu cita quedó movida. ¡Te esperamos el miércoles! 🌿» conserva lo demás', () => {
    expect(
      dropRestatements(
        'Listo, tu cita quedó movida. ¡Te esperamos el miércoles! 🌿',
      ),
    ).toBe('¡Te esperamos el miércoles! 🌿');
  });

  it('conserva el anticipo aunque venga detrás de una frase de hecho', () => {
    const text =
      'Ambas citas quedaron reservadas. Para dejarlas firmes, envía el anticipo de *$50.000* por Nequi.';
    expect(dropRestatements(text)).toBe(
      'Para dejarlas firmes, envía el anticipo de *$50.000* por Nequi.',
    );
  });

  it('nunca quita una frase con pregunta, monto o siguiente paso', () => {
    for (const text of [
      'Tu cita quedó movida, ¿necesitas algo más?',
      'Tu cita quedó reservada y el anticipo es de *$50.000*.',
      'Tu cita quedó pendiente del abono.',
      'Cuando quede el comprobante te avisamos.',
    ]) {
      expect(dropRestatements(text)).toBe(text);
    }
  });

  it('no toca texto que no afirma un hecho ni listas', () => {
    const text = 'Hay cupo mañana.\n\n📅 Lunes 7\n📅 Martes 8';
    expect(dropRestatements(text)).toBe(text);
    expect(dropRestatements('')).toBe('');
  });

  it('una frase larga no se descarta aunque mencione el hecho', () => {
    const text = `Tu cita quedó reservada ${'y además te cuento algo importante '.repeat(6)}.`;
    expect(dropRestatements(text)).toBe(text);
  });
});

describe('composeWithEffects con la frase repetida', () => {
  it('queda solo la confirmación del servidor si el modelo no añadía nada más', () => {
    expect(
      composeWithEffects('Listo, tu cita quedó movida 🌿', [
        { text: 'Tu cita se movió para el miércoles 16 a las 8:00 a. m.' },
      ]),
    ).toBe('Tu cita se movió para el miércoles 16 a las 8:00 a. m.');
  });

  it('sin efectos devuelve el texto del modelo intacto', () => {
    expect(composeWithEffects('Listo, tu cita quedó movida 🌿', [])).toBe(
      'Listo, tu cita quedó movida 🌿',
    );
  });
});
