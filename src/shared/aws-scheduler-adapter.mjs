// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.

import {
  SchedulerClient,
  CreateScheduleCommand,
  UpdateScheduleCommand,
  DeleteScheduleCommand,
  GetScheduleCommand,
  ListSchedulesCommand,
} from '@aws-sdk/client-scheduler';
import { validateScheduleName, validateScheduleExpression, buildScheduledRunMessage } from './schedule-contract.mjs';

export function createAwsSchedulerAdapter(client = new SchedulerClient({})) {
  return {
    async upsertSchedule(spec) {
      const { scheduleName, workflowName, schedule, input = {}, enabled = true,
        timezone = 'UTC', description } = spec;
      const nameError = validateScheduleName(scheduleName);
      if (nameError) return { error: nameError };
      const exprError = validateScheduleExpression(schedule);
      if (exprError) return { error: exprError };
      if (!workflowName) return { error: 'workflowName is required' };

      const params = {
        Name: scheduleName,
        GroupName: process.env.SCHEDULER_GROUP_NAME,
        ScheduleExpression: schedule,
        ScheduleExpressionTimezone: timezone,
        State: enabled ? 'ENABLED' : 'DISABLED',
        Description: description ?? `Runs ${workflowName}`,
        FlexibleTimeWindow: { Mode: 'OFF' },
        Target: {
          Arn: process.env.SQS_WORKFLOW_ARN,
          RoleArn: process.env.SCHEDULER_ROLE_ARN,
          Input: JSON.stringify(buildScheduledRunMessage(workflowName, input, scheduleName)),
          RetryPolicy: { MaximumRetryAttempts: 2 },
        },
      };

      try {
        await client.send(new CreateScheduleCommand(params));
        return { created: true, scheduleName, workflowName, schedule, timezone, enabled };
      } catch (error) {
        if (error.name !== 'ConflictException') return { error: `createSchedule failed: ${error.message}` };
        try {
          await client.send(new UpdateScheduleCommand(params));
          return { updated: true, scheduleName, workflowName, schedule, timezone, enabled };
        } catch (updateError) {
          return { error: `updateSchedule failed: ${updateError.message}` };
        }
      }
    },

    async deleteSchedule(scheduleName) {
      const nameError = validateScheduleName(scheduleName);
      if (nameError) return { error: nameError };
      try {
        await client.send(new DeleteScheduleCommand({
          Name: scheduleName,
          GroupName: process.env.SCHEDULER_GROUP_NAME,
        }));
        return { deleted: true, scheduleName };
      } catch (error) {
        if (error.name === 'ResourceNotFoundException') return { error: `No schedule named "${scheduleName}" exists` };
        return { error: `deleteSchedule failed: ${error.message}` };
      }
    },

    async listSchedules(workflowName) {
      try {
        const list = await client.send(new ListSchedulesCommand({
          GroupName: process.env.SCHEDULER_GROUP_NAME,
          MaxResults: 100,
        }));
        const detailed = await Promise.all((list.Schedules ?? []).map(async summary => {
          const full = await client.send(new GetScheduleCommand({
            Name: summary.Name,
            GroupName: process.env.SCHEDULER_GROUP_NAME,
          }));
          let target = {};
          try { target = JSON.parse(full.Target?.Input ?? '{}'); } catch {}
          return {
            scheduleName: full.Name,
            workflowName: target.workflowName ?? null,
            input: target.input ?? {},
            schedule: full.ScheduleExpression,
            timezone: full.ScheduleExpressionTimezone,
            enabled: full.State === 'ENABLED',
            description: full.Description ?? null,
          };
        }));
        const schedules = workflowName
          ? detailed.filter(schedule => schedule.workflowName === workflowName)
          : detailed;
        return { count: schedules.length, schedules };
      } catch (error) {
        return { error: `listSchedules failed: ${error.message}` };
      }
    },
  };
}
