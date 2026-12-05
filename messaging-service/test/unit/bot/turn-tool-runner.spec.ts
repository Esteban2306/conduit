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
    effectMode: 'OFF',
    confirmationPath: null,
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

describe('TurnToolRunner: confirmación de efectos', () => {
  const effectTool = (mode: 'SHADOW' | 'ACTIVE') =>
    tool({ effectMode: mode, confirmationPath: 'confirmation' });
  const body = { id: 'r1', confirmation: 'Tu cita quedó registrada.' };

  it('ACTIVE: guarda la confirmación y el modelo no la ve, solo una nota', async () => {
    const { runner } = build({
      tools: [effectTool('ACTIVE')],
      responseBody: body,
    });
    const result = await runner.execute({ name: 'reservar', arguments: {} });

    expect(runner.confirmations).toEqual([
      expect.objectContaining({
        tool: 'reservar',
        text: 'Tu cita quedó registrada.',
        mode: 'ACTIVE',
      }),
    ]);
    const seen = JSON.stringify(result.content);
    expect(seen).not.toContain('Tu cita quedó registrada.');
    expect(seen).toContain('sistemaConfirmaALaClienta');
  });

  it('SHADOW: registra la confirmación pero no cambia lo que ve el modelo', async () => {
    const { runner } = build({
      tools: [effectTool('SHADOW')],
      responseBody: body,
    });
    const result = await runner.execute({ name: 'reservar', arguments: {} });

    expect(runner.confirmations[0].mode).toBe('SHADOW');
    expect(JSON.stringify(result.content)).toContain(
      'Tu cita quedó registrada.',
    );
  });

  it('OFF: no hace nada', async () => {
    const { runner } = build({ responseBody: body });
    await runner.execute({ name: 'reservar', arguments: {} });
    expect(runner.confirmations).toHaveLength(0);
  });

  it('un fallo no produce confirmación', async () => {
    const { runner } = build({
      tools: [effectTool('ACTIVE')],
      status: 'FAILED',
      responseBody: body,
    });
    await runner.execute({ name: 'reservar', arguments: {} });
    expect(runner.confirmations).toHaveLength(0);
  });

  it('sin texto utilizable no inventa nada y lo cuenta', async () => {
    const { runner } = build({
      tools: [effectTool('ACTIVE')],
      responseBody: { id: 'r1' },
    });
    const result = await runner.execute({ name: 'reservar', arguments: {} });
    expect(runner.confirmations).toHaveLength(0);
    expect(runner.effectConfirmationMissing).toBe(1);
    expect(JSON.stringify(result.content)).toContain('r1');
  });

  it('la misma invocación dos veces cuenta una sola confirmación', async () => {
    const { runner, toolExecutor } = build({
      tools: [effectTool('ACTIVE')],
      responseBody: body,
    });
    const ok = {
      status: 'SUCCESS',
      httpStatus: 200,
      responseBody: body,
      errorDetail: null,
      invocationId: 'inv-1',
    };
    toolExecutor.execute.mockResolvedValue(ok as never);
    await runner.execute({ name: 'reservar', arguments: { a: 1 } });
    await runner.execute({ name: 'reservar', arguments: { a: 1 } });
    expect(runner.confirmations).toHaveLength(1);
  });

  it('sin invocationId: mismos parámetros son el mismo efecto aunque el texto cambie; otros parámetros, otro efecto', async () => {
    const { runner, toolExecutor } = build({
      tools: [effectTool('ACTIVE')],
    });
    const reply = (text: string) =>
      ({
        status: 'SUCCESS',
        httpStatus: 200,
        responseBody: { confirmation: text },
        errorDetail: null,
        invocationId: null,
      }) as never;
    toolExecutor.execute.mockResolvedValueOnce(reply('Cita a las 4:00:01.'));
    await runner.execute({ name: 'reservar', arguments: { hora: '16:00' } });
    toolExecutor.execute.mockResolvedValueOnce(reply('Cita a las 4:00:02.'));
    await runner.execute({ name: 'reservar', arguments: { hora: '16:00' } });
    expect(runner.confirmations).toHaveLength(1);

    toolExecutor.execute.mockResolvedValueOnce(reply('Cita a las 5:00.'));
    await runner.execute({ name: 'reservar', arguments: { hora: '17:00' } });
    expect(runner.confirmations).toHaveLength(2);
  });

  it('dos reservas distintas en un turno dan dos confirmaciones, con tope de 3', async () => {
    const { runner, toolExecutor } = build({
      tools: [effectTool('ACTIVE')],
    });
    for (let i = 1; i <= 5; i++) {
      toolExecutor.execute.mockResolvedValueOnce({
        status: 'SUCCESS',
        httpStatus: 200,
        responseBody: { confirmation: `Reserva ${i}.` },
        errorDetail: null,
        invocationId: `inv-${i}`,
      } as never);
      await runner.execute({ name: 'reservar', arguments: { i } });
    }
    expect(runner.confirmations.map((c) => c.text)).toEqual([
      'Reserva 1.',
      'Reserva 2.',
      'Reserva 3.',
    ]);
    // El 4.º y 5.º efecto no se ocultan al modelo: él los sigue confirmando.
    expect(runner.effectConfirmationMissing).toBe(2);
  });
});
