import { Router } from 'express';
import {
  listMarketPrices,
  getMarketPriceById,
  updateMarketPriceAndNotifyFarmers,
  upsertLiveMarketPrices,
  listUsers,
  listBatches,
  getCropConstant,
  insertRecommendationForBatch
} from '../store.js';
import { DecayEngine } from '../services/decayEngine.js';
import { DecisionEngine } from '../services/decisionEngine.js';
import {
  MarketService,
  HARVEST_CATEGORIES,
  getLiveMarketConfig,
  fetchAgmarknetLivePrices,
  inferCropCategory,
  resolveMandiDistance
} from '../services/marketService.js';
import { requireAuth, requireRole, checkRateLimit, HttpError } from '../security.js';
import {
  validatePositiveId,
  validateFiniteNumber,
  validateStringField,
  validateCoordinatesPair,
  validateEnumField
} from '../validators.js';

const router = Router();
const VALID_MARKET_CATEGORIES = new Set(['all', ...HARVEST_CATEGORIES]);

router.get('/prices', requireAuth, async (req, res, next) => {
  try {
    const crop = validateStringField(req.query.crop, {
      min: 1,
      max: 60,
      required: false,
      defaultValue: null,
      label: 'crop'
    });
    const rawCat =
      req.query.category !== undefined && req.query.category !== null && String(req.query.category).trim() !== ''
        ? validateEnumField(req.query.category, VALID_MARKET_CATEGORIES, {
            label: 'category',
            caseInsensitive: true
          })
        : 'all';
    const categoryFilter = rawCat.toLowerCase() !== 'all' ? rawCat.toLowerCase() : null;
    const liveOnly = req.query.live_only === 'true' || req.query.live_only === '1';

    const { hasCoords, lat: userLat, lng: userLng } = validateCoordinatesPair(
      req.query.lat,
      req.query.lng,
      { required: false }
    );

    let prices = await listMarketPrices(crop);

  if (liveOnly) {
    prices = prices.filter(
      (p) =>
        p.source_type === 'agmarknet_live' ||
        p.source_type === 'admin_override' ||
        Boolean(p.is_manual_override)
    );
  }

  let mapped = prices.map((p) => {
    const category = inferCropCategory(p.crop);
    const dist = hasCoords
      ? resolveMandiDistance(p.mandi, p.state, userLat, userLng)
      : liveOnly
      ? { distance_km: null, distance_approx: false, distance_is_live: false }
      : { distance_km: p.distance_km, distance_approx: false, distance_is_live: false };

    return {
      id: p.id,
      crop: p.crop,
      category,
      mandi: p.mandi,
      state: p.state,
      distance_km: dist.distance_km,
      distance_approx: dist.distance_approx,
      distance_is_live: dist.distance_is_live,
      modal_price_per_kg: p.modal_price_per_kg,
      min_price_per_kg: p.min_price_per_kg,
      max_price_per_kg: p.max_price_per_kg,
      trend: p.trend,
      price_change_pct: p.price_change_pct,
      arrivals_tonnes: p.arrivals_tonnes,
      demand_index: p.demand_index,
      is_manual_override: p.is_manual_override,
      source_type: p.source_type,
      fetched_at: new Date(p.fetched_at).toISOString()
    };
  });

  if (categoryFilter) {
    mapped = mapped.filter((p) => p.category.toLowerCase() === categoryFilter);
  }

    res.json(mapped);
  } catch (err) {
    next(err);
  }
});

router.get('/status', requireAuth, async (req, res, next) => {
  try {
    const { configured } = getLiveMarketConfig();
    const prices = await listMarketPrices();
  let liveCount = 0;
  let overrideCount = 0;
  let demoCount = 0;
  let lastLiveSync = null;
  const categories = Object.fromEntries(HARVEST_CATEGORIES.map((c) => [c, 0]));

  for (const p of prices) {
    if (p.source_type === 'agmarknet_live') {
      liveCount += 1;
      const cat = inferCropCategory(p.crop);
      categories[cat] = (categories[cat] || 0) + 1;
      const iso = new Date(p.fetched_at).toISOString();
      if (!lastLiveSync || iso > lastLiveSync) lastLiveSync = iso;
    } else if (p.source_type === 'admin_override' || p.is_manual_override) {
      overrideCount += 1;
      const cat = inferCropCategory(p.crop);
      categories[cat] = (categories[cat] || 0) + 1;
    } else {
      demoCount += 1;
    }
  }

    res.json({
      live_configured: configured,
      provider: 'Agmarknet (data.gov.in)',
      live_count: liveCount,
      override_count: overrideCount,
      demo_count: demoCount,
      categories,
      supported_categories: HARVEST_CATEGORIES,
      last_live_sync: lastLiveSync
    });
  } catch (err) {
    next(err);
  }
});

router.post('/sync-live', requireAuth, async (req, res, next) => {
  try {
    const userId = req.user?.id || req.ip || 'unknown';
    checkRateLimit(`market_sync:${userId}`, 6, 60);

    const { configured } = getLiveMarketConfig();
    if (!configured) {
      throw new HttpError(
        503,
        'Live mandi prices are temporarily unavailable right now. Please try again later.'
      );
    }

    const crop = validateStringField(req.body?.crop, {
      min: 1,
      max: 60,
      required: false,
      defaultValue: '',
      label: 'crop'
    });
    const state = validateStringField(req.body?.state, {
      min: 1,
      max: 60,
      required: false,
      defaultValue: '',
      label: 'state'
    });
    const rawLimit = req.body?.limit;
    const limit =
      rawLimit !== undefined && rawLimit !== null && rawLimit !== ''
        ? validateFiniteNumber(rawLimit, { min: 1, max: 200, integer: true, label: 'limit' })
        : 100;

    let liveEntries;
    try {
      liveEntries = await fetchAgmarknetLivePrices({ crop, state, limit });
    } catch (err) {
      throw new HttpError(
        err.status || 502,
        err.message || 'Could not refresh live mandi prices right now. Please try again shortly.'
      );
    }

    if (liveEntries.length === 0) {
      return res.json({
        synced_count: 0,
        skipped_overrides: 0,
        source: 'agmarknet_live',
        fetched_at: new Date().toISOString(),
        message: 'No matching mandi rates are available right now. Please try again shortly.'
      });
    }

    const result = await upsertLiveMarketPrices(liveEntries);
    return res.json({
      ...result,
      source: 'agmarknet_live',
      message: `Updated ${result.synced_count} live mandi price${result.synced_count === 1 ? '' : 's'}.`
    });
  } catch (err) {
    next(err);
  }
});

router.post('/override-price', requireRole('admin', 'fpo_admin'), async (req, res, next) => {
  try {
    const { market_price_id, new_modal_price } = req.body || {};
    const mpId = validatePositiveId(market_price_id, 'market_price_id');

    const mp = await getMarketPriceById(mpId);
    if (!mp) throw new HttpError(404, 'Market price entry not found');

    const nextPrice = validateFiniteNumber(new_modal_price, {
      min: 0.01,
      max: 100000,
      label: 'Modal price (₹/kg)'
    });

    const oldPrice = mp.modal_price_per_kg;
    const diffPct = Math.round(((nextPrice - oldPrice) / Math.max(0.01, oldPrice)) * 100.0 * 10) / 10;
    const trend = diffPct > 0 ? 'rising' : diffPct < 0 ? 'falling' : 'flat';
    const diffStr = diffPct >= 0 ? `+${diffPct}` : `${diffPct}`;

    const farmers = (await listUsers()).filter((u) => u.role === 'farmer');
    const notifications = farmers.map((f) => ({
      user_id: f.id,
      batch_id: null,
      title: `Mandi Price Update: ${mp.crop} at ${mp.mandi}`,
      title_hi: `मंडी भाव अपडेट: ${mp.crop} (${mp.mandi})`,
      message: `Modal price updated to ₹${nextPrice}/kg (${diffStr}% shift). Active batch recommendations recalculated.`,
      message_hi: `नया भाव ₹${nextPrice}/किलो दर्ज हुआ है (${diffStr}% बदलाव)। आपके बैच की संस्तुति अपडेट की गई है।`,
      type: 'price_movement',
      severity: 'medium',
      sent_sms: true
    }));

    const nextMin = Math.min(mp.min_price_per_kg, nextPrice);
    const nextMax = Math.max(mp.max_price_per_kg, nextPrice);

    const updated = await updateMarketPriceAndNotifyFarmers(
      mp.id,
      {
        modal_price_per_kg: nextPrice,
        min_price_per_kg: nextMin,
        max_price_per_kg: nextMax,
        trend,
        price_change_pct: diffPct
      },
      notifications
    );

    // Recalculate recommendations for active batches of the updated crop
    const [allPrices, cropOverride, activeBatches] = await Promise.all([
      listMarketPrices(),
      getCropConstant(updated.crop),
      listBatches({ status: 'active' })
    ]);
    const altMandi = MarketService.getBestAlternateMarket(updated.crop, '', allPrices);
    const localMandi =
      allPrices.find((m) => m.crop.toLowerCase() === updated.crop.toLowerCase() && m.distance_km <= 80) ||
      null;
    const localPrice =
      localMandi?.modal_price_per_kg ?? cropOverride?.base_fresh_price_per_kg ?? updated.modal_price_per_kg;

    const affectedBatches = activeBatches.filter(
      (b) => b.crop.toLowerCase() === updated.crop.toLowerCase()
    );
    const now = new Date();
    for (const batch of affectedBatches) {
      const dt = DecayEngine.computeBatchDigitalTwin({
        crop: batch.crop,
        harvestTime: batch.harvest_time,
        ambientTempC: batch.ambient_temp_c,
        initialQuality: batch.initial_quality,
        currentTime: now,
        cropProfileOverride: cropOverride
      });
      const decCalc = DecisionEngine.evaluateBatchDecision({
        crop: batch.crop,
        quantityKg: batch.quantity_kg,
        currentQuality: dt.current_quality,
        ambientTempC: batch.ambient_temp_c,
        hoursElapsed: dt.hours_elapsed,
        localMandiPricePerKg: localPrice,
        alternateMandiPricePerKg: altMandi.modal_price_per_kg,
        distanceAlternateKm: altMandi.distance_km ?? 140.0,
        cropProfileOverride: cropOverride
      });
      await insertRecommendationForBatch(batch.id, {
        recommended_action: decCalc.recommended_action,
        net_value_sell: decCalc.net_values.sell_now,
        net_value_store: decCalc.net_values.store,
        net_value_process: decCalc.net_values.process,
        net_value_redirect: decCalc.net_values.redirect,
        best_expected_value: decCalc.best_expected_value,
        formula_breakdown: decCalc.formula_breakdown,
        explanation_en: decCalc.explanation_en,
        explanation_hi: decCalc.explanation_hi,
        confidence_score: 0.96
      });
    }

    return res.json({
      message: `Mandi price updated to ₹${nextPrice}/kg, ${affectedBatches.length} batch decision(s) recalculated, and alerts broadcast.`,
      crop: updated.crop,
      mandi: updated.mandi,
      new_modal_price: updated.modal_price_per_kg,
      trend: updated.trend,
      recalculated_batches: affectedBatches.length
    });
  } catch (err) {
    next(err);
  }
});

export default router;
