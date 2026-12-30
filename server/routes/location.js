import { Router } from 'express';
import { HttpError, checkRateLimit } from '../security.js';

const router = Router();

const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_CACHE_ENTRIES = 500;
const NOMINATIM_REVERSE_URL = 'https://nominatim.openstreetmap.org/reverse';
const reverseCache = new Map();

function pruneCache() {
  const now = Date.now();
  for (const [key, entry] of reverseCache.entries()) {
    if (!entry || entry.expiresAt <= now) {
      reverseCache.delete(key);
    }
  }
  while (reverseCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = reverseCache.keys().next().value;
    if (!oldestKey) break;
    reverseCache.delete(oldestKey);
  }
}

export function formatReverseGeocodeResult(data, lat, lng) {
  const addr = data && typeof data.address === 'object' ? data.address : {};
  const primaryArea = String(
    addr.village ||
      addr.hamlet ||
      addr.town ||
      addr.city_district ||
      addr.suburb ||
      addr.city ||
      addr.county ||
      addr.state_district ||
      ''
  ).trim();
  const district = String(addr.state_district || addr.county || addr.city || '').trim();
  const state = String(addr.state || '').trim();

  const parts = [];
  if (primaryArea) parts.push(primaryArea);
  if (district && !parts.some((p) => p.toLowerCase() === district.toLowerCase())) {
    parts.push(district);
  }
  if (state && !parts.some((p) => p.toLowerCase() === state.toLowerCase())) {
    parts.push(state);
  }

  const latFixed = lat.toFixed(4);
  const lngFixed = lng.toFixed(4);
  const label = parts.length > 0 ? parts.join(', ').slice(0, 120) : `GPS (${latFixed}, ${lngFixed})`;
  const locality = (primaryArea || district || state || `${latFixed}, ${lngFixed}`).slice(0, 100);
  const location = parts.length > 0
    ? `${parts.slice(0, 2).join(', ')} Farm Gate`.slice(0, 160)
    : `GPS (${latFixed}, ${lngFixed})`;

  return {
    locality,
    district: district.slice(0, 100),
    state: state.slice(0, 100),
    label,
    location,
    lat: Number(latFixed),
    lng: Number(lngFixed),
    source: parts.length > 0 ? 'nominatim' : 'coordinates_fallback'
  };
}

export function resetLocationCache() {
  reverseCache.clear();
}

router.get('/reverse', async (req, res, next) => {
  try {
    const clientIp = req.ip || 'unknown';
    checkRateLimit(`location_reverse:${clientIp}`, 20, 60);

    const rawLat = req.query?.lat;
    const rawLng = req.query?.lng;
    const lat = Number(rawLat);
    const lng = Number(rawLng);

    if (
      rawLat === undefined ||
      rawLng === undefined ||
      String(rawLat).trim() === '' ||
      String(rawLng).trim() === '' ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      throw new HttpError(400, 'Valid latitude (-90 to 90) and longitude (-180 to 180) are required.');
    }

    const cacheKey = `${lat.toFixed(3)},${lng.toFixed(3)}`;
    const cached = reverseCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return res.json(cached.value);
    }

    let payload = null;
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 6000);
      try {
        const url = new URL(NOMINATIM_REVERSE_URL);
        url.searchParams.set('format', 'jsonv2');
        url.searchParams.set('lat', String(lat));
        url.searchParams.set('lon', String(lng));
        url.searchParams.set('zoom', '14');
        url.searchParams.set('accept-language', 'en');

        const upstream = await fetch(url.toString(), {
          signal: controller.signal,
          headers: {
            Accept: 'application/json',
            'User-Agent': 'AgriNexus-PostHarvest-Platform/1.0'
          }
        });

        if (upstream.ok) {
          const data = await upstream.json().catch(() => null);
          if (data && typeof data === 'object') {
            payload = formatReverseGeocodeResult(data, lat, lng);
          }
        }
      } finally {
        clearTimeout(timeoutId);
      }
    } catch {
      // Upstream timeout/network error falls through to honest coordinates fallback
    }

    if (!payload) {
      payload = formatReverseGeocodeResult(null, lat, lng);
    } else {
      pruneCache();
      reverseCache.set(cacheKey, {
        value: payload,
        expiresAt: Date.now() + CACHE_TTL_MS
      });
    }

    return res.json(payload);
  } catch (err) {
    next(err);
  }
});

export default router;
