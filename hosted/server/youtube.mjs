import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const env = () => globalThis.process?.env ?? {};

export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function json(data, status = 200, headers = {}) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

export function config() {
  const vars = env();
  const result = {
    supabaseUrl: vars.VITE_SUPABASE_URL || vars.SUPABASE_URL,
    supabaseKey: vars.VITE_SUPABASE_PUBLISHABLE_KEY || vars.SUPABASE_PUBLISHABLE_KEY,
    serviceKey: vars.SUPABASE_SERVICE_ROLE_KEY,
    googleClientId: vars.GOOGLE_CLIENT_ID,
    googleClientSecret: vars.GOOGLE_CLIENT_SECRET,
    googleRedirectUri: vars.GOOGLE_REDIRECT_URI,
    appUrl: vars.HOSTED_APP_URL,
    encryptionKey: vars.YOUTUBE_TOKEN_ENCRYPTION_KEY,
  };
  return result;
}

function redactLogText(value) {
  let text = String(value ?? '');
  const vars = env();
  for (const secret of [vars.SUPABASE_SERVICE_ROLE_KEY, vars.GOOGLE_CLIENT_SECRET, vars.YOUTUBE_TOKEN_ENCRYPTION_KEY]) {
    if (typeof secret === 'string' && secret.length >= 8) text = text.split(secret).join('[REDACTED]');
  }
  return text
    .replace(/(authorization\s*[:=]\s*bearer\s+)\S+/gi, '$1[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/((?:access_token|refresh_token|client_secret|token|upload_id|code|state|signature|sig|key)=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/("(?:access_token|refresh_token|client_secret|authorization|signing_key|event_key|signed_url|signedurl|session_url|sessionurl|upload_id|token|api_key|service_role_key|signature)"\s*:\s*")[^"]*(")/gi, '$1[REDACTED]$2')
    .replace(/https:\/\/[^\s"']*\/storage\/v1\/object\/sign\/[^\s"']*/gi, '[REDACTED_SIGNED_STORAGE_URL]')
    .replace(/https:\/\/[^\s"']*googleapis\.com\/upload\/youtube\/[^\s"']*/gi, '[REDACTED_YOUTUBE_UPLOAD_URL]');
}

function safeLogValue(value, depth = 0) {
  if (depth > 4) return '[truncated]';
  if (value instanceof Error) {
    const record = { name: value.name, message: redactLogText(value.message), stack: redactLogText(value.stack || '') };
    if (Number.isFinite(value.status)) record.status = value.status;
    if (value.code) record.code = redactLogText(value.code);
    if (value.cause) record.cause = safeLogValue(value.cause, depth + 1);
    return record;
  }
  if (typeof value === 'string') return redactLogText(value);
  if (Array.isArray(value)) return value.slice(0, 20).map(item => safeLogValue(item, depth + 1));
  if (value && typeof value === 'object') {
    const output = {};
    for (const [key, item] of Object.entries(value).slice(0, 40)) {
      if (/authorization|access.?token|refresh.?token|client.?secret|encryption.?key|signing.?key|event.?key|signed.?url|session.?url/i.test(key)) {
        output[key] = '[REDACTED]';
      } else {
        output[key] = safeLogValue(item, depth + 1);
      }
    }
    return output;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value == null) return value;
  return redactLogText(value);
}

export function logServerEvent(event, context = {}, details = {}) {
  console.info('[Snipcast]', JSON.stringify(safeLogValue({
    level: 'info', event, timestamp: new Date().toISOString(), ...context, ...details,
  })));
}

export function logServerError(event, context = {}, error, details = {}) {
  console.error('[Snipcast]', JSON.stringify(safeLogValue({
    level: 'error', event, timestamp: new Date().toISOString(), ...context,
    error: error instanceof Error
      ? safeLogValue(error)
      : error == null ? undefined : safeLogValue(error),
    ...details,
  })));
}

export function adminClient() {
  const { supabaseUrl, serviceKey } = config();
  if (!supabaseUrl || !serviceKey) {
    logServerError('supabase.admin_client.configuration_missing', {}, new Error('Required Supabase URL or service-role key is not configured'), {
      supabaseUrlPresent: Boolean(supabaseUrl), serviceRoleKeyPresent: Boolean(serviceKey),
    });
    throw new ApiError(503, 'YouTube integration is not configured on the server.');
  }
  return createClient(supabaseUrl, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
}

export async function authenticatedUser(request) {
  const bearer = request.headers.get('authorization') || '';
  const match = bearer.match(/^Bearer\s+(.+)$/i);
  if (!match) throw new ApiError(401, 'Sign in to continue.');
  const { supabaseUrl, supabaseKey } = config();
  if (!supabaseUrl || !supabaseKey) throw new ApiError(503, 'Supabase server authentication is not configured.');
  const client = createClient(supabaseUrl, supabaseKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const { data, error } = await client.auth.getUser(match[1]);
  if (error || !data.user) {
    logServerError('supabase.auth.user_validation.failed', {}, error || new Error('Supabase returned no user for the supplied session'), {
      httpStatus: error?.status || null,
    });
    throw new ApiError(401, 'Your session is invalid or expired. Sign in again.');
  }
  return data.user;
}

export function requireSameOrigin(request) {
  let allowed;

  try {
    allowed = new URL(config().appUrl);
  } catch {
    throw new ApiError(503, 'HOSTED_APP_URL is not configured correctly.');
  }

  const origin = request.headers.get('origin');

  // First: accept an exact origin match.
  if (origin === allowed.origin) {
    return;
  }

  // Development only: Vercel Dev + Dev Tunnel may rewrite Origin
  // to localhost while preserving the external host/protocol.
  if (process.env.NODE_ENV === 'development') {
    const forwardedHost = request.headers
      .get('x-forwarded-host')
      ?.split(',')[0]
      .trim();

    const forwardedProto = request.headers
      .get('x-forwarded-proto')
      ?.split(',')[0]
      .trim();

    const forwardedOrigin =
      forwardedHost === allowed.host && forwardedProto === 'https'
        ? `https://${forwardedHost}`
        : null;

    if (forwardedOrigin === allowed.origin) {
      return;
    }
  }

  throw new ApiError(403, 'Request origin is not allowed.');
}

export async function withErrors(handler, request) {
  try { return await handler(); }
  catch (error) {
    const status = error instanceof ApiError ? error.status : 500;
    logServerError('api.request.failed', {
      route: request ? new URL(request.url).pathname : 'unknown',
      method: request?.method || 'unknown',
      vercelRequestId: request?.headers?.get('x-vercel-id') || undefined,
      httpStatus: status,
    }, error);
    return json({ error: status >= 500 ? 'YouTube integration request failed.' : error.message }, status);
  }
}

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function keyBytes() {
  const value = config().encryptionKey || '';
  let decoded;
  try { decoded = Buffer.from(value, 'base64'); } catch { throw new ApiError(503, 'YOUTUBE_TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key.'); }
  if (decoded.length !== 32) throw new ApiError(503, 'YOUTUBE_TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key.');
  return decoded;
}

export function encryptSecret(value, associatedData) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyBytes(), iv);
  cipher.setAAD(Buffer.from(associatedData));
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return `v1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${ciphertext.toString('base64url')}`;
}

export function decryptSecret(value, associatedData) {
  const [version, ivPart, tagPart, ciphertextPart] = String(value || '').split('.');
  if (version !== 'v1' || !ivPart || !tagPart || !ciphertextPart) throw new ApiError(500, 'Stored YouTube credential is invalid.');
  try {
    const decipher = createDecipheriv('aes-256-gcm', keyBytes(), Buffer.from(ivPart, 'base64url'));
    decipher.setAAD(Buffer.from(associatedData));
    decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(ciphertextPart, 'base64url')), decipher.final()]).toString('utf8');
  } catch { throw new ApiError(500, 'Stored YouTube credential could not be decrypted. Check the encryption key.'); }
}

export function cookieValue(request, name) {
  const cookies = request.headers.get('cookie') || '';
  for (const part of cookies.split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return decodeURIComponent(value.join('='));
  }
  return '';
}

export function pendingCookie(value = '', maxAge = 0) {
  const secure = new URL(config().appUrl).protocol === 'https:' ? '; Secure' : '';
  return `snipcast_youtube_pending=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/api/youtube; Max-Age=${maxAge}${secure}`;
}

export function requireGoogleConfig() {
  const { googleClientId, googleClientSecret, googleRedirectUri, appUrl } = config();
  if (!googleClientId || !googleClientSecret || !googleRedirectUri || !appUrl) throw new ApiError(503, 'Google OAuth is not configured on the server.');
  let uri;
  try { uri = new URL(googleRedirectUri); } catch { throw new ApiError(503, 'GOOGLE_REDIRECT_URI must be an absolute URL.'); }
  if (uri.protocol !== 'https:' && new URL(appUrl).protocol === 'https:') throw new ApiError(503, 'Production OAuth redirect URI must use HTTPS.');
  return { googleClientId, googleClientSecret, googleRedirectUri, appUrl };
}

export function methodNotAllowed(allow) {
  return json({ error: 'Method not allowed.' }, 405, { Allow: allow });
}

export async function googleTokenRequest(body) {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(data.error === 'invalid_grant' ? 401 : 502, `${data.error || 'token_exchange_failed'}: ${data.error_description || 'Google token exchange failed.'}`);
  return data;
}

export async function googleGet(url, accessToken) {
  const response = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(response.status === 401 ? 401 : 502, data.error?.message || 'Google API request failed.');
  return data;
}
