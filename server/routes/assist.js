import { Router } from 'express';
import crypto from 'crypto';
import {
  getBatchById,
  getCropConstant,
  getLatestRecommendation,
  listMarketPrices,
  createEscalation,
  createAssistLog,
  listAssistLogsForUser
} from '../store.js';
import { AgriNexusAssist } from '../services/agrinexusAssist.js';
import { DecayEngine } from '../services/decayEngine.js';
import { requireAuth, checkRateLimit, HttpError } from '../security.js';
import {
  validateAssistChatPayload,
  validateFiniteNumber,
  validatePositiveId,
  validateStringField
} from '../validators.js';

const router = Router();

router.get('/history', requireAuth, async (req, res, next) => {
  try {
    const limit =
      req.query.limit !== undefined
        ? validateFiniteNumber(req.query.limit, { min: 1, max: 100, integer: true, label: 'Limit' })
        : 20;
    const rows = await listAssistLogsForUser(req.currentUser.id, limit);
    return res.json(rows);
  } catch (err) {
    next(err);
  }
});

router.post('/chat', requireAuth, async (req, res, next) => {
  try {
    checkRateLimit(`assist_chat:${req.currentUser.id}`, 30, 60);
    const { query, batch_id, language, history } = validateAssistChatPayload(req.body || {});

    let batchCtx = null;

    if (batch_id) {
      const batch = await getBatchById(batch_id);
      if (!batch) {
        throw new HttpError(404, 'Selected harvest batch was not found');
      }
      if (req.currentUser.role === 'farmer' && batch.farmer_id !== req.currentUser.id) {
        throw new HttpError(403, 'Access denied: you can only ask about your own batches');
      }

      const cropOverride = await getCropConstant(batch.crop);
      const dt = DecayEngine.computeBatchDigitalTwin({
        crop: batch.crop,
        harvestTime: batch.harvest_time,
        ambientTempC: batch.ambient_temp_c,
        initialQuality: batch.initial_quality,
        cropProfileOverride: cropOverride
      });
      const rec = await getLatestRecommendation(batch.id);
      const recAction = rec ? rec.recommended_action : 'sell_now';

      batchCtx = {
        id: batch.id,
        batch_code: batch.batch_code,
        crop: batch.crop,
        crop_name_hi: dt.crop_name_hi,
        quantity_kg: batch.quantity_kg,
        current_quality: dt.current_quality,
        spoilage_risk: dt.spoilage_risk,
        remaining_shelf_life_hrs: dt.remaining_shelf_life_hrs,
        remaining_shelf_life_days: dt.remaining_shelf_life_days,
        recommendation: {
          recommended_action: recAction,
          recommended_title:
            recAction === 'redirect'
              ? 'Redirect to Terminal Market'
              : recAction === 'store'
                ? 'Store in Cold Storage'
                : recAction === 'process'
                  ? 'FPO / Local Secondary Processing'
                  : 'Sell in Local Mandi',
          recommended_title_hi:
            recAction === 'redirect'
              ? 'टर्मिनल मंडी में भेजें'
              : recAction === 'store'
                ? 'कोल्ड स्टोरेज में रखें'
                : recAction === 'process'
                  ? 'एफपीओ / स्थानीय प्रसंस्करण इकाई को भेजें'
                  : 'स्थानीय मंडी में बेचें',
          best_expected_value: rec ? rec.best_expected_value : 0.0,
          explanation_en: rec ? rec.explanation_en : '',
          explanation_hi: rec ? rec.explanation_hi : ''
        }
      };
    }

    const allPrices = await listMarketPrices();
    const marketCtx = allPrices
      .filter((mp) => mp.source_type === 'agmarknet_live' || mp.source_type === 'admin_override' || mp.is_manual_override)
      .slice(0, 6)
      .map((mp) => ({
        crop: mp.crop,
        mandi: mp.mandi,
        modal_price_per_kg: mp.modal_price_per_kg,
        trend: mp.trend,
        arrivals_tonnes: mp.arrivals_tonnes
      }));

    const response = await AgriNexusAssist.answerWithLlm({
      query,
      userLang: language,
      batchContext: batchCtx,
      marketContext: marketCtx,
      history
    });

    await createAssistLog({
      user_id: req.currentUser.id,
      batch_id: batchCtx?.id || null,
      language,
      query_text: query,
      answer_text: response.answer,
      escalated: Boolean(response.escalate_to_helpdesk)
    });

    return res.json(response);
  } catch (err) {
    next(err);
  }
});

router.post('/escalate-helpdesk', requireAuth, async (req, res, next) => {
  try {
    const body = req.body || {};
    const issueTopic = validateStringField(body.issue_topic ?? 'Post-Harvest Decision Escalation', {
      min: 3,
      max: 160,
      required: true,
      label: 'Issue topic'
    });
    const queryText = validateStringField(body.query_text ?? 'Farmer request for Agronomist assistance', {
      min: 3,
      max: 1000,
      required: true,
      label: 'Escalation details'
    });

    let validBatchId = null;
    if (body.batch_id !== null && body.batch_id !== undefined && body.batch_id !== '') {
      const parsed = validatePositiveId(body.batch_id, 'batch_id');
      const batch = await getBatchById(parsed);
      if (!batch) {
        throw new HttpError(404, 'Referenced batch not found');
      }
      if (req.currentUser.role === 'farmer' && batch.farmer_id !== req.currentUser.id) {
        throw new HttpError(403, 'Access denied');
      }
      validBatchId = batch.id;
    }

    const suffix = crypto.randomInt(1000, 10000);
    const ticketId = `TICKET-FPO-${req.currentUser.id}-${suffix}`;
    await createEscalation({
      ticket_id: ticketId,
      user_id: req.currentUser.id,
      batch_id: validBatchId,
      issue_topic: issueTopic,
      query_text: queryText
    });

    res.json({
      status: 'success',
      ticket_id: ticketId,
      message:
        'Your query has been assigned to an FPO Agronomist / Market Specialist. They will call you at your registered mobile number shortly.',
      message_hi:
        'आपका प्रश्न एफपीओ कृषि विशेषज्ञ को भेज दिया गया है। वे शीघ्र ही आपके पंजीकृत मोबाइल नंबर पर संपर्क करेंगे।',
      fpo_helpdesk_number: '+91 80 2345 6789 (Toll-Free Kisan Helpdesk)'
    });
  } catch (err) {
    next(err);
  }
});

export default router;
