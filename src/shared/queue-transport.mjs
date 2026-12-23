// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.

let configuredTransport = null;
let defaultTransportPromise = null;

export function configureQueueTransport(transport) {
  configuredTransport = transport;
  defaultTransportPromise = null;
}

export async function sendQueueMessage(queue, payload) {
  const transport = await getTransport();
  await transport.send(queue, payload);
}

export async function deleteQueueMessages(records) {
  if (!records.length) return;
  const transport = await getTransport();
  await transport.deleteReceived(records);
}

async function getTransport() {
  if (configuredTransport) return configuredTransport;
  defaultTransportPromise ??= import('./aws-queue-transport.mjs')
    .then(({ createAwsQueueTransport }) => createAwsQueueTransport());
  return defaultTransportPromise;
}
