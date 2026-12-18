jest.mock('@whiskeysockets/baileys', () => ({
  initAuthCreds: jest.fn(),
  BufferJSON: {},
  proto: {},
}));

import { isSchemaMismatch } from 'src/channels/whatsapp/baileys/BaileysAuthState';

describe('isSchemaMismatch', () => {
  it.each(['P2021', 'P2022'])(
    '%s (falta tabla o columna) no se reintenta',
    (code) => {
      expect(isSchemaMismatch({ code })).toBe(true);
    },
  );

  it.each([{ code: 'P2002' }, { code: 'P1001' }, new Error('x'), null])(
    'otros errores sí pueden reintentarse: %p',
    (error) => {
      expect(isSchemaMismatch(error)).toBe(false);
    },
  );
});
