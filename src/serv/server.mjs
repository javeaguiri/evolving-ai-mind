// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.

import { createHttpServer } from '../shared/http-adapter.mjs';
import { listenHttp, superviseOvh } from '../shared/ovh-runtime.mjs';
import { handler } from './handler.mjs';

const server = createHttpServer(handler, {
  basePath: '/api/v1/serv',
  apiKeyRequired: true,
  exemptRoutes: ['ping-db'],
});
await listenHttp(server);
superviseOvh(null, server);
