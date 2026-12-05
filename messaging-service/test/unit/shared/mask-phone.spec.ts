import { maskPhone } from 'src/shared/security/mask-phone';

describe('maskPhone', () => {
  it('deja solo los últimos 4 dígitos', () => {
    expect(maskPhone('573001112233')).toBe('***2233');
  });

  it('acepta un JID y no filtra el número completo', () => {
    const masked = maskPhone('573001112233@s.whatsapp.net');
    expect(masked).toBe('***2233');
    expect(masked).not.toContain('57300');
  });

  it('un valor corto o vacío no revela nada', () => {
    expect(maskPhone('1234')).toBe('***');
    expect(maskPhone('')).toBe('***');
    expect(maskPhone(null)).toBe('***');
    expect(maskPhone(undefined)).toBe('***');
  });
});
