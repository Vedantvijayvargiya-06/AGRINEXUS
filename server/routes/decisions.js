import { Router } from 'express';
import {
  getBatchById,
  getCropConstant,
  getLatestRecommendation,
  listMarketPrices
} from '../store.js';
import { DecayEngine, DEFAULT_CROP_PROFILES } from '../services/decayEngine.js';
import { DecisionEngine } from '../services/decisionEngine.js';
import { MarketService } from '../services/marketService.js';
import { requireAuth, HttpError } from '../security.js';
import { validatePositiveId, validateSimulationPayload } from '../validators.js';

const router = Router();

router.get('/batch/:batchId', requireAuth, async (req, res, next) => {
  try {
    const batchId = validatePositiveId(req.params.batchId, 'batch ID');

    const batch = await getBatchById(batchId);
    if (!batch) throw new HttpError(404, 'Batch not found');

    if (req.currentUser.role === 'farmer' && batch.farmer_id !== req.currentUser.id) {
      throw new HttpError(403, 'Access denied: you can only view your own batch decisions');
    }

    const rec = await getLatestRecommendation(batch.id);
    if (!rec) {
      const [marketFeed, cropOverride] = await Promise.all([
        listMarketPrices(),
        getCropConstant(batch.crop)
      ]);
      const altMandi = MarketService.getBestAlternateMarket(batch.crop, '', marketFeed);
      const elapsedHrs = Math.max(
        0,
        (Date.now() - new Date(batch.harvest_time).getTime()) / 3600000
      );
      return res.json(
        DecisionEngine.evaluateBatchDecision({
          crop: batch.crop,
          quantityKg: batch.quantity_kg,
          currentQuality: batch.current_quality,
          ambientTempC: batch.ambient_temp_c,
          hoursElapsed: elapsedHrs,
          localMandiPricePerKg: cropOverride?.base_fresh_price_per_kg ?? 26.5,
          alternateMandiPricePerKg: altMandi.modal_price_per_kg,
          cropProfileOverride: cropOverride
        })
      );
    }

    return res.json({
      batch_id: batch.id,
      batch_code: batch.batch_code,
      crop: batch.crop,
      recommended_action: rec.recommended_action,
      best_expected_value: rec.best_expected_value,
      net_values: {
        sell_now: rec.net_value_sell,
        store: rec.net_value_store,
        process: rec.net_value_process,
        redirect: rec.net_value_redirect
      },
      formula_breakdown: rec.formula_breakdown,
      explanation_en: rec.explanation_en,
      explanation_hi: rec.explanation_hi,
      confidence_score: rec.confidence_score,
      generated_at: new Date(rec.generated_at).toISOString()
    });
  } catch (err) {
    next(err);
  }
});

router.post('/simulate', requireAuth, async (req, res, next) => {
  try {
    const sim = validateSimulationPayload(req.body || {}, Object.keys(DEFAULT_CROP_PROFILES));
    const cropOverride = await getCropConstant(sim.crop);

    // Reflect additional transit delay & ambient temperature impact on effective quality
    const q10 = cropOverride?.q10_factor ?? 2.0;
    const baseLife = cropOverride?.base_shelf_life_hours ?? 144.0;
    const effectiveLife = DecayEngine.computeEffectiveShelfLife(baseLife, sim.ambient_temp_c, q10);
    const simulatedQuality =
      sim.transport_delay_hours > 0
        ? DecayEngine.computeQuality(sim.transport_delay_hours, effectiveLife, sim.current_quality)
        : sim.current_quality;

    const calcRes = DecisionEngine.evaluateBatchDecision({
      crop: sim.crop,
      quantityKg: sim.quantity_kg,
      currentQuality: simulatedQuality,
      ambientTempC: sim.ambient_temp_c,
      hoursElapsed: sim.hours_elapsed,
      localMandiPricePerKg: sim.local_mandi_price_per_kg,
      alternateMandiPricePerKg: sim.alternate_mandi_price_per_kg,
      storageDays: sim.storage_days,
      projectedPriceIncreasePct: sim.projected_price_surge_pct,
      isPooled: sim.is_pooled,
      cropProfileOverride: cropOverride
    });

    res.json(calcRes);
  } catch (err) {
    next(err);
  }
});

export default router;
