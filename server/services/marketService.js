export const INITIAL_MANDI_FEED = [
  {
    crop: 'Tomato',
    mandi: 'Kolar APMC Mandi',
    state: 'Karnataka',
    distance_km: 18.0,
    modal_price_per_kg: 26.5,
    min_price_per_kg: 22.0,
    max_price_per_kg: 30.0,
    trend: 'rising',
    price_change_pct: 5.8,
    arrivals_tonnes: 340.0,
    demand_index: 'High'
  },
  {
    crop: 'Tomato',
    mandi: 'Azadpur Mandi, Delhi',
    state: 'Delhi NCR',
    distance_km: 1850.0,
    modal_price_per_kg: 42.0,
    min_price_per_kg: 36.0,
    max_price_per_kg: 48.0,
    trend: 'rising',
    price_change_pct: 8.4,
    arrivals_tonnes: 1120.0,
    demand_index: 'Very High'
  },
  {
    crop: 'Tomato',
    mandi: 'Vashi APMC, Mumbai',
    state: 'Maharashtra',
    distance_km: 980.0,
    modal_price_per_kg: 38.5,
    min_price_per_kg: 32.0,
    max_price_per_kg: 44.0,
    trend: 'flat',
    price_change_pct: 0.5,
    arrivals_tonnes: 680.0,
    demand_index: 'High'
  },
  {
    crop: 'Onion',
    mandi: 'Lasalgaon Mandi, Nashik',
    state: 'Maharashtra',
    distance_km: 850.0,
    modal_price_per_kg: 36.0,
    min_price_per_kg: 30.0,
    max_price_per_kg: 42.0,
    trend: 'rising',
    price_change_pct: 6.2,
    arrivals_tonnes: 2400.0,
    demand_index: 'High'
  },
  {
    crop: 'Onion',
    mandi: 'Yeshwantpur Mandi, Bengaluru',
    state: 'Karnataka',
    distance_km: 65.0,
    modal_price_per_kg: 34.0,
    min_price_per_kg: 28.0,
    max_price_per_kg: 38.0,
    trend: 'flat',
    price_change_pct: -0.8,
    arrivals_tonnes: 480.0,
    demand_index: 'Moderate'
  },
  {
    crop: 'Potato',
    mandi: 'Agra APMC',
    state: 'Uttar Pradesh',
    distance_km: 1720.0,
    modal_price_per_kg: 18.5,
    min_price_per_kg: 15.0,
    max_price_per_kg: 22.0,
    trend: 'falling',
    price_change_pct: -4.2,
    arrivals_tonnes: 3200.0,
    demand_index: 'Moderate'
  },
  {
    crop: 'Potato',
    mandi: 'Kolar Local Sub-Market',
    state: 'Karnataka',
    distance_km: 12.0,
    modal_price_per_kg: 22.0,
    min_price_per_kg: 19.0,
    max_price_per_kg: 25.0,
    trend: 'rising',
    price_change_pct: 3.1,
    arrivals_tonnes: 140.0,
    demand_index: 'High'
  },
  {
    crop: 'Mango',
    mandi: 'Srinivaspur Mango Mandi',
    state: 'Karnataka',
    distance_km: 28.0,
    modal_price_per_kg: 68.0,
    min_price_per_kg: 55.0,
    max_price_per_kg: 85.0,
    trend: 'rising',
    price_change_pct: 11.5,
    arrivals_tonnes: 890.0,
    demand_index: 'Very High'
  },
  {
    crop: 'Apple',
    mandi: 'Azadpur Apple Terminal, Delhi',
    state: 'Delhi NCR',
    distance_km: 1850.0,
    modal_price_per_kg: 95.0,
    min_price_per_kg: 80.0,
    max_price_per_kg: 120.0,
    trend: 'rising',
    price_change_pct: 4.5,
    arrivals_tonnes: 1600.0,
    demand_index: 'High'
  }
].map((entry) => ({
  ...entry,
  source_type: 'demo_seed'
}));

export const AGMARKNET_DEFAULT_RESOURCE_ID = '9ef84268-d588-465a-a308-a864a43d0070';

const KNOWN_CROPS = [
  'Tomato',
  'Onion',
  'Potato',
  'Mango',
  'Apple',
  'Banana',
  'Cauliflower',
  'Guava'
];

export function getLiveMarketConfig() {
  const apiKey = (process.env.DATA_GOV_API_KEY || '').trim();
  const resourceId = (process.env.DATA_GOV_RESOURCE_ID || AGMARKNET_DEFAULT_RESOURCE_ID).trim();
  return {
    apiKey,
    resourceId,
    configured: Boolean(apiKey && resourceId)
  };
}

function normalizeCropName(rawCommodity) {
  const raw = String(rawCommodity || '').trim();
  if (!raw) return '';
  const lower = raw.toLowerCase();
  const exact = KNOWN_CROPS.find((c) => lower === c.toLowerCase() || lower.startsWith(`${c.toLowerCase()} `));
  if (exact) return exact;
  return raw.slice(0, 60);
}

function parseArrivalDateIso(rawDate) {
  const text = String(rawDate || '').trim();
  const m = text.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (m) {
    const [, dd, mm, yyyy] = m;
    const d = new Date(`${yyyy}-${mm}-${dd}T06:00:00.000Z`);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return new Date().toISOString();
}

export function normalizeAgmarknetRecord(record) {
  if (!record || typeof record !== 'object') return null;

  const crop = normalizeCropName(record.commodity);
  const rawMarket = String(record.market || '').trim();
  const state = String(record.state || 'India').trim().slice(0, 80) || 'India';
  if (!crop || !rawMarket) return null;

  const modalQuintal = Number(record.modal_price);
  const minQuintal = Number(record.min_price);
  const maxQuintal = Number(record.max_price);

  if (!Number.isFinite(modalQuintal) || modalQuintal <= 0 || modalQuintal > 500000) {
    return null;
  }

  const modalKg = Math.round((modalQuintal / 100) * 100) / 100;
  const minKg =
    Number.isFinite(minQuintal) && minQuintal > 0
      ? Math.round((minQuintal / 100) * 100) / 100
      : modalKg;
  const maxKg =
    Number.isFinite(maxQuintal) && maxQuintal > 0
      ? Math.round((maxQuintal / 100) * 100) / 100
      : modalKg;

  const mandi = /mandi|apmc|market/i.test(rawMarket)
    ? rawMarket.slice(0, 120)
    : `${rawMarket} APMC Mandi`.slice(0, 120);

  return {
    crop,
    mandi,
    state,
    distance_km: 0,
    modal_price_per_kg: modalKg,
    min_price_per_kg: Math.min(minKg, modalKg),
    max_price_per_kg: Math.max(maxKg, modalKg),
    arrivals_tonnes: 0,
    demand_index: 'Moderate',
    fetched_at: parseArrivalDateIso(record.arrival_date)
  };
}

export async function fetchAgmarknetLivePrices({ crop = '', state = '', limit = 50 } = {}) {
  const { apiKey, resourceId, configured } = getLiveMarketConfig();
  if (!configured) {
    const err = new Error(
      'Live Agmarknet API key (DATA_GOV_API_KEY) is not configured on this server.'
    );
    err.status = 503;
    throw err;
  }

  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 50));
  const url = new URL(`https://api.data.gov.in/resource/${encodeURIComponent(resourceId)}`);
  url.searchParams.set('api-key', apiKey);
  url.searchParams.set('format', 'json');
  url.searchParams.set('limit', String(safeLimit));
  if (crop && String(crop).trim()) {
    url.searchParams.set('filters[commodity]', String(crop).trim());
  }
  if (state && String(state).trim()) {
    url.searchParams.set('filters[state]', String(state).trim());
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);
  try {
    const resp = await fetch(url.toString(), {
      signal: controller.signal,
      headers: { Accept: 'application/json' }
    });
    if (!resp.ok) {
      const err = new Error(`Agmarknet upstream returned HTTP ${resp.status}.`);
      err.status = 502;
      throw err;
    }
    const data = await resp.json().catch(() => null);
    const records = Array.isArray(data?.records) ? data.records : [];
    const seen = new Set();
    const normalized = [];
    for (const r of records) {
      const item = normalizeAgmarknetRecord(r);
      if (!item) continue;
      const key = `${item.crop.toLowerCase()}::${item.mandi.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      normalized.push(item);
    }
    return normalized;
  } catch (err) {
    if (err.status) throw err;
    const wrapped = new Error('Unable to reach Agmarknet live mandi API right now.');
    wrapped.status = 502;
    throw wrapped;
  } finally {
    clearTimeout(timeoutId);
  }
}

export class MarketService {
  static getMarketPrices(crop = null, feed = INITIAL_MANDI_FEED) {
    if (crop) {
      return feed.filter((p) => p.crop.toLowerCase() === crop.toLowerCase());
    }
    return feed;
  }

  static getBestAlternateMarket(crop, currentMandi = '', feed = INITIAL_MANDI_FEED) {
    const candidates = feed.filter(
      (p) => p.crop.toLowerCase() === crop.toLowerCase() && p.mandi !== currentMandi
    );
    if (candidates.length === 0) {
      return {
        mandi: 'Regional Terminal Hub',
        state: 'National Hub',
        distance_km: 120.0,
        modal_price_per_kg: 35.0,
        trend: 'rising'
      };
    }
    return candidates.reduce((best, curr) =>
      curr.modal_price_per_kg > best.modal_price_per_kg ? curr : best
    );
  }
}
