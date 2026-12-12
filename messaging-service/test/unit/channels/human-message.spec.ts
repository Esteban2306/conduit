import type { WAMessage } from '@whiskeysockets/baileys';
import { classifyHumanMessage } from 'src/shared/whatsapp/human-message';

const msg = (message: unknown): WAMessage =>
  ({ key: { fromMe: true, id: 'X' }, message }) as unknown as WAMessage;

describe('classifyHumanMessage', () => {
  it.each([
    ['conversation', { conversation: 'hola' }],
    ['extendedTextMessage', { extendedTextMessage: { text: 'hola' } }],
    ['imageMessage', { imageMessage: { caption: 'foto' } }],
    ['documentMessage', { documentMessage: { fileName: 'a.pdf' } }],
    ['audioMessage', { audioMessage: { seconds: 3 } }],
  ])('%s es texto: cancela, marca actividad y registra takeover', (type, m) => {
    expect(classifyHumanMessage(msg(m))).toEqual({
      kind: 'text',
      contentType: type,
      cancelsDebounce: true,
      marksActive: true,
      takeover: 'text',
    });
  });

  it.each([
    'stickerMessage',
    'videoMessage',
    'ptvMessage',
    'locationMessage',
    'liveLocationMessage',
    'contactMessage',
    'contactsArrayMessage',
    'pollCreationMessage',
    'pollCreationMessageV3',
  ])('%s es actividad: cancela y marca, takeover sin mensaje', (type) => {
    const result = classifyHumanMessage(msg({ [type]: {} }));
    expect(result.kind).toBe('activity');
    expect(result.cancelsDebounce).toBe(true);
    expect(result.marksActive).toBe(true);
    expect(result.takeover).toBe('activity');
  });

  it.each([
    'reactionMessage',
    'pollUpdateMessage',
    'protocolMessage',
    'keepInChatMessage',
    'senderKeyDistributionMessage',
  ])('%s no significa atención: no cancela ni pausa', (type) => {
    const result = classifyHumanMessage(msg({ [type]: {} }));
    expect(result).toMatchObject({
      kind: 'none',
      cancelsDebounce: false,
      marksActive: false,
      takeover: null,
    });
  });

  it('desenvuelve contenedores: un sticker efímero sigue siendo actividad', () => {
    const result = classifyHumanMessage(
      msg({ ephemeralMessage: { message: { stickerMessage: {} } } }),
    );
    expect(result.kind).toBe('activity');
    expect(result.contentType).toBe('stickerMessage');
  });

  it('desenvuelve ver-una-vez y documento con caption', () => {
    expect(
      classifyHumanMessage(
        msg({ viewOnceMessageV2: { message: { imageMessage: {} } } }),
      ).kind,
    ).toBe('text');
    expect(
      classifyHumanMessage(
        msg({
          documentWithCaptionMessage: {
            message: { documentMessage: { caption: 'x' } },
          },
        }),
      ).kind,
    ).toBe('text');
  });

  it('una reacción dentro de un contenedor sigue sin contar', () => {
    expect(
      classifyHumanMessage(
        msg({ ephemeralMessage: { message: { reactionMessage: {} } } }),
      ).kind,
    ).toBe('none');
  });

  it('una edición no es un mensaje nuevo del equipo', () => {
    expect(
      classifyHumanMessage(
        msg({
          editedMessage: { message: { conversation: 'corregido' } },
        }),
      ).kind,
    ).toBe('none');
  });

  it('una edición envuelta en un mensaje efímero tampoco es un mensaje nuevo', () => {
    expect(
      classifyHumanMessage(
        msg({
          ephemeralMessage: {
            message: {
              editedMessage: { message: { conversation: 'corregido' } },
            },
          },
        }),
      ).kind,
    ).toBe('none');
  });

  it('un mensaje vacío o desconocido no cuenta', () => {
    expect(classifyHumanMessage(msg(undefined)).kind).toBe('none');
    expect(classifyHumanMessage(msg({})).kind).toBe('none');
    expect(classifyHumanMessage(msg({ algoNuevoMessage: {} })).kind).toBe(
      'none',
    );
  });

  it('messageContextInfo por sí solo no hace que cuente', () => {
    expect(
      classifyHumanMessage(msg({ messageContextInfo: {} })).contentType,
    ).toBe('empty');
  });
});
