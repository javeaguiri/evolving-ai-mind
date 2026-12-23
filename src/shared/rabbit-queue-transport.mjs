// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.

import amqp from 'amqplib';
import { randomUUID } from 'node:crypto';

const QUEUE_ENV = {
  workflow: 'RABBITMQ_WORKFLOW_QUEUE',
  callback: 'RABBITMQ_CALLBACK_QUEUE',
};

const QUEUE_DEFAULT = {
  workflow: 'evomind.workflow',
  callback: 'evomind.callback',
};

export function rabbitQueueName(queue, env = process.env) {
  if (!QUEUE_ENV[queue]) throw new Error(`Unknown queue: ${queue}`);
  return env[QUEUE_ENV[queue]] || QUEUE_DEFAULT[queue];
}

export async function createRabbitQueueTransport(options = {}) {
  const connection = options.connection || await amqp.connect(options.url || process.env.RABBITMQ_URL);
  const channel = options.channel || await connection.createConfirmChannel();
  const retryDelay = options.retryDelay || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const callbackRetryDelayMs = options.callbackRetryDelayMs ?? 30_000;
  await channel.prefetch(options.prefetch ?? 1);
  for (const queue of ['workflow', 'callback']) {
    const name = rabbitQueueName(queue);
    const dlq = `${name}.dlq`;
    await channel.assertQueue(dlq, { durable: true, 'x-queue-type': 'quorum' });
    await channel.assertQueue(name, {
      durable: true,
      'x-queue-type': 'quorum',
      'x-dead-letter-exchange': '',
      'x-dead-letter-routing-key': dlq,
      ...(queue === 'callback' ? { 'x-delivery-limit': 3 } : {}),
    });
  }

  return {
    connection,
    channel,

    async send(queue, payload) {
      const accepted = channel.sendToQueue(rabbitQueueName(queue), Buffer.from(JSON.stringify(payload)), {
        persistent: true,
        contentType: 'application/json',
        messageId: randomUUID(),
        timestamp: Math.floor(Date.now() / 1000),
      });
      if (!accepted) await new Promise(resolve => channel.once('drain', resolve));
      await channel.waitForConfirms();
    },

    async deleteReceived(records) {
      for (const record of records) channel.ack(record.receiptHandle);
    },

    async consumeWorkflow(handler) {
      const limit = options.workflowConcurrency ?? 10;
      let active = 0;
      const waiting = [];
      const run = async message => {
        if (!message) return;
        if (active >= limit) {
          waiting.push(message);
          return;
        }
        active += 1;
        try {
          await handler({ Records: [toRecord(message)] });
        } catch (error) {
          console.error('rabbit: workflow delivery failed after receipt', { error: error.message });
          channel.nack(message, false, false);
        } finally {
          active -= 1;
          const next = waiting.shift();
          if (next) void run(next);
        }
      };
      await channel.consume(rabbitQueueName('workflow'), run);
    },

    async consumeCallback(handler) {
      await channel.consume(rabbitQueueName('callback'), async message => {
        if (!message) return;
        let result;
        try {
          result = await handler({ Records: [toRecord(message)] });
        } catch (error) {
          console.error('rabbit: callback delivery failed', { error: error.message });
          await retryDelay(callbackRetryDelayMs);
          channel.nack(message, false, true);
          return;
        }
        if (result.batchItemFailures?.length) {
          await retryDelay(callbackRetryDelayMs);
          channel.nack(message, false, true);
        } else {
          channel.ack(message);
        }
      });
    },

    async close() {
      await channel.close();
      await connection.close();
    },
  };
}

function toRecord(message) {
  return {
    messageId: message.properties.messageId || randomUUID(),
    receiptHandle: message,
    body: message.content.toString('utf8'),
  };
}
