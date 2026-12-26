// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

function filesUnder(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

test('AWS and OVH runtime builds exclude the other cloud dependencies', { timeout: 120_000 }, () => {
  const output = execFileSync(process.execPath, ['dev_scripts/build-runtime.mjs'], {
    cwd: process.cwd(), encoding: 'utf8', timeout: 110_000,
  });
  assert.match(output, /aws: 4 artifacts, dependency segmentation verified/);
  assert.match(output, /ovh: 6 artifacts, dependency segmentation verified/);
  const aws = filesUnder('dist/aws').map(file => readFileSync(file, 'utf8')).join('\n');
  const ovh = filesUnder('dist/ovh').map(file => readFileSync(file, 'utf8')).join('\n');
  assert.doesNotMatch(aws, /node_modules\/(?:amqplib|cron-parser|luxon)\//);
  assert.doesNotMatch(ovh, /node_modules\/@aws-sdk\//);
  assert.doesNotMatch(ovh, /node_modules\/@smithy\//);
});

test('every OVH PROC process selects the PostgreSQL scheduler for Novia tools', () => {
  for (const file of ['src/proc/server.mjs', 'src/proc/worker.mjs', 'src/proc/scheduler.mjs']) {
    const source = readFileSync(file, 'utf8');
    assert.match(source, /configureOvhScheduler\(\)/, file);
    assert.match(source, /ovh-scheduler-runtime\.mjs/, file);
  }
});

test('OVH application deployment stops scheduler unless separately enabled', () => {
  const source = readFileSync('.github/workflows/deploy.yml', 'utf8');
  assert.match(source, /export OVH_SCHEDULER_DEPLOY_ENABLED='\$\{\{ vars\.OVH_SCHEDULER_DEPLOY_ENABLED \}\}'/);
  assert.match(source, /set -- serv proc proc-worker slackbot slack-callback/);
  assert.match(source, /if \[ "\$OVH_SCHEDULER_DEPLOY_ENABLED" = "true" \]/);
  assert.match(source, /set -- "\$@" scheduler/);
  assert.match(source, /docker compose --profile ovh-app stop scheduler/);
  assert.match(source, /docker compose --profile ovh-app pull "\$@"/);
  assert.match(source, /docker compose --profile ovh-app up -d "\$@"/);
});

test('Keycloak uses HTTP behind the TLS-terminating Traefik proxy', () => {
  const source = readFileSync('infra/compose/docker-compose.yml', 'utf8');
  assert.match(source, /command: \["start", "--hostname=\$\{KC_HOSTNAME\}", "--http-enabled=true"\]/);
  assert.match(source, /KC_PROXY_HEADERS: xforwarded/);
  assert.match(source, /KC_HOSTNAME_STRICT_HTTPS: "true"/);
  assert.match(source, /traefik\.http\.routers\.keycloak\.entrypoints=websecure/);
  assert.match(source, /traefik\.http\.services\.keycloak\.loadbalancer\.server\.port=8080/);
});

test('Traefik supports Docker API version negotiation', () => {
  const source = readFileSync('infra/compose/docker-compose.yml', 'utf8');
  const match = source.match(/image: traefik:v(\d+)\.(\d+)\.(\d+)/);
  assert.ok(match, 'Pin Traefik to a release with Docker API version negotiation');
  const [major, minor, patch] = match.slice(1).map(Number);
  assert.ok(
    major > 3 || (major === 3 && (minor > 6 || (minor === 6 && patch >= 1))),
    'Traefik v3.6.1 or newer is required for Docker Engine 29+ compatibility',
  );
});

test('OVH deployment preserves PostgreSQL certificate ownership', () => {
  const source = readFileSync('.github/workflows/deploy.yml', 'utf8');
  assert.doesNotMatch(source, /sudo chown -R ubuntu:ubuntu \/opt\/evomind/);
  assert.match(source, /sudo find \/opt\/evomind -path \/opt\/evomind\/infra\/compose\/certs -prune -o -exec chown ubuntu:ubuntu \{\} \+/);
});
