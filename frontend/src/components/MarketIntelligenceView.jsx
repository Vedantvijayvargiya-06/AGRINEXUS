import React, { useState, useEffect, useMemo } from 'react';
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
  Search,
  Sparkles,
  Store
} from 'lucide-react';

const MARKET_CATEGORIES = ['All', 'Vegetables', 'Fruits', 'Grains', 'Pulses', 'Oilseeds', 'Spices', 'Other'];

const CATEGORY_LABELS_HI = {
  All: 'सभी',
  Vegetables: 'सब्ज़ियाँ',
  Fruits: 'फल',
  Grains: 'अनाज',
  Pulses: 'दालें',
  Oilseeds: 'तिलहन',
  Spices: 'मसाले',
  Other: 'अन्य'
};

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

export function scoreBestMatchMandis(items) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const hasAnyLiveDistance = items.some(
    (p) => p.distance_is_live && p.distance_km !== null && p.distance_km !== undefined
  );
  if (!hasAnyLiveDistance) {
    return items
      .slice()
      .sort((a, b) => b.modal_price_per_kg - a.modal_price_per_kg)
      .map((p) => ({ ...p, _match_score: null, _is_top_pick: false }));
  }

  // Group min/max price per crop so comparing different harvests stays fair
  const cropRanges = new Map();
  for (const p of items) {
    const key = String(p.crop || '').toLowerCase();
    const prev = cropRanges.get(key);
    if (!prev) {
      cropRanges.set(key, { min: p.modal_price_per_kg, max: p.modal_price_per_kg, count: 1 });
    } else {
      prev.min = Math.min(prev.min, p.modal_price_per_kg);
      prev.max = Math.max(prev.max, p.modal_price_per_kg);
      prev.count += 1;
    }
  }

  const globalMax = Math.max(...items.map((p) => p.modal_price_per_kg), 1);

  const scored = items.map((p) => {
    const range = cropRanges.get(String(p.crop || '').toLowerCase());
    let priceScore = 0.75;
    if (range && range.count > 1 && range.max > 0) {
      // Ratio to crop max avoids penalizing a nearby ₹30 mandi as 0% against a distant ₹32 mandi
      priceScore = Math.max(0, Math.min(1, p.modal_price_per_kg / range.max));
    } else {
      // Single entry for a crop: mildly reward higher market rates without letting distance lose unfairly
      priceScore = 0.6 + 0.4 * Math.max(0, Math.min(1, p.modal_price_per_kg / globalMax));
    }

    const hasDist = p.distance_is_live && p.distance_km !== null && p.distance_km !== undefined;
    const distScore = hasDist ? 1 / (1 + p.distance_km / 100) : 0;
    const matchScore = 0.6 * distScore + 0.4 * priceScore;

    return {
      ...p,
      _match_score: matchScore,
      _is_top_pick: false
    };
  });

  scored.sort((a, b) => {
    if (Math.abs(b._match_score - a._match_score) > 0.0001) {
      return b._match_score - a._match_score;
    }
    const da = a.distance_is_live && a.distance_km !== null ? a.distance_km : Number.POSITIVE_INFINITY;
    const db = b.distance_is_live && b.distance_km !== null ? b.distance_km : Number.POSITIVE_INFINITY;
    if (da !== db) return da - db;
    return b.modal_price_per_kg - a.modal_price_per_kg;
  });

  // Mark top pick(s) only when they are reasonably nearby (<= 250 km)
  let marked = 0;
  for (const item of scored) {
    if (
      marked < 3 &&
      item.distance_is_live &&
      item.distance_km !== null &&
      item.distance_km <= 250 &&
      item._match_score >= 0.6
    ) {
      item._is_top_pick = true;
      marked += 1;
    }
  }
  return scored;
}

export default function MarketIntelligenceView() {
  const { lang, t } = useLanguage();
  const { currentUser } = useAuth();
  const isAdminOrFpo = currentUser?.role === 'admin' || currentUser?.role === 'fpo_admin';
  const isHi = lang === 'hi';

  const [prices, setPrices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [filterCrop, setFilterCrop] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [sortBy, setSortBy] = useState('best_match');
  const [selectedForOverride, setSelectedForOverride] = useState(null);
  const [overrideValue, setOverrideValue] = useState('');
  const [overrideMsg, setOverrideMsg] = useState('');
  const [overrideError, setOverrideError] = useState('');
  const [submittingOverride, setSubmittingOverride] = useState(false);
  const [marketStatus, setMarketStatus] = useState(null);
  const [syncingLive, setSyncingLive] = useState(false);
  const [syncBanner, setSyncBanner] = useState(null);
  const [userCoords, setUserCoords] = useState(null);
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
        throw new Error(
          isHi
            ? 'लाइव मंडी भाव अभी लोड नहीं हो पाए। कृपया थोड़ी देर में फिर से कोशिश करें।'
            : "Couldn't load live mandi prices right now. Please try again."
        );
      }
      const data = await res.json();
      setPrices(Array.isArray(data) ? data : []);
    } catch (err) {
      setLoadError(
        err?.message ||
          (isHi
            ? 'लाइव मंडी भाव अभी लोड नहीं हो पाए। कृपया थोड़ी देर में फिर से कोशिश करें।'
            : "Couldn't load live mandi prices right now. Please try again.")
      );
    } finally {
      setLoading(false);
    }
  };

  const handleDetectLocation = async ({ silent = false } = {}) => {
    if (!isGeolocationSupported()) {
      if (!silent) {
        setLocationError(
          isHi
            ? 'इस ब्राउज़र में लोकेशन सुविधा उपलब्ध नहीं है।'
            : 'Location access is not available in this browser.'
        );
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
        setLocationError(
          err?.message ||
            (isHi
              ? 'आपकी लोकेशन नहीं मिल सकी। कृपया लोकेशन अनुमति जांचें।'
              : "Couldn't detect your location. Please check your browser permission.")
        );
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
          type: 'info',
          text: isHi
            ? 'लाइव मंडी भाव अभी उपलब्ध नहीं हैं। कृपया थोड़ी देर बाद फिर प्रयास करें।'
            : 'Live mandi prices are temporarily unavailable right now. Please try again shortly.'
        });
        return;
      }
      setSyncBanner({
        type: 'success',
        text:
          data.message ||
          (isHi
            ? `${data.synced_count || 0} लाइव मंडी भाव अपडेट हो गए हैं।`
            : `Updated ${data.synced_count || 0} live mandi prices.`)
      });
      await Promise.all([loadPrices(userCoords), loadMarketStatus()]);
    } catch {
      setSyncBanner({
        type: 'error',
        text: isHi
          ? 'इंटरनेट या मंडी सेवा से संपर्क नहीं हो पाया। कृपया फिर से कोशिश करें।'
          : "Couldn't connect right now. Please check your internet and try again."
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
          // Permissions API not supported — user can tap My Location
        });
    }
  }, []);

  const handleOverrideSubmit = async (e) => {
    e.preventDefault();
    if (!selectedForOverride || submittingOverride) return;

    const parsed = parseFloat(overrideValue);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setOverrideError(
        isHi ? 'कृपया सही भाव (₹/किलो) दर्ज करें।' : 'Please enter a valid price greater than 0 (₹/kg).'
      );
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

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(
          data.detail ||
            (isHi ? 'भाव अपडेट नहीं हो सका। कृपया फिर से कोशिश करें।' : "Couldn't update the mandi price right now.")
        );
      }

      setOverrideMsg(
        isHi ? 'मंडी भाव अपडेट हो गया है और किसानों को सूचना भेजी गई है।' : 'Price updated and farmer alerts sent!'
      );
      setTimeout(() => {
        setSelectedForOverride(null);
        setOverrideMsg('');
        setSubmittingOverride(false);
        loadPrices(userCoords);
        loadMarketStatus();
      }, 900);
    } catch (err) {
      setOverrideError(
        err?.message || (isHi ? 'भाव अपडेट नहीं हो सका। कृपया फिर से कोशिश करें।' : "Couldn't update the mandi price right now.")
      );
      setSubmittingOverride(false);
    }
  };

  const categoryCounts = useMemo(() => {
    return MARKET_CATEGORIES.reduce((acc, cat) => {
      acc[cat] =
        cat === 'All'
          ? prices.length
          : prices.filter((p) => (p.category || 'Other') === cat).length;
      return acc;
    }, {});
  }, [prices]);

  const visibleCategories = useMemo(() => {
    return MARKET_CATEGORIES.filter((cat) => cat !== 'Other' || (categoryCounts.Other || 0) > 0);
  }, [categoryCounts]);

  const hasLiveDistances = useMemo(() => {
    return prices.some((p) => p.distance_is_live && p.distance_km !== null && p.distance_km !== undefined);
  }, [prices]);

  const filtered = useMemo(() => {
    const base = prices.filter((p) => {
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
    });

    if (sortBy === 'best_match') {
      return scoreBestMatchMandis(base);
    }

    return base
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
            return (b.arrivals_tonnes || 0) - (a.arrivals_tonnes || 0);
          case 'price_desc':
          default:
            return b.modal_price_per_kg - a.modal_price_per_kg;
        }
      })
      .map((p) => ({ ...p, _is_top_pick: false }));
  }, [prices, selectedCategory, filterCrop, sortBy]);

  const renderDistanceLabel = (p) => {
    if (p.distance_is_live && p.distance_km !== null && p.distance_km !== undefined) {
      return isHi
        ? `${p.distance_approx ? '~' : ''}${p.distance_km} किमी दूर`
        : `${p.distance_approx ? '~' : ''}${p.distance_km} km away`;
    }
    return isHi ? 'दूरी के लिए लोकेशन चालू करें' : 'Enable location for distance';
  };

  const renderCategoryBadge = (category) => {
    const label = category || 'Other';
    const cls = CATEGORY_BADGE_STYLES[label] || CATEGORY_BADGE_STYLES.Other;
    return (
      <span className={`px-1.5 py-0.5 rounded border text-[10px] font-bold shrink-0 whitespace-nowrap ${cls}`}>
        {isHi ? CATEGORY_LABELS_HI[label] || label : label}
      </span>
    );
  };

  const renderTopPickBadge = (p) => {
    if (!p._is_top_pick) return null;
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-bold shrink-0 whitespace-nowrap">
        <Sparkles className="w-2.5 h-2.5" />
        <span>{isHi ? 'बेस्ट विकल्प' : 'Best Match'}</span>
      </span>
    );
  };

  const getTrendBadge = (trend, changePct) => {
    if (trend === 'rising') {
      return (
        <span className="px-2 py-0.5 bg-emerald-100 text-emerald-800 rounded-md text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap">
          <TrendingUp className="w-3.5 h-3.5" />
          <span>+{changePct}%</span>
        </span>
      );
    }
    if (trend === 'falling') {
      return (
        <span className="px-2 py-0.5 bg-red-100 text-red-800 rounded-md text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap">
          <TrendingDown className="w-3.5 h-3.5" />
          <span>{changePct}%</span>
        </span>
      );
    }
    return (
      <span className="px-2 py-0.5 bg-slate-100 text-slate-700 rounded-md text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap">
        <Minus className="w-3.5 h-3.5" />
        <span>{isHi ? 'स्थिर' : 'Steady'}</span>
      </span>
    );
  };

  const renderSourceBadge = (p) => {
    const isOverride = p.source_type === 'admin_override' || p.is_manual_override;
    if (isOverride) {
      return (
        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 whitespace-nowrap">
          {isHi ? 'FPO अपडेट' : 'FPO Verified'}
        </span>
      );
    }
    return (
      <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800 whitespace-nowrap">
        {isHi ? 'लाइव भाव' : 'Live Rate'}
      </span>
    );
  };

  const renderEmptyLiveState = () => (
    <div className="bg-white rounded-2xl border border-slate-200 p-8 sm:p-10 text-center space-y-3">
      <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center mx-auto">
        <Store className="w-6 h-6" />
      </div>
      <div className="space-y-1">
        <p className="font-bold text-slate-900 text-sm sm:text-base">
          {isHi ? 'अभी लाइव मंडी भाव उपलब्ध नहीं हैं' : 'No live mandi prices available yet'}
        </p>
        <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
          {isHi
            ? 'आस-पास की मंडियों के ताज़ा और बेहतर भाव देखने के लिए नीचे दिए गए बटन पर टैप करें।'
            : 'Tap Load Live Prices to check the latest verified rates from nearby mandis.'}
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
        <button
          type="button"
          onClick={handleSyncLive}
          disabled={syncingLive}
          className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white rounded-xl text-xs font-bold inline-flex items-center gap-1.5 shadow-sm transition-colors"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${syncingLive ? 'animate-spin' : ''}`} />
          <span>{syncingLive ? (isHi ? 'अपडेट हो रहा है...' : 'Loading...') : (isHi ? 'लाइव भाव लोड करें' : 'Load Live Prices')}</span>
        </button>
        {!userCoords && (
          <button
            type="button"
            onClick={() => handleDetectLocation({ silent: false })}
            disabled={locating}
            className="px-4 py-2 bg-slate-100 hover:bg-slate-200 disabled:opacity-60 text-slate-800 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition-colors"
          >
            <LocateFixed className={`w-3.5 h-3.5 text-emerald-600 ${locating ? 'animate-spin' : ''}`} />
            <span>{isHi ? 'मेरी लोकेशन चुनें' : 'Use My Location'}</span>
          </button>
        )}
      </div>
    </div>
  );

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Clean 2-Row Header */}
      <div className="bg-gradient-to-r from-slate-900 to-emerald-950 text-white p-4 sm:p-5 rounded-2xl shadow-md space-y-4">
        {/* Row 1: Title & Primary Actions */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <span className="p-2.5 bg-emerald-500/20 text-emerald-400 rounded-xl shrink-0">
              <TrendingUp className="w-5 h-5" />
            </span>
            <div className="min-w-0">
              <h2 className="text-lg sm:text-xl font-black tracking-tight leading-tight">
                {t('market_title')}
              </h2>
              <p className="text-xs text-slate-300 mt-0.5 leading-snug">
                {t('market_subtitle')}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => handleDetectLocation({ silent: false })}
              disabled={locating}
              className="px-3 py-2 bg-white/10 hover:bg-white/20 disabled:opacity-60 rounded-xl text-white text-xs font-bold inline-flex items-center gap-1.5 border border-white/15 transition-colors whitespace-nowrap"
            >
              {locating ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <LocateFixed className="w-3.5 h-3.5 text-emerald-300" />
              )}
              <span>
                {locating
                  ? isHi ? 'खोज रहे...' : 'Locating...'
                  : userCoords
                  ? isHi ? 'लोकेशन बदलें' : 'Update Location'
                  : isHi ? 'मेरी लोकेशन' : 'My Location'}
              </span>
            </button>
            <button
              type="button"
              onClick={handleSyncLive}
              disabled={syncingLive}
              className="px-3 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 rounded-xl text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-sm transition-colors whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingLive ? 'animate-spin' : ''}`} />
              <span>
                {syncingLive
                  ? isHi ? 'अपडेट हो रहा...' : 'Updating...'
                  : isHi ? 'लाइव भाव अपडेट करें' : 'Refresh Live Prices'}
              </span>
            </button>
          </div>
        </div>

        {/* Row 2: Search & Smart Sort */}
        <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-2.5">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              placeholder={isHi ? 'फसल, मंडी या शहर खोजें...' : 'Search crop, mandi, or city...'}
              value={filterCrop}
              onChange={(e) => setFilterCrop(e.target.value)}
              aria-label="Filter mandi prices by crop or mandi"
              className="w-full pl-9 pr-3 py-2 bg-white/10 text-white placeholder:text-slate-400 border border-white/15 rounded-xl text-xs sm:text-sm focus:outline-none focus:bg-white/15 focus:border-emerald-400/50 transition-colors"
            />
          </div>
          <select
            aria-label="Sort mandi prices"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value)}
            className="w-full sm:w-auto px-3 py-2 bg-white/10 text-white border border-white/15 rounded-xl text-xs sm:text-sm font-semibold focus:outline-none focus:bg-slate-800 cursor-pointer"
          >
            <option value="best_match" className="text-slate-900">
              {isHi ? 'बेस्ट विकल्प (पास + अच्छा भाव)' : 'Best Match (Near + High Price)'}
            </option>
            <option value="price_desc" className="text-slate-900">
              {isHi ? 'भाव: ज़्यादा → कम' : 'Price: High → Low'}
            </option>
            <option value="distance_asc" className="text-slate-900">
              {isHi ? 'सबसे नज़दीकी मंडी' : 'Nearest Mandi First'}
            </option>
            <option value="price_asc" className="text-slate-900">
              {isHi ? 'भाव: कम → ज़्यादा' : 'Price: Low → High'}
            </option>
            <option value="arrivals_desc" className="text-slate-900">
              {isHi ? 'ज़्यादा आवक' : 'Highest Arrivals'}
            </option>
          </select>
        </div>

        {/* Row 3: Concise Status Strip */}
        {(marketStatus || userCoords) && (
          <div className="pt-3 border-t border-white/10 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-slate-200">
            {marketStatus && (
              <>
                <span className="font-semibold text-emerald-300">
                  {isHi ? 'वेरिफ़ाइड स्रोत: Agmarknet' : 'Verified Source: Agmarknet'}
                </span>
                <span className="text-slate-300">
                  {isHi ? `${prices.length} लाइव रेट` : `${prices.length} live rate${prices.length === 1 ? '' : 's'}`}
                </span>
                {marketStatus.last_live_sync && (
                  <span className="text-slate-300">
                    {isHi ? 'अपडेट:' : 'Updated:'}{' '}
                    {new Date(marketStatus.last_live_sync).toLocaleString()}
                  </span>
                )}
              </>
            )}
            {userCoords && (
              <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-200 font-semibold inline-flex items-center gap-1">
                <MapPin className="w-3 h-3 shrink-0" />
                <span className="truncate max-w-[220px]">{userCoords.label}</span>
              </span>
            )}
          </div>
        )}
      </div>

      {/* Scrollable Category Tabs */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        {visibleCategories.map((cat) => {
          const isActive = selectedCategory === cat;
          const count = categoryCounts[cat] || 0;
          return (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                isActive
                  ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                  : 'bg-white text-slate-700 border-slate-200 hover:border-emerald-300 hover:bg-emerald-50/50'
              }`}
            >
              <span>{isHi ? CATEGORY_LABELS_HI[cat] || cat : cat}</span>
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] font-black leading-none ${
                  isActive ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'
                }`}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Subtle hint when location isn't enabled yet */}
      {!loading && prices.length > 0 && !hasLiveDistances && sortBy === 'best_match' && (
        <div className="px-3.5 py-2.5 bg-emerald-50/80 border border-emerald-200 rounded-xl flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-900">
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles className="w-4 h-4 text-emerald-600 shrink-0" />
            <span className="font-medium">
              {isHi
                ? 'नज़दीकी और ज़्यादा भाव वाली मंडियां सबसे ऊपर देखने के लिए लोकेशन चालू करें।'
                : 'Turn on your location to see nearby mandis with the best prices first.'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => handleDetectLocation({ silent: false })}
            disabled={locating}
            className="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold text-[11px] shrink-0 transition-colors"
          >
            {isHi ? 'लोकेशन चालू करें' : 'Enable Location'}
          </button>
        </div>
      )}

      {locationError && (
        <div className="p-3 bg-amber-50 border border-amber-200 text-amber-900 rounded-xl flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
            <span className="font-semibold">{locationError}</span>
          </div>
          <button
            type="button"
            onClick={() => setLocationError('')}
            className="text-[11px] font-bold underline shrink-0"
          >
            {isHi ? 'बंद करें' : 'Close'}
          </button>
        </div>
      )}

      {syncBanner && (
        <div
          className={`p-3.5 rounded-xl border flex items-start justify-between gap-3 text-xs ${
            syncBanner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : syncBanner.type === 'info'
              ? 'bg-amber-50 border-amber-200 text-amber-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <div className="flex items-start gap-2 min-w-0">
            {syncBanner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle
                className={`w-4 h-4 shrink-0 mt-0.5 ${
                  syncBanner.type === 'info' ? 'text-amber-600' : 'text-red-600'
                }`}
              />
            )}
            <span className="font-semibold leading-snug">{syncBanner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setSyncBanner(null)}
            className="text-[11px] font-bold underline shrink-0"
          >
            {isHi ? 'बंद करें' : 'Close'}
          </button>
        </div>
      )}

      {loadError && (
        <div className="p-3.5 bg-red-50 border border-red-200 text-red-900 rounded-xl flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
            <span className="font-semibold">{loadError}</span>
          </div>
          <button
            type="button"
            onClick={() => loadPrices(userCoords)}
            className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-lg font-bold shrink-0"
          >
            {isHi ? 'फिर कोशिश करें' : 'Try Again'}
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
                  {submittingOverride ? 'Updating...' : 'Save & Notify Farmers'}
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
            {isHi ? 'मंडी के ताज़ा भाव लोड हो रहे हैं...' : 'Loading live mandi prices...'}
          </div>
        ) : prices.length === 0 ? (
          <div className="md:col-span-2">{renderEmptyLiveState()}</div>
        ) : filtered.length === 0 ? (
          <div className="md:col-span-2 bg-white rounded-2xl border border-slate-200 p-8 text-center text-slate-500 text-xs space-y-2">
            <Search className="w-6 h-6 mx-auto text-slate-400" />
            <p className="font-semibold">
              {isHi
                ? 'इस खोज से मेल खाते कोई मंडी भाव नहीं मिले।'
                : 'No mandi prices matched your filter.'}
            </p>
            <button
              type="button"
              onClick={() => {
                setSelectedCategory('All');
                setFilterCrop('');
              }}
              className="text-emerald-700 font-bold underline text-xs"
            >
              {isHi ? 'सभी भाव दिखाएं' : 'Show all prices'}
            </button>
          </div>
        ) : (
          filtered.map((p) => (
            <div
              key={p.id}
              className={`bg-white rounded-2xl border shadow-sm p-4 space-y-3 flex flex-col justify-between ${
                p._is_top_pick ? 'border-emerald-400 ring-1 ring-emerald-200' : 'border-slate-200'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-lg shrink-0">{getCropIcon(p.crop, p.category)}</span>
                    <h3 className="font-bold text-slate-900 text-sm truncate">{p.crop}</h3>
                    {renderCategoryBadge(p.category)}
                    {renderTopPickBadge(p)}
                  </div>
                  <p className="text-xs text-slate-600 flex items-start gap-1">
                    <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                    <span className="break-words">
                      {p.mandi} • {p.state}
                    </span>
                  </p>
                  <p className={`text-[11px] font-semibold ${p.distance_is_live ? 'text-emerald-700' : 'text-slate-400'}`}>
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

              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <span className="text-xs text-slate-600">
                  {t('arrivals')}:{' '}
                  <strong className="text-slate-800">
                    {p.arrivals_tonnes > 0 ? `${p.arrivals_tonnes} Tonnes` : '—'}
                  </strong>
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
                    Update Price
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>

      {/* Desktop Market Prices Table (>= lg) */}
      <div className="hidden lg:block">
        {loading ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-slate-400 text-sm">
            {isHi ? 'मंडी के ताज़ा भाव लोड हो रहे हैं...' : 'Loading live mandi prices...'}
          </div>
        ) : prices.length === 0 ? (
          renderEmptyLiveState()
        ) : filtered.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-slate-500 text-sm space-y-2">
            <p className="font-semibold">
              {isHi
                ? 'इस खोज से मेल खाते कोई मंडी भाव नहीं मिले।'
                : 'No mandi prices matched your filter.'}
            </p>
            <button
              type="button"
              onClick={() => {
                setSelectedCategory('All');
                setFilterCrop('');
              }}
              className="text-emerald-700 font-bold underline text-xs"
            >
              {isHi ? 'सभी भाव दिखाएं' : 'Show all prices'}
            </button>
          </div>
        ) : (
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="overflow-x-auto w-full">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 font-semibold text-[11px] uppercase tracking-wider">
                  <tr>
                    <th className="p-4 whitespace-nowrap">Crop</th>
                    <th className="p-4 whitespace-nowrap">{t('mandi_name')}</th>
                    <th className="p-4 whitespace-nowrap">{t('modal_price')}</th>
                    <th className="p-4 whitespace-nowrap">{t('range_price')}</th>
                    <th className="p-4 whitespace-nowrap">{t('trend')}</th>
                    <th className="p-4 whitespace-nowrap">{t('arrivals')}</th>
                    {isAdminOrFpo && (
                      <th className="p-4 text-right whitespace-nowrap">Action</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-medium">
                  {filtered.map((p) => (
                    <tr
                      key={p.id}
                      className={`transition-colors ${
                        p._is_top_pick ? 'bg-emerald-50/40 hover:bg-emerald-50/70' : 'hover:bg-slate-50/80'
                      }`}
                    >
                      <td className="p-4 font-bold text-slate-900">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-base">{getCropIcon(p.crop, p.category)}</span>
                          <span className="whitespace-nowrap">{p.crop}</span>
                          {renderCategoryBadge(p.category)}
                          {renderTopPickBadge(p)}
                        </div>
                      </td>
                      <td className="p-4 text-slate-700">
                        <div className="flex items-center gap-1.5">
                          <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span className="font-semibold text-slate-900">{p.mandi}</span>
                        </div>
                        <span className="text-[11px] text-slate-500 block mt-0.5 pl-5">
                          {p.state} •{' '}
                          <span className={p.distance_is_live ? 'text-emerald-700 font-semibold' : 'text-slate-400'}>
                            {renderDistanceLabel(p)}
                          </span>
                        </span>
                      </td>
                      <td className="p-4 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <span className="font-black text-slate-900 text-base">
                            ₹{p.modal_price_per_kg.toFixed(2)}
                          </span>
                          {renderSourceBadge(p)}
                        </div>
                      </td>
                      <td className="p-4 text-slate-600 whitespace-nowrap">
                        ₹{p.min_price_per_kg} - ₹{p.max_price_per_kg}
                      </td>
                      <td className="p-4 whitespace-nowrap">
                        {getTrendBadge(p.trend, p.price_change_pct)}
                      </td>
                      <td className="p-4 text-slate-600 whitespace-nowrap">
                        {p.arrivals_tonnes > 0 ? `${p.arrivals_tonnes} Tonnes` : '—'}
                      </td>
                      {isAdminOrFpo && (
                        <td className="p-4 text-right whitespace-nowrap">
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
                            Update Price
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
