import {
  DEFAULT_VOCABULARY,
  matchesBusinessRequest,
  matchesQuietBusiness,
  sanitizeVocabularyWords,
  vocabularyFrom,
  vocabularyRuleProblems,
  loadVocabulary,
} from './business-vocabulary';
import { handoffQuietNote } from './chat-situation';
import {
  mustReplyInstruction,
  quietNoReplyConfirmInstruction,
  STALLED_REPLY_INSTRUCTION,
  NO_REPLY_CONFIRM_INSTRUCTION,
} from './stalled-reply';
import { promisesHumanContact } from 'src/bot/handoff/handoff-promise';
import {
  DEFAULT_HANDOFF_TEXT,
  DEFAULT_HANDOFF_FAILED_TEXT,
  DEFAULT_AI_UNAVAILABLE_TEXT,
} from 'src/bot/handoff/handoff-defaults';

const SPA_VOCABULARY = {
  words: [
    'cita',
    'citas',
    'cupo',
    'cupos',
    'apart*',
    'tratamiento*',
    'anticipo',
  ],
  topics: 'citas, horarios, cupos, precios, servicios o productos',
};

describe('bot sin configuración de negocio: nada del spa', () => {
  const SPA_TERMS =
    /\b(?:spa|cita|citas|cupo|cupos|tratamiento\w*|cabello|pelo|terapia|agend\w*|clienta|listar_tratamientos|disponibilidad_combo|consultar_disponibilidad|reservas_proximas)\b/i;

  it('ninguna instrucción ni texto por defecto nombra el spa', () => {
    const texts = [
      STALLED_REPLY_INSTRUCTION,
      NO_REPLY_CONFIRM_INSTRUCTION,
      quietNoReplyConfirmInstruction(DEFAULT_VOCABULARY.topics),
      mustReplyInstruction(DEFAULT_VOCABULARY.topics),
      handoffQuietNote({}, DEFAULT_VOCABULARY),
      DEFAULT_HANDOFF_TEXT,
      DEFAULT_HANDOFF_FAILED_TEXT,
      DEFAULT_AI_UNAVAILABLE_TEXT,
      DEFAULT_VOCABULARY.topics,
    ];
    for (const text of texts) expect(text).not.toMatch(SPA_TERMS);
  });

  it('reconoce lo común a cualquier negocio sin palabras propias', () => {
    expect(matchesBusinessRequest('cuanto cuesta el flete')).toBe(true);
    expect(matchesBusinessRequest('quiero hacer un pedido, precio?')).toBe(
      true,
    );
    expect(matchesBusinessRequest('mi hijo ya salio del colegio')).toBe(false);
  });

  it('una palabra del spa no cuenta si el bot no la declaró', () => {
    expect(matchesBusinessRequest('quiero una cita')).toBe(false);
    expect(matchesBusinessRequest('quiero una cita', SPA_VOCABULARY)).toBe(
      true,
    );
  });
});

describe('la promesa de contacto no depende del spa', () => {
  it.each([
    'el equipo del spa te escribirá pronto',
    'una persona de ventas te escribirá',
    'el equipo de nuestro almacén te contactará',
    'alguien del equipo te responderá',
    'el asesor de ventas de nuestra tienda te contactará',
  ])('%s', (text) => {
    expect(promisesHumanContact(text)).toBe(true);
  });
});

describe('regla rule.business_vocabulary', () => {
  it('sanea: sin tildes, sin símbolos raros ni repetidos', () => {
    expect(
      sanitizeVocabularyWords(['Cita', 'cita', 'apart*', 'a b', 'x;y', 7]),
    ).toEqual(['cita', 'apart*']);
  });

  it('descarta palabras que el normalizador reescribe y nunca coincidirían', () => {
    expect(sanitizeVocabularyWords(['xfa', 'cita'])).toEqual(['cita']);
  });

  it('rechaza al guardar lo que se descartaría al leer', () => {
    expect(vocabularyRuleProblems(['cita'], {})).toEqual([]);
    expect(vocabularyRuleProblems([], {})).toHaveLength(1);
    expect(vocabularyRuleProblems(['a b'], {})).toHaveLength(1);
    expect(
      vocabularyRuleProblems(['cita'], { reason: 'x'.repeat(201) }),
    ).toHaveLength(1);
  });

  it('nace en sombra: solo actúa en ACTIVE', () => {
    const record = {
      mode: 'SHADOW',
      variants: { words: ['cita'] },
      config: { reason: 'citas' },
    } as never;
    expect(vocabularyFrom(record)).toEqual(DEFAULT_VOCABULARY);
    expect(
      vocabularyFrom({ ...(record as object), mode: 'ACTIVE' } as never),
    ).toEqual({
      words: ['cita'],
      topics: 'citas',
    });
  });

  it('un fallo al leerla deja el respaldo neutro', async () => {
    await expect(
      loadVocabulary(() => Promise.reject(new Error('db'))),
    ).resolves.toEqual(DEFAULT_VOCABULARY);
  });

  it('el chat traspasado sigue atendiendo horas y días', () => {
    expect(matchesQuietBusiness('a las 7 está bien')).toBe(true);
    expect(matchesQuietBusiness('muchas gracias')).toBe(false);
  });
});
