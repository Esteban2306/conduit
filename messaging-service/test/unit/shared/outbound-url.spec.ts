import {
  assertSafeOutboundUrl,
  safeLookup,
  isBlockedAddress,
  isSafeOutboundUrlSync,
  OutboundUrlError,
  outboundPolicy,
} from 'src/shared/security/outbound-url';

const prod = outboundPolicy({ NODE_ENV: 'production' });
const dev = outboundPolicy({ NODE_ENV: 'development' });

describe('isBlockedAddress', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '::1',
    'fe80::1',
    'fd00::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:a9fe:a9fe',
    '::7f00:1',
    '2002:7f00:1::1',
    '2001:0:4136:e378:8000:63bf:3fff:fdd2',
  ])('bloquea %s', (ip) => expect(isBlockedAddress(ip)).toBe(true));

  it.each(['8.8.8.8', '172.32.0.1', '1.1.1.1', '2606:4700:4700::1111'])(
    'permite %s',
    (ip) => expect(isBlockedAddress(ip)).toBe(false),
  );
});

describe('isSafeOutboundUrlSync', () => {
  it.each([
    'http://localhost:3000/hook',
    'http://127.0.0.1/hook',
    'http://169.254.169.254/latest/meta-data',
    'http://[::1]/hook',
    'http://[::ffff:127.0.0.1]/hook',
    'http://redis.internal/x',
    'http://servicio.local/x',
    'ftp://example.com/x',
    'file:///etc/passwd',
    'https://user:pass@example.com/x',
    'no es una url',
  ])('rechaza en producción %s', (url) =>
    expect(isSafeOutboundUrlSync(url, prod)).toBe(false),
  );

  it('acepta destinos públicos', () => {
    expect(isSafeOutboundUrlSync('https://api.example.com/hook', prod)).toBe(
      true,
    );
  });

  it('en desarrollo permite localhost pero sigue exigiendo http(s)', () => {
    expect(isSafeOutboundUrlSync('http://localhost:3000/hook', dev)).toBe(true);
    expect(isSafeOutboundUrlSync('ftp://localhost/x', dev)).toBe(false);
  });

  it('OUTBOUND_ALLOWED_HOSTS exime un hostname concreto', () => {
    const policy = outboundPolicy({
      NODE_ENV: 'production',
      OUTBOUND_ALLOWED_HOSTS: 'leonice.railway.internal, otro.internal',
    });
    expect(
      isSafeOutboundUrlSync('http://leonice.railway.internal/h', policy),
    ).toBe(true);
    expect(isSafeOutboundUrlSync('http://db.railway.internal/h', policy)).toBe(
      false,
    );
  });

  it('OUTBOUND_ALLOW_PRIVATE_HOSTS=true desactiva el bloqueo', () => {
    const policy = outboundPolicy({
      NODE_ENV: 'production',
      OUTBOUND_ALLOW_PRIVATE_HOSTS: 'true',
    });
    expect(isSafeOutboundUrlSync('http://127.0.0.1/x', policy)).toBe(true);
  });
});

describe('assertSafeOutboundUrl', () => {
  it('rechaza una IP interna literal en producción', async () => {
    await expect(
      assertSafeOutboundUrl('http://10.0.0.5/x', prod),
    ).rejects.toBeInstanceOf(OutboundUrlError);
  });

  it('rechaza localhost aunque lleve punto final (sin depender del DNS)', async () => {
    await expect(
      assertSafeOutboundUrl('http://localhost./x', prod),
    ).rejects.toBeInstanceOf(OutboundUrlError);
  });

  it('en desarrollo no restringe', async () => {
    await expect(
      assertSafeOutboundUrl('http://127.0.0.1:3000/x', dev),
    ).resolves.toBeInstanceOf(URL);
  });
});

describe('safeLookup (agente HTTP)', () => {
  const original = process.env.NODE_ENV;
  afterEach(() => {
    process.env.NODE_ENV = original;
  });

  function resolve(host: string) {
    return new Promise<{ err: NodeJS.ErrnoException | null; address: unknown }>(
      (done) => safeLookup(host, {}, (err, address) => done({ err, address })),
    );
  }

  it('en producción rechaza un host que resuelve a loopback', async () => {
    process.env.NODE_ENV = 'production';
    const { err } = await resolve('localhost');
    expect(err?.code).toBe('EBLOCKED');
  });

  it('fuera de producción deja resolver localhost', async () => {
    process.env.NODE_ENV = 'development';
    const { err, address } = await resolve('localhost');
    expect(err).toBeNull();
    expect(address).toBeTruthy();
  });
});
