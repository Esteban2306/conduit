import { Injectable, Logger } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import {
  AiProvider,
  GenerateTextInput,
  GenerateTextResult,
  AnalyzeImageInput,
  ReasoningLevel,
  TokenUsage,
} from 'src/bot/ai/interface/AiProvider';
import { AI_CALL_TIMEOUT_MS } from 'src/bot/ai/turn-budget';
import {
  FINAL_ROUND_NOTE,
  FALLBACK_FIELDS,
  closeFinalRound,
  isFinalToolRound,
} from 'src/bot/ai/providers/tool-loop';

const SHORT_CACHE: Anthropic.CacheControlEphemeral = { type: 'ephemeral' };

export function stableCache(
  ttl: string | undefined = process.env.ANTHROPIC_CACHE_TTL,
): Anthropic.CacheControlEphemeral {
  return ttl === '1h' ? { type: 'ephemeral', ttl: '1h' } : SHORT_CACHE;
}

/**
 * Marca el final de la conversación para que, dentro del mismo turno, cada
 * vuelta del ciclo de herramientas lea de caché lo ya enviado en la anterior
 * (lo estable va con su propio punto de caché, de más larga duración). Devuelve
 * una copia: los mensajes originales no cambian, así los puntos no se acumulan.
 */
export function withTailCache(
  messages: Anthropic.MessageParam[],
): Anthropic.MessageParam[] {
  if (messages.length === 0) return messages;
  const last = messages[messages.length - 1];
  const blocks: Anthropic.ContentBlockParam[] =
    typeof last.content === 'string'
      ? [{ type: 'text', text: last.content }]
      : [...last.content];
  if (blocks.length === 0) return messages;
  const tail = blocks[blocks.length - 1];
  blocks[blocks.length - 1] = {
    ...tail,
    cache_control: SHORT_CACHE,
  } as Anthropic.ContentBlockParam;
  return [...messages.slice(0, -1), { ...last, content: blocks }];
}

/** Añade el aviso de última vuelta tras los resultados de herramientas (los tool_result van primero). */
export function withFinalRoundNote(
  messages: Anthropic.MessageParam[],
): Anthropic.MessageParam[] {
  if (messages.length === 0) return messages;
  const last = messages[messages.length - 1];
  const blocks: Anthropic.ContentBlockParam[] =
    typeof last.content === 'string'
      ? [{ type: 'text', text: last.content }]
      : [...last.content];
  blocks.push({ type: 'text', text: FINAL_ROUND_NOTE });
  return [...messages.slice(0, -1), { ...last, content: blocks }];
}

export function billableTokens(usage: TokenUsage): number {
  return (
    usage.input +
    usage.cacheWrite +
    Math.ceil(usage.cacheRead / 10) +
    usage.output
  );
}

const REJECTS_DISABLED_THINKING =
  /^claude-(opus-5-5|sonnet-5-5|fable|mythos)(-|$)/;

export function rejectsDisabledThinking(model: string | undefined): boolean {
  return model !== undefined && REJECTS_DISABLED_THINKING.test(model);
}

export function reasoningParams(
  mode: ReasoningLevel | undefined,
  model?: string,
): Pick<
  Anthropic.MessageCreateParamsNonStreaming,
  'thinking' | 'output_config'
> {
  if (mode === 'OFF') {
    return rejectsDisabledThinking(model)
      ? { output_config: { effort: 'low' } }
      : { thinking: { type: 'disabled' } };
  }
  if (mode === 'LOW') return { output_config: { effort: 'low' } };
  return {};
}

const EFFORT_MODELS = /^claude-(haiku|sonnet|opus|fable|mythos)-5(-|$)/;

export function supportsEffort(model: string): boolean {
  return EFFORT_MODELS.test(model);
}

@Injectable()
export class AnthropicProvider implements AiProvider {
  readonly providerName = 'ANTHROPIC';
  readonly supportsTools = true;
  private readonly logger = new Logger(AnthropicProvider.name);
  private readonly DEFAULT_MAX_TOOL_ITERATIONS = 3;
  private readonly REQUEST_TIMEOUT_MS = AI_CALL_TIMEOUT_MS;

  async generateText(input: GenerateTextInput): Promise<GenerateTextResult> {
    const start = Date.now();
    const client = new Anthropic({
      apiKey: input.apiKey,
      timeout: this.REQUEST_TIMEOUT_MS,
      maxRetries: 0,
    });

    const messages: Anthropic.MessageParam[] = (input.history ?? []).map(
      (h) => ({
        role: h.role === 'user' ? 'user' : 'assistant',
        content: h.content,
      }),
    );
    messages.push({ role: 'user', content: input.prompt });

    const system: string | Anthropic.TextBlockParam[] = input.systemBlocks
      ? [
          {
            type: 'text',
            text: input.systemBlocks.cacheable,
            cache_control: stableCache(),
          },
          ...(input.systemBlocks.dynamic
            ? [{ type: 'text' as const, text: input.systemBlocks.dynamic }]
            : []),
        ]
      : input.systemPrompt;

    const tools: Anthropic.Tool[] | undefined = input.tools?.map(
      (t, index, all) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parametersSchema as Anthropic.Tool.InputSchema,
        ...(input.systemBlocks && index === all.length - 1
          ? { cache_control: stableCache() }
          : {}),
      }),
    );

    const toolCallsExecuted: GenerateTextResult['toolCallsExecuted'] = [];
    const usage: TokenUsage = {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      thinking: 0,
    };
    const maxIterations =
      input.maxToolIterations ?? this.DEFAULT_MAX_TOOL_ITERATIONS;

    this.logger.debug(
      `Solicitud | system ${JSON.stringify(system).length}c | ${tools?.length ?? 0} herramientas ${JSON.stringify(tools ?? []).length}c | historial ${messages.length} mensajes ${JSON.stringify(messages).length}c`,
    );

    for (let iteration = 0; iteration <= maxIterations; iteration++) {
      const finalRound = isFinalToolRound(iteration, maxIterations);
      const requestMessages =
        finalRound && toolCallsExecuted.length > 0
          ? withFinalRoundNote(messages)
          : messages;
      const response = await client.messages.create({
        model: input.model,
        max_tokens: input.maxTokens ?? 1024,
        system,
        messages: input.systemBlocks
          ? withTailCache(requestMessages)
          : requestMessages,
        ...(tools && tools.length > 0
          ? {
              tools,
              // Última vuelta: las herramientas siguen definidas, pero el
              // modelo debe responder con texto (ver tool-loop.ts).
              ...(finalRound ? { tool_choice: { type: 'none' as const } } : {}),
            }
          : {}),
        ...reasoningParams(input.reasoningMode, input.model),
      });

      usage.input += response.usage.input_tokens;
      usage.output += response.usage.output_tokens;
      usage.cacheRead += response.usage.cache_read_input_tokens ?? 0;
      usage.cacheWrite += response.usage.cache_creation_input_tokens ?? 0;
      usage.thinking +=
        response.usage.output_tokens_details?.thinking_tokens ?? 0;

      const toolUseBlocks = response.content.filter(
        (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use',
      );

      const cutOffMidTool = response.stop_reason === 'max_tokens';
      if (toolUseBlocks.length === 0 || !input.toolExecutor || cutOffMidTool) {
        const text = response.content
          .filter((b): b is Anthropic.TextBlock => b.type === 'text')
          .map((b) => b.text)
          .join('');
        const closed = closeFinalRound(
          finalRound,
          text,
          toolCallsExecuted.length,
        );

        return {
          ...closed,
          tokensUsed: billableTokens(usage),
          usage,
          stopReason: response.stop_reason,
          model: response.model,
          provider: this.providerName,
          latencyMs: Date.now() - start,
          llmCalls: iteration + 1,
          toolCallsExecuted,
        };
      }

      if (finalRound) {
        // El modelo pidió herramientas pese a tool_choice none: no se
        // ejecutan y la clienta recibe un texto neutro, nunca una promesa.
        this.logger.warn(
          `Se alcanzó el máximo de ${maxIterations} iteraciones de tool calling — se corta el ciclo.`,
        );
        return {
          ...FALLBACK_FIELDS,
          tokensUsed: billableTokens(usage),
          usage,
          stopReason: response.stop_reason,
          model: response.model,
          provider: this.providerName,
          latencyMs: Date.now() - start,
          llmCalls: iteration + 1,
          toolCallsExecuted,
        };
      }

      messages.push({ role: 'assistant', content: response.content });

      const toolResults: Anthropic.ToolResultBlockParam[] = [];
      for (const block of toolUseBlocks) {
        const execResult = await input.toolExecutor({
          name: block.name,
          arguments: block.input as Record<string, unknown>,
        });

        toolCallsExecuted.push({
          name: block.name,
          arguments: block.input as Record<string, unknown>,
          ok: execResult.ok,
        });

        toolResults.push({
          type: 'tool_result',
          tool_use_id: block.id,
          content: JSON.stringify(execResult.content),
          is_error: !execResult.ok,
        });
      }

      messages.push({ role: 'user', content: toolResults });
    }

    throw new Error('Bucle de tool calling terminó sin resultado.');
  }
  async analyzeImage(input: AnalyzeImageInput): Promise<GenerateTextResult> {
    const start = Date.now();
    const client = new Anthropic({
      apiKey: input.apiKey,
      timeout: this.REQUEST_TIMEOUT_MS,
      maxRetries: 0,
    });

    const response = await client.messages.create({
      model: input.model,
      max_tokens: input.maxTokens ?? 1024,
      ...(input.effort === 'low' && supportsEffort(input.model)
        ? reasoningParams('LOW')
        : {}),
      system: input.systemPrompt,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: input.mimeType as
                  | 'image/jpeg'
                  | 'image/png'
                  | 'image/webp'
                  | 'image/gif',
                data: input.imageBuffer.toString('base64'),
              },
            },
            { type: 'text', text: input.prompt },
          ],
        },
      ],
    });

    const content = response.content
      .filter((b) => b.type === 'text')
      .map((b) => (b as Anthropic.TextBlock).text)
      .join('');

    const tokensUsed =
      response.usage.input_tokens + response.usage.output_tokens;

    return {
      content,
      tokensUsed,
      usage: {
        input: response.usage.input_tokens,
        output: response.usage.output_tokens,
        cacheRead: response.usage.cache_read_input_tokens ?? 0,
        cacheWrite: response.usage.cache_creation_input_tokens ?? 0,
        thinking: response.usage.output_tokens_details?.thinking_tokens ?? 0,
      },
      stopReason: response.stop_reason,
      model: response.model,
      provider: this.providerName,
      latencyMs: Date.now() - start,
    };
  }
}
