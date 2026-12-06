import { isAffirmation } from 'src/bot/intent/normalize';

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
