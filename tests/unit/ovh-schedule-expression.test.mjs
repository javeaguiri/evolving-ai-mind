// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.

import test from 'node:test';
import assert from 'node:assert/strict';
import { nextScheduleFire } from '../../src/shared/ovh-schedule-expression.mjs';

const from = new Date('2026-01-01T00:00:00Z');

test('rate expressions add a fixed positive duration', () => {
  assert.equal(nextScheduleFire('rate(30 minutes)', 'UTC', from).toISOString(), '2026-01-01T00:30:00.000Z');
  assert.equal(nextScheduleFire('rate(2 hours)', 'UTC', from).toISOString(), '2026-01-01T02:00:00.000Z');
  assert.equal(nextScheduleFire('rate(1 day)', 'UTC', from).toISOString(), '2026-01-02T00:00:00.000Z');
  assert.throws(() => nextScheduleFire('rate(0 minutes)', 'UTC', from), /positive integer/);
});

test('at expressions preserve offsets and treat a zone-less timestamp as UTC', () => {
  assert.equal(nextScheduleFire('at(2026-01-01T01:00:00)', 'Europe/Madrid', from).toISOString(), '2026-01-01T01:00:00.000Z');
  assert.equal(nextScheduleFire('at(2026-01-01T02:00:00+01:00)', 'UTC', from).toISOString(), '2026-01-01T01:00:00.000Z');
  assert.equal(nextScheduleFire('at(2025-12-31T23:59:59)', 'UTC', from), null);
  assert.throws(() => nextScheduleFire('at(2026-02-30T07:00:00)', 'UTC', from), /invalid/);
  assert.throws(() => nextScheduleFire('at(2026-01-01T25:00:00)', 'UTC', from));
});

test('cron expressions use the schedule IANA timezone across DST', () => {
  assert.equal(nextScheduleFire('cron(0 7 * * ? *)', 'Europe/Madrid', from).toISOString(), '2026-01-01T06:00:00.000Z');
  assert.equal(nextScheduleFire('cron(0 7 * * ? *)', 'Europe/Madrid', new Date('2026-07-01T00:00:00Z')).toISOString(), '2026-07-01T05:00:00.000Z');
});

test('EventBridge numeric weekdays map from Sunday=1 to parser Sunday=0', () => {
  const fridayMorning = new Date('2026-01-02T08:00:00Z');
  assert.equal(nextScheduleFire('cron(0 7 ? * 2-6 *)', 'UTC', fridayMorning).toISOString(), '2026-01-05T07:00:00.000Z');
  assert.equal(nextScheduleFire('cron(0 7 ? * MON-FRI *)', 'UTC', fridayMorning).toISOString(), '2026-01-05T07:00:00.000Z');
});

test('cron lists, ranges and steps use the standard fields after EventBridge conversion', () => {
  assert.equal(nextScheduleFire('cron(0 */2 ? * * *)', 'UTC', from).toISOString(), '2026-01-01T02:00:00.000Z');
  assert.equal(nextScheduleFire('cron(15 6 1,15 * ? *)', 'UTC', from).toISOString(), '2026-01-01T06:15:00.000Z');
});

test('unsupported or ambiguous cron forms are rejected explicitly', () => {
  for (const expression of [
    'cron(0 7 * * ? 2027)',
    'cron(0 7 L * ? *)',
    'cron(0 7 * * ? 1L)',
    'cron(0 7 15W * ? *)',
    'cron(0 7 ? * 5#3 *)',
    'cron(0 7 ? * ? *)',
    'cron(0 7 * * * *)',
    'cron(0 7 * *)',
  ]) {
    assert.throws(() => nextScheduleFire(expression, 'UTC', from), undefined, expression);
  }
  assert.throws(() => nextScheduleFire('cron(0 7 * * ? *)', 'Not/AZone', from), /invalid/i);
});
