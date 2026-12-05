export const SEND_TIMEOUT_MS = 30_000;
export const PRESENCE_TIMEOUT_MS = 10_000;
export const READ_TIMEOUT_MS = 10_000;

export class TimeoutError extends Error {}

export function withTimeout<T>(
  work: Promise<T>,
  ms: number,
  label: string,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new TimeoutError(`${label} timed out after ${ms}ms`)),
      ms,
    );
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
