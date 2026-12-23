// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.

import pg from 'pg';
import { validateScheduleName, validateScheduleExpression, buildScheduledRunMessage } from './schedule-contract.mjs';
import { nextScheduleFire } from './ovh-schedule-expression.mjs';
import { sendQueueMessage } from './queue-transport.mjs';

export function createPostgresSchedulerAdapter(options = {}) {
  const pool = options.pool || new pg.Pool({
    connectionString: process.env.PGC_DATABASE_URL,
    connectionTimeoutMillis: 5000,
    max: 2,
    ssl: { rejectUnauthorized: false },
  });
  const send = options.send || sendQueueMessage;
  const now = options.now || (() => new Date());

  async function upsertSchedule(spec) {
    const { scheduleName, workflowName, schedule, input = {}, enabled = true,
      timezone = 'UTC', description = null } = spec;
    const nameError = validateScheduleName(scheduleName);
    if (nameError) return { error: nameError };
    const exprError = validateScheduleExpression(schedule);
    if (exprError) return { error: exprError };
    if (!workflowName) return { error: 'workflowName is required' };

    let nextFire = null;
    if (enabled) {
      try {
        nextFire = nextScheduleFire(schedule, timezone, now());
      } catch (error) {
        return { error: error.message };
      }
      if (!nextFire) return { error: 'schedule must have a future fire time' };
    }

    try {
      const result = await pool.query(
        `INSERT INTO "PGC_Schedule"
          (name, workflow_name, input, expression, timezone, enabled, description, next_fire_at)
         VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7, $8)
         ON CONFLICT (name) DO UPDATE SET
          workflow_name = EXCLUDED.workflow_name,
          input = EXCLUDED.input,
          expression = EXCLUDED.expression,
          timezone = EXCLUDED.timezone,
          enabled = EXCLUDED.enabled,
          description = EXCLUDED.description,
          next_fire_at = EXCLUDED.next_fire_at,
          updated_at = now()
         RETURNING *, (xmax = 0) AS created`,
        [scheduleName, workflowName, JSON.stringify(input), schedule, timezone, enabled,
          description ?? `Runs ${workflowName}`, nextFire],
      );
      const row = result.rows[0];
      return {
        ...(row.created ? { created: true } : { updated: true }),
        ...mapSchedule(row),
      };
    } catch (error) {
      return { error: `upsertSchedule failed: ${error.message}` };
    }
  }

  async function deleteSchedule(scheduleName) {
    const nameError = validateScheduleName(scheduleName);
    if (nameError) return { error: nameError };
    try {
      const result = await pool.query('DELETE FROM "PGC_Schedule" WHERE name = $1 RETURNING name', [scheduleName]);
      if (!result.rows.length) return { error: `No schedule named "${scheduleName}" exists` };
      return { deleted: true, scheduleName };
    } catch (error) {
      return { error: `deleteSchedule failed: ${error.message}` };
    }
  }

  async function listSchedules(workflowName) {
    try {
      const result = await pool.query(
        `SELECT * FROM "PGC_Schedule"
         WHERE ($1::text IS NULL OR workflow_name = $1)
         ORDER BY name LIMIT 100`,
        [workflowName ?? null],
      );
      const schedules = result.rows.map(mapSchedule);
      return { count: schedules.length, schedules };
    } catch (error) {
      return { error: `listSchedules failed: ${error.message}` };
    }
  }

  async function fireDue() {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const current = now();
      const due = await client.query(
        `SELECT * FROM "PGC_Schedule"
         WHERE enabled = true AND next_fire_at IS NOT NULL AND next_fire_at <= $1
         ORDER BY next_fire_at
         FOR UPDATE SKIP LOCKED
         LIMIT 1`,
        [current],
      );
      const row = due.rows[0];
      if (!row) {
        await client.query('COMMIT');
        return false;
      }

      const nextFire = nextScheduleFire(row.expression, row.timezone, current);
      await send('workflow', buildScheduledRunMessage(row.workflow_name, row.input, row.name));
      await client.query(
        `UPDATE "PGC_Schedule"
         SET last_fire_at = $1, next_fire_at = $2, updated_at = now()
         WHERE id = $3`,
        [current, nextFire, row.id],
      );
      await client.query('COMMIT');
      return true;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  function startTimer(timerOptions = {}) {
    return createSchedulerTimer(fireDue, timerOptions);
  }

  return {
    upsertSchedule,
    deleteSchedule,
    listSchedules,
    fireDue,
    startTimer,
    close: () => pool.end(),
  };
}

export function createSchedulerTimer(fireDue, options = {}) {
  const setTimer = options.setInterval || setInterval;
  const clearTimer = options.clearInterval || clearInterval;
  const onError = options.onError || (error => console.error('scheduler: timer tick failed', { error: error.message }));
  let running = false;
  let stopped = false;
  let active = Promise.resolve();
  const tick = () => {
    if (running || stopped) return active;
    running = true;
    active = (async () => {
      try {
        while (await fireDue()) {}
      } catch (error) {
        onError(error);
      } finally {
        running = false;
      }
    })();
    return active;
  };
  const timer = setTimer(tick, options.intervalMs ?? 1000);
  tick();
  return {
    tick,
    stop: async () => {
      stopped = true;
      clearTimer(timer);
      await active;
    },
  };
}

function mapSchedule(row) {
  return {
    scheduleName: row.name,
    workflowName: row.workflow_name,
    input: row.input ?? {},
    schedule: row.expression,
    timezone: row.timezone,
    enabled: row.enabled,
    description: row.description ?? null,
    nextFireAt: row.next_fire_at ? new Date(row.next_fire_at).toISOString() : null,
    lastFireAt: row.last_fire_at ? new Date(row.last_fire_at).toISOString() : null,
  };
}
