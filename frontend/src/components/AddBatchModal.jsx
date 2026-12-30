import React, { useState, useEffect, useRef } from 'react';
import { useLanguage } from '../context/LanguageContext';
import { useAuth } from '../context/AuthContext';
import { useOfflineSync } from '../context/OfflineSyncContext';
import { apiFetch } from '../utils/api';
import { fetchCurrentLocation, fetchTemperatureForLocality, isGeolocationSupported } from '../utils/location';
import { X, Upload, Thermometer, Calendar, MapPin, LocateFixed, RefreshCw, Scale, Sparkles, CheckCircle2, AlertCircle, Loader2 } from 'lucide-react';

const CROP_CATEGORIES = ['All', 'Vegetables', 'Fruits', 'Grains', 'Pulses', 'Oilseeds', 'Spices'];

const CROPS = [
  // Vegetables
  { id: 'Tomato', category: 'Vegetables', name: 'Tomato', name_hi: 'टमाटर', defaultTemp: 28, shelfLife: '6 Days', icon: '🍅' },
  { id: 'Onion', category: 'Vegetables', name: 'Onion', name_hi: 'प्याज', defaultTemp: 26, shelfLife: '30 Days', icon: '🧅' },
  { id: 'Potato', category: 'Vegetables', name: 'Potato', name_hi: 'आलू', defaultTemp: 24, shelfLife: '40 Days', icon: '🥔' },
  { id: 'Cauliflower', category: 'Vegetables', name: 'Cauliflower', name_hi: 'फूलगोभी', defaultTemp: 25, shelfLife: '4 Days', icon: '🥦' },
  // Fruits
  { id: 'Mango', category: 'Fruits', name: 'Mango', name_hi: 'आम', defaultTemp: 29, shelfLife: '7 Days', icon: '🥭' },
  { id: 'Apple', category: 'Fruits', name: 'Apple', name_hi: 'सेब', defaultTemp: 20, shelfLife: '21 Days', icon: '🍎' },
  { id: 'Banana', category: 'Fruits', name: 'Banana', name_hi: 'केला', defaultTemp: 27, shelfLife: '5 Days', icon: '🍌' },
  { id: 'Guava', category: 'Fruits', name: 'Guava', name_hi: 'अमरूद', defaultTemp: 27, shelfLife: '5 Days', icon: '🍐' },
  // Grains
  { id: 'Wheat', category: 'Grains', name: 'Wheat', name_hi: 'गेहूँ', defaultTemp: 24, shelfLife: '180 Days', icon: '🌾' },
  { id: 'Rice', category: 'Grains', name: 'Rice', name_hi: 'धान / चावल', defaultTemp: 24, shelfLife: '180 Days', icon: '🍚' },
  { id: 'Maize', category: 'Grains', name: 'Maize', name_hi: 'मक्का', defaultTemp: 24, shelfLife: '150 Days', icon: '🌽' },
  { id: 'Bajra', category: 'Grains', name: 'Bajra', name_hi: 'बाजरा', defaultTemp: 25, shelfLife: '150 Days', icon: '🌾' },
  // Pulses
  { id: 'Chana', category: 'Pulses', name: 'Chana', name_hi: 'चना', defaultTemp: 24, shelfLife: '180 Days', icon: '🫘' },
  { id: 'Toor Dal', category: 'Pulses', name: 'Toor Dal', name_hi: 'अरहर / तूर', defaultTemp: 24, shelfLife: '180 Days', icon: '🥣' },
  { id: 'Moong', category: 'Pulses', name: 'Moong', name_hi: 'मूंग दाल', defaultTemp: 24, shelfLife: '160 Days', icon: '🫛' },
  { id: 'Masoor', category: 'Pulses', name: 'Masoor', name_hi: 'मसूर दाल', defaultTemp: 24, shelfLife: '180 Days', icon: '🫘' },
  // Oilseeds
  { id: 'Soybean', category: 'Oilseeds', name: 'Soybean', name_hi: 'सोयाबीन', defaultTemp: 24, shelfLife: '150 Days', icon: '🫘' },
  { id: 'Mustard', category: 'Oilseeds', name: 'Mustard', name_hi: 'सरसों', defaultTemp: 24, shelfLife: '180 Days', icon: '🌼' },
  { id: 'Groundnut', category: 'Oilseeds', name: 'Groundnut', name_hi: 'मूंगफली', defaultTemp: 23, shelfLife: '120 Days', icon: '🥜' },
  // Spices
  { id: 'Turmeric', category: 'Spices', name: 'Turmeric', name_hi: 'हल्दी', defaultTemp: 24, shelfLife: '180 Days', icon: '🟡' },
  { id: 'Chilli', category: 'Spices', name: 'Chilli', name_hi: 'मिर्च', defaultTemp: 24, shelfLife: '90 Days', icon: '🌶️' },
  { id: 'Coriander', category: 'Spices', name: 'Coriander', name_hi: 'धनिया', defaultTemp: 24, shelfLife: '150 Days', icon: '🌿' }
];

export default function AddBatchModal({ isOpen, onClose, onBatchAdded }) {
  const { lang, t } = useLanguage();
  const { currentUser, token } = useAuth();
  const { effectiveOnline, queueAction } = useOfflineSync();

  const profileLocality = (currentUser?.locality || 'Kolar').split(',')[0].trim() || 'Kolar';
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [crop, setCrop] = useState('Tomato');
  const [variety, setVariety] = useState('Arka Rakshak (Hybrid)');
  const [quantityKg, setQuantityKg] = useState(1000);
  const [ambientTemp, setAmbientTemp] = useState(28);
  const [location, setLocation] = useState(`${profileLocality} Farm Cluster`);
  const [locality, setLocality] = useState(profileLocality);
  const [storageType, setStorageType] = useState('Ambient Farm Shed');
  const [photoPreview, setPhotoPreview] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [successMsg, setSuccessMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [isLocating, setIsLocating] = useState(false);
  const [locationNote, setLocationNote] = useState('');
  const [locationNoteType, setLocationNoteType] = useState('info');
  const [liveTempNote, setLiveTempNote] = useState('');
  const [tempMode, setTempMode] = useState('auto'); // 'auto' | 'manual'
  const [isFetchingTemp, setIsFetchingTemp] = useState(false);
  const [tempErrorNote, setTempErrorNote] = useState('');
  const autoLocatedRef = useRef(false);

  const applyLiveTemperature = (tempValue, areaName) => {
    const roundedTemp = Math.round(tempValue * 10) / 10;
    const clampedForSlider = Math.min(48, Math.max(5, roundedTemp));
    setAmbientTemp(clampedForSlider);
    setTempErrorNote('');
    setLiveTempNote(
      lang === 'hi'
        ? `${areaName} का लाइव तापमान: ${clampedForSlider}°C`
        : `Live weather (${areaName}): ${clampedForSlider}°C`
    );
    return roundedTemp;
  };

  const handleAutoFetchTemperature = async () => {
    setTempMode('auto');
    setIsFetchingTemp(true);
    setTempErrorNote('');
    try {
      // First try GPS so temperature matches the farmer's exact current location
      if (isGeolocationSupported()) {
        try {
          const detected = await fetchCurrentLocation({ lang });
          setLocality(detected.locality);
          setLocation(detected.location);
          setLocationNoteType('success');
          setLocationNote(
            lang === 'hi'
              ? `लोकेशन मिली: ${detected.label}`
              : `Detected: ${detected.label}`
          );
          if (typeof detected.temperature_c === 'number' && Number.isFinite(detected.temperature_c)) {
            applyLiveTemperature(detected.temperature_c, detected.locality);
            return;
          }
        } catch {
          // Fall through to typed locality lookup
        }
      }

      const fallbackLocality = (locality || profileLocality || '').trim();
      const weather = await fetchTemperatureForLocality(fallbackLocality, { lang });
      applyLiveTemperature(weather.temperature_c, weather.locality);
    } catch (err) {
      setLiveTempNote('');
      setTempErrorNote(
        err?.message ||
          (lang === 'hi'
            ? 'लाइव तापमान नहीं मिल सका। मैनुअल विकल्प चुनें।'
            : 'Could not fetch live temperature. Switch to Manual.')
      );
    } finally {
      setIsFetchingTemp(false);
    }
  };

  const handleDetectLocation = async ({ silent = false } = {}) => {
    if (!isGeolocationSupported()) {
      if (!silent) {
        setLocationNoteType('error');
        setLocationNote(
          lang === 'hi'
            ? 'ब्राउज़र में लोकेशन सपोर्ट नहीं है। हाथ से दर्ज करें।'
            : 'Location is not supported in this browser.'
        );
      }
      return;
    }
    setIsLocating(true);
    if (!silent) {
      setLocationNote('');
    }
    try {
      const detected = await fetchCurrentLocation({ lang });
      setLocality(detected.locality);
      setLocation(detected.location);
      const hasLiveTemp =
        typeof detected.temperature_c === 'number' && Number.isFinite(detected.temperature_c);
      if (hasLiveTemp) {
        const roundedTemp = applyLiveTemperature(detected.temperature_c, detected.locality);
        setTempMode('auto');
        setLocationNoteType('success');
        setLocationNote(
          lang === 'hi'
            ? `लोकेशन मिली: ${detected.label} • ${roundedTemp}°C`
            : `Detected: ${detected.label} • ${roundedTemp}°C`
        );
      } else {
        setLiveTempNote('');
        setLocationNoteType('success');
        setLocationNote(
          lang === 'hi'
            ? `लोकेशन मिली: ${detected.label}`
            : `Detected: ${detected.label}`
        );
      }
    } catch (err) {
      setLocationNoteType('error');
      setLocationNote(
        err?.message ||
          (lang === 'hi'
            ? 'लोकेशन नहीं मिल सकी। कृपया हाथ से दर्ज करें।'
            : 'Could not detect location. Enter manually.')
      );
    } finally {
      setIsLocating(false);
    }
  };

  useEffect(() => {
    if (!isOpen) {
      autoLocatedRef.current = false;
      return;
    }
    if (!autoLocatedRef.current) {
      autoLocatedRef.current = true;
      handleDetectLocation({ silent: true });
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handlePhotoUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setErrorMsg('Please select a valid image file (PNG, JPG, or WebP).');
      e.target.value = '';
      return;
    }
    if (file.size > 350 * 1024) {
      setErrorMsg('Photo file size must be 350 KB or smaller.');
      e.target.value = '';
      return;
    }
    setErrorMsg('');
    const reader = new FileReader();
    reader.onloadend = () => {
      setPhotoPreview(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isSubmitting) return; // Prevent accidental duplicate submission
    setErrorMsg('');
    setSuccessMsg('');

    // Frontend validation matching backend schema
    const qty = parseFloat(quantityKg);
    if (!quantityKg || Number.isNaN(qty) || qty <= 0) {
      setErrorMsg('Please enter a valid harvest quantity greater than 0 kg.');
      return;
    }
    if (qty > 1000000) {
      setErrorMsg('Harvest quantity cannot exceed 1,000,000 kg.');
      return;
    }

    const temp = parseFloat(ambientTemp);
    if (Number.isNaN(temp) || temp < -20 || temp > 65) {
      setErrorMsg('Ambient temperature must be between -20°C and 65°C.');
      return;
    }

    if (!crop || !CROPS.some((c) => c.id === crop)) {
      setErrorMsg('Please select a valid supported crop type.');
      return;
    }

    const cleanLocality = String(locality || '').trim();
    if (cleanLocality.length < 2 || cleanLocality.length > 100) {
      setErrorMsg('Locality must be between 2 and 100 characters.');
      return;
    }

    const cleanVariety = String(variety || '').trim();
    if (cleanVariety && cleanVariety.length < 2) {
      setErrorMsg('Produce variety must be at least 2 characters (or leave blank).');
      return;
    }

    setIsSubmitting(true);

    const payload = {
      farmer_id: currentUser?.id,
      crop,
      variety: cleanVariety || 'Standard Hybrid',
      quantity_kg: qty,
      ambient_temp_c: temp,
      location: String(location || '').trim() || `${cleanLocality} Farm Cluster`,
      locality: cleanLocality,
      storage_type: storageType,
      photo_url: photoPreview || null,
      harvest_time: new Date().toISOString()
    };

    if (!effectiveOnline) {
      // Offline mode: queue action locally (FR-1.6, NFR-4.2)
      queueAction('CREATE_BATCH', payload);
      setSuccessMsg('Harvest registered locally in Offline Queue! Will sync automatically when connected.');
      setTimeout(() => {
        setIsSubmitting(false);
        onClose();
      }, 1400);
      return;
    }

    try {
      const headers = { 'Content-Type': 'application/json' };
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }

      const res = await apiFetch('/api/batches', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload)
      });

      if (res.ok) {
        const data = await res.json();
        setSuccessMsg(`Batch ${data.batch_code || ''} registered! Digital Twin generated (Quality: ${data.digital_twin?.current_quality}%).`);
        setTimeout(() => {
          setIsSubmitting(false);
          // Reset form fields on success only
          setQuantityKg(1000);
          setVariety('Arka Rakshak (Hybrid)');
          setPhotoPreview(null);
          setErrorMsg('');
          onBatchAdded(data);
          onClose();
        }, 1200);
      } else {
        const errData = await res.json().catch(() => ({}));
        setErrorMsg(errData.detail || "Couldn't register your harvest right now. Please try again.");
        setIsSubmitting(false);
      }
    } catch (err) {
      console.error('Failed to add batch:', err);
      if (!effectiveOnline) {
        queueAction('CREATE_BATCH', payload);
        setSuccessMsg('Harvest registered offline in local queue.');
        setTimeout(() => {
          setIsSubmitting(false);
          onClose();
        }, 1200);
      } else {
        setErrorMsg(err.message || 'Network error occurred while registering harvest. Please try again.');
        setIsSubmitting(false);
      }
    }
  };

  const visibleCrops =
    selectedCategory === 'All'
      ? CROPS
      : CROPS.filter((c) => c.category === selectedCategory);
  const selectedCropObj = CROPS.find(c => c.id === crop) || CROPS[0];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2.5 sm:p-4 bg-slate-900/50 backdrop-blur-sm overflow-y-auto">
      <div className="bg-white rounded-2xl shadow-2xl max-w-xl w-full max-h-[92vh] sm:max-h-[90vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95">
        
        {/* Modal Header */}
        <div className="p-4 sm:p-5 border-b border-slate-100 flex items-center justify-between gap-2 bg-slate-50">
          <div className="min-w-0">
            <h3 className="text-base sm:text-lg font-bold text-slate-900 flex items-center space-x-2">
              <span className="truncate">{t('add_new_batch')}</span>
            </h3>
            <p className="text-xs text-slate-500">Capture harvest parameters for live digital twin modeling</p>
          </div>
          <button type="button" aria-label="Close add batch modal" onClick={onClose} className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-200 shrink-0">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <form onSubmit={handleSubmit} className="p-4 sm:p-5 space-y-4 overflow-y-auto flex-1 text-xs sm:text-sm">
          {errorMsg && (
            <div className="p-3 bg-red-50 border border-red-200 text-red-800 rounded-xl flex items-center space-x-2 font-medium animate-in fade-in">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {successMsg && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl flex items-center space-x-2 font-medium animate-in fade-in">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}

          {/* Crop Selection Cards */}
          <div>
            <div className="flex flex-wrap items-center justify-between gap-1.5 mb-2">
              <label className="block text-xs font-semibold text-slate-700">
                Select Harvest / Crop Type ({visibleCrops.length})
              </label>
              <span className="text-[10px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200 whitespace-nowrap">
                {selectedCropObj.category}: {lang === 'hi' ? selectedCropObj.name_hi : selectedCropObj.name}
              </span>
            </div>

            <div className="flex items-center gap-1.5 mb-2.5 overflow-x-auto pb-1">
              {CROP_CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all whitespace-nowrap shrink-0 ${
                    selectedCategory === cat
                      ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                      : 'bg-white text-slate-600 border-slate-200 hover:border-emerald-300'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-52 overflow-y-auto pr-1">
              {visibleCrops.map((c) => (
                <button
                  type="button"
                  key={c.id}
                  onClick={() => {
                    setCrop(c.id);
                    if (!liveTempNote) {
                      setAmbientTemp(c.defaultTemp);
                    }
                  }}
                  className={`p-2.5 rounded-xl border text-left flex items-center space-x-2 transition-all min-w-0 ${
                    crop === c.id
                      ? 'border-emerald-500 bg-emerald-50/70 shadow-sm ring-2 ring-emerald-500/20'
                      : 'border-slate-200 hover:border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  <span className="text-xl shrink-0">{c.icon}</span>
                  <div className="min-w-0">
                    <p className="font-bold text-slate-900 text-xs truncate">{lang === 'hi' ? c.name_hi : c.name}</p>
                    <p className="text-[10px] text-slate-500 truncate">{c.shelfLife}</p>
                  </div>
                </button>
              ))}
            </div>
          </div>

          {/* Quantity & Variety */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1 flex items-center space-x-1">
                <Scale className="w-3.5 h-3.5 text-emerald-600" />
                <span>Quantity (Kilograms)</span>
              </label>
              <input
                type="number"
                min="1"
                max="1000000"
                step="any"
                required
                value={quantityKg}
                onChange={(e) => {
                  setQuantityKg(e.target.value);
                  setErrorMsg('');
                }}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Produce Variety / Grade</label>
              <input
                type="text"
                maxLength={120}
                value={variety}
                onChange={(e) => {
                  setVariety(e.target.value);
                  setErrorMsg('');
                }}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                placeholder="e.g. Arka Rakshak, Sharbati Wheat, Kabuli Chana"
              />
            </div>
          </div>

          {/* Ambient Temperature (Auto Fetch / Manual) */}
          <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 space-y-2">
            <div className="flex flex-wrap justify-between items-center gap-1.5">
              <label className="text-xs font-semibold text-slate-700 flex items-center space-x-1">
                <Thermometer className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                <span>{lang === 'hi' ? 'वर्तमान तापमान:' : 'Current Ambient Temperature:'}</span>
              </label>
              <span className={`text-xs font-bold px-2 py-0.5 rounded shrink-0 ${
                ambientTemp > 30 ? 'bg-red-100 text-red-700' : 'bg-emerald-100 text-emerald-700'
              }`}>
                {ambientTemp}°C {ambientTemp > 30 ? '(Accelerated Decay)' : '(Optimal)'}
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-lg bg-slate-200/80 p-0.5 border border-slate-200">
                <button
                  type="button"
                  onClick={handleAutoFetchTemperature}
                  disabled={isFetchingTemp || isLocating}
                  className={`inline-flex items-center space-x-1 px-2.5 py-1 rounded-md text-[11px] font-bold transition-all ${
                    tempMode === 'auto'
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  } disabled:opacity-60`}
                >
                  {isFetchingTemp || isLocating ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <LocateFixed className="w-3 h-3" />
                  )}
                  <span>{lang === 'hi' ? 'ऑटो फ़ेच' : 'Auto Fetch'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTempMode('manual');
                    setTempErrorNote('');
                  }}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-all ${
                    tempMode === 'manual'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {lang === 'hi' ? 'मैनुअल' : 'Manual'}
                </button>
              </div>

              {tempMode === 'auto' ? (
                <button
                  type="button"
                  onClick={handleAutoFetchTemperature}
                  disabled={isFetchingTemp || isLocating}
                  className="inline-flex items-center space-x-1 px-2 py-1 rounded-md text-[11px] font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 disabled:opacity-60"
                >
                  <RefreshCw className={`w-3 h-3 ${isFetchingTemp || isLocating ? 'animate-spin' : ''}`} />
                  <span>{lang === 'hi' ? 'रीफ़्रेश' : 'Refresh'}</span>
                </button>
              ) : (
                <div className="inline-flex items-center space-x-1">
                  <input
                    id="batch-ambient-temp"
                    type="number"
                    min="-20"
                    max="65"
                    step="0.5"
                    value={ambientTemp}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      setAmbientTemp(Number.isNaN(val) ? 0 : val);
                      if (liveTempNote) setLiveTempNote('');
                      setErrorMsg('');
                    }}
                    aria-label="Manual ambient temperature in Celsius"
                    className="w-20 px-2 py-1 border border-slate-300 rounded-md text-xs font-bold text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                  <span className="text-xs font-semibold text-slate-600">°C</span>
                </div>
              )}
            </div>

            <input
              type="range"
              min="5"
              max="48"
              step="0.5"
              value={Math.min(48, Math.max(5, Number(ambientTemp) || 20))}
              onChange={(e) => {
                setAmbientTemp(parseFloat(e.target.value));
                setTempMode('manual');
                if (liveTempNote) setLiveTempNote('');
                setTempErrorNote('');
                setErrorMsg('');
              }}
              className="w-full accent-emerald-600 cursor-pointer"
            />
            {liveTempNote && tempMode === 'auto' && (
              <p className="text-[10px] font-semibold text-emerald-700">
                {liveTempNote}
              </p>
            )}
            {tempErrorNote && (
              <p className="text-[10px] font-medium text-amber-700">
                {tempErrorNote}
              </p>
            )}
            <p className="text-[10px] text-slate-500">
              Decay doubles every 10°C above 20°C heuristic (Q10 rule).
            </p>
          </div>

          {/* Location & Storage type */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label htmlFor="batch-locality" className="text-xs font-semibold text-slate-700 flex items-center space-x-1 min-w-0">
                  <MapPin className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  <span className="truncate">Locality / Cluster Zone</span>
                </label>
                <button
                  type="button"
                  onClick={() => handleDetectLocation({ silent: false })}
                  disabled={isLocating}
                  className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200 disabled:opacity-60 shrink-0 transition-colors"
                >
                  {isLocating ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <LocateFixed className="w-3 h-3" />
                  )}
                  <span>{isLocating ? (lang === 'hi' ? 'खोज रहे...' : 'Locating...') : (lang === 'hi' ? 'मेरी लोकेशन' : 'Use GPS')}</span>
                </button>
              </div>
              <input
                id="batch-locality"
                type="text"
                list="agrinexus-locality-options"
                required
                minLength={2}
                maxLength={100}
                value={locality}
                onChange={(e) => {
                  const val = e.target.value;
                  setLocality(val);
                  setLocation(val.trim() ? `${val.trim()} Farm Cluster` : 'Farm Gate');
                  if (locationNote) setLocationNote('');
                  setErrorMsg('');
                }}
                placeholder={lang === 'hi' ? 'गांव / शहर / जिला लिखें' : 'Auto-detected or type village/city'}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
              <datalist id="agrinexus-locality-options">
                <option value="Kolar">Kolar Hub (Karnataka)</option>
                <option value="Malur">Malur Village (Kolar)</option>
                <option value="Bangarapet">Bangarapet Zone</option>
                <option value="Chintamani">Chintamani Belt</option>
              </datalist>
              {locationNote && (
                <p
                  className={`mt-1 text-[10px] leading-snug font-medium ${
                    locationNoteType === 'success' ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                >
                  {locationNote}
                </p>
              )}
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Storage Facility</label>
              <select
                value={storageType}
                onChange={(e) => setStorageType(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              >
                <option value="Ambient Farm Shed">Ambient Farm Shed</option>
                <option value="Shaded Packhouse">Shaded Packhouse</option>
                <option value="Zero Energy Cool Chamber">Zero Energy Cool Chamber (ZECC)</option>
                <option value="FPO Cold Storage Unit">FPO Cold Storage Unit</option>
              </select>
            </div>
          </div>

          {/* Optional Produce Photo upload (FR-3.2) */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1 flex items-center space-x-1">
              <Upload className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span>Produce Photograph (Optional quality grading input)</span>
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <input
                type="file"
                accept="image/*"
                onChange={handlePhotoUpload}
                className="w-full min-w-0 max-w-full text-xs text-slate-500 file:mr-2 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-emerald-50 file:text-emerald-700 hover:file:bg-emerald-100 cursor-pointer"
              />
              {photoPreview && (
                <img src={photoPreview} alt="Preview" className="w-10 h-10 object-cover rounded-lg border border-slate-200 shadow-sm shrink-0" />
              )}
            </div>
          </div>

          {/* Footer Submit Button */}
          <div className="pt-3 border-t border-slate-100 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="w-full sm:w-auto px-4 py-2 border border-slate-300 rounded-lg text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 text-center"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className={`w-full sm:w-auto px-5 py-2.5 sm:py-2 rounded-lg text-xs font-bold flex items-center justify-center space-x-1.5 shadow-md transition-all ${
                isSubmitting
                  ? 'bg-slate-400 cursor-not-allowed text-white'
                  : 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-emerald-600/20'
              }`}
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Computing Model...</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Register & Compute Digital Twin</span>
                </>
              )}
            </button>
          </div>

        </form>
      </div>
    </div>
  );
}

