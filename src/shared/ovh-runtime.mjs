// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.

import { createRabbitQueueTransport } from './rabbit-queue-transport.mjs';
import { configureQueueTransport } from './queue-transport.mjs';

export async function configureOvhQueue() {
  const transport = await createRabbitQueueTransport();
  configureQueueTransport(transport);
  return transport;
}

export async function listenHttp(server) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '0.0.0.0';
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  console.info('ovh-runtime: HTTP listening', { port, host });
}

export function superviseOvh(transport, server, closeAdditional) {
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    try {
      if (server) await new Promise(resolve => server.close(resolve));
      if (closeAdditional) await closeAdditional();
      if (transport) await transport.close();
      process.exit(0);
    } catch (error) {
      console.error('ovh-runtime: shutdown failed', { error: error.message });
      process.exit(1);
    }
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  if (transport) {
    transport.connection.on('error', error => {
      console.error('ovh-runtime: RabbitMQ connection error', { error: error.message });
    });
    transport.connection.on('close', () => {
      if (!stopping) process.exit(1);
    });
  }
}
