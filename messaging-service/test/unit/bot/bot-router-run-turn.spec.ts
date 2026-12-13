jest.mock('@whiskeysockets/baileys', () => ({
  __esModule: true,
  default: jest.fn(),
  downloadMediaMessage: jest.fn(),
}));

import { NotFoundException } from '@nestjs/common';
import { BotStatus } from '@prisma/client';
import { BotRouter } from 'src/bot/router/BotRouter';
import type { TurnContext, TurnRef } from 'src/bot/router/turn-types';

const REF: TurnRef = {
  conversationId: 'conv-1',
  connectionId: 'conn',
  botConfigId: 'bot-1',
  tenantId: 'tenant-1',
};

function build(opts: {
  conversation?: { phoneNumber: string; botConfigId?: string } | 'missing';
  pending?: boolean;
  botConfig?: { id: string; status: BotStatus } | null;
}) {
  const findById = jest.fn().mockImplementation(() => {
    if (opts.conversation === 'missing') {
      return Promise.reject(new NotFoundException('no existe'));
    }
    return Promise.resolve({
      botConfigId: 'bot-1',
      ...(opts.conversation ?? { phoneNumber: '573001234567' }),
    });
  });
  const getConfigForRouting = jest
    .fn()
    .mockResolvedValue(
      opts.botConfig === undefined
        ? { id: 'bot-1', status: BotStatus.ACTIVE }
        : opts.botConfig,
    );
  const registerRunner = jest.fn();
  const router = new BotRouter(
    {} as never,
    { getConfigForRouting } as never,
    { findById } as never,
    { registerRunner, hasPending: () => opts.pending ?? false } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  const respond = jest
    .fn<Promise<void>, [TurnContext]>()
    .mockResolvedValue(undefined);
  (router as unknown as { respond: typeof respond }).respond = respond;
  return { router, respond, registerRunner };
}

describe('BotRouter.runTurn', () => {
  it('registra su ejecutor en el planificador al construirse', () => {
    const { registerRunner } = build({});
    expect(registerRunner).toHaveBeenCalledTimes(1);
  });

  it('rehidrata el turno desde la base y responde', async () => {
    const { router, respond } = build({});
    await router.runTurn(REF);
    const turn = respond.mock.calls[0][0];
    expect(turn).toMatchObject({
      tenantId: 'tenant-1',
      connectionId: 'conn',
      conversationId: 'conv-1',
      phoneNumber: '573001234567',
      sessionKey: 'conn|573001234567',
    });
    expect(turn.botConfig.id).toBe('bot-1');
  });

  it('descarta el turno si el bot ya no está activo', async () => {
    const { router, respond } = build({
      botConfig: { id: 'bot-1', status: BotStatus.INACTIVE },
    });
    await router.runTurn(REF);
    expect(respond).not.toHaveBeenCalled();
  });

  it('descarta el turno si el bot ya no existe', async () => {
    const { router, respond } = build({ botConfig: null });
    await router.runTurn(REF);
    expect(respond).not.toHaveBeenCalled();
  });

  it('descarta el turno si la conversación ya no existe', async () => {
    const { router, respond } = build({ conversation: 'missing' });
    await router.runTurn(REF);
    expect(respond).not.toHaveBeenCalled();
  });

  it('descarta el turno si la conversación pertenece a otro bot', async () => {
    const { router, respond } = build({
      conversation: { phoneNumber: '573001234567', botConfigId: 'otro-bot' },
    });
    await router.runTurn(REF);
    expect(respond).not.toHaveBeenCalled();
  });

  it('no responde si durante la rehidratación llegó un mensaje nuevo con su turno agendado', async () => {
    const { router, respond } = build({ pending: true });
    await router.runTurn(REF);
    expect(respond).not.toHaveBeenCalled();
  });

  it('usa la dirección LID tal cual en la clave del chat', async () => {
    const { router, respond } = build({
      conversation: { phoneNumber: '98765432101@lid' },
    });
    await router.runTurn(REF);
    expect(respond.mock.calls[0][0].sessionKey).toBe('conn|98765432101@lid');
  });
});
