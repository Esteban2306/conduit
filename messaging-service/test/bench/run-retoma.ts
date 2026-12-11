import * as fs from 'fs';
import * as path from 'path';
import { RESULTS_DIR } from './bench.config';
import { recorder } from './recorder';
import { log, sleep, startStack, waMessage } from './stack';

const CASES = [
  {
    id: 'nombre-del-catalogo-y-precio',
    ask: 'Tengo el cabello maltratado y no sé qué hacerme',
    team: 'Te conviene la terapia de reparación, para tu largo queda en 320 mil',
    speaks: true,
  },
  {
    id: 'tratamiento-y-precio',
    ask: 'No sé qué tratamiento me sirve, tengo el pelo muy seco',
    team: 'Te recomiendo la reconstrucción, para tu largo queda en 180 mil',
    speaks: true,
  },
  {
    id: 'solo-tratamiento',
    ask: 'No sé qué hacerme, tengo frizz',
    team: 'A ti te conviene el alisado orgánico',
    speaks: true,
  },
  {
    id: 'solo-precio-con-servicio',
    ask: '¿Cuánto me vale el alisado orgánico? tengo el pelo muy largo',
    team: 'Para tu largo queda en 250 mil',
    speaks: true,
  },
  {
    id: 'pide-foto',
    ask: 'No sé qué tratamiento me sirve',
    team: 'Mándame una foto de tu cabello por detrás',
    speaks: false,
  },
  {
    id: 'va-a-revisar',
    ask: 'No sé qué tratamiento me sirve',
    team: 'Déjame revisar y te digo',
    speaks: false,
  },
  {
    id: 'despedida',
    ask: '¿Me orientas con mi cabello?',
    team: 'Listo, con mucho gusto',
    speaks: false,
  },
  {
    id: 'precio-sin-servicio',
    ask: 'Hola, una pregunta',
    team: 'Son 50 mil',
    speaks: false,
  },
  {
    id: 'otro-tema',
    ask: '¿Me orientas con mi cabello?',
    team: 'Ya te envié las fotos de tu visita',
    speaks: false,
  },
];
const TAKEOVER_MINUTES = 1;
const WAIT_AFTER_TEAM_MS = 120_000;

async function main(): Promise<void> {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = path.join(RESULTS_DIR, `retoma-${stamp}`);
  const runtimeDir = path.join(outDir, 'runtime');
  fs.mkdirSync(runtimeDir, { recursive: true });
  const stack = await startStack(outDir, runtimeDir, {
    connections: CASES.length,
  });
  const { conduit, router } = stack;
  const human = router as unknown as {
    registerHumanMessage: (
      message: unknown,
      botId: string,
      connectionId: string,
      tenantId: string,
    ) => Promise<void>;
  };
  await conduit.db.query(
    'UPDATE "BotConfig" SET "humanTakeoverMinutes" = $1 WHERE id = $2',
    [TAKEOVER_MINUTES, conduit.botId],
  );

  const sentTo = (phone: string, since: number) =>
    recorder.sent.filter((s) => s.to.includes(phone) && s.at >= since);

  const results = await Promise.all(
    CASES.map(async (c, index) => {
      const phone = `57300555${String(index).padStart(4, '0')}`;
      const connectionId = conduit.connectionIds[index];
      const startedAt = Date.now();
      await router.route(
        [waMessage(phone, { text: c.ask })],
        conduit.botId,
        connectionId,
        conduit.tenantId,
      );
      while (
        sentTo(phone, startedAt).length === 0 &&
        Date.now() - startedAt < 90_000
      ) {
        await sleep(1000);
      }
      await sleep(5000);
      const now = new Date().toISOString();
      await conduit.db.query(
        'UPDATE "Conversation" SET context = context || $1::jsonb WHERE "phoneNumber" LIKE $2',
        [
          JSON.stringify({
            esperaRespuestaEquipo: now,
            esperaConsejoEquipo: now,
          }),
          `%${phone}%`,
        ],
      );
      const teamAt = Date.now();
      const owner = waMessage(phone, { text: c.team });
      owner.key.fromMe = true;
      await human.registerHumanMessage(
        owner,
        conduit.botId,
        connectionId,
        conduit.tenantId,
      );
      await sleep(WAIT_AFTER_TEAM_MS);
      const replies = sentTo(phone, teamAt).map((s) => s.content);
      return {
        id: c.id,
        expected: c.speaks ? 'ofrece' : 'calla',
        ok: c.speaks === replies.length > 0,
        firstReply: sentTo(phone, startedAt)[0]?.content,
        replies,
      };
    }),
  );

  fs.writeFileSync(
    path.join(outDir, 'results.json'),
    JSON.stringify({ spentUsd: recorder.spentUsd, results }, null, 1),
  );
  for (const r of results) {
    log(
      `${r.ok ? 'OK   ' : 'FALLA'} ${r.id} (esperado: ${r.expected}) ${r.replies.join(' / ').slice(0, 160)}`,
    );
  }
  log(`Gasto: $${recorder.spentUsd.toFixed(4)} · Resultados: ${outDir}`);
  await stack.stop();
  process.exit(0);
}

main().catch((error: unknown) => {
  process.stderr.write(
    `[bench] ERROR ${error instanceof Error ? error.stack : String(error)}\n`,
  );
  process.exit(1);
});
