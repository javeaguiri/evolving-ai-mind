// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.

import { CronExpressionParser } from 'cron-parser';

const RATE = /^rate\((\d+)\s+(minute|minutes|hour|hours|day|days)\)$/;
const AT = /^at\((\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})?)\)$/;
const UNIT_MS = {
  minute: 60_000,
  minutes: 60_000,
  hour: 3_600_000,
  hours: 3_600_000,
  day: 86_400_000,
  days: 86_400_000,
};

export function nextScheduleFire(expression, timezone = 'UTC', from = new Date()) {
  const rate = expression.match(RATE);
  if (rate) {
    const amount = Number(rate[1]);
    if (amount < 1) throw new Error('rate() value must be a positive integer');
    return new Date(from.getTime() + amount * UNIT_MS[rate[2]]);
  }

  const at = expression.match(AT);
  if (at) {
    const value = at[1];
    validateAtTimestamp(value);
    const date = new Date(/(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? value : `${value}Z`);
    if (Number.isNaN(date.getTime())) throw new Error(`at() timestamp is invalid: ${value}`);
    return date.getTime() > from.getTime() ? date : null;
  }

  if (expression.startsWith('cron(') && expression.endsWith(')')) {
    return nextCronFire(expression.slice(5, -1).trim(), timezone, from);
  }
  throw new Error(`schedule "${expression}" is not a valid EventBridge expression`);
}

function validateAtTimestamp(value) {
  const [datePart, timePart] = value.split('T');
  const [year, month, day] = datePart.split('-').map(Number);
  const [hour, minute, second] = timePart.match(/^(\d{2}):(\d{2}):(\d{2})/).slice(1).map(Number);
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const offset = timePart.match(/[+-](\d{2}):(\d{2})$/);
  if (month < 1 || month > 12 || day < 1 || day > days[month - 1]
      || hour > 23 || minute > 59 || second > 59
      || (offset && (Number(offset[1]) > 23 || Number(offset[2]) > 59))) {
    throw new Error(`at() timestamp is invalid: ${value}`);
  }
}

function nextCronFire(body, timezone, from) {
  const fields = body.split(/\s+/);
  if (fields.length !== 6) throw new Error('cron() requires minute, hour, day-of-month, month, day-of-week and year fields');
  const [minute, hour, dayOfMonth, month, dayOfWeek, year] = fields;
  if (year !== '*') throw new Error('OVH cron() supports year * only; use at() for a specific time');
  if (/[LW#]/i.test(body)) throw new Error('OVH cron() does not support L, W or # modifiers');
  if ((dayOfMonth === '?') === (dayOfWeek === '?')) {
    throw new Error('cron() requires ? in exactly one of day-of-month and day-of-week');
  }

  const standard = [
    minute,
    hour,
    dayOfMonth === '?' ? '*' : dayOfMonth,
    month,
    dayOfWeek === '?' ? '*' : convertWeekdays(dayOfWeek),
  ].join(' ');
  try {
    return CronExpressionParser.parse(standard, { currentDate: from, tz: timezone }).next().toDate();
  } catch (error) {
    throw new Error(`cron() is invalid: ${error.message}`);
  }
}

function convertWeekdays(field) {
  return field.split(',').map(term => {
    const [base, step, ...rest] = term.split('/');
    if (rest.length || (step !== undefined && !/^\d+$/.test(step))) {
      throw new Error(`cron() day-of-week term is invalid: ${term}`);
    }
    const converted = base.replace(/\d+/g, value => {
      const weekday = Number(value);
      if (weekday < 1 || weekday > 7) throw new Error('EventBridge day-of-week numbers must be 1-7');
      return String(weekday - 1);
    });
    return step === undefined ? converted : `${converted}/${step}`;
  }).join(',');
}
