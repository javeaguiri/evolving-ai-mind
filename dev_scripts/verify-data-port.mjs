#!/usr/bin/env node
// Sprint 24 — verify the AWS → OVH data port. Compares every table (PGC_* and
// PGD_*, discovered dynamically — table lists are never hard-coded) between
// the AWS source schema and the OVH javear schema: row count plus a
// row-independent checksum of every row's text representation.
//
// Exit 0 only if every table matches on both counts and checksums.
// Tables that exist on only one side are a failure, not a skip.
//
// Env vars:
//   AWS_DATABASE_URL   source (RDS)
//   OVH_DATABASE_URL   target (prod VM, evo_mind database)

import pg from 'pg';

const src = process.env.AWS_DATABASE_URL;
const dst = process.env.OVH_DATABASE_URL;
if (!src || !dst) {
  console.error('Set AWS_DATABASE_URL and OVH_DATABASE_URL.');
  process.exit(1);
}

const listTables = async (client, schema) => {
  const { rows } = await client.query(
    `SELECT c.relname FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relkind = 'r'`, [schema]);
  return rows.map(r => r.relname).sort();
};

// count + order-independent checksum: aggregation over md5 of each row's
// ::text form, stable regardless of physical row order.
const fingerprint = async (client, schema, table) => {
  const { rows } = await client.query(
    `SELECT count(*)::int AS n,
            md5(coalesce(string_agg(md5(t::text), '' ORDER BY md5(t::text)), '')) AS chk
       FROM "${schema}"."${table}" t`);
  return rows[0];
};

const c1 = new pg.Client({ connectionString: src });
const c2 = new pg.Client({ connectionString: dst });
await c1.connect(); await c2.connect();

const srcTables = await listTables(c1, 'public');
const dstTables = await listTables(c2, 'javear');
let failures = 0;

const onlySrc = srcTables.filter(t => !dstTables.includes(t));
const onlyDst = dstTables.filter(t => !srcTables.includes(t));
for (const t of onlySrc) { console.error(`MISSING on OVH: ${t}`); failures++; }
for (const t of onlyDst) { console.error(`EXTRA on OVH: ${t}`); failures++; }

for (const t of srcTables.filter(t => dstTables.includes(t))) {
  const a = await fingerprint(c1, 'public', t);
  const b = await fingerprint(c2, 'javear', t);
  if (a.n === b.n && a.chk === b.chk) {
    console.log(`ok    ${t}  (${a.n} rows)`);
  } else {
    console.error(`MISMATCH ${t}: AWS ${a.n} rows / OVH ${b.n} rows`);
    failures++;
  }
}

await c1.end(); await c2.end();
if (failures) { console.error(`${failures} table(s) failed verification.`); process.exit(1); }
console.log(`${srcTables.length} tables verified — port matches AWS.`);
