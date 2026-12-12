import { serve } from 'inngest/node';
import { inngest } from '../server/inngest.mjs';
import { publishYoutubePublication } from '../server/publication-worker.mjs';
import { logServerError } from '../server/youtube.mjs';

export const maxDuration = 300;

const inngestHandler = serve({ client: inngest, functions: [publishYoutubePublication] });

export default function handler(request, response) {
  const startedAt = Date.now();
  const bodyChunks = [];
  let bodyBytes = 0;
  let bodyTruncated = false;
  const bodyLimit = 8 * 1024;
  const captureBody = (chunk) => {
    if (chunk == null || bodyBytes >= bodyLimit) return;
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    const remaining = bodyLimit - bodyBytes;
    bodyChunks.push(buffer.subarray(0, remaining));
    bodyBytes += Math.min(buffer.length, remaining);
    if (buffer.length > remaining) bodyTruncated = true;
  };

  const originalWrite = response.write;
  const originalEnd = response.end;
  response.write = function (chunk, ...args) {
    captureBody(chunk);
    return originalWrite.call(this, chunk, ...args);
  };
  response.end = function (chunk, ...args) {
    captureBody(chunk);
    return originalEnd.call(this, chunk, ...args);
  };
  response.once('finish', () => {
    if (response.statusCode < 400) return;
    const responseBody = Buffer.concat(bodyChunks).toString('utf8');
    logServerError('inngest.endpoint.request_failed', {
      route: '/api/inngest',
      method: request.method,
      vercelRequestId: request.headers['x-vercel-id'],
      httpStatus: response.statusCode,
      durationMs: Date.now() - startedAt,
    }, new Error(`Inngest SDK endpoint returned HTTP ${response.statusCode}`), {
      responseBody: `${responseBody}${bodyTruncated ? ' [truncated]' : ''}`,
    });
  });

  try {
    return inngestHandler(request, response);
  } catch (error) {
    logServerError('inngest.endpoint.handler_threw', {
      route: '/api/inngest', method: request.method, vercelRequestId: request.headers['x-vercel-id'], durationMs: Date.now() - startedAt,
    }, error);
    throw error;
  }
}
