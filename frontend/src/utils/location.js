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

  try {
    const res = await apiFetch(
      `/api/location/reverse?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`
    );
    if (res.ok) {
      const data = await res.json();
      if (data && data.locality) {
        return {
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
    // Offline or reverse-geocoding unavailable — fall back cleanly to GPS coordinates
  }

  return {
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
  const res = await apiFetch(`/api/location/weather?locality=${encodeURIComponent(query)}`);
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(
      errData.detail ||
        (lang === 'hi'
          ? 'उस क्षेत्र का लाइव तापमान नहीं मिल सका।'
          : 'Could not fetch live temperature for this location.')
    );
  }
  const data = await res.json();
  if (typeof data?.temperature_c !== 'number' || !Number.isFinite(data.temperature_c)) {
    throw new Error(
      lang === 'hi'
        ? 'इस लोकेशन का लाइव तापमान अभी उपलब्ध नहीं है। मैनुअल चुनें।'
        : 'Live temperature is unavailable for this area right now. Switch to Manual.'
    );
  }
  return {
    locality: data.locality || query,
    label: data.label || query,
    temperature_c: data.temperature_c,
    weather_source: data.weather_source || 'open_meteo'
  };
}
