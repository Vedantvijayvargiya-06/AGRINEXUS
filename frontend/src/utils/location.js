import { apiFetch } from './api';

export function isGeolocationSupported() {
  return typeof navigator !== 'undefined' && Boolean(navigator.geolocation);
}

function getFriendlyGeoError(err, lang = 'en') {
  const isHi = lang === 'hi';
  const code = err?.code;
  if (code === 1) {
    return isHi
      ? 'लोकेशन अनुमति बंद है। ब्राउज़र में लोकेशन Allow करें या हाथ से लिखें।'
      : 'Location permission denied. Allow location access in your browser or enter it manually.';
  }
  if (code === 2) {
    return isHi
      ? 'डिवाइस से लोकेशन उपलब्ध नहीं हो सकी। कृपया हाथ से दर्ज करें।'
      : 'Location is currently unavailable on this device. Please enter it manually.';
  }
  if (code === 3) {
    return isHi
      ? 'लोकेशन मिलने में समय लग गया। दोबारा प्रयास करें या हाथ से दर्ज करें।'
      : 'Location request timed out. Please retry or enter it manually.';
  }
  return isHi
    ? 'लोकेशन प्राप्त नहीं हो सकी। कृपया हाथ से दर्ज करें।'
    : 'Unable to fetch location. Please enter it manually.';
}

async function fetchOpenMeteoDirect(lat, lng) {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);
    try {
      const url = new URL('https://api.open-meteo.com/v1/forecast');
      url.searchParams.set('latitude', String(lat));
      url.searchParams.set('longitude', String(lng));
      url.searchParams.set('current', 'temperature_2m');
      const res = await fetch(url.toString(), { signal: controller.signal });
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      const raw = data?.current?.temperature_2m;
      const parsed = Number(raw);
      if (raw === null || raw === undefined || !Number.isFinite(parsed)) return null;
      if (parsed < -20 || parsed > 65) return null;
      return Math.round(parsed * 10) / 10;
    } finally {
      clearTimeout(timeoutId);
    }
  } catch {
    return null;
  }
}

async function fetchGeocodeOpenMeteoDirect(name) {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);
    try {
      const url = new URL('https://geocoding-api.open-meteo.com/v1/search');
      url.searchParams.set('name', name);
      url.searchParams.set('count', '1');
      url.searchParams.set('language', 'en');
      url.searchParams.set('format', 'json');
      const res = await fetch(url.toString(), { signal: controller.signal });
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      const first = Array.isArray(data?.results) ? data.results[0] : null;
      const lat = Number(first?.latitude);
      const lng = Number(first?.longitude);
      if (!first || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
      return {
        locality: String(first.name || name).trim(),
        label: [first.name, first.admin1].filter(Boolean).join(', ') || name,
        lat,
        lng
      };
    } finally {
      clearTimeout(timeoutId);
    }
  } catch {
    return null;
  }
}

export async function fetchCurrentLocation({ lang = 'en', timeoutMs = 10000 } = {}) {
  if (!isGeolocationSupported()) {
    throw new Error(
      lang === 'hi'
        ? 'इस ब्राउज़र में लोकेशन एक्सेस सपोर्ट नहीं है।'
        : 'Geolocation is not supported in this browser.'
    );
  }

  const position = await new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: false,
      timeout: timeoutMs,
      maximumAge: 60000
    });
  }).catch((err) => {
    throw new Error(getFriendlyGeoError(err, lang));
  });

  const lat = Number(position.coords.latitude);
  const lng = Number(position.coords.longitude);
  const latFixed = lat.toFixed(4);
  const lngFixed = lng.toFixed(4);

  let result = {
    locality: `${latFixed}, ${lngFixed}`,
    label: `GPS (${latFixed}, ${lngFixed})`,
    location: `GPS (${latFixed}, ${lngFixed})`,
    district: '',
    state: '',
    lat: Number(latFixed),
    lng: Number(lngFixed),
    source: 'coordinates_fallback',
    temperature_c: null,
    weather_source: null
  };

  try {
    const res = await apiFetch(
      `/api/location/reverse?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`
    );
    if (res.ok) {
      const data = await res.json();
      if (data && data.locality) {
        result = {
          locality: data.locality,
          label: data.label || data.locality,
          location: data.location || `${data.locality} Farm Gate`,
          district: data.district || '',
          state: data.state || '',
          lat: data.lat ?? Number(latFixed),
          lng: data.lng ?? Number(lngFixed),
          source: data.source || 'nominatim',
          temperature_c:
            typeof data.temperature_c === 'number' && Number.isFinite(data.temperature_c)
              ? data.temperature_c
              : null,
          weather_source: data.weather_source || null
        };
      }
    }
  } catch {
    // Offline or reverse-geocoding unavailable — keep GPS coordinates fallback
  }

  // Fallback directly from the user's browser IP if server cloud IP was rate-limited by Open-Meteo
  if (result.temperature_c === null) {
    const directTemp = await fetchOpenMeteoDirect(lat, lng);
    if (directTemp !== null) {
      result.temperature_c = directTemp;
      result.weather_source = 'open_meteo_browser';
    }
  }

  return result;
}

export async function fetchTemperatureForLocality(locality, { lang = 'en' } = {}) {
  const query = String(locality || '').trim();
  if (query.length < 2) {
    throw new Error(
      lang === 'hi'
        ? 'पहले कम से कम 2 अक्षर का शहर या गांव का नाम लिखें।'
        : 'Enter a locality name (at least 2 characters) first.'
    );
  }

  const searchName = query.split(',')[0].trim();
  let resolved = null;

  try {
    const res = await apiFetch(`/api/location/weather?locality=${encodeURIComponent(query)}`);
    if (res.ok) {
      const data = await res.json();
      if (data && typeof data === 'object') {
        resolved = {
          locality: data.locality || searchName,
          label: data.label || query,
          lat: typeof data.lat === 'number' && Number.isFinite(data.lat) ? data.lat : null,
          lng: typeof data.lng === 'number' && Number.isFinite(data.lng) ? data.lng : null,
          temperature_c:
            typeof data.temperature_c === 'number' && Number.isFinite(data.temperature_c)
              ? data.temperature_c
              : null,
          weather_source: data.weather_source || null
        };
      }
    }
  } catch {
    // Fall through to direct browser lookup
  }

  if (resolved && resolved.temperature_c !== null) {
    return resolved;
  }

  // Browser-direct Open-Meteo fallback avoids Render shared-IP rate limiting
  let lat = resolved?.lat ?? null;
  let lng = resolved?.lng ?? null;
  let finalLocality = resolved?.locality || searchName;
  let finalLabel = resolved?.label || query;

  if (lat === null || lng === null) {
    const geo = await fetchGeocodeOpenMeteoDirect(searchName);
    if (geo) {
      lat = geo.lat;
      lng = geo.lng;
      finalLocality = geo.locality;
      finalLabel = geo.label;
    }
  }

  if (lat !== null && lng !== null) {
    const directTemp = await fetchOpenMeteoDirect(lat, lng);
    if (directTemp !== null) {
      return {
        locality: finalLocality,
        label: finalLabel,
        temperature_c: directTemp,
        weather_source: 'open_meteo_browser'
      };
    }
  }

  throw new Error(
    lang === 'hi'
      ? 'इस लोकेशन का लाइव तापमान अभी उपलब्ध नहीं है। मैनुअल चुनें।'
      : 'Live temperature is unavailable for this area right now. Switch to Manual.'
  );
}
