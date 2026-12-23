// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.

import http from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { err } from './lambda-utils.mjs';

const DEFAULT_BODY_LIMIT_BYTES = 6 * 1024 * 1024;

export function createRequestListener(handler, options = {}) {
  const {
    basePath,
    apiKeyRequired = false,
    exemptRoutes = [],
    bodyLimitBytes = DEFAULT_BODY_LIMIT_BYTES,
  } = options;
  const exemptions = new Set(exemptRoutes);

  return async (incoming, outgoing) => {
    const correlationId = incoming.headers['x-correlation-id'] || randomUUID();
    try {
      const url = new URL(incoming.url, 'http://localhost');
      const proxy = proxyPath(url.pathname, basePath);
      if (proxy === null) {
        writeResponse(outgoing, err(404, 'Route not found', correlationId));
        return;
      }

      const event = {
        httpMethod: incoming.method || 'POST',
        path: url.pathname,
        pathParameters: { proxy },
        headers: incoming.headers,
        queryStringParameters: Object.fromEntries(url.searchParams),
        body: '',
      };
      if (apiKeyRequired && !exemptions.has(proxy)) {
        const authError = authorize(incoming.headers['x-api-key'], correlationId);
        if (authError) {
          writeResponse(outgoing, authError);
          return;
        }
      }

      event.body = await readRawBody(incoming, bodyLimitBytes);
      const result = await handler(event);
      writeResponse(outgoing, result);
    } catch (error) {
      if (error.statusCode === 413) {
        writeResponse(outgoing, err(413, 'Request body too large', correlationId));
        return;
      }
      console.error('http-adapter: request failed', { error: error.message, correlationId });
      if (!outgoing.headersSent) {
        writeResponse(outgoing, err(500, 'Internal server error', correlationId));
      } else {
        outgoing.end();
      }
    }
  };
}

export function createHttpServer(handler, options = {}) {
  return http.createServer(createRequestListener(handler, options));
}

function proxyPath(pathname, basePath) {
  if (!basePath) return pathname.split('/').filter(Boolean).pop() || '';
  const base = `/${basePath.split('/').filter(Boolean).join('/')}`;
  if (pathname === base) return '';
  if (!pathname.startsWith(`${base}/`)) return null;
  return pathname.slice(base.length + 1);
}

async function readRawBody(incoming, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of incoming) {
    size += chunk.length;
    if (size > limit) {
      const error = new Error('Request body too large');
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function authorize(received, correlationId) {
  const expected = process.env.INTERNAL_API_KEY;
  if (!expected) return err(500, 'Server misconfiguration — API key not configured', correlationId);
  const actualBuffer = Buffer.from(typeof received === 'string' ? received : '');
  const expectedBuffer = Buffer.from(expected);
  if (actualBuffer.length !== expectedBuffer.length || !timingSafeEqual(actualBuffer, expectedBuffer)) {
    return err(403, 'Forbidden', correlationId);
  }
  return null;
}

function writeResponse(outgoing, result) {
  outgoing.writeHead(result.statusCode, result.headers || {});
  outgoing.end(result.body ?? '');
}
