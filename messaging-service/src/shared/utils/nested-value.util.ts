export function getNestedValue(
  obj: Record<string, unknown>,
  path: string,
): unknown {
  return path.split('.').reduce((current, segment) => {
    if (current === null || current === undefined) return undefined;
    return (current as Record<string, unknown>)[segment];
  }, obj as unknown);
}

/**
 * Texto de un valor leído de un payload o de una celda de archivo. Los objetos
 * se serializan como JSON en vez de quedar como «[object Object]».
 */
export function valueToText(value: unknown): string {
  if (value instanceof Date) return String(value);
  if (Array.isArray(value)) return value.map(valueToText).join(',');
  if (typeof value === 'object' && value !== null) return JSON.stringify(value);
  return String(value);
}
