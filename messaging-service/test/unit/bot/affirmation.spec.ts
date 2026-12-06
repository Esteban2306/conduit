import { isAcknowledgement, isAffirmation } from 'src/bot/intent/normalize';

describe('isAffirmation', () => {
  it.each([
    'sí',
    'dale',
    'sí por favor',
    'sí, confírmala',
    'sí, confírmalo',
    'sí, confírmalas las dos',
    'sí, confírmalos todos',
    'sí, agéndalas',
    'sí reservalas las dos',
    'claro que sí, confírmalas',
    'sí, muévela',
    'sí, muévelo',
    'dale, reagéndala',
    'sí, apártalas ambas',
  ])('«%s» es una confirmación', (text) => {
    expect(isAffirmation(text)).toBe(true);
  });

  it.each([
    'no, confírmalas',
    'sí, pero a las 3',
    'sí, confírmalas pero mejor a las 4',
    'sí, cámbiala a las 5',
    'sí, solo la mía',
    'las dos',
    'confírmalas cuando pague',
    'sí quiero otra hora',
    '',
    'sí, muévela al jueves',
  ])('«%s» no es una confirmación sin condiciones', (text) => {
    expect(isAffirmation(text)).toBe(false);
  });

  it('más de seis palabras ya no cuenta', () => {
    expect(isAffirmation('sí sí sí sí sí sí sí')).toBe(false);
  });
});

describe('isAcknowledgement', () => {
  it.each(['ok', 'ok perfecto', 'listo', 'perfecto', 'vale'])(
    '«%s» es un acuse sin petición',
    (text) => {
      expect(isAcknowledgement(text)).toBe(true);
    },
  );

  it.each([
    'sí',
    'dale',
    'sí, confírmala',
    'sí, confírmalas las dos',
    'sí, muévela',
    'claro que sí',
    'confirmo',
    'hazlo',
    'no',
    'ok, pero mejor a las 3',
  ])('«%s» no es un acuse: se atiende', (text) => {
    expect(isAcknowledgement(text)).toBe(false);
  });
});
