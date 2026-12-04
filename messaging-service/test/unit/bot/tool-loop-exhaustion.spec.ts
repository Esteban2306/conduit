// Cierre del bucle de herramientas: al agotar el tope, el modelo responde en la
// última vuelta SIN permiso de usar herramientas y nunca sale el texto fijo que
// prometía contacto humano. Todo con clientes simulados (sin LLM real).
const anthropicCreate = jest.fn();
jest.mock('@anthropic-ai/sdk', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    messages: { create: anthropicCreate },
  })),
}));

const openaiCreate = jest.fn();
jest.mock('openai', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    chat: { completions: { create: openaiCreate } },
  })),
}));

const sendMessage = jest.fn();
jest.mock('@google/generative-ai', () => ({
  GoogleGenerativeAI: jest.fn().mockImplementation(() => ({
    getGenerativeModel: () => ({
      startChat: () => ({ sendMessage }),
    }),
  })),
}));

import { AnthropicProvider } from 'src/bot/ai/providers/AnthropicProvider';
import { OpenAIProvider } from 'src/bot/ai/providers/OpenAIProvider';
import { GroqProvider } from 'src/bot/ai/providers/GroqProvider';
import { MistralProvider } from 'src/bot/ai/providers/MistralProvider';
import { GeminiProvider } from 'src/bot/ai/providers/GeminiProvider';
import {
  FINAL_ROUND_NOTE,
  TOOL_LOOP_FALLBACK_TEXT,
  closeFinalRound,
  isFinalToolRound,
} from 'src/bot/ai/providers/tool-loop';
import { promisesHumanContact } from 'src/bot/handoff/handoff-promise';
import { claimsCompleted } from 'src/bot/router/turn-helpers';
import type { GenerateTextInput } from 'src/bot/ai/interface/AiProvider';

const executor = jest.fn(() =>
  Promise.resolve({ ok: true, content: { ok: true } }),
);

function baseInput(over: Partial<GenerateTextInput> = {}): GenerateTextInput {
  return {
    prompt: 'hola',
    systemPrompt: 'sistema',
    model: 'm',
    apiKey: 'k',
    baseUrl: '',
    tools: [{ name: 'consultar', description: 'd', parametersSchema: {} }],
    toolExecutor: executor,
    maxToolIterations: 2,
    ...over,
  };
}

const anthropicToolUse = (id: string) => ({
  content: [{ type: 'tool_use', id, name: 'consultar', input: {} }],
  usage: { input_tokens: 1, output_tokens: 1 },
  stop_reason: 'tool_use',
  model: 'm',
});
const anthropicText = (text: string) => ({
  content: text ? [{ type: 'text', text }] : [],
  usage: { input_tokens: 1, output_tokens: 1 },
  stop_reason: 'end_turn',
  model: 'm',
});

const oaiToolCall = (id: string) => ({
  choices: [
    {
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id,
            type: 'function',
            function: { name: 'consultar', arguments: '{}' },
          },
        ],
      },
    },
  ],
  usage: { total_tokens: 1 },
  model: 'm',
});
const oaiText = (text: string) => ({
  choices: [{ message: { role: 'assistant', content: text } }],
  usage: { total_tokens: 1 },
  model: 'm',
});

const lastBody = (mock: jest.Mock, n = 1) =>
  (mock.mock.calls.at(-n) as unknown as [Record<string, unknown>])[0];

beforeEach(() => {
  anthropicCreate.mockReset();
  openaiCreate.mockReset();
  sendMessage.mockReset();
  executor.mockClear();
});

describe('tool-loop (helper)', () => {
  it('la vuelta final es la que llega al tope', () => {
    expect(isFinalToolRound(0, 3)).toBe(false);
    expect(isFinalToolRound(2, 3)).toBe(false);
    expect(isFinalToolRound(3, 3)).toBe(true);
  });

  it('closeFinalRound: respuesta real, vacía y fuera de la última vuelta', () => {
    expect(closeFinalRound(true, 'Listo', 2)).toEqual({
      content: 'Listo',
      toolLoopExhausted: true,
    });
    expect(closeFinalRound(true, '  ', 2)).toEqual({
      content: TOOL_LOOP_FALLBACK_TEXT,
      toolLoopExhausted: true,
      toolLoopFallback: true,
    });
    // Sin herramientas usadas (tope 0) o fuera de la última vuelta: intacto.
    expect(closeFinalRound(true, '', 0)).toEqual({ content: '' });
    expect(closeFinalRound(false, '', 2)).toEqual({ content: '' });
  });

  it('el texto neutro no promete contacto humano ni afirma algo hecho', () => {
    expect(promisesHumanContact(TOOL_LOOP_FALLBACK_TEXT)).toBe(false);
    expect(claimsCompleted(TOOL_LOOP_FALLBACK_TEXT)).toBe(false);
    expect(TOOL_LOOP_FALLBACK_TEXT).not.toMatch(/miembro del equipo/i);
  });
});

describe('AnthropicProvider: agotamiento del bucle', () => {
  it('la última vuelta lleva tool_choice none, conserva tools y devuelve el texto del modelo', async () => {
    anthropicCreate
      .mockResolvedValueOnce(anthropicToolUse('a'))
      .mockResolvedValueOnce(anthropicToolUse('b'))
      .mockResolvedValueOnce(
        anthropicText('Tu cita sigue el lunes. ¿Seguimos?'),
      );

    const result = await new AnthropicProvider().generateText(baseInput());

    expect(anthropicCreate).toHaveBeenCalledTimes(3);
    // Sin cambio de costo: sigue siendo 1 llamada más que el tope, como antes.
    expect(executor).toHaveBeenCalledTimes(2);
    const first = lastBody(anthropicCreate, 3);
    const second = lastBody(anthropicCreate, 2);
    const last = lastBody(anthropicCreate, 1);
    expect(first.tool_choice).toBeUndefined();
    expect(second.tool_choice).toBeUndefined();
    expect(last.tool_choice).toEqual({ type: 'none' });
    expect(last.tools).toBeDefined();
    expect(result.content).toBe('Tu cita sigue el lunes. ¿Seguimos?');
    expect(result.toolLoopExhausted).toBe(true);
    expect(result.llmCalls).toBe(3);
  });

  it('el aviso de última vuelta va solo en esa vuelta, después de los tool_result', async () => {
    anthropicCreate
      .mockResolvedValueOnce(anthropicToolUse('a'))
      .mockResolvedValueOnce(anthropicToolUse('b'))
      .mockResolvedValueOnce(anthropicText('Respuesta'));
    await new AnthropicProvider().generateText(baseInput());

    const lastUser = (n: number) => {
      const msgs = lastBody(anthropicCreate, n).messages as {
        role: string;
        content: { type: string; text?: string }[];
      }[];
      return msgs[msgs.length - 1].content;
    };
    const final = lastUser(1);
    expect(final.map((b) => b.type)).toEqual(['tool_result', 'text']);
    expect(final[1].text).toBe(FINAL_ROUND_NOTE);
    expect(JSON.stringify(lastUser(2))).not.toContain(FINAL_ROUND_NOTE);
    expect(JSON.stringify(lastUser(3))).not.toContain(FINAL_ROUND_NOTE);
  });

  it('si el modelo aun así pide herramientas, no se ejecutan y sale el texto neutro', async () => {
    anthropicCreate
      .mockResolvedValueOnce(anthropicToolUse('a'))
      .mockResolvedValueOnce(anthropicToolUse('b'))
      .mockResolvedValueOnce(anthropicToolUse('c'));

    const result = await new AnthropicProvider().generateText(baseInput());

    expect(executor).toHaveBeenCalledTimes(2);
    expect(result.content).toBe(TOOL_LOOP_FALLBACK_TEXT);
    expect(result.toolLoopExhausted).toBe(true);
    expect(result.toolLoopFallback).toBe(true);
    expect(result.llmCalls).toBe(3);
  });

  it('una respuesta final vacía sale como texto neutro', async () => {
    anthropicCreate
      .mockResolvedValueOnce(anthropicToolUse('a'))
      .mockResolvedValueOnce(anthropicToolUse('b'))
      .mockResolvedValueOnce(anthropicText(''));
    const result = await new AnthropicProvider().generateText(baseInput());
    expect(result.content).toBe(TOOL_LOOP_FALLBACK_TEXT);
    expect(result.toolLoopFallback).toBe(true);
  });

  it('la respuesta real del modelo no se marca como respaldo', async () => {
    anthropicCreate
      .mockResolvedValueOnce(anthropicToolUse('a'))
      .mockResolvedValueOnce(anthropicToolUse('b'))
      .mockResolvedValueOnce(anthropicText('Respuesta real'));
    const result = await new AnthropicProvider().generateText(baseInput());
    expect(result.toolLoopFallback).toBeUndefined();
  });

  it('sin agotar el tope nada cambia: sin tool_choice y sin bandera', async () => {
    anthropicCreate
      .mockResolvedValueOnce(anthropicToolUse('a'))
      .mockResolvedValueOnce(anthropicText('Listo'));

    const result = await new AnthropicProvider().generateText(baseInput());

    expect(result.content).toBe('Listo');
    expect(result.toolLoopExhausted).toBeUndefined();
    for (const call of anthropicCreate.mock.calls as unknown as [
      Record<string, unknown>,
    ][]) {
      expect(call[0].tool_choice).toBeUndefined();
    }
  });

  it('un turno sin herramientas no activa la bandera aunque el tope sea 0', async () => {
    anthropicCreate.mockResolvedValueOnce(anthropicText('Hola'));
    const result = await new AnthropicProvider().generateText(
      baseInput({ maxToolIterations: 0, tools: undefined }),
    );
    expect(result.toolLoopExhausted).toBeUndefined();
    expect(result.content).toBe('Hola');
  });

  it('con tope 0 una respuesta vacía no se sustituye (no hubo bucle)', async () => {
    anthropicCreate.mockResolvedValueOnce(anthropicText(''));
    const result = await new AnthropicProvider().generateText(
      baseInput({ maxToolIterations: 0 }),
    );
    expect(result.content).toBe('');
    expect(result.toolLoopFallback).toBeUndefined();
  });
});

describe.each([
  ['OpenAI', () => new OpenAIProvider()],
  ['Groq', () => new GroqProvider()],
  ['Mistral', () => new MistralProvider()],
])('%s: agotamiento del bucle', (_name, make) => {
  it('la última vuelta lleva tool_choice none y devuelve el texto del modelo', async () => {
    openaiCreate
      .mockResolvedValueOnce(oaiToolCall('a'))
      .mockResolvedValueOnce(oaiToolCall('b'))
      .mockResolvedValueOnce(oaiText('Tu cita sigue el lunes.'));

    const result = await make().generateText(baseInput());

    expect(openaiCreate).toHaveBeenCalledTimes(3);
    expect(executor).toHaveBeenCalledTimes(2);
    expect(lastBody(openaiCreate, 2).tool_choice).toBeUndefined();
    const last = lastBody(openaiCreate, 1);
    expect(last.tool_choice).toBe('none');
    expect(last.tools).toBeDefined();
    expect(result.content).toBe('Tu cita sigue el lunes.');
    expect(result.toolLoopExhausted).toBe(true);
  });

  it('el aviso de última vuelta se añade solo en esa vuelta', async () => {
    openaiCreate
      .mockResolvedValueOnce(oaiToolCall('a'))
      .mockResolvedValueOnce(oaiToolCall('b'))
      .mockResolvedValueOnce(oaiText('Respuesta'));
    await make().generateText(baseInput());

    const msgs = (n: number) =>
      lastBody(openaiCreate, n).messages as { role: string; content: string }[];
    const final = msgs(1);
    expect(final[final.length - 1]).toEqual({
      role: 'user',
      content: FINAL_ROUND_NOTE,
    });
    expect(JSON.stringify(msgs(2))).not.toContain(FINAL_ROUND_NOTE);
  });

  it('si el modelo aun así pide herramientas sale el texto neutro, nunca la promesa', async () => {
    openaiCreate
      .mockResolvedValueOnce(oaiToolCall('a'))
      .mockResolvedValueOnce(oaiToolCall('b'))
      .mockResolvedValueOnce(oaiToolCall('c'));

    const result = await make().generateText(baseInput());

    expect(executor).toHaveBeenCalledTimes(2);
    expect(result.content).toBe(TOOL_LOOP_FALLBACK_TEXT);
    expect(promisesHumanContact(result.content)).toBe(false);
    expect(result.toolLoopExhausted).toBe(true);
  });

  it('sin agotar el tope no hay tool_choice ni bandera', async () => {
    openaiCreate
      .mockResolvedValueOnce(oaiToolCall('a'))
      .mockResolvedValueOnce(oaiText('Listo'));
    const result = await make().generateText(baseInput());
    expect(result.content).toBe('Listo');
    expect(result.toolLoopExhausted).toBeUndefined();
    for (const call of openaiCreate.mock.calls as unknown as [
      Record<string, unknown>,
    ][]) {
      expect(call[0].tool_choice).toBeUndefined();
    }
  });
});

describe('GeminiProvider: agotamiento del bucle', () => {
  const fnCall = {
    response: {
      usageMetadata: { totalTokenCount: 1 },
      functionCalls: () => [{ name: 'consultar', args: {} }],
      text: () => '',
    },
  };

  it('no puede forzar "sin herramientas" por llamada: si las pide, texto neutro y bandera', async () => {
    sendMessage
      .mockResolvedValueOnce(fnCall)
      .mockResolvedValueOnce(fnCall)
      .mockResolvedValueOnce(fnCall);

    const result = await new GeminiProvider().generateText(baseInput());

    expect(executor).toHaveBeenCalledTimes(2);
    expect(result.content).toBe(TOOL_LOOP_FALLBACK_TEXT);
    expect(promisesHumanContact(result.content)).toBe(false);
    expect(result.toolLoopExhausted).toBe(true);
  });
});
