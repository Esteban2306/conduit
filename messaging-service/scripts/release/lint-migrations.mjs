#!/usr/bin/env node
// Revisa las migraciones de Prisma sin tocar ninguna base de datos.
//   node scripts/release/lint-migrations.mjs [--since <ref-git>]
// Con --since, las migraciones nuevas respecto a ese ref se revisan además por SQL destructivo:
// DROP TABLE/COLUMN, TRUNCATE, DELETE FROM, ALTER ... TYPE, SET NOT NULL sin DEFAULT.
// Una migración destructiva exige la marca `-- release-ack: destructive <motivo y plan de reversa>`.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = 'prisma/migrations';
const since = process.argv.includes('--since')
  ? process.argv[process.argv.indexOf('--since') + 1]
  : null;
const errors = [];
const warnings = [];

const names = readdirSync(dir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

for (const name of names) {
  if (!/^\d{14}_[a-z0-9_]+$/.test(name))
    errors.push(`${name}: nombre fuera del formato AAAAMMDDHHMMSS_descripcion`);
  if (!existsSync(join(dir, name, 'migration.sql')))
    errors.push(`${name}: falta migration.sql`);
}

let fresh = [];
if (since) {
  const out = execFileSync(
    'git',
    ['diff', '--name-only', '--relative', '--diff-filter=AM', `${since}..HEAD`, '--', dir],
    { encoding: 'utf8' },
  );
  fresh = [
    ...new Set(
      out
        .split('\n')
        .filter(Boolean)
        .map((p) => p.split('/')[2]),
    ),
  ].filter((n) => names.includes(n));

  // Una migración ya publicada no se edita: se modifica el historial que producción ya aplicó.
  const edited = execFileSync(
    'git',
    ['diff', '--name-only', '--relative', '--diff-filter=MD', `${since}..HEAD`, '--', dir],
    { encoding: 'utf8' },
  )
    .split('\n')
    .filter((p) => p.endsWith('migration.sql'));
  for (const p of edited)
    errors.push(
      `${p}: migración ya publicada en ${since} fue modificada o borrada (crea una nueva)`,
    );

  // Toda migración nueva debe ser posterior a la última publicada.
  const base = execFileSync(
    'git',
    ['ls-tree', '--name-only', `${since}:messaging-service/${dir}/`],
    { encoding: 'utf8' },
  )
    .split('\n')
    .filter((n) => /^\d{14}_/.test(n))
    .sort();
  const lastBase = base[base.length - 1];
  for (const n of fresh)
    if (lastBase && n < lastBase)
      errors.push(
        `${n}: es anterior a la última migración publicada (${lastBase})`,
      );
}

const DESTRUCTIVE =
  /\b(DROP\s+(TABLE|COLUMN|TYPE)|TRUNCATE|DELETE\s+FROM|ALTER\s+COLUMN\s+\S+\s+(SET\s+NOT\s+NULL|TYPE))\b/i;
for (const name of fresh) {
  const sql = readFileSync(join(dir, name, 'migration.sql'), 'utf8');
  if (
    DESTRUCTIVE.test(sql) &&
    !/--\s*release-ack:\s*destructive\s+\S+/i.test(sql)
  ) {
    errors.push(
      `${name}: SQL destructivo sin la marca "-- release-ack: destructive <motivo y plan de reversa>"`,
    );
  } else if (DESTRUCTIVE.test(sql)) {
    warnings.push(
      `${name}: destructiva con ack explícito; confirma que hay respaldo de la base antes de desplegar`,
    );
  }
}

console.log(
  `Migraciones: ${names.length} (${fresh.length} nuevas${since ? ` desde ${since}` : ''})`,
);
for (const w of warnings) console.log(`  AVISO  ${w}`);
for (const e of errors) console.log(`  ERROR  ${e}`);
process.exit(errors.length ? 1 : 0);
