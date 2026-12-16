import { isClosingMessage, leavesRealQuestion } from './conversation-closure';

const STATEMENT = 'Listo, quedó tu cita el viernes a las 10:00 🌿';
const COURTESY = 'Quedó agendada. ¿Te puedo ayudar en algo más?';
const REAL = '¿Te aparto el viernes a las 10:00?';

describe('cierre de conversación', () => {
  it.each([
    'Eso es todo, gracias',
    'Nada más, gracias 🙏',
    'Nos vemos el viernes',
    'Ahí estaré',
    'Bendiciones',
    'Feliz tarde',
    'Hasta luego, muy amable',
    'Quedo atenta',
    'Igualmente',
  ])('"%s" tras un mensaje sin pregunta es un cierre', (text) => {
    expect(isClosingMessage(text, STATEMENT)).toBe(true);
  });

  it('no cierra si el bot dejó una pregunta real abierta', () => {
    expect(leavesRealQuestion(REAL)).toBe(true);
    expect(isClosingMessage('Eso es todo, gracias', REAL)).toBe(false);
    expect(isClosingMessage('Nos vemos', REAL)).toBe(false);
  });

  it('una pregunta de cortesía no deja nada abierto', () => {
    expect(leavesRealQuestion(COURTESY)).toBe(false);
    expect(isClosingMessage('No, gracias', COURTESY)).toBe(true);
    expect(isClosingMessage('Eso es todo', COURTESY)).toBe(true);
    expect(isClosingMessage('Nada más', COURTESY)).toBe(true);
  });

  it('un sí a "¿algo más?" es que quiere algo más: se procesa', () => {
    expect(isClosingMessage('Sí', COURTESY)).toBe(false);
    expect(isClosingMessage('Sí, gracias', COURTESY)).toBe(false);
    expect(isClosingMessage('Claro', COURTESY)).toBe(false);
    expect(isClosingMessage('Dale', COURTESY)).toBe(false);
  });

  it.each([
    'No es todo',
    'Eso no es todo',
    '¿Nos vemos el viernes?',
    'Nos vemos a las 3',
    'Gracias, ¿y el precio?',
    'Gracias, quiero cambiar la cita',
    'Gracias 🔥',
    'Hola',
    'Buenos días',
    'Si no puedo llegar te aviso',
  ])('"%s" se procesa', (text) => {
    expect(isClosingMessage(text, STATEMENT)).toBe(false);
  });

  it.each([
    ['ok mañana', 'Tengo cupo mañana o el lunes.'],
    ['listo el sábado', 'Tengo cupo mañana o el lunes.'],
    ['dale el lunes', 'Tengo cupo mañana o el lunes.'],
    ['perfecto mañana', 'Tengo cupo mañana.'],
    ['sí el jueves', 'Tengo cupo el jueves.'],
    ['no, muy tarde', 'Tengo cupo a las 7 de la noche.'],
    ['no el martes', 'Tengo cupo el martes.'],
    ['no, mañana', 'Tengo cupo hoy.'],
    ['ya es tarde', STATEMENT],
    ['buena tarde', STATEMENT],
    ['bueno día', STATEMENT],
    ['buena noche', STATEMENT],
  ])('"%s" confirma o corrige un horario o saluda: se procesa', (text, bot) => {
    expect(isClosingMessage(text, bot)).toBe(false);
  });

  it.each(['Hasta mañana', 'Gracias, nos vemos el viernes', 'Feliz noche'])(
    '"%s" completa sí es una despedida',
    (text) => {
      expect(isClosingMessage(text, STATEMENT)).toBe(true);
    },
  );

  it('un "ok" o "listo" suelto tras "¿algo más?" se responde', () => {
    expect(isClosingMessage('Ok', COURTESY)).toBe(false);
    expect(isClosingMessage('Listo', COURTESY)).toBe(false);
    expect(isClosingMessage('De una', COURTESY)).toBe(false);
  });

  it('"¿Quieres agendar algo más para tu amiga?" es una pregunta real', () => {
    const bot = 'Listo. ¿Quieres agendar algo más para tu amiga?';
    expect(leavesRealQuestion(bot)).toBe(true);
    expect(isClosingMessage('Ok', bot)).toBe(false);
  });

  it('un emoji de cortesía solo cierra tras un mensaje sin pregunta real', () => {
    expect(isClosingMessage('🙏', STATEMENT)).toBe(true);
    expect(isClosingMessage('🙏', REAL)).toBe(false);
  });

  it('sin conversación en curso nunca cierra', () => {
    expect(isClosingMessage('Eso es todo', null)).toBe(false);
  });

  it('no cierra mensajes largos', () => {
    expect(isClosingMessage('gracias '.repeat(12), STATEMENT)).toBe(false);
  });
});
