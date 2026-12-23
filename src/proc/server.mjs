// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.

import { createHttpServer } from '../shared/http-adapter.mjs';
import { configureOvhQueue, listenHttp, superviseOvh } from '../shared/ovh-runtime.mjs';
import { configureOvhScheduler } from '../shared/ovh-scheduler-runtime.mjs';

const transport = await configureOvhQueue();
const scheduler = configureOvhScheduler();
const { handler } = await import('./handler.mjs');
const server = createHttpServer(handler, { basePath: '/api/v1/proc', apiKeyRequired: true });
await listenHttp(server);
superviseOvh(transport, server, () => scheduler.close());
