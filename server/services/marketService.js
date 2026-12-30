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

export const HARVEST_CATEGORIES = [
  'Vegetables',
  'Fruits',
  'Grains',
  'Pulses',
  'Oilseeds',
  'Spices',
  'Other'
];

const COMMODITY_ALIASES = [
  { match: ['tomato'], name: 'Tomato' },
  { match: ['onion'], name: 'Onion' },
  { match: ['potato'], name: 'Potato' },
  { match: ['cauliflower'], name: 'Cauliflower' },
  { match: ['mango'], name: 'Mango' },
  { match: ['apple'], name: 'Apple' },
  { match: ['banana'], name: 'Banana' },
  { match: ['guava'], name: 'Guava' },
  { match: ['wheat', 'gehu'], name: 'Wheat' },
  { match: ['paddy', 'rice', 'dhan'], name: 'Rice' },
  { match: ['maize', 'corn', 'makka'], name: 'Maize' },
  { match: ['bajra', 'pearl millet'], name: 'Bajra' },
  { match: ['bengal gram', 'chana', 'gram(whole)', 'kabuli chana'], name: 'Chana' },
  { match: ['arhar', 'tur', 'toor', 'red gram'], name: 'Toor Dal' },
  { match: ['green gram', 'moong', 'mung'], name: 'Moong' },
  { match: ['lentil', 'masur', 'masoor'], name: 'Masoor' },
  { match: ['soyabean', 'soybean'], name: 'Soybean' },
  { match: ['mustard', 'sarson', 'rapeseed'], name: 'Mustard' },
  { match: ['groundnut', 'peanut', 'moongfali'], name: 'Groundnut' },
  { match: ['turmeric', 'haldi'], name: 'Turmeric' },
  { match: ['chilli', 'chillies', 'chili', 'mirch'], name: 'Chilli' },
  { match: ['coriander', 'dhaniya'], name: 'Coriander' }
];

const CATEGORY_KEYWORDS = {
  Grains: [
    'wheat', 'rice', 'paddy', 'maize', 'bajra', 'jowar', 'sorghum', 'barley',
    'ragi', 'millet', 'oats', 'cereal', 'dhan', 'gehu', 'makka', 'grain'
  ],
  Pulses: [
    'chana', 'gram', 'dal', 'dahl', 'arhar', 'toor', 'tur', 'moong', 'mung',
    'masoor', 'masur', 'urad', 'black gram', 'green gram', 'red gram', 'bengal gram',
    'lentil', 'peas', 'rajma', 'cowpea', 'lobia', 'pulse', 'kabuli'
  ],
  Oilseeds: [
    'soybean', 'soyabean', 'mustard', 'groundnut', 'peanut', 'sesame', 'til',
    'sunflower', 'castor', 'linseed', 'safflower', 'rapeseed', 'copra', 'oilseed',
    'cotton seed', 'niger seed'
  ],
  Spices: [
    'turmeric', 'chilli', 'chillies', 'chili', 'coriander', 'cumin', 'jeera', 'ginger',
    'garlic', 'pepper', 'cardamom', 'clove', 'fenugreek', 'methi', 'fennel',
    'saunf', 'ajwain', 'nutmeg', 'cinnamon', 'tamarind', 'spice', 'haldi'
  ],
  Fruits: [
    'mango', 'apple', 'banana', 'guava', 'orange', 'grape', 'pomegranate',
    'papaya', 'watermelon', 'muskmelon', 'pineapple', 'litchi', 'plum',
    'pear', 'peach', 'lime', 'lemon', 'mosambi', 'sapota', 'chikoo', 'fig',
    'coconut', 'jackfruit', 'ber', 'amla', 'fruit', 'strawberry', 'kinnow'
  ],
  Vegetables: [
    'tomato', 'onion', 'potato', 'cauliflower', 'cabbage', 'brinjal', 'eggplant',
    'bhindi', 'lady finger', 'okra', 'spinach', 'palak', 'carrot', 'radish',
    'beetroot', 'beans', 'bottle gourd', 'lauki', 'bitter gourd', 'karela',
    'ridge gourd', 'cucumber', 'pumpkin', 'capsicum', 'green chilli', 'drumstick',
    'turnip', 'knol khol', 'sweet potato', 'yam', 'tinda', 'parwal', 'cluster beans',
    'gourd', 'vegetable', 'mint', 'cucumber', 'pea(green)'
  ]
};

const CITY_COORDS = [
  ['azadpur', 28.7166, 77.1774],
  ['delhi', 28.6139, 77.209],
  ['vashi', 19.0771, 72.9986],
  ['mumbai', 19.076, 72.8777],
  ['lasalgaon', 20.1453, 74.2314],
  ['nashik', 19.9975, 73.7898],
  ['pune', 18.5204, 73.8567],
  ['nagpur', 21.1458, 79.0882],
  ['akola', 20.7002, 77.0082],
  ['amravati', 20.932, 77.7523],
  ['kolhapur', 16.705, 74.2433],
  ['solapur', 17.6599, 75.9064],
  ['kolar', 13.1367, 78.1291],
  ['malur', 13.0044, 77.9377],
  ['bangarapet', 12.9912, 78.1773],
  ['chintamani', 13.4017, 78.055],
  ['srinivaspur', 13.3374, 78.2143],
  ['yeshwantpur', 13.0285, 77.5409],
  ['bengaluru', 12.9716, 77.5946],
  ['bangalore', 12.9716, 77.5946],
  ['mysuru', 12.2958, 76.6394],
  ['hubli', 15.3647, 75.124],
  ['indore', 22.7196, 75.8577],
  ['ujjain', 23.1765, 75.7885],
  ['dewas', 22.9676, 76.0534],
  ['bhopal', 23.2599, 77.4126],
  ['gwalior', 26.2183, 78.1828],
  ['jabalpur', 23.1815, 79.9864],
  ['ratlam', 23.3315, 75.0367],
  ['mandsaur', 24.0734, 75.0699],
  ['neemuch', 24.4764, 74.8624],
  ['sehore', 23.2032, 77.0844],
  ['vidisha', 23.5251, 77.8081],
  ['jaipur', 26.9124, 75.7873],
  ['kota', 25.2138, 75.8648],
  ['udaipur', 24.5854, 73.7125],
  ['jodhpur', 26.2389, 73.0243],
  ['bikaner', 28.0229, 73.3119],
  ['alwar', 27.553, 76.6346],
  ['agra', 27.1767, 78.0081],
  ['lucknow', 26.8467, 80.9462],
  ['kanpur', 26.4499, 80.3319],
  ['varanasi', 25.3176, 82.9739],
  ['meerut', 28.9845, 77.7064],
  ['ahmedabad', 23.0225, 72.5714],
  ['rajkot', 22.3039, 70.8022],
  ['surat', 21.1702, 72.8311],
  ['unjha', 23.8037, 72.3905],
  ['vadodara', 22.3072, 73.1812],
  ['hyderabad', 17.385, 78.4867],
  ['warangal', 17.9689, 79.5941],
  ['guntur', 16.3067, 80.4365],
  ['vijayawada', 16.5062, 80.648],
  ['chennai', 13.0827, 80.2707],
  ['coimbatore', 11.0168, 76.9558],
  ['madurai', 9.9252, 78.1198],
  ['kochi', 9.9312, 76.2673],
  ['kolkata', 22.5726, 88.3639],
  ['siliguri', 26.7271, 88.3953],
  ['patna', 25.5941, 85.1376],
  ['ranchi', 23.3441, 85.3096],
  ['raipur', 21.2514, 81.6296],
  ['bhubaneswar', 20.2961, 85.8245],
  ['ludhiana', 30.901, 75.8573],
  ['amritsar', 31.634, 74.8723],
  ['jalandhar', 31.326, 75.5762],
  ['karnal', 29.6857, 76.9905],
  ['hisar', 29.1492, 75.7217],
  ['ambala', 30.3782, 76.7767],
  ['shimla', 31.1048, 77.1734],
  ['dehradun', 30.3165, 78.0322],
  ['guwahati', 26.1445, 91.7362]
];

const STATE_COORDS = {
  'andhra pradesh': [15.9129, 79.74],
  assam: [26.2006, 92.9376],
  bihar: [25.0961, 85.3131],
  chhattisgarh: [21.2787, 81.8661],
  delhi: [28.7041, 77.1025],
  'delhi ncr': [28.7041, 77.1025],
  goa: [15.2993, 74.124],
  gujarat: [22.2587, 71.1924],
  haryana: [29.0588, 76.0856],
  'himachal pradesh': [31.1048, 77.1734],
  jharkhand: [23.6102, 85.2799],
  karnataka: [15.3173, 75.7139],
  kerala: [10.8505, 76.2711],
  'madhya pradesh': [22.9734, 78.6569],
  maharashtra: [19.7515, 75.7139],
  odisha: [20.9517, 85.0985],
  punjab: [31.1471, 75.3412],
  rajasthan: [27.0238, 74.2179],
  'tamil nadu': [11.1271, 78.6569],
  telangana: [18.1124, 79.0193],
  'uttar pradesh': [26.8467, 80.9462],
  uttarakhand: [30.0668, 79.0193],
  'west bengal': [22.9868, 87.855],
  'jammu and kashmir': [33.7782, 76.5762]
};

function matchesKeyword(lowerText, keyword) {
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z])${escaped}(?:es|s)?([^a-z]|$)`).test(lowerText);
}

export function inferCropCategory(cropName) {
  const lower = String(cropName || '').toLowerCase().trim();
  if (!lower) return 'Other';
  for (const [category, keywords] of Object.entries(CATEGORY_KEYWORDS)) {
    if (keywords.some((kw) => matchesKeyword(lower, kw))) {
      return category;
    }
  }
  return 'Other';
}

export function haversineKm(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 10) / 10;
}

export function resolveMandiDistance(mandi, state, userLat, userLng) {
  if (
    userLat === null ||
    userLat === undefined ||
    userLng === null ||
    userLng === undefined ||
    String(userLat).trim() === '' ||
    String(userLng).trim() === ''
  ) {
    return { distance_km: null, distance_approx: false, distance_is_live: false };
  }
  const lat = Number(userLat);
  const lng = Number(userLng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return { distance_km: null, distance_approx: false, distance_is_live: false };
  }

  const mandiLower = String(mandi || '').toLowerCase();
  for (const [cityKey, cLat, cLng] of CITY_COORDS) {
    if (mandiLower.includes(cityKey)) {
      return {
        distance_km: haversineKm(lat, lng, cLat, cLng),
        distance_approx: false,
        distance_is_live: true
      };
    }
  }

  const stateLower = String(state || '').toLowerCase().trim();
  const stateCoord = STATE_COORDS[stateLower];
  if (stateCoord) {
    return {
      distance_km: haversineKm(lat, lng, stateCoord[0], stateCoord[1]),
      distance_approx: true,
      distance_is_live: true
    };
  }

  return { distance_km: null, distance_approx: false, distance_is_live: false };
}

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
  for (const alias of COMMODITY_ALIASES) {
    if (alias.match.some((m) => matchesKeyword(lower, m))) {
      return alias.name;
    }
  }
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
    category: inferCropCategory(record.commodity || crop),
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

export async function fetchAgmarknetLivePrices({ crop = '', state = '', limit = 100 } = {}) {
  const { apiKey, resourceId, configured } = getLiveMarketConfig();
  if (!configured) {
    const err = new Error(
      'Live mandi prices are temporarily unavailable right now. Please try again later.'
    );
    err.status = 503;
    throw err;
  }

  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 100));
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
      const err = new Error('Could not refresh live mandi prices right now. Please try again shortly.');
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
    const wrapped = new Error('Live mandi prices are taking longer than usual to load. Please try again shortly.');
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
