import { Router } from 'express';
import {
  listCropConstants,
  getCropConstant,
  upsertCropConstant,
  getUserById,
  updateUserApproval,
  getSystemCounts,
  getDatabaseStatus,
  getDatabaseOverview,
  listErrorLogs,
  resolveErrorLog,
  clearResolvedErrorLogs,
  insertErrorLog,
  insertDiagnosticRun,
  listDiagnosticRuns
} from '../store.js';
import {
  getDiagnosticsOverview,
  runDiagnosticSuite,
  classifyAndSanitizeError
} from '../services/diagnosticsService.js';
import { requireAuth, requireRole, checkRateLimit, HttpError } from '../security.js';
import {
  VALID_DIAGNOSTIC_SCOPES,
  validatePositiveId,
  validateEnumField,
  validateCropConstantsPayload,
  validateStringField
} from '../validators.js';

const router = Router();

router.get('/crop-constants', requireAuth, async (req, res, next) => {
  try {
    const crops = await listCropConstants();
    const results = crops.map((c) => ({
      crop: c.crop,
      name_hi: c.name_hi,
      base_shelf_life_hours: c.base_shelf_life_hours,
      base_shelf_life_days: Math.round((c.base_shelf_life_hours / 24.0) * 10) / 10,
      base_fresh_price_per_kg: c.base_fresh_price_per_kg,
      processing_rate_per_kg: c.processing_rate_per_kg,
      processing_cost_per_kg: c.processing_cost_per_kg,
      cold_storage_rate_per_day_kg: c.cold_storage_rate_per_day_kg,
      q10_factor: c.q10_factor,
      optimal_temp_c: c.optimal_temp_c
    }));
    res.json(results);
  } catch (err) {
    next(err);
  }
});

router.post('/crop-constants', requireRole('admin'), async (req, res, next) => {
  try {
    const payload = req.body || {};
    const rawCrop = validateStringField(payload.crop, {
      min: 2,
      max: 60,
      required: true,
      label: 'Crop name'
    });

    const existing = await getCropConstant(rawCrop);
    const validated = validateCropConstantsPayload({ ...payload, crop: rawCrop }, existing);

    await upsertCropConstant(validated);

    res.json({ message: `Crop constants for ${validated.crop} updated successfully.` });
  } catch (err) {
    next(err);
  }
});

router.post('/approve-user', requireRole('admin'), async (req, res, next) => {
  try {
    const { user_id, is_approved } = req.body || {};
    const uid = validatePositiveId(user_id, 'user_id');
    if (typeof is_approved !== 'boolean') {
      throw new HttpError(400, 'is_approved must be a boolean');
    }

    const user = await getUserById(uid);
    if (!user) throw new HttpError(404, 'User not found');

    if (user.id === req.currentUser.id && !is_approved) {
      throw new HttpError(400, 'Administrators cannot revoke their own approval');
    }

    await updateUserApproval(uid, is_approved);
    res.json({
      message: `User ${user.name} approval status updated to ${is_approved}.`
    });
  } catch (err) {
    next(err);
  }
});

router.get('/system-health', requireRole('admin', 'fpo_admin'), async (req, res, next) => {
  try {
    const [counts, dbStatus] = await Promise.all([getSystemCounts(), getDatabaseStatus()]);

    res.json({
      status: dbStatus.connected && dbStatus.integrity === 'ok' ? 'healthy' : 'degraded',
      uptime_seconds: Math.floor(process.uptime()),
      db_latency_ms: dbStatus.query_latency_ms,
      database: dbStatus.engine,
      database_type: dbStatus.engine_type,
      database_integrity: dbStatus.integrity,
      prediction_engine: 'Q10 Decay + Linear Optimization (Operational)',
      rag_assistant: 'Active & Grounded',
      total_registered_users: counts.totalUsers,
      total_batches: counts.totalBatches,
      total_active_batches: counts.activeBatches,
      active_clusters: counts.totalClusters,
      unresolved_errors: counts.unresolvedErrors,
      login_events: counts.loginEvents,
      timestamp: new Date().toISOString()
    });
  } catch (err) {
    next(err);
  }
});

router.get('/database-overview', requireRole('admin', 'fpo_admin'), async (req, res, next) => {
  try {
    const overview = await getDatabaseOverview({ includeLoginHistory: true });
    res.json(overview);
  } catch (err) {
    next(err);
  }
});

// --- System Admin Health & Diagnostics Routes (strictly restricted to admin) ---
router.get('/diagnostics/overview', requireRole('admin'), async (req, res, next) => {
  try {
    const includeResolved = req.query.include_resolved !== 'false';
    const [errorLogs, diagnosticRuns] = await Promise.all([
      listErrorLogs({ limit: 50, includeResolved }),
      listDiagnosticRuns(15)
    ]);
    const overview = await getDiagnosticsOverview({ errorLogs, diagnosticRuns });
    res.json(overview);
  } catch (err) {
    next(err);
  }
});

router.post('/diagnostics/run', requireRole('admin'), async (req, res, next) => {
  try {
    const scope = validateEnumField(req.body?.scope ?? 'full', VALID_DIAGNOSTIC_SCOPES, {
      defaultValue: 'full',
      label: 'diagnostic scope',
      caseInsensitive: true
    });
    const runResult = await runDiagnosticSuite(scope);
    const saved = await insertDiagnosticRun({
      ...runResult,
      triggered_by_user_id: req.currentUser.id
    });
    res.json(saved);
  } catch (err) {
    next(err);
  }
});

router.put('/diagnostics/errors/:id/resolve', requireRole('admin'), async (req, res, next) => {
  try {
    const id = validatePositiveId(req.params.id, 'error log ID');
    const updated = await resolveErrorLog(id);
    if (!updated) {
      throw new HttpError(404, 'Error log entry not found');
    }
    res.json({ status: 'resolved', id });
  } catch (err) {
    next(err);
  }
});

router.delete('/diagnostics/errors/resolved', requireRole('admin'), async (req, res, next) => {
  try {
    const removed = await clearResolvedErrorLogs();
    res.json({ status: 'cleared', removed_count: removed });
  } catch (err) {
    next(err);
  }
});

// Authenticated frontend error reporter (captures real unexpected UI / API failures safely)
router.post('/diagnostics/client-error', requireAuth, async (req, res, next) => {
  try {
    checkRateLimit(`client_err:${req.currentUser.id}`, 20, 60);
    const body = req.body || {};
    const message = validateStringField(body.message, {
      min: 1,
      max: 1000,
      required: true,
      label: 'Error message'
    });
    const sanitized = classifyAndSanitizeError({
      err: { message },
      req: { method: body.method || 'UI', originalUrl: body.endpoint || '/frontend' },
      statusCode: Number(body.status_code) || 500,
      source: 'frontend',
      module: String(body.module || 'react-ui').slice(0, 80)
    });
    const entry = await insertErrorLog(sanitized);
    res.status(201).json({ recorded: true, id: entry.id });
  } catch (err) {
    next(err);
  }
});

export default router;
