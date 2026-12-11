import * as fs from 'fs';
import * as path from 'path';
import { RESULTS_DIR } from './bench.config';
import { recorder } from './recorder';
import { log, sleep, startStack, waMessage } from './stack';

interface Ev {
  at: number;
  kind: string;
  phone: string;
  text?: string;
}

const events: Ev[] = [];
const digits = (jid: string) => jid.split('@')[0].split(':')[0];
const phoneOf = (index: number) => `57300777${String(index).padStart(4, '0')}`;
const nameOf = (phone: string) =>
  String.fromCharCode(65 + Number(phone.slice(-4)));
const QUESTIONS = [
  '¿Dónde están ubicadas?',
  '¿Cuánto vale el corte?',
  '¿Tienen cupo el viernes para alisado?',
  '¿Qué horarios manejan?',
  '¿Hacen uñas?',
  '¿Qué me sirve para la caída del cabello?',
];

async function quiet(phones: string[], limitMs: number): Promise<void> {
  const start = Date.now();
  for (;;) {
    await sleep(2000);
    const answered = phones.every((p) =>
      events.some((e) => e.kind === 'sent' && e.phone === p),
    );
    const last = events.at(-1)?.at ?? start;
    if (answered && Date.now() - last > 20_000) return;
    if (Date.now() - start > limitMs) return;
  }
}

async function main(): Promise<void> {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = path.join(RESULTS_DIR, `envios-${stamp}`);
  const runtimeDir = path.join(outDir, 'runtime');
  fs.mkdirSync(runtimeDir, { recursive: true });
  const stack = await startStack(outDir, runtimeDir, { connections: 1 });
  const { conduit, router } = stack;
  const app = conduit.app;

  const { BaileysPlugin } =
    await import('src/channels/whatsapp/baileys/BaileysPlugin');
  const { BaileysSessionManager } =
    await import('src/channels/whatsapp/baileys/BaileysSessionManager');
  const { BaileysRateLimiterRegistry } =
    await import('src/channels/whatsapp/baileys/BaileysRateLimiterRegistry');
  const { BotSentMessageRegistry } =
    await import('src/channels/whatsapp/baileys/BotSentMessageRegistry');
  const { SentMessageStore } =
    await import('src/channels/whatsapp/baileys/SentMessageStore');
  const { WhatsAppContactService } =
    await import('src/shared/whatsapp/contacts/WhatsAppContactService');

  const connectionId = conduit.connectionIds[0];
  const session = app.get(BaileysSessionManager);
  const socket = session.get(connectionId) as unknown as Record<
    string,
    unknown
  >;
  socket.readMessages = (keys: Array<{ remoteJid: string }>) => {
    events.push({
      at: Date.now(),
      kind: 'read',
      phone: digits(keys[0].remoteJid),
    });
    return Promise.resolve();
  };
  socket.sendPresenceUpdate = (kind: string, jid: string) => {
    events.push({ at: Date.now(), kind, phone: digits(jid) });
    return Promise.resolve();
  };
  let sequence = 0;
  socket.sendMessage = (jid: string, body: { text: string }) => {
    events.push({
      at: Date.now(),
      kind: 'sent',
      phone: digits(jid),
      text: body.text,
    });
    sequence += 1;
    return Promise.resolve({ key: { id: `envio-${sequence}` } });
  };

  Object.assign(session, {
    readMessages: BaileysSessionManager.prototype.readMessages.bind({
      get: () => socket,
      limiter: app.get(BaileysRateLimiterRegistry),
    }) as typeof BaileysSessionManager.prototype.readMessages,
  });

  const real = new BaileysPlugin(
    app.get(BaileysRateLimiterRegistry),
    session,
    app.get(BotSentMessageRegistry),
    app.get(WhatsAppContactService),
    app.get(SentMessageStore),
  );
  const plugin = conduit.whatsappPlugin as unknown as {
    send: (payload: unknown) => unknown;
  };
  plugin.send = (payload) => real.send(payload as never);

  const say = (index: number, text: string) =>
    router.route(
      [waMessage(phoneOf(index), { text })],
      conduit.botId,
      connectionId,
      conduit.tenantId,
    );

  const started = Date.now();
  const first = [0, 1, 2, 3];
  log('Fase 1: cuatro números escriben en el mismo instante');
  await Promise.all(first.map((i) => say(i, QUESTIONS[i])));
  await quiet(first.map(phoneOf), 150_000);

  log('Fase 2: mientras el bot escribe a un chat, otros escriben');
  const mark = events.length;
  await say(4, QUESTIONS[4]);
  const waitStart = Date.now();
  while (
    !events.slice(mark).some((e) => e.kind === 'composing') &&
    Date.now() - waitStart < 60_000
  ) {
    await sleep(100);
  }
  await Promise.all([say(5, QUESTIONS[5]), say(4, '¿Y manicure también?')]);
  await quiet([4, 5].map(phoneOf), 115_000);

  const open = new Map<string, number>();
  let overlaps = 0;
  const readsWhileTyping: string[] = [];
  const gaps: number[] = [];
  let lastSent: Ev | null = null;
  for (const e of events) {
    if (e.kind === 'composing') {
      if ([...open.keys()].some((p) => p !== e.phone)) overlaps += 1;
      open.set(e.phone, e.at);
      if (lastSent && lastSent.phone !== e.phone) gaps.push(e.at - lastSent.at);
    }
    if (e.kind === 'paused') open.delete(e.phone);
    if (e.kind === 'sent') lastSent = e;
    if (e.kind === 'read' && [...open.keys()].some((p) => p !== e.phone)) {
      readsWhileTyping.push(
        `${nameOf(e.phone)} mientras escribía a ${[...open.keys()].map(nameOf).join(',')}`,
      );
    }
  }

  const timeline = events.map(
    (e) =>
      `${((e.at - started) / 1000).toFixed(1).padStart(6)}s ${nameOf(e.phone)} ${e.kind}${e.text ? `: ${e.text.replace(/\n+/g, ' ').slice(0, 90)}` : ''}`,
  );
  const unanswered = [0, 1, 2, 3, 4, 5].filter(
    (i) => !events.some((e) => e.kind === 'sent' && e.phone === phoneOf(i)),
  );
  fs.writeFileSync(
    path.join(outDir, 'results.json'),
    JSON.stringify(
      { spentUsd: recorder.spentUsd, overlaps, readsWhileTyping, gaps, events },
      null,
      1,
    ),
  );
  for (const line of timeline) log(line);
  log(`Solapes de "escribiendo" entre chats distintos: ${overlaps}`);
  log(
    `Lecturas de un chat mientras escribía a otro: ${readsWhileTyping.length} (${readsWhileTyping.join('; ')})`,
  );
  log(
    `Pausa entre enviar a un chat y escribir a otro: ${gaps.map((g) => (g / 1000).toFixed(1)).join(', ')} s`,
  );
  log(`Chats sin respuesta: ${unanswered.length}`);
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
