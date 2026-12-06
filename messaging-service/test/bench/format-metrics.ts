/**
 * Mide el formato de lo que el bot envió en una corrida del banco, sin llamar
 * a ningún modelo: lee `results/<corrida>/results.json`, une las burbujas de
 * cada turno, y compara «tal como salió» con «pulido» (polishReply + split).
 *
 * Uso: pnpm exec ts-node -r tsconfig-paths/register test/bench/format-metrics.ts [prefijo de corrida]
 */
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { splitBubbles } from '../../src/bot/router/reply-guard';

interface Turn {
  sent?: string[];
}
interface Result {
  id: string;
  turns: Turn[];
}

const RESULTS = join(__dirname, 'results');
const prefix = process.argv[2] ?? '2026-';

function turnsOf(): string[][] {
  const turns: string[][] = [];
  const seen = new Set<string>();
  for (const dir of readdirSync(RESULTS).filter((d) => d.startsWith(prefix))) {
    let results: Result[];
    try {
      results = (
        JSON.parse(
          readFileSync(join(RESULTS, dir, 'results.json'), 'utf8'),
        ) as { results: Result[] }
      ).results;
    } catch {
      continue;
    }
    for (const result of results) {
      for (const turn of result.turns) {
        const bubbles = turn.sent ?? [];
        const key = bubbles.join('\u0000');
        if (bubbles.length === 0 || seen.has(key)) continue;
        seen.add(key);
        turns.push(bubbles);
      }
    }
  }
  return turns;
}

const sentences = (t: string) =>
  t.split(/(?<=[.!?…])\s+(?=[A-ZÁÉÍÓÚÑ¿¡])/u).filter(Boolean).length;
const boldSpans = (t: string) => (t.match(/\*[^*\n]+\*/g) ?? []).length;
const buriedQuestion = (t: string) => {
  const at = t.lastIndexOf('¿');
  const before = t.slice(0, at);
  return (
    at > 40 &&
    !t.includes('\n') &&
    /(?:[.!…)*]|\p{Extended_Pictographic})\s+$/u.test(before) &&
    sentences(before) >= 2
  );
};
const pct = (sorted: number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;

function measure(label: string, all: string[][]) {
  const bubbles = all.flat();
  const lengths = bubbles.map((b) => b.length).sort((a, b) => a - b);
  const count = (f: (b: string) => boolean) => bubbles.filter(f).length;
  console.log(`\n== ${label}`);
  console.log(
    `turnos ${all.length} | burbujas ${bubbles.length} (${(bubbles.length / all.length).toFixed(2)} por turno)`,
  );
  console.log(
    `largo de burbuja: p50 ${pct(lengths, 0.5)} | p90 ${pct(lengths, 0.9)} | máx ${lengths[lengths.length - 1]}`,
  );
  console.log(
    `burbujas con 3+ oraciones: ${count((b) => sentences(b) >= 3)} | con pregunta enterrada: ${count(buriedQuestion)}`,
  );
  console.log(
    `burbujas con 3+ negritas: ${count((b) => boldSpans(b) >= 3)} | con ** : ${count((b) => b.includes('**'))} | horas con cero ("08:00"): ${count((b) => /\b0[1-9]:\d\d\s?[ap]\. ?m\./i.test(b))}`,
  );
}

const turns = turnsOf();
measure('tal como salió', turns);
measure(
  'con polishReply',
  turns.map((t) => splitBubbles(t.join('\n\n'))),
);
