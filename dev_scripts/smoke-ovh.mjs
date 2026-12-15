#!/usr/bin/env node
// Sprint 24 — post-deploy parity smoke suite. Runs the same SERV queries
// against AWS and the OVH stack and compares the answers, so "it works as it
// did on AWS" is evidenced, not assumed. System tables (PGC_*) only — this
// script must never select user domain data (PGD_) into its own output.
//
// SMOKE_TARGET_ONLY=1 runs just the alive/env1 checks against OVH (for env-1
// test before bootstrap, in Phase B).
//
// Env vars:
//   SERV_API_URL        AWS SERV base URL (same var as docs/arch-data.md §5.5)
//   INTERNAL_API_KEY    API key accepted by BOTH endpoints during migration
//   OVH_SERV_API_URL    OVH SERV base URL, e.g. https://evomind.example.com/api
//   OVH_DATABASE_URL    optional; enables the env1-schema guard
//
// Checks (each failure is printed; exit 1 if any fail):
//   alive        each endpoint answers getRows on PGC_Workflow
//   parity       PGC system-table row counts agree between AWS and OVH — a
//                workflow run on AWS between port and smoke shows up here as
//                a known, explainable diff: investigate, don't ignore
//   env1-schema  (OVH DB only) env1 schema exists and holds no tables before
//                bootstrap — a Phase B guard

const ovhUrl = process.env.OVH_SERV_API_URL;
const awsUrl = process.env.SERV_API_URL;
const key = process.env.INTERNAL_API_KEY;
const targetOnly = process.env.SMOKE_TARGET_ONLY === '1';
if (!ovhUrl || !key || (!targetOnly && !awsUrl)) {
  console.error('Set OVH_SERV_API_URL and INTERNAL_API_KEY (and SERV_API_URL unless SMOKE_TARGET_ONLY=1).');
  process.exit(1);
}

const getRows = async (base, body) => {
  const res = await fetch(`${base}/api/v1/serv/table/getRows`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': key },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${base} → HTTP ${res.status}`);
  return res.json();
};

let failures = 0;
const check = (name, fn) => fn().then(
  () => console.log(`ok    ${name}`),
  e => { console.error(`FAIL  ${name}: ${e.message}`); failures++; });

// PGC system tables whose counts must match after the port. Counts only —
// full content equality is verify-data-port.mjs's job; this is the deploy smoke.
const countTables = ['PGC_Workflow', 'PGC_Prompt', 'PGC_SystemContext', 'PGC_DomainHelp', 'PGC_IntentMap', 'PGC_StepType'];

const countRows = (payload) => {
  if (Array.isArray(payload)) return payload.length;
  if (payload && Array.isArray(payload.rows)) return payload.rows.length;
  return -1;
};

await check('alive: OVH SERV getRows', () => getRows(ovhUrl, { tableName: 'PGC_Workflow', limit: 1 }));

if (!targetOnly) {
  await check('alive: AWS SERV getRows', () => getRows(awsUrl, { tableName: 'PGC_Workflow', limit: 1 }));
  for (const t of countTables) {
    await check(`parity: ${t}`, async () => {
      const [a, b] = await Promise.all([
        getRows(awsUrl, { tableName: t, columns: ['id'] }),
        getRows(ovhUrl, { tableName: t, columns: ['id'] }),
      ]);
      const na = countRows(a), nb = countRows(b);
      if (na !== nb) throw new Error(`AWS ${na} vs OVH ${nb} rows`);
    });
  }
}

// Phase B guard: env1 schema exists on test and is empty pre-bootstrap.
if (process.env.OVH_DATABASE_URL) {
  await check('env1-schema guard', async () => {
    const { Client } = await import('pg');
    const c = new Client({ connectionString: process.env.OVH_DATABASE_URL });
    await c.connect();
    const { rows } = await c.query(
      "SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'env1' AND c.relkind = 'r'");
    await c.end();
    if (rows.length > 0) throw new Error(`env1 has ${rows.length} table(s) before bootstrap`);
  });
}

if (failures) { console.error(`${failures} smoke check(s) failed.`); process.exit(1); }
console.log('Smoke suite passed.');
