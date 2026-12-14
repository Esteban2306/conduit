import { randomUUID } from 'node:crypto';

/**
 * Tipos que ya existían antes del envoltorio. Lista literal a propósito: es
 * lo que cubre `'*'`, y añadir un tipo nuevo no debe ampliarlo en silencio.
 */
export const LEGACY_EVENTS: ReadonlySet<string> = new Set([
  'message.sent',
  'message.failed',
  'message.dead',
  'message.cancelled',
  'ops.alert',
  'verification.valid',
  'verification.invalid',
  'verification.needs_review',
  'verification.unreadable',
  'verification.not_applicable',
  'verification.error',
  'verification.reviewed',
]);

/** Tipos nuevos: exigen suscripción explícita y formato 2. */
export const DOMAIN_EVENTS = [
  'message.received',
  'conversation.opened',
  'conversation.restarted',
  'conversation.closed',
  'handoff.requested',
  'handoff.claimed',
  'team.notified',
  'bot.paused',
  'bot.resumed',
  'conversation.stalled',
  'connection.status',
] as const;

export type DomainEventType = (typeof DOMAIN_EVENTS)[number];

const DOMAIN_SET: ReadonlySet<string> = new Set(DOMAIN_EVENTS);

export function isDomainEvent(type: string): boolean {
  return DOMAIN_SET.has(type);
}

/** Campos de `data` que identifican a la persona. */
export const CONTACT_DATA_FIELDS = ['contact', 'text'] as const;

export interface SubscriberFormat {
  events: unknown;
  payloadVersion?: number | null;
  includeContactData?: boolean | null;
}

export function subscribes(endpoint: SubscriberFormat, type: string): boolean {
  const events = Array.isArray(endpoint.events)
    ? (endpoint.events as string[])
    : [];
  if (isDomainEvent(type)) {
    return (endpoint.payloadVersion ?? 1) >= 2 && events.includes(type);
  }
  return (
    events.includes(type) || (events.includes('*') && LEGACY_EVENTS.has(type))
  );
}

export interface OutboundEvent {
  id: string;
  type: string;
  tenantId: string;
  occurredAt: Date;
  aggregateType: 'message' | 'conversation' | 'connection' | 'system';
  aggregateId: string;
  /** Orden dentro del agregado; null en los eventos que no lo llevan. */
  sequence: number | null;
  data: Record<string, unknown>;
}

export function newEventId(): string {
  return `evt_${randomUUID()}`;
}

export function redactContactData(
  data: Record<string, unknown>,
): Record<string, unknown> {
  const copy = { ...data };
  for (const field of CONTACT_DATA_FIELDS) delete copy[field];
  return copy;
}

/**
 * Cuerpo que recibe un endpoint. El formato 1 es exactamente el original
 * (`event`, `timestamp`, `data`): un receptor estricto rechazaría cualquier
 * campo extra. El 2 añade el envoltorio sin quitar esos tres.
 */
export function renderPayload(
  endpoint: SubscriberFormat,
  event: OutboundEvent,
  dispatchedAt: Date = new Date(),
): Record<string, unknown> {
  const data =
    isDomainEvent(event.type) && endpoint.includeContactData === false
      ? redactContactData(event.data)
      : event.data;
  const base = {
    event: event.type,
    timestamp: dispatchedAt.toISOString(),
    data,
  };
  if ((endpoint.payloadVersion ?? 1) < 2) return base;
  return {
    ...base,
    id: event.id,
    type: event.type,
    version: 1,
    tenantId: event.tenantId,
    occurredAt: event.occurredAt.toISOString(),
    aggregateType: event.aggregateType,
    aggregateId: event.aggregateId,
    sequence: event.sequence,
  };
}
