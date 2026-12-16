import {
  DEFAULT_PHOTO_REQUEST,
  asksForPhotoRequest,
  loadPhotoRule,
  photoRequestPattern,
  photoRequestRuleFrom,
  sanitizeSubjects,
} from './photo-request';

/** La expresión que Conduit tenía escrita antes de que el tema fuera configurable. */
const ORIGINAL =
  /\b(?:envi[ae]|enviame|envianos|manda|mandame|mandanos|comparte|compartenos|compartime|adjunta)\b[^.?!\n]{0,80}\bfotos?\b[^.?!\n]{0,80}\b(?:cabello|pelo)\b/;

describe('regla del pedido de foto', () => {
  it('sin configuración la expresión es idéntica a la de siempre', () => {
    expect(photoRequestPattern(DEFAULT_PHOTO_REQUEST.subjects).source).toBe(
      ORIGINAL.source,
    );
    expect(photoRequestRuleFrom(undefined)).toEqual(DEFAULT_PHOTO_REQUEST);
  });

  it('un bot con otro tema pide su foto y deja de reconocer el anterior', () => {
    const rule = photoRequestRuleFrom({
      variants: { subjects: ['uñas', 'Manos'] },
      config: { reason: 'La clienta envió la foto de sus uñas.' },
    });
    expect(rule.subjects).toEqual(['unas', 'manos']);
    expect(rule.notice).toBe('La clienta envió la foto de sus uñas.');
    expect(asksForPhotoRequest('Envíame una foto de tus UÑAS', rule)).toBe(
      true,
    );
    expect(asksForPhotoRequest('Mándame una foto de tus manos', rule)).toBe(
      true,
    );
    expect(asksForPhotoRequest('Envíame una foto de tu cabello', rule)).toBe(
      false,
    );
  });

  it('acepta temas de varias palabras', () => {
    const rule = photoRequestRuleFrom({
      variants: { subjects: ['cuero cabelludo'] },
      config: {},
    });
    expect(
      asksForPhotoRequest('Envíame una foto de tu cuero  cabelludo', rule),
    ).toBe(true);
    expect(rule.notice).toBe(DEFAULT_PHOTO_REQUEST.notice);
  });

  it('descarta lo que no son palabras simples y vuelve al respaldo si no queda nada', () => {
    expect(
      sanitizeSubjects([
        'a|b',
        '(x+)+',
        '.*',
        '',
        '   ',
        7,
        null,
        'x'.repeat(40),
      ]),
    ).toEqual([]);
    expect(sanitizeSubjects('cabello')).toEqual([]);
    expect(sanitizeSubjects(['pelo', 'PELO', 'pelo '])).toEqual(['pelo']);
    const rule = photoRequestRuleFrom({
      variants: { subjects: ['.*', '(a+)+'] },
      config: { reason: '   ' },
    });
    expect(rule).toEqual(DEFAULT_PHOTO_REQUEST);
  });

  it('un tema con símbolos no puede volver más amplia la detección', () => {
    const rule = photoRequestRuleFrom({
      variants: { subjects: ['.*', 'cabello'] },
      config: {},
    });
    expect(rule.subjects).toEqual(['cabello']);
    expect(asksForPhotoRequest('Envíame una foto de tu mano', rule)).toBe(
      false,
    );
  });

  it('tiene un máximo de temas y un aviso acotado', () => {
    const many = Array.from({ length: 10 }, (_, i) => `tema${i}`);
    expect(sanitizeSubjects(many)).toHaveLength(6);
    const rule = photoRequestRuleFrom({
      variants: {},
      config: { reason: 'x'.repeat(2000) },
    });
    expect(rule.notice).toHaveLength(600);
  });

  it('con temas hostiles no se queda procesando', () => {
    const rule = photoRequestRuleFrom({
      variants: { subjects: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'] },
      config: {},
    });
    const started = Date.now();
    asksForPhotoRequest(`Envía una foto ${'a '.repeat(5000)}`, rule);
    expect(Date.now() - started).toBeLessThan(200);
  });

  it.each([
    ['rechaza', () => Promise.reject<undefined>(new Error('sin base'))],
    [
      'lanza',
      (): Promise<undefined> => {
        throw new TypeError('no es una función');
      },
    ],
    ['devuelve nada', () => Promise.resolve(undefined)],
  ])('si cargar la regla %s rige el respaldo', async (_name, load) => {
    expect(await loadPhotoRule(load)).toEqual(DEFAULT_PHOTO_REQUEST);
  });

  it('con regla cargada usa la del bot', async () => {
    const rule = { subjects: ['unas'], notice: 'Aviso' };
    expect(await loadPhotoRule(() => Promise.resolve(rule))).toEqual(rule);
  });
});
