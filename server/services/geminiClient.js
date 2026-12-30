import { GoogleGenAI } from '@google/genai';
import {
  DEFAULT_GEMINI_MODEL,
  DEPRECATED_GEMINI_MODELS,
  VALID_GEMINI_TEXT_MODELS,
  resolveGeminiModel
} from '../config.js';
import { HttpError } from '../security.js';

let cachedApiKey = '';
let cachedClient = null;
let testInteractionsOverride = null;

export function setGeminiInteractionsOverrideForTests(overrideFn = null) {
  testInteractionsOverride = overrideFn;
}

export function getGeminiConfiguration() {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  const resolved = resolveGeminiModel(process.env.GEMINI_MODEL);
  return {
    configured: Boolean(apiKey),
    model: resolved.model,
    default_model: DEFAULT_GEMINI_MODEL,
    remediated_from: resolved.remediated_from
  };
}

export function validateGeminiModelName(modelName) {
  const cleaned = String(modelName || '')
    .trim()
    .replace(/^models\//i, '')
    .toLowerCase();
  if (!cleaned) return DEFAULT_GEMINI_MODEL;
  if (DEPRECATED_GEMINI_MODELS.has(cleaned)) {
    throw new HttpError(
      400,
      `Model '${cleaned}' is deprecated and unsupported. Use 'gemini-helium' or 'gemini-4-hydrogen'.`
    );
  }
  if (!VALID_GEMINI_TEXT_MODELS.has(cleaned)) {
    throw new HttpError(
      400,
      `Unsupported LLM model '${cleaned}'. Allowed models: ${Array.from(VALID_GEMINI_TEXT_MODELS).join(', ')}`
    );
  }
  return cleaned;
}

export function getGeminiClient() {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return null;
  }
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedApiKey = apiKey;
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
    });
  }
  return cachedClient;
}

function getUpstreamErrorCode(err) {
  const status = Number(err?.status || err?.statusCode || err?.code || 0);
  if (status >= 400 && status < 600) return status;
  const msg = String(err?.message || '').toUpperCase();
  if (msg.includes('PERMISSION_DENIED')) return 403;
  if (msg.includes('API_KEY_INVALID') || msg.includes('INVALID_ARGUMENT')) return 400;
  if (msg.includes('RESOURCE_EXHAUSTED') || msg.includes('429')) return 429;
  if (msg.includes('NOT_FOUND') || msg.includes('404')) return 404;
  return 502;
}

function mapGeminiHttpError(err) {
  const code = getUpstreamErrorCode(err);
  const raw = String(err?.message || '');
  const upper = raw.toUpperCase();

  if (code === 403 || upper.includes('PERMISSION_DENIED') || upper.includes('API_KEY_INVALID')) {
    return new HttpError(
      502,
      'AgriNexus AI model rejected the configured Gemini API key. Check Settings > Secrets or contact your administrator.'
    );
  }
  if (code === 429 || upper.includes('RESOURCE_EXHAUSTED')) {
    return new HttpError(
      429,
      'AI advisor is busy right now due to rate or quota limits. Please wait a moment and retry, or check Settings > Secrets.'
    );
  }
  if (code === 404 || upper.includes('NOT_FOUND')) {
    return new HttpError(
      502,
      'Configured Gemini model is not available. Switch to gemini-helium or gemini-4-hydrogen.'
    );
  }
  if (err?.name === 'AbortError' || upper.includes('TIMEOUT')) {
    return new HttpError(504, 'AI advisor took too long to respond. Please try again.');
  }
  return new HttpError(502, 'AgriNexus AI advisor is temporarily unavailable. Please retry or contact the FPO Helpdesk.');
}

function isRetryableError(err) {
  const code = getUpstreamErrorCode(err);
  return code === 429 || code === 500 || code === 502 || code === 503 || code === 504 || err?.name === 'AbortError';
}

export async function createValidatedInteraction(params, { maxRetries = 2, timeoutMs = 15000 } = {}) {
  const model = validateGeminiModelName(params?.model || getGeminiConfiguration().model);
  const requestPayload = {
    ...params,
    model,
    store: false
  };

  if (testInteractionsOverride) {
    return await testInteractionsOverride(requestPayload);
  }

  const client = getGeminiClient();
  if (!client) {
    throw new HttpError(
      503,
      'AgriNexus AI advisor is not configured yet. Set GEMINI_API_KEY in Settings > Secrets or contact your FPO Helpdesk.'
    );
  }

  let lastErr = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await client.interactions.create(requestPayload, { signal: controller.signal });
      clearTimeout(timer);
      return response;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      if (attempt < maxRetries && isRetryableError(err)) {
        const delayMs = 250 * Math.pow(2, attempt);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      throw mapGeminiHttpError(err);
    }
  }
  throw mapGeminiHttpError(lastErr);
}
