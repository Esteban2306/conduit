import { lookup as lookupCallback, LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

/**
 * Protección SSRF para las URLs que el cliente (o un tenant) nos pide llamar:
 * webhooks y endpoints de tools. Sin esto, una API key basta para que el
 * servidor consulte Redis, Postgres o el endpoint de metadatos de la nube.
 *
 * Política:
 *  - En producción se bloquean loopback, redes privadas, link-local y similares.
 *  - Fuera de producción se permiten (el desarrollo llama a localhost).
 *  - OUTBOUND_ALLOW_PRIVATE_HOSTS=true desactiva el bloqueo.
 *  - OUTBOUND_ALLOWED_HOSTS="a.internal,b.internal" exime hostnames concretos
 *    (p. ej. un servicio por la red privada del hosting).
 */

export class OutboundUrlError extends Error {}

const blocked = new BlockList();
const V4_BLOCKED: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];
for (const [net, prefix] of V4_BLOCKED) blocked.addSubnet(net, prefix, 'ipv4');
// ::/96 cubre :: , ::1 y las IPv4 "compatibles" (::127.0.0.1).
blocked.addSubnet('::', 96, 'ipv6');
blocked.addSubnet('fc00::', 7, 'ipv6');
blocked.addSubnet('fe80::', 10, 'ipv6');
blocked.addSubnet('ff00::', 8, 'ipv6');
blocked.addSubnet('64:ff9b::', 96, 'ipv6');
blocked.addSubnet('64:ff9b:1::', 48, 'ipv6');
blocked.addSubnet('2001::', 32, 'ipv6'); // Teredo
blocked.addSubnet('2002::', 16, 'ipv6'); // 6to4 (lleva una IPv4 embebida)

const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal'];

interface OutboundPolicy {
  enforce: boolean;
  allowedHosts: Set<string>;
}

export function outboundPolicy(
  env: NodeJS.ProcessEnv = process.env,
): OutboundPolicy {
  const enforce =
    env.NODE_ENV === 'production' &&
    env.OUTBOUND_ALLOW_PRIVATE_HOSTS !== 'true';
  const allowedHosts = new Set(
    (env.OUTBOUND_ALLOWED_HOSTS ?? '')
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  );
  return { enforce, allowedHosts };
}

/** Una IPv4 mapeada en IPv6 (`::ffff:7f00:1`) se evalúa como la IPv4 que contiene. */
function toV4IfMapped(ip: string): string | null {
  const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (dotted) return dotted[1];
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
  if (!hex) return null;
  const hi = parseInt(hex[1], 16);
  const lo = parseInt(hex[2], 16);
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

export function isBlockedAddress(ip: string): boolean {
  const version = isIP(ip);
  if (version === 0) return true;
  if (version === 6) {
    const v4 = toV4IfMapped(ip);
    if (v4) return blocked.check(v4, 'ipv4');
    return blocked.check(ip, 'ipv6');
  }
  return blocked.check(ip, 'ipv4');
}

function bareHost(url: URL): string {
  return url.hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase();
}

/** Comprobación síncrona (sin DNS): para validar el DTO en el momento de crear. */
export function isBlockedHostLiteral(host: string): boolean {
  const h = host
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase();
  if (h === 'localhost') return true;
  if (BLOCKED_HOST_SUFFIXES.some((s) => h.endsWith(s))) return true;
  return isIP(h) !== 0 && isBlockedAddress(h);
}

export function parseOutboundUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new OutboundUrlError('URL inválida');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new OutboundUrlError('Solo se permiten URLs http o https');
  }
  if (url.username || url.password) {
    throw new OutboundUrlError('La URL no puede incluir credenciales');
  }
  return url;
}

/**
 * ¿Mandar datos personales a esta URL los expondría en claro? Es así con
 * `http` en producción, salvo los hosts privados declarados. No depende de
 * OUTBOUND_ALLOW_PRIVATE_HOSTS, que solo trata de a qué redes se puede llamar.
 */
export function isExposedPlainHttp(
  raw: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const url = parseOutboundUrl(raw);
  const policy = outboundPolicy(env);
  return (
    url.protocol === 'http:' &&
    env.NODE_ENV === 'production' &&
    !policy.allowedHosts.has(bareHost(url))
  );
}

/** Validación síncrona de formato y host literal. */
export function isSafeOutboundUrlSync(
  raw: string,
  policy: OutboundPolicy = outboundPolicy(),
): boolean {
  try {
    const url = parseOutboundUrl(raw);
    const host = bareHost(url);
    if (!policy.enforce || policy.allowedHosts.has(host)) return true;
    return !isBlockedHostLiteral(host);
  } catch {
    return false;
  }
}

/**
 * Validación completa antes de cada llamada: además del host literal resuelve
 * el DNS y rechaza si CUALQUIER dirección es interna (cubre un dominio público
 * que apunta a 127.0.0.1 o a la red privada).
 */
export async function assertSafeOutboundUrl(
  raw: string,
  policy: OutboundPolicy = outboundPolicy(),
): Promise<URL> {
  const url = parseOutboundUrl(raw);
  if (!policy.enforce) return url;

  const host = bareHost(url);
  if (policy.allowedHosts.has(host)) return url;
  if (isBlockedHostLiteral(host)) {
    throw new OutboundUrlError('El destino no es una dirección pública');
  }
  if (isIP(host) !== 0) return url;

  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new OutboundUrlError('No se pudo resolver el destino');
  }
  if (
    addresses.length === 0 ||
    addresses.some((a) => isBlockedAddress(a.address))
  ) {
    throw new OutboundUrlError('El destino no es una dirección pública');
  }
  return url;
}

/**
 * `lookup` para el agente HTTP: la IP que se valida es la misma a la que se
 * conecta el socket. Cierra la ventana de DNS rebinding que dejaría
 * validar con una resolución y conectar con otra. Solo restringe en producción.
 */
export function safeLookup(
  hostname: string,
  options: unknown,
  callback: (
    err: NodeJS.ErrnoException | null,
    address: string | LookupAddress[],
    family?: number,
  ) => void,
): void {
  const policy = outboundPolicy();
  const wantsAll = (options as { all?: boolean } | undefined)?.all === true;
  lookupCallback(hostname, { all: true, verbatim: true }, (err, addresses) => {
    if (err) return callback(err, '', 0);
    const host = hostname.replace(/\.$/, '').toLowerCase();
    const exempt = !policy.enforce || policy.allowedHosts.has(host);
    if (!exempt && addresses.some((a) => isBlockedAddress(a.address))) {
      const blockedErr: NodeJS.ErrnoException = new OutboundUrlError(
        'El destino no es una dirección pública',
      );
      blockedErr.code = 'EBLOCKED';
      return callback(blockedErr, '', 0);
    }
    if (wantsAll) return callback(null, addresses);
    return callback(null, addresses[0].address, addresses[0].family);
  });
}
