// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.

const NAME_PATTERN = /^[0-9a-zA-Z-_.]{1,64}$/;

export function validateScheduleName(name) {
  if (!name) return 'scheduleName is required';
  if (!NAME_PATTERN.test(name)) {
    return `scheduleName "${name}" is invalid — use letters, digits, hyphen, underscore or dot, max 64 characters`;
  }
  return null;
}

export function validateScheduleExpression(expression) {
  if (!expression) return 'schedule is required';
  if (!/^(cron\(.+\)|rate\(\d+\s+(minute|minutes|hour|hours|day|days)\)|at\(.+\))$/.test(expression)) {
    return `schedule "${expression}" is not a valid EventBridge expression — use cron(0 7 * * ? *), rate(30 minutes) or at(2026-08-12T07:00:00)`;
  }
  return null;
}

export function buildScheduledRunMessage(workflowName, input, scheduleName) {
  return { type: 'SCHEDULED_RUN', workflowName, input: input ?? {}, scheduleName };
}
