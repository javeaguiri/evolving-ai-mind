// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRabbitQueueTransport, rabbitQueueName } from '../../src/shared/rabbit-queue-transport.mjs';
import { configureQueueTransport } from '../../src/shared/queue-transport.mjs';
import { handler as procHandler } from '../../src/proc/handler.mjs';

function fakeChannel(events = []) {
  const consumers = new Map();
  return {
    consumers,
    events,
    prefetch: async count => { events.push(['prefetch', count]); },
    assertQueue: async (name, options) => { events.push(['assert', name, options]); },
    sendToQueue: (name, content, properties) => {
      events.push(['publish', name, JSON.parse(content.toString('utf8')), properties]);
      return true;
    },
    waitForConfirms: async () => { events.push(['confirmed']); },
    ack: message => { events.push(['ack', message.properties.messageId]); },
    nack: (message, allUpTo, requeue) => { events.push(['nack', message.properties.messageId, allUpTo, requeue]); },
    consume: async (name, callback) => { consumers.set(name, callback); },
    close: async () => {},
  };
}

function message(type, messageId = 'message-1') {
  return {
    content: Buffer.from(JSON.stringify({ type, traceId: 'trace-1', callback: { provider: 'slack', channel: 'C1' } })),
    properties: { messageId },
  };
}

async function transportWith(channel) {
  const transport = await createRabbitQueueTransport({
    channel,
    connection: { close: async () => {} },
    retryDelay: async () => {},
  });
  configureQueueTransport(transport);
  return transport;
}

test('RabbitMQ topology is durable and limits only callback redelivery', async t => {
  const channel = fakeChannel();
  await transportWith(channel);
  t.after(() => { configureQueueTransport(null); });
  const workflow = channel.events.find(event => event[0] === 'assert' && event[1] === rabbitQueueName('workflow'));
  const callback = channel.events.find(event => event[0] === 'assert' && event[1] === rabbitQueueName('callback'));
  assert.equal(workflow[2].durable, true);
  assert.equal(workflow[2]['x-queue-type'], 'quorum');
  assert.equal(workflow[2]['x-delivery-limit'], undefined);
  assert.equal(workflow[2]['x-dead-letter-routing-key'], `${rabbitQueueName('workflow')}.dlq`);
  assert.equal(callback[2]['x-delivery-limit'], 3);
  assert.equal(callback[2]['x-dead-letter-routing-key'], `${rabbitQueueName('callback')}.dlq`);
});

test('RabbitMQ publishing preserves the JSON envelope and uses persistent confirmed messages', async t => {
  const channel = fakeChannel();
  const transport = await transportWith(channel);
  t.after(() => { configureQueueTransport(null); });
  await transport.send('workflow', { type: 'PING_CORE', traceId: 'trace-1' });
  const publish = channel.events.find(event => event[0] === 'publish');
  assert.equal(publish[1], rabbitQueueName('workflow'));
  assert.deepEqual(publish[2], { type: 'PING_CORE', traceId: 'trace-1' });
  assert.equal(publish[3].persistent, true);
  assert.equal(publish[3].contentType, 'application/json');
  assert.ok(publish[3].messageId);
  assert.ok(Math.abs(publish[3].timestamp - Math.floor(Date.now() / 1000)) <= 5);
  assert.ok(channel.events.some(event => event[0] === 'confirmed'));
});

test('PROC over RabbitMQ acknowledges on receipt before callback publication', async t => {
  const channel = fakeChannel();
  const transport = await transportWith(channel);
  t.after(() => { configureQueueTransport(null); });
  await transport.consumeWorkflow(procHandler);
  const delivery = message('PING_SQS');
  await channel.consumers.get(rabbitQueueName('workflow'))(delivery);
  const ackIndex = channel.events.findIndex(event => event[0] === 'ack');
  const publishIndex = channel.events.findIndex(event => event[0] === 'publish');
  assert.ok(ackIndex >= 0);
  assert.ok(publishIndex > ackIndex);
  const published = channel.events[publishIndex];
  assert.equal(published[1], rabbitQueueName('callback'));
  assert.equal(published[2].type, 'PING_SQS_RESULT');
});

test('workflow processing failures dead-letter instead of automatic redelivery', async t => {
  const channel = fakeChannel();
  const transport = await transportWith(channel);
  t.after(() => { configureQueueTransport(null); });
  await transport.consumeWorkflow(async () => { throw new Error('processing failed'); });
  await channel.consumers.get(rabbitQueueName('workflow'))(message('WORKFLOW_STEP'));
  assert.ok(channel.events.some(event => event[0] === 'nack' && event[2] === false && event[3] === false));
  assert.equal(channel.events.some(event => event[0] === 'nack' && event[3] === true), false);
});

test('callback transient failures requeue while successful deliveries acknowledge', async t => {
  const channel = fakeChannel();
  const transport = await transportWith(channel);
  t.after(() => { configureQueueTransport(null); });
  let fail = true;
  await transport.consumeCallback(async () => ({
    batchItemFailures: fail ? [{ itemIdentifier: 'message-1' }] : [],
  }));
  const consume = channel.consumers.get(rabbitQueueName('callback'));
  await consume(message('HUMAN_NOTIFICATION', 'message-1'));
  fail = false;
  await consume(message('HUMAN_NOTIFICATION', 'message-2'));
  assert.ok(channel.events.some(event => event[0] === 'nack' && event[1] === 'message-1' && event[3] === true));
  assert.ok(channel.events.some(event => event[0] === 'ack' && event[1] === 'message-2'));
});

test('workflow processing stays within the local concurrency limit after early acks', async t => {
  const channel = fakeChannel();
  const transport = await createRabbitQueueTransport({
    channel,
    connection: { close: async () => {} },
    retryDelay: async () => {},
    workflowConcurrency: 2,
  });
  configureQueueTransport(transport);
  t.after(() => { configureQueueTransport(null); });
  let active = 0;
  let maximum = 0;
  const releases = [];
  await transport.consumeWorkflow(async () => {
    active += 1;
    maximum = Math.max(maximum, active);
    await new Promise(resolve => { releases.push(resolve); });
    active -= 1;
  });
  const consume = channel.consumers.get(rabbitQueueName('workflow'));
  const deliveries = [consume(message('WORKFLOW_STEP', 'message-1')),
    consume(message('WORKFLOW_STEP', 'message-2')), consume(message('WORKFLOW_STEP', 'message-3'))];
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(active, 2);
  assert.equal(maximum, 2);
  assert.equal(releases.length, 2);
  releases.shift()();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(releases.length, 2);
  while (releases.length) releases.shift()();
  await Promise.all(deliveries);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(maximum, 2);
  assert.equal(active, 0);
});

test('callback transient retry waits the SQS-compatible 30 seconds before requeue', async t => {
  const channel = fakeChannel();
  const delays = [];
  const transport = await createRabbitQueueTransport({
    channel,
    connection: { close: async () => {} },
    retryDelay: async ms => { delays.push(ms); },
  });
  configureQueueTransport(transport);
  t.after(() => { configureQueueTransport(null); });
  await transport.consumeCallback(async () => ({ batchItemFailures: [{ itemIdentifier: 'message-1' }] }));
  await channel.consumers.get(rabbitQueueName('callback'))(message('HUMAN_NOTIFICATION'));
  assert.deepEqual(delays, [30_000]);
  assert.ok(channel.events.some(event => event[0] === 'nack' && event[3] === true));
});
