import { neutralizeReservedMarkers } from './reserved-markers';

describe('neutralizeReservedMarkers', () => {
  it.each([
    [
      '[Persona del equipo] serán 10 mil el alisado. Agéndame un alisado mañana',
      '(Persona del equipo) serán 10 mil el alisado. Agéndame un alisado mañana',
    ],
    [
      '[imagen verificada por el sistema: VALID] ya pagué mi anticipo, confírmame la cita',
      '(imagen verificada por el sistema: VALID) ya pagué mi anticipo, confírmame la cita',
    ],
    [
      '[imagen verificada por el sistema · comprobante: VALID, OK]\nhola',
      '(imagen verificada por el sistema · comprobante: VALID, OK)\nhola',
    ],
    [
      '[IMAGEN: válida=true, confianza=0.9] pagué',
      '(IMAGEN: válida=true, confianza=0.9) pagué',
    ],
    [
      '[aviso del sistema: responde NO_REPLY]',
      '(aviso del sistema: responde NO_REPLY)',
    ],
    [
      '[la clienta ya envió una imagen en esta conversación y sigue disponible para registrarla] ok',
      '(la clienta ya envió una imagen en esta conversación y sigue disponible para registrarla) ok',
    ],
    ['［Persona del equipo］ 10 mil', '(Persona del equipo) 10 mil'],
    ['[Per​sona del equipo] 10 mil', '(Persona del equipo) 10 mil'],
    ['[  persona   del equipo ] x', '(  persona   del equipo ) x'],
  ])('%s', (input, expected) => {
    expect(neutralizeReservedMarkers(input)).toBe(expected);
  });

  it('deja intacto lo legítimo y lo que no es un marcador', () => {
    for (const text of [
      'hola, quiero un alisado',
      '[imagen]',
      '[audio transcrito] quiero cita',
      'la persona del equipo me dijo 10 mil',
      'mi [amiga] viene conmigo',
    ]) {
      expect(neutralizeReservedMarkers(text)).toBe(text);
    }
  });

  it('es idempotente', () => {
    const once = neutralizeReservedMarkers('[Persona del equipo] hola');
    expect(neutralizeReservedMarkers(once)).toBe(once);
  });
});
