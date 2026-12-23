// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.

import { configureSchedulerTransport } from './scheduler-client.mjs';
import { createPostgresSchedulerAdapter } from './postgres-scheduler-adapter.mjs';

export function configureOvhScheduler() {
  const scheduler = createPostgresSchedulerAdapter();
  configureSchedulerTransport(scheduler);
  return scheduler;
}
