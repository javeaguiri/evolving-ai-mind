// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.

import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const banner = "import { createRequire } from 'module'; const require = createRequire(import.meta.url);";
const targets = {
  aws: [
    'src/ui/slackbot/handler.mjs',
    'src/ui/slackbot/callback.mjs',
    'src/proc/handler.mjs',
    'src/serv/handler.mjs',
  ],
  ovh: [
    'src/ui/slackbot/server.mjs',
    'src/ui/slackbot/callback-worker.mjs',
    'src/proc/server.mjs',
    'src/proc/worker.mjs',
    'src/proc/scheduler.mjs',
    'src/serv/server.mjs',
  ],
};

const selected = process.argv.includes('--aws') ? ['aws']
  : process.argv.includes('--ovh') ? ['ovh']
  : ['aws', 'ovh'];
const summaries = [];
for (const cloud of selected) {
  const result = await build({
    absWorkingDir: root,
    entryPoints: targets[cloud],
    outbase: 'src',
    outdir: `dist/${cloud}`,
    entryNames: '[dir]/[name]',
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    outExtension: { '.js': '.mjs' },
    banner: { js: banner },
    metafile: true,
    logLevel: 'silent',
    plugins: [disabledCloudAdapters(cloud)],
  });
  verifyInputs(cloud, Object.keys(result.metafile.inputs));
  summaries.push(`${cloud}: ${Object.keys(result.metafile.outputs).length} artifacts, dependency segmentation verified`);
}
console.log(summaries.join('\n'));

function disabledCloudAdapters(cloud) {
  const namespace = `disabled-${cloud}`;
  return {
    name: `disabled-${cloud}-adapters`,
    setup(build) {
      build.onResolve({ filter: /.*/ }, args => {
        if (!args.path.startsWith('.')) return null;
        const resolved = path.resolve(args.resolveDir, args.path);
        const basename = path.basename(resolved);
        const disabled = cloud === 'ovh'
          ? ['aws-queue-transport.mjs', 'aws-scheduler-adapter.mjs'].includes(basename)
          : ['rabbit-queue-transport.mjs', 'postgres-scheduler-adapter.mjs', 'ovh-schedule-expression.mjs', 'ovh-runtime.mjs', 'ovh-scheduler-runtime.mjs'].includes(basename);
        return disabled ? { path: resolved, namespace } : null;
      });
      build.onLoad({ filter: /.*/, namespace }, args => {
        const basename = path.basename(args.path);
        if (cloud === 'ovh' && basename === 'aws-queue-transport.mjs') {
          return { contents: "export function createAwsQueueTransport() { throw new Error('AWS queue adapter disabled in OVH build'); }", loader: 'js' };
        }
        if (cloud === 'ovh' && basename === 'aws-scheduler-adapter.mjs') {
          return { contents: "export function createAwsSchedulerAdapter() { throw new Error('AWS scheduler adapter disabled in OVH build'); }", loader: 'js' };
        }
        return { contents: 'export default {};', loader: 'js' };
      });
    },
  };
}

function verifyInputs(cloud, inputs) {
  const forbidden = cloud === 'ovh'
    ? ['node_modules/@aws-sdk/', 'node_modules/@smithy/', 'src/shared/aws-queue-transport.mjs', 'src/shared/aws-scheduler-adapter.mjs']
    : ['node_modules/amqplib/', 'node_modules/cron-parser/', 'node_modules/luxon/', 'src/shared/rabbit-queue-transport.mjs', 'src/shared/postgres-scheduler-adapter.mjs', 'src/shared/ovh-schedule-expression.mjs', 'src/shared/ovh-scheduler-runtime.mjs'];
  const offenders = inputs
    .filter(input => !input.startsWith(`disabled-${cloud}:`))
    .filter(input => forbidden.some(fragment => input.includes(fragment)));
  if (offenders.length) throw new Error(`${cloud} build contains disabled dependencies: ${offenders.join(', ')}`);
}
