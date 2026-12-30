import crypto from 'node:crypto';

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 1000;
const TICKET_TTL_MS = 2 * 60 * 1000; // 2 minutes
const MAX_TICKETS = 5000;

export const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
export const GOOGLE_CALLBACK_PATH = '/api/auth/google/callback';
export const OAUTH_STATE_COOKIE_NAME = 'oauth_state_nonce';
export const OAUTH_SESSION_TICKET_COOKIE_NAME = 'agrinexus_oauth_sid';

const globalOAuthStore = globalThis;
const pendingStates = (globalOAuthStore.__agriNexusOAuthStates ??= new Map());
const sessionTickets = (globalOAuthStore.__agriNexusOAuthTickets ??= new Map());

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function sha256Base64Url(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('base64url');
}

function pruneMap(map, maxEntries) {
  const now = Date.now();
  for (const [key, entry] of map.entries()) {
    if (!entry || entry.expiresAt <= now) {
      map.delete(key);
    }
  }
  while (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value;
    if (!oldestKey) break;
    map.delete(oldestKey);
  }
}

export function getGoogleOAuthConfig() {
  const clientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
  return {
    clientId,
    clientSecret,
    configured: Boolean(clientId && clientSecret)
  };
}

export function isGoogleOAuthConfigured() {
  return getGoogleOAuthConfig().configured;
}

export function getAppUrl() {
  const raw = (process.env.APP_URL || '').trim();
  if (raw) {
    return raw.replace(/\/+$/, '');
  }
  const port = parseInt(process.env.PORT || '3000', 10) || 3000;
  return `http://localhost:${port}`;
}

export function getExpectedAppOrigin() {
  return new URL(getAppUrl()).origin;
}

export function getGoogleRedirectUri() {
  return `${getAppUrl()}${GOOGLE_CALLBACK_PATH}`;
}

export function isAllowedRequestOrigin(originHeader) {
  if (!originHeader || typeof originHeader !== 'string') return false;
  try {
    return originHeader === getExpectedAppOrigin();
  } catch {
    return false;
  }
}

export function parseCookieHeader(cookieHeader) {
  const result = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

export function shouldUseSecureCookie(req) {
  const forwardedProto = String(req?.headers?.['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return Boolean(
    req?.secure ||
      forwardedProto === 'https' ||
      getAppUrl().toLowerCase().startsWith('https://')
  );
}

export function createOAuthState() {
  pruneMap(pendingStates, MAX_PENDING_STATES);
  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = sha256Base64Url(codeVerifier);

  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    codeVerifier,
    expiresAt: Date.now() + STATE_TTL_MS
  });

  return { state, nonce, codeChallenge };
}

export function consumeOAuthState(incomingState, cookieNonce) {
  if (!incomingState || !cookieNonce) return null;
  const entry = pendingStates.get(String(incomingState));
  if (!entry) return null;
  pendingStates.delete(String(incomingState)); // Strictly single-use
  if (entry.expiresAt <= Date.now()) return null;

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(String(cookieNonce)), 'utf8');
  if (expectedBuf.length !== actualBuf.length) return null;
  if (!crypto.timingSafeEqual(expectedBuf, actualBuf)) return null;

  return { codeVerifier: entry.codeVerifier };
}

export function createSessionTicket(userId) {
  pruneMap(sessionTickets, MAX_TICKETS);
  const ticketId = crypto.randomBytes(32).toString('hex');
  sessionTickets.set(ticketId, {
    userId: Number(userId),
    expiresAt: Date.now() + TICKET_TTL_MS
  });
  return ticketId;
}

export function consumeSessionTicket(ticketId) {
  if (!ticketId || typeof ticketId !== 'string') return null;
  const entry = sessionTickets.get(ticketId);
  if (!entry) return null;
  sessionTickets.delete(ticketId); // Strictly single-use
  if (entry.expiresAt <= Date.now()) return null;
  return Number.isInteger(entry.userId) && entry.userId > 0 ? entry.userId : null;
}

export function resetGoogleOAuthStores() {
  pendingStates.clear();
  sessionTickets.clear();
}

export function verifyGoogleIdTokenClaims(idToken, expectedClientId) {
  if (!idToken || typeof idToken !== 'string') return null;
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    const validIssuer =
      payload.iss === 'https://accounts.google.com' || payload.iss === 'accounts.google.com';
    const validAudience = payload.aud === expectedClientId;
    const nowSec = Math.floor(Date.now() / 1000);
    const notExpired = typeof payload.exp === 'number' && payload.exp > nowSec - 30;
    if (!validIssuer || !validAudience || !notExpired) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function buildGoogleAuthorizeUrl({ clientId, state, codeChallenge }) {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getGoogleRedirectUri(),
    response_type: 'code',
    scope: 'openid email profile',
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    prompt: 'select_account'
  });
  return `${GOOGLE_AUTHORIZE_URL}?${params.toString()}`;
}

export function renderOAuthCallbackHtml(success, errorMessage = '') {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS' }
    : {
        type: 'OAUTH_AUTH_ERROR',
        error: String(errorMessage || 'Google authentication failed.').slice(0, 220)
      };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'Google Sign-In successful. This window should close automatically.'
    : 'Google Sign-In failed. You can close this window and try again.';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>AgriNexus Google Sign-In</title>
  </head>
  <body style="font-family: system-ui, sans-serif; padding: 2rem; text-align: center; color: #0f172a;">
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
