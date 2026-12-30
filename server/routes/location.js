import { Router } from 'express';
import { HttpError, checkRateLimit } from '../security.js';

const router = Router();

const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_CACHE_ENTRIES = 500;
const NOMINATIM_REVERSE_URL = 'https://nominatim.openstreetmap.org/reverse';
const OPEN_METEO_URL = 'https://api.open-meteo.com/v1/forecast';
const OPEN_METEO_GEOCODE_URL = 'https://geocoding-api.open-meteo.com/v1/search';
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

export function formatReverseGeocodeResult(data, lat, lng, temperatureC = null, weatherSource = 'open_meteo') {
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

  const hasValidTemp =
    typeof temperatureC === 'number' &&
    Number.isFinite(temperatureC) &&
    temperatureC >= -20 &&
    temperatureC <= 65;

  return {
    locality,
    district: district.slice(0, 100),
    state: state.slice(0, 100),
    label,
    location,
    lat: Number(latFixed),
    lng: Number(lngFixed),
    source: parts.length > 0 ? 'nominatim' : 'coordinates_fallback',
    temperature_c: hasValidTemp ? Math.round(temperatureC * 10) / 10 : null,
    weather_source: hasValidTemp ? (weatherSource || 'open_meteo') : null
  };
}

async function fetchNominatim(lat, lng, signal) {
  const url = new URL(NOMINATIM_REVERSE_URL);
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('lat', String(lat));
  url.searchParams.set('lon', String(lng));
  url.searchParams.set('zoom', '14');
  url.searchParams.set('accept-language', 'en');

  const upstream = await fetch(url.toString(), {
    signal,
    headers: {
      Accept: 'application/json',
      'User-Agent': 'AgriNexus-PostHarvest-Platform/1.0'
    }
  });
  if (!upstream.ok) return null;
  const data = await upstream.json().catch(() => null);
  return data && typeof data === 'object' ? data : null;
}

async function fetchOpenMeteoTemperature(lat, lng, signal) {
  const url = new URL(OPEN_METEO_URL);
  url.searchParams.set('latitude', String(lat));
  url.searchParams.set('longitude', String(lng));
  url.searchParams.set('current', 'temperature_2m');

  const upstream = await fetch(url.toString(), {
    signal,
    headers: { Accept: 'application/json' }
  });
  if (!upstream.ok) return null;
  const data = await upstream.json().catch(() => null);
  const rawTemp = data?.current?.temperature_2m;
  const parsed = Number(rawTemp);
  if (rawTemp === null || rawTemp === undefined || !Number.isFinite(parsed)) {
    return null;
  }
  return { temperatureC: parsed, source: 'open_meteo' };
}

async function fetchWttrTemperature(lat, lng, signal) {
  const url = `https://wttr.in/${encodeURIComponent(`${lat.toFixed(4)},${lng.toFixed(4)}`)}?format=j1`;
  const upstream = await fetch(url, {
    signal,
    headers: {
      Accept: 'application/json',
      'User-Agent': 'AgriNexus-PostHarvest-Platform/1.0'
    }
  });
  if (!upstream.ok) return null;
  const data = await upstream.json().catch(() => null);
  const rawTemp = data?.current_condition?.[0]?.temp_C;
  const parsed = Number(rawTemp);
  if (rawTemp === null || rawTemp === undefined || !Number.isFinite(parsed)) {
    return null;
  }
  return { temperatureC: parsed, source: 'wttr_in' };
}

async function fetchLiveTemperature(lat, lng, signal) {
  try {
    const primary = await fetchOpenMeteoTemperature(lat, lng, signal);
    if (primary) return primary;
  } catch {
    // Fall back to wttr.in when Open-Meteo times out or rate-limits cloud IP
  }
  try {
    const backup = await fetchWttrTemperature(lat, lng, signal);
    if (backup) return backup;
  } catch {
    // Return null honestly if both weather providers are unreachable
  }
  return { temperatureC: null, source: null };
}

async function fetchOpenMeteoGeocode(name, signal) {
  const url = new URL(OPEN_METEO_GEOCODE_URL);
  url.searchParams.set('name', name);
  url.searchParams.set('count', '1');
  url.searchParams.set('language', 'en');
  url.searchParams.set('format', 'json');

  const upstream = await fetch(url.toString(), {
    signal,
    headers: { Accept: 'application/json' }
  });
  if (!upstream.ok) return null;
  const data = await upstream.json().catch(() => null);
  const first = Array.isArray(data?.results) ? data.results[0] : null;
  if (!first || !Number.isFinite(Number(first.latitude)) || !Number.isFinite(Number(first.longitude))) {
    return null;
  }
  return {
    name: String(first.name || name).trim(),
    admin1: String(first.admin1 || '').trim(),
    lat: Number(first.latitude),
    lng: Number(first.longitude)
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

    const cacheKey = `rev:${lat.toFixed(3)},${lng.toFixed(3)}`;
    const cached = reverseCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return res.json(cached.value);
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 6000);
    let geoData = null;
    let weatherResult = { temperatureC: null, source: null };

    try {
      const [geoRes, tempRes] = await Promise.allSettled([
        fetchNominatim(lat, lng, controller.signal),
        fetchLiveTemperature(lat, lng, controller.signal)
      ]);
      if (geoRes.status === 'fulfilled') geoData = geoRes.value;
      if (tempRes.status === 'fulfilled' && tempRes.value) weatherResult = tempRes.value;
    } finally {
      clearTimeout(timeoutId);
    }

    const payload = formatReverseGeocodeResult(
      geoData,
      lat,
      lng,
      weatherResult.temperatureC,
      weatherResult.source
    );
    if (payload.weather_source !== null) {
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

router.get('/weather', async (req, res, next) => {
  try {
    const clientIp = req.ip || 'unknown';
    checkRateLimit(`location_weather:${clientIp}`, 20, 60);

    const rawLocality = String(req.query?.locality || req.query?.city || '').trim();
    if (rawLocality.length < 2 || rawLocality.length > 100) {
      throw new HttpError(400, 'Please provide a valid locality name (2 to 100 characters).');
    }

    const searchName = rawLocality.split(',')[0].trim().slice(0, 80);
    const cacheKey = `wx:${searchName.toLowerCase()}`;
    const cached = reverseCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return res.json(cached.value);
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 6000);
    let place = null;
    let weatherResult = { temperatureC: null, source: null };

    try {
      place = await fetchOpenMeteoGeocode(searchName, controller.signal);
      if (place) {
        weatherResult = await fetchLiveTemperature(place.lat, place.lng, controller.signal);
      }
    } catch {
      // Upstream failure falls through to honest null temperature response
    } finally {
      clearTimeout(timeoutId);
    }

    const hasValidTemp =
      typeof weatherResult.temperatureC === 'number' &&
      Number.isFinite(weatherResult.temperatureC) &&
      weatherResult.temperatureC >= -20 &&
      weatherResult.temperatureC <= 65;

    const payload = {
      locality: place?.name || searchName,
      label: place
        ? [place.name, place.admin1].filter(Boolean).join(', ').slice(0, 120)
        : rawLocality,
      lat: place ? Number(place.lat.toFixed(4)) : null,
      lng: place ? Number(place.lng.toFixed(4)) : null,
      temperature_c: hasValidTemp ? Math.round(weatherResult.temperatureC * 10) / 10 : null,
      weather_source: hasValidTemp ? weatherResult.source : null
    };

    if (hasValidTemp) {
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
