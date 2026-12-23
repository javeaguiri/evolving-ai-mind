// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.

import { configureOvhQueue, superviseOvh } from '../shared/ovh-runtime.mjs';
import { configureOvhScheduler } from '../shared/ovh-scheduler-runtime.mjs';

const queue = await configureOvhQueue();
const scheduler = configureOvhScheduler();
const timer = scheduler.startTimer();
superviseOvh(queue, null, async () => {
  await timer.stop();
  await scheduler.close();
});
