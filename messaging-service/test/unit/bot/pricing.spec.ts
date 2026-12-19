import { AiProviderType } from 'src/bot/ai/interface/AiProviderType';
import {
  buildPriceTable,
  estimateCostUsd,
  priceFor,
} from 'src/bot/specialists/pricing';
import { resolveModel } from 'src/bot/helper/model-resolver';

describe('tabla de precios', () => {
  const table = buildPriceTable(undefined);

  it('cotiza Haiku 5.x y Haiku 4.x por separado', () => {
    expect(priceFor(table, 'claude-haiku-5-5')).toEqual({
      inputPerMTok: 0.1,
      outputPerMTok: 0.5,
    });
    expect(priceFor(table, 'claude-haiku-4-5')).toEqual({
      inputPerMTok: 1,
      outputPerMTok: 5,
    });
  });

  it('una versión de Haiku sin entrada no tiene precio', () => {
    expect(priceFor(table, 'claude-haiku-6')).toBeNull();
    expect(priceFor(table, 'claude-haiku-3-5')).toBeNull();
  });

  it('un prefijo corto del entorno reemplaza las entradas base que cubre', () => {
    const custom = buildPriceTable(
      '{"claude-haiku":{"inputPerMTok":7,"outputPerMTok":9}}',
    );
    expect(priceFor(custom, 'claude-haiku-5-5')?.inputPerMTok).toBe(7);
    expect(priceFor(custom, 'claude-sonnet-5-5')?.inputPerMTok).toBe(3);
  });

  it('mantiene Sonnet y Opus', () => {
    expect(priceFor(table, 'claude-sonnet-5-5')?.inputPerMTok).toBe(3);
    expect(priceFor(table, 'claude-opus-5-5')?.outputPerMTok).toBe(25);
  });

  it('el costo de Haiku 5.5 es diez veces menor que el de Haiku 4.5', () => {
    const nuevo = estimateCostUsd(
      table,
      'claude-haiku-5-5',
      1_000_000,
      1_000_000,
    );
    const viejo = estimateCostUsd(
      table,
      'claude-haiku-4-5',
      1_000_000,
      1_000_000,
    );
    expect(nuevo).toBeCloseTo(0.6);
    expect(viejo).toBeCloseTo(6);
  });

  it('el default de Anthropic es un modelo vigente', () => {
    expect(resolveModel(AiProviderType.ANTHROPIC, '')).toBe('claude-haiku-5-5');
  });
});
