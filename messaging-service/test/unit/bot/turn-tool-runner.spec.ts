// TurnToolRunner importa Baileys (solo ESM); aquí no se usa WhatsApp real.
jest.mock('@whiskeysockets/baileys', () => ({
  __esModule: true,
  default: jest.fn(),
  downloadMediaMessage: jest.fn(),
}));

import { TurnToolRunner } from 'src/bot/router/TurnToolRunner';
import type { ResolvedTool } from 'src/bot/tools/ToolDefinitionService';

function tool(over: Partial<ResolvedTool> = {}): ResolvedTool {
  return {
    spec: { name: 'reservar', description: '', parameters: {} } as never,
    definitionId: 'def-reservar',
    requiresImageAttachment: false,
    imageParamName: null,
    maxImageSizeBytes: null,
    injectPhoneParamName: null,
    pausesBotMinutes: null,
    pinResultInMemory: false,
    readOnly: false,
    verificationCapability: null,
    ...over,
  };
}

function build(options: {
  tools?: ResolvedTool[];
  blocked?: Record<string, string>;
  status?: 'SUCCESS' | 'FAILED';
  responseBody?: unknown;
  handoffResult?: boolean;
}) {
  const tools = options.tools ?? [tool()];
  const aiData = { context: {} as Record<string, unknown> };
  const toolExecutor = {
    execute: jest.fn(() =>
      Promise.resolve({
        status: options.status ?? 'SUCCESS',
        httpStatus: options.status === 'FAILED' ? 500 : 200,
        responseBody: options.responseBody ?? { ok: true },
        errorDetail: null,
        invocationId: null,
      }),
    ),
  };
  const conversationService = {
    updateContext: jest.fn(() => Promise.resolve()),
    rememberToolAction: jest.fn(() => Promise.resolve()),
    addMessage: jest.fn(() => Promise.resolve()),
  };
  const handoffService = {
    afterModelHandoff: jest.fn(() =>
      Promise.resolve(options.handoffResult ?? true),
    ),
  };
  const runner = new TurnToolRunner(
    toolExecutor as never,
    conversationService as never,
    handoffService as never,
    {
      streaks: {},
      toolByName: new Map(tools.map((t) => [t.spec.name, t])),
      blockedThisTurn: new Map(Object.entries(options.blocked ?? {})),
      readOnlyTools: new Set(
        tools.filter((t) => t.readOnly).map((t) => t.spec.name),
      ),
      imageAvailable: false,
      imageMessage: undefined,
      aiData,
      conversationId: 'conv-1',
      phoneNumber: '573001112233',
      turnId: 'msg-1',
      tenantId: 't1',
      botConfig: { id: 'bot-1' },
      connectionId: 'c1',
    },
  );
  // El logger no es parte de lo que se prueba.
  (runner as unknown as { logger: object }).logger = {
    log: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
  return { runner, toolExecutor, handoffService, aiData };
}

describe('TurnToolRunner', () => {
  it('una tool desconocida se rechaza sin ejecutar nada y queda registrada', async () => {
    const { runner, toolExecutor } = build({});
    const result = await runner.execute({ name: 'inventada', arguments: {} });

    expect(result.ok).toBe(false);
    expect(toolExecutor.execute).not.toHaveBeenCalled();
    expect(runner.recorded).toHaveLength(1);
    expect(runner.recorded[0].tool).toBe('inventada');
  });

  it('una tool bloqueada este turno no se ejecuta y explica el motivo', async () => {
    const { runner, toolExecutor } = build({
      blocked: { reservar: 'No disponible en este turno' },
    });
    const result = await runner.execute({ name: 'reservar', arguments: {} });

    expect(result.ok).toBe(false);
    expect(result.content).toMatchObject({
      status: 'NOT_ALLOWED_THIS_TURN',
      message: 'No disponible en este turno',
    });
    expect(toolExecutor.execute).not.toHaveBeenCalled();
  });

  it('una tool exitosa se ejecuta, se traza y no activa el traspaso', async () => {
    const { runner, toolExecutor, handoffService } = build({});
    const result = await runner.execute({
      name: 'reservar',
      arguments: { dia: 'martes' },
    });

    expect(result.ok).toBe(true);
    expect(toolExecutor.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        toolDefinitionId: 'def-reservar',
        conversationId: 'conv-1',
        params: { dia: 'martes' },
        contactAddress: '573001112233',
        turnId: 'msg-1',
      }),
    );
    expect(runner.toolTraces).toHaveLength(1);
    expect(runner.toolTraces[0]).toMatchObject({ name: 'reservar', ok: true });
    expect(runner.modelHandoff).toBe(false);
    expect(handoffService.afterModelHandoff).not.toHaveBeenCalled();
  });

  it('una tool que pausa el bot dispara el traspaso y lo recuerda en el runner', async () => {
    const { runner, handoffService } = build({
      tools: [
        tool({
          spec: { name: 'pasar_a_persona' } as never,
          pausesBotMinutes: 30,
        }),
      ],
    });
    await runner.execute({ name: 'pasar_a_persona', arguments: {} });

    expect(handoffService.afterModelHandoff).toHaveBeenCalledTimes(1);
    expect(runner.modelHandoff).toBe(true);
  });

  it('una tool que falla con error del servidor se anota como fallo técnico', async () => {
    const { runner } = build({
      status: 'FAILED',
      responseBody: { error: 'x' },
    });
    const result = await runner.execute({ name: 'reservar', arguments: {} });

    expect(result.ok).toBe(false);
    expect(runner.recorded[0].outcome.kind).not.toBe('SUCCESS');
    expect(runner.recorded[0].outcome.kind).toBe('TECHNICAL');
  });

  it('si el presupuesto del turno se agotó no ejecuta la tool', async () => {
    const { runner, toolExecutor } = build({});
    jest.spyOn(runner.budget, 'expired').mockReturnValue(true);
    const result = await runner.execute({ name: 'reservar', arguments: {} });

    expect(result.content).toMatchObject({ status: 'TURN_TIMEOUT' });
    expect(toolExecutor.execute).not.toHaveBeenCalled();
  });
});
