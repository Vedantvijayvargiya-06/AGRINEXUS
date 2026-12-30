import React, { useState, useEffect } from 'react';
import { useLanguage } from '../context/LanguageContext';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../utils/api';
import { fetchCurrentLocation, isGeolocationSupported } from '../utils/location';
import {
  TrendingUp,
  TrendingDown,
  Minus,
  RefreshCw,
  Edit3,
  MapPin,
  LocateFixed,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Search
} from 'lucide-react';

const MARKET_CATEGORIES = ['All', 'Vegetables', 'Fruits', 'Grains', 'Pulses', 'Oilseeds', 'Spices', 'Other'];

const CATEGORY_BADGE_STYLES = {
  Vegetables: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  Fruits: 'bg-orange-50 text-orange-700 border-orange-200',
  Grains: 'bg-amber-50 text-amber-800 border-amber-200',
  Pulses: 'bg-yellow-50 text-yellow-800 border-yellow-200',
  Oilseeds: 'bg-lime-50 text-lime-800 border-lime-200',
  Spices: 'bg-red-50 text-red-700 border-red-200',
  Other: 'bg-slate-100 text-slate-600 border-slate-200'
};

function getCropIcon(crop, category) {
  switch (crop) {
    case 'Tomato': return '🍅';
    case 'Onion': return '🧅';
    case 'Potato': return '🥔';
    case 'Cauliflower': return '🥦';
    case 'Mango': return '🥭';
    case 'Apple': return '🍎';
    case 'Banana': return '🍌';
    case 'Guava': return '🍐';
    case 'Wheat': return '🌾';
    case 'Rice': return '🍚';
    case 'Maize': return '🌽';
    case 'Bajra': return '🌾';
    case 'Chana': return '🫘';
    case 'Toor Dal': return '🥣';
    case 'Moong': return '🫛';
    case 'Masoor': return '🫘';
    case 'Soybean': return '🫘';
    case 'Mustard': return '🌼';
    case 'Groundnut': return '🥜';
    case 'Turmeric': return '🟡';
    case 'Chilli': return '🌶️';
    case 'Coriander': return '🌿';
    default:
      switch (category) {
        case 'Vegetables': return '🥬';
        case 'Fruits': return '🍎';
        case 'Grains': return '🌾';
        case 'Pulses': return '🫘';
        case 'Oilseeds': return '🥜';
        case 'Spices': return '🌶️';
        default: return '🌱';
      }
  }
}

export default function MarketIntelligenceView() {
  const { lang, t } = useLanguage();
  const { currentUser } = useAuth();
  const isAdminOrFpo = currentUser?.role === 'admin' || currentUser?.role === 'fpo_admin';

  const [prices, setPrices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [filterCrop, setFilterCrop] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [sortBy, setSortBy] = useState('price_desc');
  const [selectedForOverride, setSelectedForOverride] = useState(null);
  const [overrideValue, setOverrideValue] = useState('');
  const [overrideMsg, setOverrideMsg] = useState('');
  const [overrideError, setOverrideError] = useState('');
  const [submittingOverride, setSubmittingOverride] = useState(false);
  const [marketStatus, setMarketStatus] = useState(null);
  const [syncingLive, setSyncingLive] = useState(false);
  const [syncBanner, setSyncBanner] = useState(null); // { type: 'success' | 'info' | 'error', text: string }
  const [userCoords, setUserCoords] = useState(null); // { lat, lng, label }
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState('');

  const loadMarketStatus = async () => {
    try {
      const res = await apiFetch('/api/market/status');
      if (res.ok) {
        const statusData = await res.json();
        setMarketStatus(statusData);
      }
    } catch {
      // Non-blocking status check
    }
  };

  const loadPrices = async (coordsOverride = userCoords) => {
    setLoading(true);
    setLoadError('');
    try {
      const params = new URLSearchParams({ live_only: 'true' });
      if (
        coordsOverride &&
        Number.isFinite(coordsOverride.lat) &&
        Number.isFinite(coordsOverride.lng)
      ) {
        params.set('lat', String(coordsOverride.lat));
        params.set('lng', String(coordsOverride.lng));
      }
      const res = await apiFetch(`/api/market/prices?${params.toString()}`);
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || `Failed to load live mandi prices (${res.status})`);
      }
      const data = await res.json();
      setPrices(Array.isArray(data) ? data : []);
    } catch (err) {
      setLoadError(err.message || 'Unable to load live mandi price feeds.');
    } finally {
      setLoading(false);
    }
  };

  const handleDetectLocation = async ({ silent = false } = {}) => {
    if (!isGeolocationSupported()) {
      if (!silent) {
        setLocationError('Geolocation is not supported in this browser.');
      }
      return;
    }
    setLocating(true);
    if (!silent) setLocationError('');
    try {
      const detected = await fetchCurrentLocation({ lang });
      const coords = {
        lat: detected.lat,
        lng: detected.lng,
        label: detected.label || detected.locality
      };
      setUserCoords(coords);
      setLocationError('');
      await loadPrices(coords);
    } catch (err) {
      if (!silent) {
        setLocationError(err?.message || 'Unable to detect your GPS location.');
      }
    } finally {
      setLocating(false);
    }
  };

  const handleSyncLive = async () => {
    if (syncingLive) return;
    setSyncingLive(true);
    setSyncBanner(null);
    try {
      const res = await apiFetch('/api/market/sync-live', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ limit: 100 })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSyncBanner({
          type: res.status === 503 ? 'info' : 'error',
          text: data.detail || `Live sync unavailable (${res.status}).`
        });
        return;
      }
      setSyncBanner({
        type: 'success',
        text: data.message || `Synced ${data.synced_count || 0} live mandi prices.`
      });
      await Promise.all([loadPrices(userCoords), loadMarketStatus()]);
    } catch (err) {
      setSyncBanner({
        type: 'error',
        text: err.message || 'Unable to reach live mandi sync service.'
      });
    } finally {
      setSyncingLive(false);
    }
  };

  useEffect(() => {
    loadPrices(null);
    loadMarketStatus();
    if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'geolocation' })
        .then((status) => {
          if (status.state === 'granted') {
            handleDetectLocation({ silent: true });
          }
        })
        .catch(() => {
          // Permissions API not supported — user can click My Location button
        });
    }
  }, []);

  const handleOverrideSubmit = async (e) => {
    e.preventDefault();
    if (!selectedForOverride || submittingOverride) return;

    const parsed = parseFloat(overrideValue);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setOverrideError('Please enter a valid positive modal price (₹/kg).');
      return;
    }

    setOverrideError('');
    setOverrideMsg('');
    setSubmittingOverride(true);

    try {
      const res = await apiFetch('/api/market/override-price', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          market_price_id: selectedForOverride.id,
          new_modal_price: parsed
        })
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || `Price override failed (${res.status})`);
      }

      setOverrideMsg('Price updated and farmer recalculation alerts broadcasted!');
      setTimeout(() => {
        setSelectedForOverride(null);
        setOverrideMsg('');
        setSubmittingOverride(false);
        loadPrices();
      }, 900);
    } catch (err) {
      setOverrideError(err.message || 'Unable to override mandi rate.');
      setSubmittingOverride(false);
    }
  };

  const categoryCounts = MARKET_CATEGORIES.reduce((acc, cat) => {
    acc[cat] =
      cat === 'All'
        ? prices.length
        : prices.filter((p) => (p.category || 'Other') === cat).length;
    return acc;
  }, {});

  const filtered = prices
    .filter((p) => {
      if (selectedCategory !== 'All' && (p.category || 'Other') !== selectedCategory) {
        return false;
      }
      if (!filterCrop) return true;
      const q = filterCrop.toLowerCase();
      return (
        p.crop.toLowerCase().includes(q) ||
        (p.category || '').toLowerCase().includes(q) ||
        p.mandi.toLowerCase().includes(q) ||
        p.state.toLowerCase().includes(q)
      );
    })
    .slice()
    .sort((a, b) => {
      switch (sortBy) {
        case 'price_asc':
          return a.modal_price_per_kg - b.modal_price_per_kg;
        case 'distance_asc': {
          const da = a.distance_is_live && a.distance_km !== null ? a.distance_km : Number.POSITIVE_INFINITY;
          const db = b.distance_is_live && b.distance_km !== null ? b.distance_km : Number.POSITIVE_INFINITY;
          if (da !== db) return da - db;
          return b.modal_price_per_kg - a.modal_price_per_kg;
        }
        case 'arrivals_desc':
          return b.arrivals_tonnes - a.arrivals_tonnes;
        case 'price_desc':
        default:
          return b.modal_price_per_kg - a.modal_price_per_kg;
      }
    });

  const renderDistanceLabel = (p) => {
    if (p.distance_is_live && p.distance_km !== null && p.distance_km !== undefined) {
      return `${p.distance_approx ? '~' : ''}${p.distance_km} km from you`;
    }
    return 'Enable GPS for distance';
  };

  const renderCategoryBadge = (category) => {
    const label = category || 'Other';
    const cls = CATEGORY_BADGE_STYLES[label] || CATEGORY_BADGE_STYLES.Other;
    return (
      <span className={`px-1.5 py-0.5 rounded border text-[9px] font-bold shrink-0 ${cls}`}>
        {label}
      </span>
    );
  };

  const getTrendBadge = (trend, changePct) => {
    if (trend === 'rising') {
      return (
        <span className="px-2 py-0.5 bg-emerald-100 text-emerald-800 rounded-md text-xs font-bold flex items-center space-x-1">
          <TrendingUp className="w-3.5 h-3.5" />
          <span>+{changePct}%</span>
        </span>
      );
    } else if (trend === 'falling') {
      return (
        <span className="px-2 py-0.5 bg-red-100 text-red-800 rounded-md text-xs font-bold flex items-center space-x-1">
          <TrendingDown className="w-3.5 h-3.5" />
          <span>{changePct}%</span>
        </span>
      );
    }
    return (
      <span className="px-2 py-0.5 bg-slate-100 text-slate-700 rounded-md text-xs font-bold flex items-center space-x-1">
        <Minus className="w-3.5 h-3.5" />
        <span>Flat</span>
      </span>
    );
  };

  const renderSourceBadge = (p) => {
    const isOverride = p.source_type === 'admin_override' || p.is_manual_override;
    if (isOverride) {
      return (
        <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-100 text-amber-800">
          FPO Override
        </span>
      );
    }
    return (
      <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-emerald-100 text-emerald-800">
        Live Agmarknet
      </span>
    );
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-gradient-to-r from-slate-900 to-emerald-950 text-white p-4 sm:p-6 rounded-2xl shadow-md">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center space-x-2">
              <span className="p-2 bg-emerald-500/20 text-emerald-400 rounded-lg shrink-0">
                <TrendingUp className="w-5 h-5" />
              </span>
              <h2 className="text-lg sm:text-xl font-black tracking-tight">{t('market_title')}</h2>
            </div>
            <p className="text-xs text-slate-300 max-w-2xl">{t('market_subtitle')}</p>
          </div>

          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 w-full md:w-auto">
            <input
              type="text"
              placeholder="Search crop or mandi..."
              value={filterCrop}
              onChange={(e) => setFilterCrop(e.target.value)}
              aria-label="Filter mandi prices by crop or mandi"
              className="flex-1 min-w-[140px] md:w-48 px-3 py-2 sm:py-1.5 bg-white/10 text-white placeholder:text-slate-400 border border-white/20 rounded-xl text-xs focus:outline-none focus:bg-white/20"
            />
            <select
              aria-label="Sort mandi prices"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              className="px-2.5 py-2 sm:py-1.5 bg-white/10 text-white border border-white/20 rounded-xl text-xs font-semibold focus:outline-none focus:bg-slate-800 shrink-0"
            >
              <option value="price_desc" className="text-slate-900">Price: High → Low</option>
              <option value="price_asc" className="text-slate-900">Price: Low → High</option>
              <option value="distance_asc" className="text-slate-900">Nearest Distance</option>
              <option value="arrivals_desc" className="text-slate-900">Highest Arrivals</option>
            </select>
            <button
              type="button"
              onClick={() => handleDetectLocation({ silent: false })}
              disabled={locating}
              className="px-3 py-2 sm:py-1.5 bg-white/15 hover:bg-white/25 disabled:opacity-60 rounded-xl text-white text-xs font-bold inline-flex items-center space-x-1.5 shrink-0 transition-colors"
              title="Use my GPS location to compute mandi distances"
            >
              {locating ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <LocateFixed className="w-3.5 h-3.5 text-emerald-300" />
              )}
              <span>{locating ? 'Locating...' : userCoords ? 'Update GPS' : 'My Location'}</span>
            </button>
            <button
              type="button"
              onClick={handleSyncLive}
              disabled={syncingLive}
              className="px-3 py-2 sm:py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 rounded-xl text-white text-xs font-bold inline-flex items-center space-x-1.5 shrink-0 transition-colors"
              title="Sync Live Prices from Agmarknet (data.gov.in)"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingLive ? 'animate-spin' : ''}`} />
              <span>{syncingLive ? 'Syncing...' : 'Sync Live'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                loadPrices(userCoords);
                loadMarketStatus();
              }}
              className="p-2 bg-white/10 hover:bg-white/20 rounded-xl text-white transition-colors shrink-0"
              title="Refresh Live Feeds"
              aria-label="Refresh Live Feeds"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
        </div>

        {(marketStatus || userCoords) && (
          <div className="mt-3 pt-3 border-t border-white/10 flex flex-wrap items-center gap-2 text-[11px] text-slate-200">
            {marketStatus && (
              <>
                <span className="font-semibold">
                  Source: {marketStatus.provider}
                </span>
                <span className="px-2 py-0.5 rounded bg-white/10 text-emerald-300 font-bold">
                  Live: {marketStatus.live_count}
                </span>
                <span className="px-2 py-0.5 rounded bg-white/10 text-amber-300 font-bold">
                  FPO Override: {marketStatus.override_count}
                </span>
                {marketStatus.last_live_sync && (
                  <span className="text-slate-300">
                    Last sync: {new Date(marketStatus.last_live_sync).toLocaleString()}
                  </span>
                )}
              </>
            )}
            {userCoords && (
              <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-200 font-semibold inline-flex items-center gap-1">
                <MapPin className="w-3 h-3" />
                <span>Your Location: {userCoords.label}</span>
              </span>
            )}
          </div>
        )}
      </div>

      {/* Category Distribution Bar */}
      <div className="flex flex-wrap items-center gap-2">
        {MARKET_CATEGORIES.map((cat) => {
          const isActive = selectedCategory === cat;
          const count = categoryCounts[cat] || 0;
          return (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all inline-flex items-center gap-1.5 ${
                isActive
                  ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                  : 'bg-white text-slate-700 border-slate-200 hover:border-emerald-300 hover:bg-emerald-50/50'
              }`}
            >
              <span>{cat}</span>
              <span
                className={`px-1.5 py-0.5 rounded-md text-[10px] font-black ${
                  isActive ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'
                }`}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {locationError && (
        <div className="p-3 bg-amber-50 border border-amber-200 text-amber-900 rounded-2xl flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center space-x-2">
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
            <span className="font-semibold">{locationError}</span>
          </div>
          <button
            type="button"
            onClick={() => setLocationError('')}
            className="text-[11px] font-bold underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {syncBanner && (
        <div
          className={`p-3.5 rounded-2xl border flex items-start justify-between gap-3 text-xs ${
            syncBanner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : syncBanner.type === 'info'
              ? 'bg-amber-50 border-amber-200 text-amber-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <div className="flex items-start space-x-2">
            {syncBanner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className={`w-4 h-4 shrink-0 mt-0.5 ${syncBanner.type === 'info' ? 'text-amber-600' : 'text-red-600'}`} />
            )}
            <span className="font-semibold">{syncBanner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setSyncBanner(null)}
            className="text-[11px] font-bold underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {loadError && (
        <div className="p-4 bg-red-50 border border-red-200 text-red-900 rounded-2xl flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center space-x-2">
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
            <span className="font-semibold">{loadError}</span>
          </div>
          <button
            type="button"
            onClick={loadPrices}
            className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-lg font-bold shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* Override Price Modal (Admin / FPO Admin only) */}
      {selectedForOverride && isAdminOrFpo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/50 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full p-4 sm:p-5 space-y-4 animate-in fade-in zoom-in-95">
            <h3 className="text-base font-bold text-slate-900 flex items-center space-x-2">
              <Edit3 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{t('override_price')}</span>
            </h3>
            <p className="text-xs text-slate-500">
              Update modal rate for <strong>{selectedForOverride.crop}</strong> at{' '}
              <strong>{selectedForOverride.mandi}</strong>.
            </p>

            {overrideError && (
              <div className="p-3 bg-red-50 border border-red-200 text-red-800 rounded-xl text-xs font-semibold flex items-center space-x-1.5">
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                <span>{overrideError}</span>
              </div>
            )}

            {overrideMsg && (
              <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl text-xs font-semibold flex items-center space-x-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>{overrideMsg}</span>
              </div>
            )}

            <form onSubmit={handleOverrideSubmit} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  New Modal Price (₹/kg)
                </label>
                <input
                  type="number"
                  step="0.5"
                  min="1"
                  required
                  value={overrideValue}
                  onChange={(e) => setOverrideValue(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-bold text-slate-900 focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedForOverride(null);
                    setOverrideError('');
                    setOverrideMsg('');
                  }}
                  className="w-full sm:w-auto px-3 py-2 sm:py-1.5 border border-slate-300 rounded-lg text-xs font-semibold text-slate-700 text-center"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingOverride}
                  className="w-full sm:w-auto px-4 py-2 sm:py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-lg text-xs font-bold text-center"
                >
                  {submittingOverride ? 'Broadcasting...' : 'Broadcast Update'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Mobile & Tablet Market Cards (< lg) */}
      <div className="lg:hidden grid grid-cols-1 md:grid-cols-2 gap-3">
        {loading ? (
          <div className="md:col-span-2 bg-white rounded-2xl border border-slate-200 p-8 text-center text-slate-400 text-xs">
            Loading daily mandi price feeds...
          </div>
        ) : prices.length === 0 ? (
          <div className="md:col-span-2 bg-white rounded-2xl border border-slate-200 p-8 text-center text-slate-600 text-xs space-y-2">
            <AlertCircle className="w-6 h-6 mx-auto text-amber-500" />
            <p className="font-bold text-slate-800">No Live Mandi Prices Synced Yet</p>
            <p className="max-w-md mx-auto text-slate-500">
              Demo feed has been removed so only original Agmarknet (data.gov.in) live prices and FPO overrides appear here. Ensure <code className="font-mono bg-slate-100 px-1 rounded">DATA_GOV_API_KEY</code> is configured on the server, then click <strong>Sync Live</strong>.
            </p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="md:col-span-2 bg-white rounded-2xl border border-slate-200 p-8 text-center text-slate-500 text-xs space-y-2">
            <Search className="w-6 h-6 mx-auto text-slate-400" />
            <p className="font-semibold">
              No live mandi feeds match {selectedCategory !== 'All' ? `category "${selectedCategory}"` : ''}{filterCrop ? ` and "${filterCrop}"` : ''}.
            </p>
          </div>
        ) : (
          filtered.map((p) => (
            <div
              key={p.id}
              className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 space-y-3 flex flex-col justify-between"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-lg shrink-0">{getCropIcon(p.crop, p.category)}</span>
                    <h3 className="font-bold text-slate-900 text-sm truncate">{p.crop}</h3>
                    {renderCategoryBadge(p.category)}
                  </div>
                  <p className="text-xs text-slate-600 flex items-start space-x-1 mt-1">
                    <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                    <span className="break-words">
                      {p.mandi} • {p.state}
                    </span>
                  </p>
                  <p className={`text-[11px] font-semibold mt-0.5 ${p.distance_is_live ? 'text-emerald-700' : 'text-slate-400'}`}>
                    {renderDistanceLabel(p)}
                  </p>
                </div>
                <div className="shrink-0">{getTrendBadge(p.trend, p.price_change_pct)}</div>
              </div>

              <div className="grid grid-cols-2 gap-2 bg-slate-50 p-2.5 rounded-xl text-xs">
                <div className="min-w-0">
                  <span className="text-[10px] text-slate-400 uppercase font-semibold block">
                    {t('modal_price')}
                  </span>
                  <div className="flex flex-wrap items-center gap-1 mt-0.5">
                    <span className="font-black text-slate-900 text-base">
                      ₹{p.modal_price_per_kg.toFixed(2)}
                    </span>
                    {renderSourceBadge(p)}
                  </div>
                </div>
                <div className="min-w-0">
                  <span className="text-[10px] text-slate-400 uppercase font-semibold block">
                    {t('range_price')}
                  </span>
                  <span className="font-semibold text-slate-700 block mt-0.5">
                    ₹{p.min_price_per_kg} - ₹{p.max_price_per_kg}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <span className="text-xs text-slate-600">
                  {t('arrivals')}:{' '}
                  <strong className="text-slate-800">{p.arrivals_tonnes} Tonnes</strong>
                </span>
                {isAdminOrFpo && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedForOverride(p);
                      setOverrideValue(p.modal_price_per_kg.toString());
                      setOverrideError('');
                      setOverrideMsg('');
                    }}
                    className="px-3 py-1.5 text-xs border border-slate-200 hover:border-slate-300 hover:bg-slate-100 rounded-lg font-semibold text-slate-700"
                  >
                    Override
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>

      {/* Desktop Market Prices Table (>= lg) */}
      <div className="hidden lg:block bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto w-full">
          <table className="w-full text-left text-xs lg:text-sm">
            <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 font-semibold text-[11px] uppercase tracking-wider">
              <tr>
                <th className="p-3 lg:p-4 whitespace-nowrap">Crop</th>
                <th className="p-3 lg:p-4 whitespace-nowrap">{t('mandi_name')}</th>
                <th className="p-3 lg:p-4 whitespace-nowrap">{t('modal_price')}</th>
                <th className="p-3 lg:p-4 whitespace-nowrap">{t('range_price')}</th>
                <th className="p-3 lg:p-4 whitespace-nowrap">{t('trend')}</th>
                <th className="p-3 lg:p-4 whitespace-nowrap">{t('arrivals')}</th>
                {isAdminOrFpo && (
                  <th className="p-3 lg:p-4 text-right whitespace-nowrap">Action</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-medium">
              {loading ? (
                <tr>
                  <td colSpan={isAdminOrFpo ? 7 : 6} className="p-8 text-center text-slate-400">
                    Loading daily mandi price feeds...
                  </td>
                </tr>
              ) : prices.length === 0 ? (
                <tr>
                  <td colSpan={isAdminOrFpo ? 7 : 6} className="p-10 text-center text-slate-600 space-y-2">
                    <p className="font-bold text-slate-800 text-sm">No Live Mandi Prices Synced Yet</p>
                    <p className="text-xs text-slate-500 max-w-lg mx-auto">
                      Demo feed has been removed so only original Agmarknet (data.gov.in) live prices and FPO overrides appear here. Ensure <code className="font-mono bg-slate-100 px-1 rounded">DATA_GOV_API_KEY</code> is configured on the server, then click <strong>Sync Live</strong>.
                    </p>
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={isAdminOrFpo ? 7 : 6} className="p-8 text-center text-slate-500">
                    No live mandi feeds match {selectedCategory !== 'All' ? `category "${selectedCategory}"` : ''}{filterCrop ? ` and "${filterCrop}"` : ''}.
                  </td>
                </tr>
              ) : (
                filtered.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="p-3 lg:p-4 font-bold text-slate-900 whitespace-nowrap">
                      <div className="flex items-center space-x-2">
                        <span>{getCropIcon(p.crop, p.category)}</span>
                        <span>{p.crop}</span>
                        {renderCategoryBadge(p.category)}
                      </div>
                    </td>
                    <td className="p-3 lg:p-4 text-slate-700">
                      <div className="flex items-center space-x-1">
                        <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span>{p.mandi}</span>
                      </div>
                      <span className="text-[10px] text-slate-500 block">
                        {p.state} •{' '}
                        <strong className={p.distance_is_live ? 'text-emerald-700' : 'text-slate-400 font-normal'}>
                          {renderDistanceLabel(p)}
                        </strong>
                      </span>
                    </td>
                    <td className="p-3 lg:p-4 font-black text-slate-900 text-sm lg:text-base whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <span>₹{p.modal_price_per_kg.toFixed(2)}</span>
                        {renderSourceBadge(p)}
                      </div>
                    </td>
                    <td className="p-3 lg:p-4 text-slate-600 whitespace-nowrap">
                      ₹{p.min_price_per_kg} - ₹{p.max_price_per_kg}
                    </td>
                    <td className="p-3 lg:p-4 whitespace-nowrap">
                      {getTrendBadge(p.trend, p.price_change_pct)}
                    </td>
                    <td className="p-3 lg:p-4 text-slate-700 whitespace-nowrap">
                      {p.arrivals_tonnes} Tonnes
                    </td>
                    {isAdminOrFpo && (
                      <td className="p-3 lg:p-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedForOverride(p);
                            setOverrideValue(p.modal_price_per_kg.toString());
                            setOverrideError('');
                            setOverrideMsg('');
                          }}
                          className="px-2.5 py-1.5 text-xs border border-slate-200 hover:border-slate-300 hover:bg-slate-100 rounded-lg font-semibold text-slate-700"
                        >
                          Override
                        </button>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
