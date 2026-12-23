// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGC_TEMPLATES, buildCreateTableSQL } from '../../src/serv/init-brain.mjs';
import seedSchema from '../../src/serv/templates/pgc/seeds/seed_PGC_Schema.json' with { type: 'json' };
import seedTableMap from '../../src/serv/templates/pgc/seeds/seed_PGC_TableMap.json' with { type: 'json' };

const template = PGC_TEMPLATES.find(row => row.table_name === 'PGC_Schedule');

test('bootstrap contains 21 unique PGC templates including PGC_Schedule', () => {
  assert.equal(PGC_TEMPLATES.length, 21);
  assert.equal(new Set(PGC_TEMPLATES.map(row => row.table_name)).size, 21);
  assert.ok(template);
  const ddl = buildCreateTableSQL(template).createTable;
  assert.match(ddl, /CREATE TABLE IF NOT EXISTS "PGC_Schedule"/);
  assert.match(ddl, /next_fire_at timestamptz/);
  assert.match(ddl, /enabled boolean NOT NULL DEFAULT true/);
  assert.match(readFileSync('src/serv/init-brain.mjs', 'utf8'), /idx_pgc_schedule_due/);
});

test('PGC_Schedule registry and table-map seeds match the template', () => {
  assert.equal(seedSchema.length, 21);
  assert.equal(seedTableMap.length, 21);
  const schema = seedSchema.find(row => row.table_name === 'PGC_Schedule');
  const tableMap = seedTableMap.find(row => row.table_name === 'PGC_Schedule');
  assert.deepEqual(schema.columns, template.columns);
  assert.deepEqual(schema.foreign_keys, template.foreign_keys);
  assert.deepEqual(schema.constraints, template.constraints);
  assert.deepEqual(schema.triggers, template.triggers);
  assert.deepEqual(tableMap, {
    table_name: 'PGC_Schedule', target: 'pgc', domain: null,
    allow_insert: false, allow_update: false, allow_delete: false, views: [],
  });
});

test('OpenAPI specifies bootstrap and the shared scheduler contracts', () => {
  const spec = readFileSync('docs/openapi.yaml', 'utf8');
  assert.match(spec, /\/api\/v1\/serv\/bootstrap:/);
  assert.match(spec, /ScheduledRunMessage:/);
  assert.match(spec, /ScheduleRecord:/);
  assert.match(spec, /const: SCHEDULED_RUN/);
});
