import { polishReply } from 'src/bot/router/reply-format';
import { splitBubbles } from 'src/bot/router/reply-guard';

describe('polishReply · markdown de WhatsApp', () => {
  it('convierte **negrita** y # títulos a la sintaxis de WhatsApp', () => {
    expect(polishReply('**Cupos** de hoy')).toBe('*Cupos* de hoy');
    expect(polishReply('## Servicios\nUno')).toBe('*Servicios*\nUno');
  });

  it('las viñetas con guion o asterisco pasan a •, sin tocar la negrita', () => {
    expect(polishReply('- Uno\n- Dos')).toBe('• Uno\n• Dos');
    expect(polishReply('* Uno\n* Dos')).toBe('• Uno\n• Dos');
    expect(polishReply('*Total:* $50.000')).toBe('*Total:* $50.000');
  });
});

describe('polishReply · horas y puntuación', () => {
  it('quita el cero a la izquierda de las horas', () => {
    expect(polishReply('quedó para las 08:00 a. m. y las 02:30 p. m.')).toBe(
      'quedó para las 8:00 a. m. y las 2:30 p. m.',
    );
  });

  it('no toca las horas de dos cifras ni otros números', () => {
    expect(polishReply('a las 10:00 a. m. y el 3100001122')).toBe(
      'a las 10:00 a. m. y el 3100001122',
    );
  });

  it('quita el punto suelto detrás de un emoji', () => {
    expect(polishReply('Hay cupo 🌿. Ambas duran 2 horas.')).toBe(
      'Hay cupo 🌿 Ambas duran 2 horas.',
    );
  });
});

describe('polishReply · negritas', () => {
  it('une fecha y hora en una sola negrita', () => {
    expect(polishReply('*Sábado 5 de diciembre* a las *7:00 a. m.*')).toBe(
      '*Sábado 5 de diciembre a las 7:00 a. m.*',
    );
  });

  it('no une una lista de horas separadas por comas', () => {
    const list = '*8:00 a. m.*, *9:00 a. m.* y *10:00 a. m.*';
    expect(polishReply(list)).toBe(list);
  });
});

describe('polishReply · estructura', () => {
  it('la pregunta que cierra va en su propio párrafo', () => {
    expect(
      polishReply(
        'Veo tu cita de *Terapia de reparación* el miércoles 9 a las 9:00 a. m. 🌿 ¿Quieres reagendarla?',
      ),
    ).toBe(
      'Veo tu cita de *Terapia de reparación* el miércoles 9 a las 9:00 a. m. 🌿\n\n¿Quieres reagendarla?',
    );
  });

  it('no parte una pregunta que forma parte de la misma oración', () => {
    const text =
      'Con gusto te ayudo con la terapia para tu hija. Para reservarla, ¿me compartes su nombre completo?';
    expect(polishReply(text)).toBe(text);
  });

  it('no parte si la parte previa es corta ni si hay varias preguntas', () => {
    expect(polishReply('Listo. ¿Te sirve?')).toBe('Listo. ¿Te sirve?');
    const two =
      'Tengo estos cupos para ti esta semana. ¿Cuál prefieres? ¿Me das tu nombre?';
    expect(polishReply(two)).toBe(two);
  });

  it('un párrafo largo de tres o más oraciones se parte en dos', () => {
    const text =
      'Mañana a las 2:00 p. m. hay cupo para la terapia de hidratación y queda libre toda la tarde. Ambas terapias cuestan $200.000 cada una y duran dos horas completas. Para tu hija necesito confirmar que la cita es para Sofía Ramírez Pardo, nacida el 3 de mayo de 2014. Si todo está bien, te las agendo ahora mismo.';
    const out = polishReply(text).split('\n\n');
    expect(out).toHaveLength(2);
    expect(out.join(' ')).toBe(text);
  });

  it('no parte listas ni párrafos cortos', () => {
    const list =
      '📅 *Sábado 5 de diciembre a las 7:00 a. m.*\n📅 *Domingo 6 de diciembre a las 8:00 a. m.*';
    expect(polishReply(list)).toBe(list);
    expect(polishReply('Hola. Te cuento. Listo.')).toBe(
      'Hola. Te cuento. Listo.',
    );
  });

  it('no inventa ni pierde texto: el contenido sin espacios es el mismo', () => {
    const text =
      'Tu cita quedó para el martes 8 de diciembre a las 09:00 a. m. 🌿 ¿Quieres que te envíe el recordatorio un día antes de tu cita?';
    const squash = (t: string) => t.replace(/\s+/g, '').replace('09:', '9:');
    expect(squash(polishReply(text))).toBe(squash(text));
  });
});

describe('splitBubbles aplica el pulido', () => {
  it('la pregunta final sale como su propia burbuja', () => {
    expect(
      splitBubbles(
        'Hay cupo mañana a las 08:00 a. m. para tu terapia de hidratación 🌿 ¿Te lo aparto?',
      ),
    ).toEqual([
      'Hay cupo mañana a las 8:00 a. m. para tu terapia de hidratación 🌿',
      '¿Te lo aparto?',
    ]);
  });

  it('nunca pasa de tres burbujas', () => {
    const long = `${'Una oración larga que ocupa espacio suficiente para cada párrafo. '.repeat(
      5,
    )}\n\nOtro párrafo con varias oraciones. Y otra más aquí. Y una tercera.\n\nTercero.\n\n¿Listo?`;
    expect(splitBubbles(long).length).toBeLessThanOrEqual(3);
  });
});
