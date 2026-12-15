#!/usr/bin/env node
// Sprint 24 Phase A — port the AWS data (PGC_* + PGD_* tables, public schema on
// RDS) into the OVH Postgres `javear` schema on env-2 (prod).
//
// Strategy: dump AWS with pg_dump (custom format), restore into the OVH
// `evo_mind` database's empty `public` schema, then rename `public` to
// `javear` (dropping the empty `javear` schema the container's init created,
// if present). Schema rename is exact — no SQL rewriting, no data
// transformation, so the verify step compares source and target verbatim.
//
// Run from the repo root, once Phase 2's Postgres is live on the prod VM.
// Requires the `pg_dump`, `pg_restore` and `psql` CLI tools (Postgres 15+).
//
// Env vars (export in .bashrc, same convention as docs/arch-data.md §5.5):
//   AWS_DATABASE_URL   postgresql://...@...rds.amazonaws.com/... (source)
//   OVH_DATABASE_URL   postgres://lambda_user:...@<prod-vm>:5432/evo_mind (target)
//   PORT_DUMP_FILE     optional; default /tmp/evomind-aws-port.dump
//
// Run during a quiet window (no active workflows): the source is dumped
// per-table consistently, not as a single global snapshot.

import { execFileSync } from 'node:child_process';
import { existsSync, unlinkSync } from 'node:fs';

const src = process.env.AWS_DATABASE_URL;
const dst = process.env.OVH_DATABASE_URL;
const dumpFile = process.env.PORT_DUMP_FILE || '/tmp/evomind-aws-port.dump';
if (!src || !dst) {
  console.error('Set AWS_DATABASE_URL and OVH_DATABASE_URL (see header comment).');
  process.exit(1);
}

const psql = (url, sql) => execFileSync('psql', [url, '-v', 'ON_ERROR_STOP=1', '-q', '-c', sql], { stdio: ['ignore', 'inherit', 'inherit'] });

// 1. Dump AWS: schema + data of the public schema only, no owners/privileges
//    (roles like lambda_user must not leak into the OVH instance).
console.log('[1/5] pg_dump AWS public schema →', dumpFile);
if (existsSync(dumpFile)) unlinkSync(dumpFile);
execFileSync('pg_dump', [
  src,
  '--format=custom',
  '--schema=public',
  '--no-owner', '--no-privileges',
  `--file=${dumpFile}`,
]);

// 2. Restore into OVH public (must be empty — the init script only creates
//    the javear/env1 schema and roles, never tables).
console.log('[2/5] pg_restore into OVH public schema');
execFileSync('pg_restore', [
  dst,
  '--no-owner', '--no-privileges',
  '--dbname=evo_mind',
  '--exit-on-error',
  dumpFile,
]);

// 3. Swap schemas: the restored public becomes javear.
console.log('[3/5] rename public → javear');
psql(dst, 'DROP SCHEMA IF EXISTS javear CASCADE;');
psql(dst, 'ALTER SCHEMA public RENAME TO javear;');

// 4. Grant the schema-scoped app role its rights on the real tables.
console.log('[4/5] grant evo_app on javear');
psql(dst, 'GRANT USAGE ON SCHEMA javear TO evo_app;');
psql(dst, 'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA javear TO evo_app;');
psql(dst, 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA javear TO evo_app;');
psql(dst, 'ALTER DEFAULT PRIVILEGES IN SCHEMA javear GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO evo_app;');

// 5. Verify.
console.log('[5/5] verify (dev_scripts/verify-data-port.mjs)');
execFileSync('node', ['dev_scripts/verify-data-port.mjs'], { stdio: 'inherit' });
console.log('Port complete: AWS public schema now lives as OVH javear.');
