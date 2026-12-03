import { SharedCoordination } from 'src/shared/shared-coordination';

function withRedis(client: Record<string, unknown>) {
  return new SharedCoordination({ getClient: () => client } as never);
}

describe('SharedCoordination', () => {
  it('con Redis: solo el primero que reclama la clave gana (SET NX PX)', async () => {
    const set = jest
      .fn()
      .mockResolvedValueOnce('OK')
      .mockResolvedValueOnce(null);
    const coordination = withRedis({ set, del: jest.fn() });

    await expect(coordination.claimOnce('a', 1_000)).resolves.toBe(true);
    await expect(coordination.claimOnce('a', 1_000)).resolves.toBe(false);
    expect(set).toHaveBeenCalledWith(
      expect.stringMatching(/^conduit:[a-z]+:claim:a$/),
      '1',
      'PX',
      1_000,
      'NX',
    );
  });

  it('sin Redis cae a la memoria local con la misma regla', async () => {
    const down = () => Promise.reject(new Error('Redis caído'));
    const coordination = withRedis({ set: down, del: down });

    await expect(coordination.claimOnce('a', 60_000)).resolves.toBe(true);
    await expect(coordination.claimOnce('a', 60_000)).resolves.toBe(false);
    await expect(coordination.claimOnce('b', 60_000)).resolves.toBe(true);
  });

  it('forget devuelve la reclamación para poder reintentar', async () => {
    const down = () => Promise.reject(new Error('Redis caído'));
    const coordination = withRedis({ set: down, del: down });

    await coordination.claimOnce('a', 60_000);
    await coordination.forget('a');
    await expect(coordination.claimOnce('a', 60_000)).resolves.toBe(true);
  });

  it('la reclamación local vence con su ventana', async () => {
    jest.useFakeTimers();
    const down = () => Promise.reject(new Error('Redis caído'));
    const coordination = withRedis({ set: down, del: down });

    await coordination.claimOnce('a', 1_000);
    jest.advanceTimersByTime(1_500);
    await expect(coordination.claimOnce('a', 1_000)).resolves.toBe(true);
    jest.useRealTimers();
  });
});
