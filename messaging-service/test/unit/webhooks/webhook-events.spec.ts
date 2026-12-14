import {
  LEGACY_EVENTS,
  OutboundEvent,
  renderPayload,
  subscribes,
} from 'src/webhooks/webhook-events';

const at = new Date('2026-12-14T12:00:00.000Z');
const event = (type: string): OutboundEvent => ({
  id: 'evt_1',
  type,
  tenantId: 't1',
  occurredAt: at,
  aggregateType: 'conversation',
  aggregateId: 'c1',
  sequence: 3,
  data: { conversationId: 'c1', contact: '57300', text: 'hola' },
});

describe('suscripción a eventos', () => {
  it("'*' cubre los tipos originales y ninguno nuevo", () => {
    const all = { events: ['*'], payloadVersion: 2 };
    for (const type of LEGACY_EVENTS) expect(subscribes(all, type)).toBe(true);
    expect(subscribes(all, 'message.received')).toBe(false);
    expect(subscribes(all, 'handoff.requested')).toBe(false);
  });

  it('un tipo nuevo exige nombrarlo y formato 2', () => {
    const events = ['message.received'];
    expect(subscribes({ events }, 'message.received')).toBe(false);
    expect(subscribes({ events, payloadVersion: 1 }, 'message.received')).toBe(
      false,
    );
    expect(subscribes({ events, payloadVersion: 2 }, 'message.received')).toBe(
      true,
    );
  });
});

describe('cuerpo por endpoint', () => {
  it('el formato 1 es exactamente event, timestamp y data', () => {
    const body = renderPayload({ events: [] }, event('message.sent'), at);
    expect(Object.keys(body)).toEqual(['event', 'timestamp', 'data']);
  });

  it('el formato 2 añade el envoltorio sin quitar nada', () => {
    const body = renderPayload(
      { events: [], payloadVersion: 2 },
      event('message.received'),
      at,
    );
    expect(body).toMatchObject({
      event: 'message.received',
      id: 'evt_1',
      version: 1,
      tenantId: 't1',
      sequence: 3,
      aggregateId: 'c1',
    });
  });

  it('sin datos de contacto quita contacto y texto solo en los tipos nuevos', () => {
    const endpoint = {
      events: [],
      payloadVersion: 2,
      includeContactData: false,
    };
    expect(renderPayload(endpoint, event('message.received')).data).toEqual({
      conversationId: 'c1',
    });
    expect(renderPayload(endpoint, event('message.sent')).data).toHaveProperty(
      'contact',
    );
  });
});
