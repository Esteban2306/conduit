import {
  EFFECT_MODEL_NOTE,
  MAX_CONFIRMATION_CHARS,
  extractConfirmation,
  modelViewWithout,
  sanitizeConfirmation,
} from 'src/bot/tools/effect-confirmation';
import { getByPath } from 'src/bot/tools/json-path.util';
import { composeWithEffects } from 'src/bot/router/effect-compose';

describe('getByPath', () => {
  it('lee rutas anidadas y devuelve undefined si falta un tramo', () => {
    const body = { a: { b: { c: 'x' } }, n: 1 };
    expect(getByPath(body, 'a.b.c')).toBe('x');
    expect(getByPath(body, 'a.z.c')).toBeUndefined();
    expect(getByPath(body, 'n.x')).toBeUndefined();
    expect(getByPath(null, 'a')).toBeUndefined();
  });

  it('rechaza rutas peligrosas y no lee la cadena de prototipos', () => {
    expect(() => getByPath({}, '__proto__.x')).toThrow();
    expect(getByPath({}, 'toString')).toBeUndefined();
  });
});

describe('extractConfirmation', () => {
  it('extrae y limpia el texto del negocio', () => {
    const r = extractConfirmation(
      { data: { msg: '  Tu cita quedó agendada.\r\n\r\n\r\nTe esperamos.  ' } },
      'data.msg',
    );
    expect(r).toEqual({
      ok: true,
      text: 'Tu cita quedó agendada.\n\nTe esperamos.',
    });
  });

  it.each([
    [{ data: {} }, 'MISSING'],
    [{ data: { msg: 42 } }, 'NOT_TEXT'],
    [{ data: { msg: '   ' } }, 'EMPTY'],
    ['no es un objeto', 'MISSING'],
  ])('no inventa nada si falla (%j → %s)', (body, reason) => {
    expect(extractConfirmation(body, 'data.msg')).toEqual({
      ok: false,
      reason,
    });
  });

  it('una ruta prohibida es MISSING y no lanza', () => {
    expect(extractConfirmation({}, '__proto__.x')).toEqual({
      ok: false,
      reason: 'MISSING',
    });
  });
});

describe('sanitizeConfirmation', () => {
  it('quita marcadores reservados que viajan en un nombre escrito por la clienta', () => {
    const text = sanitizeConfirmation(
      'Cita para [Persona del equipo] Ana, jueves 4 p. m.',
    );
    expect(text).not.toMatch(/Persona del equipo/);
    expect(text).toContain('jueves 4 p. m.');
  });

  it('quita caracteres de control', () => {
    expect(sanitizeConfirmation('Hola\u0000\u0007 listo')).toBe('Hola listo');
  });

  it('respeta el tope cortando en frase', () => {
    const long = `${'Frase completa de prueba. '.repeat(60)}resto sin cerrar`;
    const out = sanitizeConfirmation(long);
    expect(out.length).toBeLessThanOrEqual(MAX_CONFIRMATION_CHARS);
    expect(out.endsWith('.')).toBe(true);
  });
});

describe('modelViewWithout', () => {
  it('oculta la ruta, deja el resto y no muta el original', () => {
    const body = { id: 1, data: { msg: 'secreto', keep: true } };
    const view = modelViewWithout(
      body,
      'data.msg',
      EFFECT_MODEL_NOTE,
    ) as Record<string, unknown>;
    expect(view.data).toEqual({ keep: true });
    expect(view.id).toBe(1);
    expect(view.sistemaConfirmaALaClienta).toBe(EFFECT_MODEL_NOTE);
    expect(body.data).toEqual({ msg: 'secreto', keep: true });
  });

  it('devuelve el cuerpo intacto si la ruta no existe o no es objeto', () => {
    expect(modelViewWithout('texto', 'a', 'n')).toBe('texto');
    const body = { x: 1 };
    expect(modelViewWithout(body, 'a.b', 'n')).toBe(body);
  });
});

describe('composeWithEffects', () => {
  it('sin confirmaciones deja el texto idéntico', () => {
    expect(composeWithEffects('Hola, ¿cómo estás?', [])).toBe(
      'Hola, ¿cómo estás?',
    );
  });

  it('pone la confirmación antes del siguiente paso', () => {
    expect(
      composeWithEffects('Para terminar, envía el abono.', [
        { text: 'Cita registrada.' },
      ]),
    ).toBe('Cita registrada.\n\nPara terminar, envía el abono.');
  });

  it('con texto del modelo en blanco envía solo la confirmación', () => {
    expect(composeWithEffects('  ', [{ text: 'A.' }, { text: 'B.' }])).toBe(
      'A.\n\nB.',
    );
  });

  it('respeta la burbuja de saludo', () => {
    expect(
      composeWithEffects('¡Hola, Ana!\n\nSigue el abono.', [
        { text: 'Cita registrada.' },
      ]),
    ).toBe('¡Hola, Ana!\n\nCita registrada.\n\nSigue el abono.');
  });
});
