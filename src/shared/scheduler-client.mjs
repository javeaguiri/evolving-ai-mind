// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.

import { validateScheduleName, validateScheduleExpression } from './schedule-contract.mjs';

export { validateScheduleName, validateScheduleExpression, buildScheduledRunMessage } from './schedule-contract.mjs';

let configuredTransport = null;
let defaultTransportPromise = null;

export function configureSchedulerTransport(transport) {
  configuredTransport = transport;
  defaultTransportPromise = null;
}

export async function upsertSchedule(spec) {
  const nameError = validateScheduleName(spec.scheduleName);
  if (nameError) return { error: nameError };
  const exprError = validateScheduleExpression(spec.schedule);
  if (exprError) return { error: exprError };
  if (!spec.workflowName) return { error: 'workflowName is required' };
  return (await getTransport()).upsertSchedule(spec);
}

export async function deleteSchedule(scheduleName) {
  const nameError = validateScheduleName(scheduleName);
  if (nameError) return { error: nameError };
  return (await getTransport()).deleteSchedule(scheduleName);
}

export async function listSchedules(workflowName) {
  return (await getTransport()).listSchedules(workflowName);
}

async function getTransport() {
  if (configuredTransport) return configuredTransport;
  defaultTransportPromise ??= import('./aws-scheduler-adapter.mjs')
    .then(({ createAwsSchedulerAdapter }) => createAwsSchedulerAdapter());
  return defaultTransportPromise;
}
