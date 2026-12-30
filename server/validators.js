import { HttpError } from './security.js';

export const VALID_BATCH_STATUSES = new Set(['active', 'completed', 'archived']);
export const VALID_BATCH_LIST_STATUSES = new Set(['all', 'active', 'completed', 'archived']);
export const VALID_CLUSTER_STATUSES = new Set(['all', 'candidate', 'confirmed']);
export const VALID_ACTIONS = new Set(['sell_now', 'store', 'process', 'redirect']);
export const VALID_LANGUAGES = new Set(['en', 'hi']);
export const VALID_STORAGE_TYPES = new Set([
  'Ambient Farm Shed',
  'Shaded Packhouse',
  'Zero Energy Cool Chamber',
  'FPO Cold Storage Unit'
]);
export const VALID_DIAGNOSTIC_SCOPES = new Set([
  'full',
  'database',
  'auth_security',
  'engines',
  'integrations'
]);

export function sanitizeControlChars(raw) {
  return String(raw ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

export function validatePositiveId(raw, label = 'ID') {
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0 || num > Number.MAX_SAFE_INTEGER) {
    throw new HttpError(400, `Invalid ${label}`);
  }
  return num;
}

export function validateFiniteNumber(raw, { min, max, integer = false, label = 'value' }) {
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    throw new HttpError(400, `${label} must be a valid number`);
  }
  if (integer && !Number.isInteger(num)) {
    throw new HttpError(400, `${label} must be a whole number`);
  }
  if (min !== undefined && num < min) {
    throw new HttpError(400, `${label} must be at least ${min}`);
  }
  if (max !== undefined && num > max) {
    throw new HttpError(400, `${label} cannot exceed ${max}`);
  }
  return num;
}

export function validateStringField(
  raw,
  { min = 1, max = 160, required = true, defaultValue = '', label = 'field' } = {}
) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    if (!required) return defaultValue;
    throw new HttpError(400, `${label} is required`);
  }
  const cleaned = sanitizeControlChars(raw).trim();
  if (cleaned.length < min) {
    throw new HttpError(400, `${label} must be at least ${min} characters`);
  }
  if (cleaned.length > max) {
    throw new HttpError(400, `${label} cannot exceed ${max} characters`);
  }
  return cleaned;
}

export function validateEnumField(
  raw,
  allowedSet,
  { defaultValue = null, label = 'value', caseInsensitive = false } = {}
) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    if (defaultValue !== null) return defaultValue;
    throw new HttpError(400, `${label} is required`);
  }
  const cleaned = sanitizeControlChars(raw).trim();
  if (caseInsensitive) {
    const lower = cleaned.toLowerCase();
    for (const candidate of allowedSet) {
      if (candidate.toLowerCase() === lower) return candidate;
    }
  } else if (allowedSet.has(cleaned)) {
    return cleaned;
  }
  throw new HttpError(
    400,
    `Invalid ${label} '${cleaned}'. Allowed values: ${Array.from(allowedSet).join(', ')}`
  );
}

export function validateCropName(raw, supportedCrops, { defaultValue = 'Tomato' } = {}) {
  const input =
    raw === undefined || raw === null || String(raw).trim() === ''
      ? defaultValue
      : sanitizeControlChars(raw).trim();
  const match = supportedCrops.find((c) => c.toLowerCase() === input.toLowerCase());
  if (!match) {
    throw new HttpError(
      400,
      `Unsupported crop '${input}'. Supported crops: ${supportedCrops.join(', ')}`
    );
  }
  return match;
}

export function validatePhotoUrl(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') {
    throw new HttpError(400, 'Photo attachment must be a valid image URL or base64 data URI');
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('data:')) {
    if (!/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
      throw new HttpError(400, 'Unsupported photo format. Use PNG, JPEG, WebP, or GIF.');
    }
    if (trimmed.length > 500000) {
      throw new HttpError(400, 'Photo file size exceeds the 350 KB limit.');
    }
    return trimmed;
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new HttpError(400, 'Invalid photo URL');
  }
  if (parsed.protocol !== 'https:') {
    throw new HttpError(400, 'Photo URL must use HTTPS');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
    host === '169.254.169.254'
  ) {
    throw new HttpError(400, 'Photo URL points to a disallowed internal network host');
  }
  return parsed.toString().slice(0, 1000);
}

export function validateCoordinatesPair(rawLat, rawLng, { required = false } = {}) {
  const latPresent = rawLat !== undefined && rawLat !== null && String(rawLat).trim() !== '';
  const lngPresent = rawLng !== undefined && rawLng !== null && String(rawLng).trim() !== '';

  if (!latPresent && !lngPresent) {
    if (required) {
      throw new HttpError(400, 'Valid latitude (-90 to 90) and longitude (-180 to 180) are required.');
    }
    return { hasCoords: false, lat: null, lng: null };
  }
  if (latPresent !== lngPresent) {
    throw new HttpError(400, 'Both latitude and longitude must be provided together.');
  }
  const lat = Number(rawLat);
  const lng = Number(rawLng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new HttpError(400, 'Valid latitude (-90 to 90) and longitude (-180 to 180) are required.');
  }
  return { hasCoords: true, lat, lng };
}

export function validateBatchCreatePayload(payload = {}, supportedCrops = []) {
  const now = new Date();
  const harvestDt = payload.harvest_time ? new Date(payload.harvest_time) : new Date();
  if (Number.isNaN(harvestDt.getTime())) {
    throw new HttpError(400, 'Invalid harvest time');
  }
  if (harvestDt.getTime() > now.getTime() + 10 * 60000) {
    throw new HttpError(400, 'Harvest time cannot be in the future');
  }
  if (harvestDt.getTime() < now.getTime() - 365 * 86400000) {
    throw new HttpError(400, 'Harvest time cannot be older than 365 days');
  }

  const crop = validateCropName(payload.crop, supportedCrops, { defaultValue: 'Tomato' });
  const quantity_kg = validateFiniteNumber(payload.quantity_kg, {
    min: 0.1,
    max: 1000000,
    label: 'Quantity (kg)'
  });
  const ambient_temp_c = validateFiniteNumber(payload.ambient_temp_c ?? 28.0, {
    min: -20,
    max: 65,
    label: 'Ambient temperature (°C)'
  });
  const variety = validateStringField(payload.variety, {
    min: 2,
    max: 120,
    required: false,
    defaultValue: 'Standard Hybrid',
    label: 'Produce variety'
  });
  const location = validateStringField(payload.location, {
    min: 2,
    max: 160,
    required: false,
    defaultValue: 'Farm Gate',
    label: 'Location'
  });
  const locality = validateStringField(payload.locality, {
    min: 2,
    max: 100,
    required: false,
    defaultValue: 'Kolar',
    label: 'Locality'
  });
  const storage_type = validateEnumField(payload.storage_type, VALID_STORAGE_TYPES, {
    defaultValue: 'Ambient Farm Shed',
    label: 'Storage facility'
  });
  const photo_url = validatePhotoUrl(payload.photo_url);

  return {
    harvestDt,
    crop,
    quantity_kg,
    ambient_temp_c,
    variety,
    location,
    locality,
    storage_type,
    photo_url
  };
}

export function validateSimulationPayload(payload = {}, supportedCrops = []) {
  const crop = validateCropName(payload.crop, supportedCrops, { defaultValue: 'Tomato' });
  const quantity_kg = validateFiniteNumber(payload.quantity_kg ?? 1200, {
    min: 1,
    max: 1000000,
    label: 'Simulated quantity (kg)'
  });
  const current_quality = validateFiniteNumber(payload.current_quality ?? 85, {
    min: 0,
    max: 100,
    label: 'Current quality (%)'
  });
  const ambient_temp_c = validateFiniteNumber(payload.ambient_temp_c ?? 28, {
    min: -20,
    max: 65,
    label: 'Ambient temperature (°C)'
  });
  const transport_delay_hours = validateFiniteNumber(payload.transport_delay_hours ?? 0, {
    min: 0,
    max: 240,
    label: 'Transport delay hours'
  });
  const base_hours_elapsed = validateFiniteNumber(payload.hours_elapsed ?? 24, {
    min: 0,
    max: 8760,
    label: 'Hours elapsed since harvest'
  });
  const local_mandi_price_per_kg = validateFiniteNumber(payload.local_mandi_price_per_kg ?? 26.5, {
    min: 0,
    max: 100000,
    label: 'Local mandi price (₹/kg)'
  });
  const alternate_mandi_price_per_kg = validateFiniteNumber(
    payload.alternate_mandi_price_per_kg ?? 42.0,
    {
      min: 0,
      max: 100000,
      label: 'Terminal mandi price (₹/kg)'
    }
  );
  const storage_days = validateFiniteNumber(payload.storage_days ?? 7, {
    min: 1,
    max: 90,
    integer: true,
    label: 'Storage duration (days)'
  });
  const projected_price_surge_pct = validateFiniteNumber(payload.projected_price_surge_pct ?? 15, {
    min: -50,
    max: 200,
    label: 'Projected price surge (%)'
  });

  return {
    crop,
    quantity_kg,
    current_quality,
    ambient_temp_c,
    transport_delay_hours,
    hours_elapsed: base_hours_elapsed + transport_delay_hours,
    local_mandi_price_per_kg,
    alternate_mandi_price_per_kg,
    storage_days,
    projected_price_surge_pct,
    is_pooled: Boolean(payload.is_pooled ?? false)
  };
}

export function validateAssistChatPayload(payload = {}) {
  const query = validateStringField(payload.query, {
    min: 2,
    max: 1000,
    required: true,
    label: 'Query'
  });
  const language = validateEnumField(payload.language ?? 'en', VALID_LANGUAGES, {
    defaultValue: 'en',
    label: 'Language',
    caseInsensitive: true
  });

  let batch_id = null;
  if (payload.batch_id !== undefined && payload.batch_id !== null && payload.batch_id !== '') {
    batch_id = validatePositiveId(payload.batch_id, 'batch_id');
  }

  let history = [];
  if (payload.history !== undefined && payload.history !== null) {
    if (!Array.isArray(payload.history)) {
      throw new HttpError(400, 'Conversation history must be an array');
    }
    if (payload.history.length > 12) {
      throw new HttpError(400, 'Conversation history cannot exceed 12 turns');
    }
    history = payload.history
      .filter((item) => item && typeof item === 'object')
      .map((item) => ({
        role: item.sender === 'user' || item.role === 'user' ? 'user' : 'model',
        text: sanitizeControlChars(item.text || '').trim().slice(0, 1000)
      }))
      .filter((item) => item.text.length > 0);
  }

  return { query, language, batch_id, history };
}

export function validateCropConstantsPayload(payload = {}, existing = null) {
  const crop = validateStringField(payload.crop, {
    min: 2,
    max: 60,
    required: true,
    label: 'Crop name'
  });
  const base_shelf_life_hours = validateFiniteNumber(payload.base_shelf_life_hours, {
    min: 1,
    max: 10000,
    label: 'Base shelf-life hours'
  });
  const base_fresh_price_per_kg = validateFiniteNumber(
    payload.base_fresh_price_per_kg ?? existing?.base_fresh_price_per_kg ?? 25,
    {
      min: 0,
      max: 100000,
      label: 'Base fresh price (₹/kg)'
    }
  );
  const processing_rate_per_kg = validateFiniteNumber(payload.processing_rate_per_kg, {
    min: 0,
    max: 100000,
    label: 'Processing yield rate (₹/kg)'
  });
  const processing_cost_per_kg = validateFiniteNumber(
    payload.processing_cost_per_kg ?? existing?.processing_cost_per_kg ?? 3.5,
    {
      min: 0,
      max: 50000,
      label: 'Processing cost (₹/kg)'
    }
  );
  const cold_storage_rate_per_day_kg = validateFiniteNumber(payload.cold_storage_rate_per_day_kg, {
    min: 0,
    max: 5000,
    label: 'Cold storage rate (₹/day/kg)'
  });
  const q10_factor = validateFiniteNumber(payload.q10_factor, {
    min: 1.0,
    max: 5.0,
    label: 'Q10 factor'
  });
  const optimal_temp_c = validateFiniteNumber(payload.optimal_temp_c ?? existing?.optimal_temp_c ?? 12.0, {
    min: -10,
    max: 40,
    label: 'Optimal storage temperature (°C)'
  });
  const name_hi = validateStringField(payload.name_hi ?? existing?.name_hi ?? crop, {
    min: 1,
    max: 80,
    required: false,
    defaultValue: crop,
    label: 'Hindi crop name'
  });

  return {
    crop,
    name_hi,
    base_shelf_life_hours,
    base_fresh_price_per_kg,
    processing_rate_per_kg,
    processing_cost_per_kg,
    cold_storage_rate_per_day_kg,
    transport_base_per_kg_km: existing?.transport_base_per_kg_km ?? 0.035,
    q10_factor,
    optimal_temp_c
  };
}
