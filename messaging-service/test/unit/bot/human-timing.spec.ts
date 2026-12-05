import {
  bubbleGapMs,
  BUBBLE_GAP_MAX_MS,
  BUBBLE_GAP_MIN_MS,
  jittered,
  readDelayMs,
  TYPING_MAX_MS,
  TYPING_MIN_MS,
  typingMs,
} from 'src/shared/whatsapp/human-timing';

describe('human-timing', () => {
  it('la lectura dura entre 1 y 4 s', () => {
    expect(readDelayMs(() => 0)).toBe(1_000);
    expect(readDelayMs(() => 0.999999)).toBeLessThanOrEqual(4_000);
    for (let i = 0; i < 200; i++) {
      const ms = readDelayMs();
      expect(ms).toBeGreaterThanOrEqual(1_000);
      expect(ms).toBeLessThanOrEqual(4_000);
    }
  });

  it('escribir es proporcional al largo, con mínimo y tope', () => {
    const mid = () => 0.5;
    const short = typingMs(10, mid);
    const medium = typingMs(60, mid);
    const long = typingMs(500, mid);
    expect(short).toBeGreaterThanOrEqual(TYPING_MIN_MS * 0.9);
    expect(medium).toBeGreaterThan(short);
    expect(long).toBeGreaterThan(medium);
    for (let i = 0; i < 200; i++) {
      expect(typingMs(5_000)).toBeLessThanOrEqual(TYPING_MAX_MS * 1.15);
    }
  });

  it('un mensaje largo escribe más tiempo que uno mediano y solo se aplana a partir de ~230 caracteres', () => {
    const mid = () => 0.5;
    expect(typingMs(150, mid)).toBeGreaterThan(typingMs(100, mid));
    expect(typingMs(220, mid)).toBeGreaterThan(typingMs(150, mid));
    expect(TYPING_MAX_MS).toBeGreaterThanOrEqual(15_000);
    expect(typingMs(220, mid)).toBeLessThan(TYPING_MAX_MS);
  });

  it('la pausa entre burbujas dura entre 0,5 y 1,3 s', () => {
    expect(bubbleGapMs(() => 0)).toBe(BUBBLE_GAP_MIN_MS);
    expect(bubbleGapMs(() => 0.999999)).toBeLessThanOrEqual(BUBBLE_GAP_MAX_MS);
    for (let i = 0; i < 200; i++) {
      const ms = bubbleGapMs();
      expect(ms).toBeGreaterThanOrEqual(BUBBLE_GAP_MIN_MS);
      expect(ms).toBeLessThanOrEqual(BUBBLE_GAP_MAX_MS);
    }
  });

  it('el mismo largo no produce siempre la misma duración', () => {
    const values = new Set(Array.from({ length: 30 }, () => typingMs(80)));
    expect(values.size).toBeGreaterThan(5);
  });

  it('jittered varía ±25 % y nunca cae a cero', () => {
    expect(jittered(8_000, 0.25, () => 0)).toBe(6_000);
    expect(jittered(8_000, 0.25, () => 1)).toBe(10_000);
    expect(jittered(0)).toBe(0);
  });
});
