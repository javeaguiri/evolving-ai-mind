// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.

import { SQSClient, SendMessageCommand, DeleteMessageBatchCommand } from '@aws-sdk/client-sqs';

const QUEUE_ENV = {
  workflow: 'SQS_WORKFLOW_URL',
  callback: 'SQS_SLACK_RESULTS_URL',
};

export function createAwsQueueTransport(client = new SQSClient({})) {
  return {
    async send(queue, payload) {
      const envName = QUEUE_ENV[queue];
      if (!envName) throw new Error(`Unknown queue: ${queue}`);
      await client.send(new SendMessageCommand({
        QueueUrl: process.env[envName],
        MessageBody: JSON.stringify(payload),
      }));
    },

    async deleteReceived(records) {
      await client.send(new DeleteMessageBatchCommand({
        QueueUrl: process.env.SQS_WORKFLOW_URL,
        Entries: records.map((record, index) => ({
          Id: String(index),
          ReceiptHandle: record.receiptHandle,
        })),
      }));
    },
  };
}
