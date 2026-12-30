import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Ensure stable JWT secret before loading server config/app
process.env.JWT_SECRET_KEY =
  process.env.JWT_SECRET_KEY || 'test-only-super-secret-key-with-at-least-32-chars';

const { DecayEngine, DEFAULT_CROP_PROFILES } = await import('../services/decayEngine.js');
const { DecisionEngine } = await import('../services/decisionEngine.js');
const { ClusterOptimizer } = await import('../services/clusterOptimizer.js');
const { ReportingService } = await import('../services/reportingService.js');
const { AgriNexusAssist } = await import('../services/agrinexusAssist.js');
const { setGeminiInteractionsOverrideForTests } = await import('../services/geminiClient.js');
const { inferCropCategory, resolveMandiDistance } = await import('../services/marketService.js');
const {
  closeStore,
  getUserByEmail,
  getUserByPhone,
  updateUserApproval,
  updateUserAuthState,
  upsertOtpRecord,
  deleteOtpRecord,
  translateSqlForPg,
  maskAuthIdentifier
} = await import('../store.js');
const { resetRateLimits, generateOtp } = await import('../security.js');
const { resetLocationCache } = await import('../routes/location.js');
const {
  createOAuthState,
  consumeOAuthState,
  createSessionTicket,
  consumeSessionTicket,
  resetGoogleOAuthStores
} = await import('../services/googleOAuth.js');
const { createApp } = await import('../../server.js');

function tempDbPath(prefix) {
  return path.join(os.tmpdir(), `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
}

function cleanupDbFiles(dbPath) {
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${dbPath}${suffix}`;
    if (fs.existsSync(file)) {
      fs.unlinkSync(file);
    }
  }
}

async function startServer(dbPath) {
  resetRateLimits();
  const app = await createApp({ dbPath, serveFrontend: false });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  return {
    server,
    baseUrl: `http://127.0.0.1:${addr.port}`
  };
}

async function stopServer(server) {
  await new Promise((resolve) => server.close(resolve));
  await closeStore();
}

test('DecayEngine applies Q10 temperature acceleration accurately', () => {
  assert.equal(DecayEngine.computeTemperatureFactor(20), 1);
  assert.equal(DecayEngine.computeTemperatureFactor(30), 2);
  assert.equal(DecayEngine.computeTemperatureFactor(10), 0.5);

  const q20 = DecayEngine.computeQuality(72, 144, 100);
  assert.equal(q20, 50);
});

test('DecisionEngine avoids cold-storage double-decay and respects pooling toggle', () => {
  const resPooled = DecisionEngine.evaluateBatchDecision({
    crop: 'Tomato',
    quantityKg: 1200,
    currentQuality: 85,
    hoursElapsed: 24,
    ambientTempC: 30,
    localMandiPricePerKg: 24,
    alternateMandiPricePerKg: 44,
    storageDays: 3,
    projectedPriceIncreasePct: 20,
    isPooled: true
  });

  const resHoursChanged = DecisionEngine.evaluateBatchDecision({
    crop: 'Tomato',
    quantityKg: 1200,
    currentQuality: 85,
    hoursElapsed: 72,
    ambientTempC: 30,
    localMandiPricePerKg: 24,
    alternateMandiPricePerKg: 44,
    storageDays: 3,
    projectedPriceIncreasePct: 20,
    isPooled: true
  });

  const resSolo = DecisionEngine.evaluateBatchDecision({
    crop: 'Tomato',
    quantityKg: 1200,
    currentQuality: 85,
    hoursElapsed: 24,
    ambientTempC: 30,
    localMandiPricePerKg: 24,
    alternateMandiPricePerKg: 44,
    storageDays: 3,
    projectedPriceIncreasePct: 20,
    isPooled: false
  });

  assert.equal(resPooled.net_values.store, resHoursChanged.net_values.store);
  assert.ok(resPooled.net_values.redirect > resSolo.net_values.redirect);
  assert.ok(resPooled.best_expected_value > 0);
});

test('ClusterOptimizer computes freight savings accurately', () => {
  const summary = ClusterOptimizer.evaluateClusterFreightSavings(
    [
      { id: 1, batch_code: 'B-1', farmer_id: 1, farmer_name: 'Ramesh', crop: 'Tomato', locality: 'Kolar', quantity_kg: 1200 },
      { id: 2, batch_code: 'B-2', farmer_id: 2, farmer_name: 'Suresh', crop: 'Tomato', locality: 'Kolar', quantity_kg: 1800 }
    ],
    120.0
  );
  assert.equal(summary.total_quantity_kg, 3000);
  assert.equal(summary.batch_count, 2);
  assert.ok(summary.savings_pct > 40);
});

test('AgriNexusAssist escalates out-of-scope questions safely without hallucinating', () => {
  const resp = AgriNexusAssist.answerQuery({
    query: 'Who won the cricket IPL match yesterday?',
    userLang: 'en'
  });
  assert.equal(resp.uncertain, true);
  assert.equal(resp.escalate_to_helpdesk, true);
});

test('Security: public signup blocks admin/fpo_admin escalation, demo-switch disabled by default, unauthenticated rejected', async () => {
  const dbPath = tempDbPath('agrinexus-sec');
  const { server, baseUrl } = await startServer(dbPath);
  try {
    // 1. Unauthenticated batch request must fail with 401
    const unauthRes = await fetch(`${baseUrl}/api/batches`);
    assert.equal(unauthRes.status, 401);

    // 2. Demo switch must return 403 when DEMO_MODE is not enabled
    const demoRes = await fetch(`${baseUrl}/api/auth/demo-switch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: 1 })
    });
    assert.equal(demoRes.status, 403);

    // 3. Public signup attempting role=admin must fail with 403
    const escAdminRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Attacker',
        email: 'attacker@example.com',
        password: 'StrongPassword123',
        role: 'admin'
      })
    });
    assert.equal(escAdminRes.status, 403);

    // 4. Public signup attempting role=fpo_admin must fail with 403
    const escFpoRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Attacker FPO',
        email: 'attacker-fpo@example.com',
        password: 'StrongPassword123',
        role: 'fpo_admin'
      })
    });
    assert.equal(escFpoRes.status, 403);

    // 5. Public signup with farmer role succeeds with 201 and returns token
    const farmerRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Ramesh Test',
        phone: '9123456780',
        email: 'ramesh.test@example.com',
        password: 'StrongPassword123',
        role: 'farmer'
      })
    });
    assert.equal(farmerRes.status, 201);
    const farmerJson = await farmerRes.json();
    assert.equal(farmerJson.user.role, 'farmer');
    assert.ok(farmerJson.access_token);

    // 6. Farmer cannot access admin reports or override market prices
    const reportsRes = await fetch(`${baseUrl}/api/reports/summary`, {
      headers: { Authorization: `Bearer ${farmerJson.access_token}` }
    });
    assert.equal(reportsRes.status, 403);

    const overrideRes = await fetch(`${baseUrl}/api/market/override-price`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${farmerJson.access_token}`
      },
      body: JSON.stringify({ market_price_id: 1, new_modal_price: 50 })
    });
    assert.equal(overrideRes.status, 403);

    // 7. Farmer cannot view another farmer's seeded batch (#1)
    const otherBatchRes = await fetch(`${baseUrl}/api/batches/1`, {
      headers: { Authorization: `Bearer ${farmerJson.access_token}` }
    });
    assert.equal(otherBatchRes.status, 403);
  } finally {
    await stopServer(server);
    cleanupDbFiles(dbPath);
  }
});

test('SQLite Persistence: registered farmer, created batch, and claimed admin survive server restart', async () => {
  const dbPath = tempDbPath('agrinexus-persist');
  let createdBatchCode = null;

  // Boot 1: register farmer, claim initial admin, create batch
  {
    const { server, baseUrl } = await startServer(dbPath);
    try {
      const statusRes = await fetch(`${baseUrl}/api/auth/admin-setup-status`);
      const statusJson = await statusRes.json();
      assert.equal(statusJson.needs_setup, true);

      const claimRes = await fetch(`${baseUrl}/api/auth/admin-setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'AdminSecurePassword1!' })
      });
      assert.equal(claimRes.status, 200);

      // Re-claiming must fail with 409
      const reclaimRes = await fetch(`${baseUrl}/api/auth/admin-setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'AnotherPassword1!' })
      });
      assert.equal(reclaimRes.status, 409);

      const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Sita Persistent',
          phone: '9888877777',
          email: 'sita@example.com',
          password: 'FarmerPassword123',
          role: 'farmer'
        })
      });
      assert.equal(signupRes.status, 201);
      const { access_token: token } = await signupRes.json();

      const addRes = await fetch(`${baseUrl}/api/batches`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          crop: 'Tomato',
          quantity_kg: 1500,
          ambient_temp_c: 27,
          locality: 'Kolar'
        })
      });
      assert.equal(addRes.status, 201);
      const addJson = await addRes.json();
      createdBatchCode = addJson.batch_code;
      assert.ok(createdBatchCode);
    } finally {
      await stopServer(server);
    }
  }

  // Boot 2: fresh Express server against same SQLite DB file
  {
    const { server, baseUrl } = await startServer(dbPath);
    try {
      const statusRes = await fetch(`${baseUrl}/api/auth/admin-setup-status`);
      const statusJson = await statusRes.json();
      assert.equal(statusJson.needs_setup, false);

      const loginRes = await fetch(`${baseUrl}/api/auth/login-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'sita@example.com',
          password: 'FarmerPassword123'
        })
      });
      assert.equal(loginRes.status, 200);
      const { access_token: token } = await loginRes.json();

      const batchesRes = await fetch(`${baseUrl}/api/batches`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      assert.equal(batchesRes.status, 200);
      const batches = await batchesRes.json();
      assert.ok(
        batches.some((b) => b.batch_code === createdBatchCode),
        'Created batch must persist in SQLite across restart'
      );
    } finally {
      await stopServer(server);
      cleanupDbFiles(dbPath);
    }
  }
});

test('ReportingService: empty clusters return 0% savings and zero cost/kg without hardcoded fallbacks', () => {
  const emptySummary = ReportingService.calculateFpoSummary([], []);
  assert.equal(emptySummary.avg_freight_savings_pct, 0);
  assert.equal(emptySummary.avg_solo_cost_per_kg, 0);
  assert.equal(emptySummary.avg_pooled_cost_per_kg, 0);
  assert.equal(emptySummary.total_freight_savings_inr, 0);

  const populatedSummary = ReportingService.calculateFpoSummary(
    [{ quantity_kg: 3000, best_expected_value: 90000, crop: 'Tomato', recommended_action: 'redirect' }],
    [{ individual_cost_total: 15000, pooled_cost_total: 6000, total_quantity_kg: 3000 }]
  );
  assert.equal(populatedSummary.avg_freight_savings_pct, 60);
  assert.equal(populatedSummary.avg_solo_cost_per_kg, 5);
  assert.equal(populatedSummary.avg_pooled_cost_per_kg, 2);
});

test('Cluster optimize-candidates preserves existing cluster_id and market override recalculates recommendations', async () => {
  const dbPath = tempDbPath('agrinexus-fixes');
  const { server, baseUrl } = await startServer(dbPath);
  try {
    // Claim admin to obtain admin JWT
    const claimRes = await fetch(`${baseUrl}/api/auth/admin-setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'AdminStrongPassword1!' })
    });
    assert.equal(claimRes.status, 200);
    const { access_token: adminToken } = await claimRes.json();

    // Register a farmer and add two unclustered Onion batches
    const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Cluster Fix Farmer',
        phone: '9777766666',
        email: 'cluster.farmer@example.com',
        password: 'FarmerPassword123',
        role: 'farmer'
      })
    });
    assert.equal(signupRes.status, 201);
    const { access_token: farmerToken } = await signupRes.json();

    // Check existing seeded Tomato batches keep their original cluster_id after optimize-candidates
    const beforeBatchesRes = await fetch(`${baseUrl}/api/batches`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    const beforeBatches = await beforeBatchesRes.json();
    const seededClusteredBatch = beforeBatches.find((b) => b.cluster_id !== null);
    assert.ok(seededClusteredBatch, 'Seed DB should include an already-clustered Tomato batch');
    const originalClusterId = seededClusteredBatch.cluster_id;

    // Create two unclustered Onion batches
    for (const qty of [1100, 1400]) {
      const addRes = await fetch(`${baseUrl}/api/batches`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${farmerToken}`
        },
        body: JSON.stringify({
          crop: 'Onion',
          quantity_kg: qty,
          ambient_temp_c: 26,
          locality: 'Kolar'
        })
      });
      assert.equal(addRes.status, 201);
    }

    // Run optimize-candidates for all crops
    const optRes = await fetch(`${baseUrl}/api/clusters/optimize-candidates`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(optRes.status, 200);
    const optJson = await optRes.json();
    assert.ok(
      Array.isArray(optJson.candidates) && optJson.candidates.some((c) => c.crop === 'Onion'),
      'Should propose Onion cluster for unclustered batches'
    );

    // Verify seeded already-clustered batch did NOT have its cluster_id overwritten
    const afterBatchesRes = await fetch(`${baseUrl}/api/batches`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    const afterBatches = await afterBatchesRes.json();
    const sameBatchAfter = afterBatches.find((b) => b.id === seededClusteredBatch.id);
    assert.equal(sameBatchAfter.cluster_id, originalClusterId);

    // Override Tomato market price and verify active Tomato batch recommendations recalculate in SQLite
    const marketRes = await fetch(`${baseUrl}/api/market/prices?crop=Tomato`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    const prices = await marketRes.json();
    assert.ok(prices.length > 0);
    const targetPrice = prices[0];

    const seededRecBefore = await (
      await fetch(`${baseUrl}/api/decisions/batch/${seededClusteredBatch.id}`, {
        headers: { Authorization: `Bearer ${adminToken}` }
      })
    ).json();

    const overrideRes = await fetch(`${baseUrl}/api/market/override-price`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`
      },
      body: JSON.stringify({ market_price_id: targetPrice.id, new_modal_price: 95 })
    });
    assert.equal(overrideRes.status, 200);
    const overrideJson = await overrideRes.json();
    assert.ok(overrideJson.recalculated_batches >= 1);

    const seededRecAfter = await (
      await fetch(`${baseUrl}/api/decisions/batch/${seededClusteredBatch.id}`, {
        headers: { Authorization: `Bearer ${adminToken}` }
      })
    ).json();
    assert.notEqual(
      seededRecAfter.best_expected_value,
      seededRecBefore.best_expected_value,
      'Market price override must persist recalculated batch recommendation'
    );
  } finally {
    await stopServer(server);
    cleanupDbFiles(dbPath);
  }
});

test('Auth OTP setup enforces approval, lockout, and whitespace password checks', async () => {
  const dbPath = tempDbPath('agrinexus-auth-hardening');
  const { server, baseUrl } = await startServer(dbPath);
  try {
    const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Lockout Farmer',
        phone: '9666655555',
        email: 'lockout@example.com',
        password: 'InitialPassword123',
        role: 'farmer'
      })
    });
    assert.equal(signupRes.status, 201);

    // Whitespace-only password rejected on login/signup
    const blankSignup = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Blank Pass',
        phone: '9666655551',
        email: 'blank@example.com',
        password: '        ',
        role: 'farmer'
      })
    });
    assert.equal(blankSignup.status, 400);

    // Request OTP endpoint succeeds cleanly without leaking OTP when DEMO_MODE=false
    const otpReq = await fetch(`${baseUrl}/api/auth/request-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '9666655555' })
    });
    assert.equal(otpReq.status, 200);
    const otpJson = await otpReq.json();
    assert.equal(otpJson.demo_note, null);

    // Clear cooldown so test can generate a deterministic OTP directly
    await deleteOtpRecord('9666655555');
    const { otpCode } = await generateOtp('9666655555');

    const user = await getUserByEmail('lockout@example.com');
    await updateUserApproval(user.id, false);

    const setupBlocked = await fetch(`${baseUrl}/api/auth/setup-password-with-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        phone: '9666655555',
        otp: otpCode,
        new_password: 'NewPassword123!'
      })
    });
    assert.equal(setupBlocked.status, 403);

    // Re-approve, lock user via failed attempts, confirm OTP reset fails 403
    await updateUserApproval(user.id, true);
    await updateUserAuthState(user.id, 0, new Date(Date.now() + 15 * 60000));
    const lockedSetup = await fetch(`${baseUrl}/api/auth/setup-password-with-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        phone: '9666655555',
        otp: otpCode,
        new_password: 'NewPassword123!'
      })
    });
    assert.equal(lockedSetup.status, 403);

    // Unlock user and confirm valid OTP resets password cleanly
    await updateUserAuthState(user.id, 0, null);
    const validSetup = await fetch(`${baseUrl}/api/auth/setup-password-with-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        phone: '9666655555',
        otp: otpCode,
        new_password: 'NewPassword123!'
      })
    });
    assert.equal(validSetup.status, 200);
    const validSetupJson = await validSetup.json();
    assert.ok(validSetupJson.access_token);
  } finally {
    await stopServer(server);
    cleanupDbFiles(dbPath);
  }
});

test('System Health & Diagnostics module enforces admin-only RBAC, runs safe checks, and sanitizes/resolves error logs', async () => {
  const dbPath = tempDbPath('agrinexus-diagnostics');
  const { server, baseUrl } = await startServer(dbPath);
  try {
    // Setup admin + farmer
    const claimRes = await fetch(`${baseUrl}/api/auth/admin-setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'AdminStrongPassword1!' })
    });
    const { access_token: adminToken } = await claimRes.json();

    const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Diag Farmer',
        phone: '9555544444',
        email: 'diag.farmer@example.com',
        password: 'FarmerPassword123',
        role: 'farmer'
      })
    });
    const { access_token: farmerToken } = await signupRes.json();

    // 1. Farmer strictly blocked from diagnostics overview, run, and resolve endpoints
    const farmerOverviewRes = await fetch(`${baseUrl}/api/admin/diagnostics/overview`, {
      headers: { Authorization: `Bearer ${farmerToken}` }
    });
    assert.equal(farmerOverviewRes.status, 403);

    const farmerRunRes = await fetch(`${baseUrl}/api/admin/diagnostics/run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${farmerToken}`
      },
      body: JSON.stringify({ scope: 'full' })
    });
    assert.equal(farmerRunRes.status, 403);

    // 2. Real system-health reports numeric uptime_seconds & db_latency_ms
    const healthRes = await fetch(`${baseUrl}/api/admin/system-health`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.database_integrity, 'ok');
    assert.equal(typeof healthJson.uptime_seconds, 'number');
    assert.equal(typeof healthJson.db_latency_ms, 'number');

    // 3. Trigger real 404 + sanitized frontend error log (with sensitive Bearer string inside message)
    const missingRes = await fetch(`${baseUrl}/api/non-existent-diag-probe`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(missingRes.status, 404);

    const clientErrRes = await fetch(`${baseUrl}/api/admin/diagnostics/client-error`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${farmerToken}`
      },
      body: JSON.stringify({
        message: 'Render failed with Bearer supersecrettoken123 and password=mysecretpass',
        module: 'WhatIfSimulator',
        endpoint: '/simulator',
        status_code: 500
      })
    });
    assert.equal(clientErrRes.status, 201);
    const clientErrJson = await clientErrRes.json();
    assert.ok(clientErrJson.id);

    // 4. Admin executes full diagnostic suite
    const runRes = await fetch(`${baseUrl}/api/admin/diagnostics/run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`
      },
      body: JSON.stringify({ scope: 'full' })
    });
    assert.equal(runRes.status, 200);
    const runJson = await runRes.json();
    assert.ok(runJson.run_id.startsWith('DIAG-'));
    assert.equal(runJson.failed_checks, 0);
    assert.ok(runJson.passed_checks >= 7);

    // 5. Admin inspects overview: verifies secret redaction & resolves error log
    const overviewRes = await fetch(`${baseUrl}/api/admin/diagnostics/overview`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(overviewRes.status, 200);
    const overview = await overviewRes.json();
    assert.equal(overview.database.integrity, 'ok');
    assert.ok(Array.isArray(overview.integrations) && overview.integrations.length >= 4);
    assert.ok(overview.diagnostic_runs.some((r) => r.run_id === runJson.run_id));

    const capturedClientErr = overview.error_logs.find((e) => e.id === clientErrJson.id);
    assert.ok(capturedClientErr, 'Client error should appear in diagnostics overview');
    assert.ok(!capturedClientErr.message.includes('supersecrettoken123'));
    assert.ok(!capturedClientErr.message.includes('mysecretpass'));
    assert.ok(capturedClientErr.message.includes('[REDACTED]'));
    assert.ok(capturedClientErr.root_cause && capturedClientErr.recommended_fix);

    const resolveRes = await fetch(`${baseUrl}/api/admin/diagnostics/errors/${clientErrJson.id}/resolve`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(resolveRes.status, 200);

    const clearRes = await fetch(`${baseUrl}/api/admin/diagnostics/errors/resolved`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(clearRes.status, 200);
    const clearJson = await clearRes.json();
    assert.ok(clearJson.removed_count >= 1);
  } finally {
    await stopServer(server);
    cleanupDbFiles(dbPath);
  }
});

test('Demo OTP flow: exposes inline demo_otp strictly for 6 predefined accounts when enabled, enforces expiry/reuse/attempts, and hides non-demo OTPs', async () => {
  const dbPath = tempDbPath('agrinexus-demo-otp');
  const prevFlag = process.env.DEMO_OTP_DISPLAY_ENABLED;
  process.env.DEMO_OTP_DISPLAY_ENABLED = 'true';

  const { server, baseUrl } = await startServer(dbPath);
  try {
    const predefinedAccounts = [
      { phone: '9876543210', role: 'farmer' },
      { phone: '9876543211', role: 'farmer' },
      { phone: '9876543212', role: 'farmer' },
      { phone: '9876543299', role: 'fpo_admin' },
      { phone: '9876543300', role: 'buyer' },
      { phone: '9876543399', role: 'admin' }
    ];

    // 1. All 6 predefined demo numbers receive a 6-digit demo_otp and authenticate to exact roles
    for (const account of predefinedAccounts) {
      resetRateLimits();
      const reqRes = await fetch(`${baseUrl}/api/auth/request-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: account.phone })
      });
      assert.equal(reqRes.status, 200);
      const reqJson = await reqRes.json();
      assert.equal(reqJson.delivered, true);
      assert.equal(reqJson.is_demo_otp, true);
      assert.match(reqJson.demo_otp, /^\d{6}$/);
      assert.equal(reqJson.demo_note, null);

      const verifyRes = await fetch(`${baseUrl}/api/auth/login-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: account.phone, otp: reqJson.demo_otp })
      });
      assert.equal(verifyRes.status, 200);
      const verifyJson = await verifyRes.json();
      assert.equal(verifyJson.user.role, account.role);
      assert.ok(verifyJson.access_token);

      // 2. Single-use enforcement: reusing the same OTP immediately fails
      const reuseRes = await fetch(`${baseUrl}/api/auth/login-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: account.phone, otp: reqJson.demo_otp })
      });
      assert.equal(reuseRes.status, 400);
    }

    // 3. Resend cooldown enforcement on active unused OTP
    resetRateLimits();
    await deleteOtpRecord('9876543210');
    const firstReq = await fetch(`${baseUrl}/api/auth/request-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '9876543210' })
    });
    assert.equal(firstReq.status, 200);
    const secondReq = await fetch(`${baseUrl}/api/auth/request-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '9876543210' })
    });
    assert.equal(secondReq.status, 429);

    // 4. 5-minute OTP expiration enforcement
    await deleteOtpRecord('9876543212');
    const expReq = await fetch(`${baseUrl}/api/auth/request-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '9876543212' })
    });
    const expJson = await expReq.json();
    const { default: cryptoMod } = await import('node:crypto');
    await upsertOtpRecord('9876543212', {
      otpHash: cryptoMod.createHash('sha256').update(expJson.demo_otp).digest('hex'),
      createdAt: Date.now() / 1000 - 305,
      attempts: 0,
      used: false
    });
    const expiredLoginRes = await fetch(`${baseUrl}/api/auth/login-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '9876543212', otp: expJson.demo_otp })
    });
    assert.equal(expiredLoginRes.status, 400);

    // 5. Invalid OTP rejection & lockout after 5 wrong attempts
    await deleteOtpRecord('9876543211');
    const lockReq = await fetch(`${baseUrl}/api/auth/request-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '9876543211' })
    });
    const lockJson = await lockReq.json();
    const wrongOtp = lockJson.demo_otp === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) {
      const badRes = await fetch(`${baseUrl}/api/auth/login-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '9876543211', otp: wrongOtp })
      });
      assert.equal(badRes.status, 401);
    }
    const lockedRes = await fetch(`${baseUrl}/api/auth/login-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '9876543211', otp: lockJson.demo_otp })
    });
    assert.equal(lockedRes.status, 403);
    const farmerUser = await getUserByPhone('9876543211');
    await updateUserAuthState(farmerUser.id, 0, null);

    // 6. Non-demo registered farmer AND arbitrary unregistered number NEVER receive demo_otp
    resetRateLimits();
    const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Real Farmer',
        phone: '9444433333',
        email: 'real.farmer@example.com',
        password: 'RealPassword123',
        role: 'farmer'
      })
    });
    assert.equal(signupRes.status, 201);

    for (const nonDemoPhone of ['9444433333', '9111122222']) {
      const nonDemoRes = await fetch(`${baseUrl}/api/auth/request-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: nonDemoPhone })
      });
      assert.equal(nonDemoRes.status, 200);
      const nonDemoJson = await nonDemoRes.json();
      assert.equal(nonDemoJson.delivered, false);
      assert.equal(nonDemoJson.is_demo_otp, false);
      assert.equal(nonDemoJson.demo_otp, null);
      assert.equal(nonDemoJson.demo_note, null);
      assert.match(nonDemoJson.message, /SMS gateway is not configured/i);
    }

    // 7. When DEMO_OTP_DISPLAY_ENABLED is disabled, even predefined demo numbers do NOT return demo_otp
    process.env.DEMO_OTP_DISPLAY_ENABLED = 'false';
    await deleteOtpRecord('9876543210');
    const disabledRes = await fetch(`${baseUrl}/api/auth/request-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '9876543210' })
    });
    assert.equal(disabledRes.status, 200);
    const disabledJson = await disabledRes.json();
    assert.equal(disabledJson.delivered, false);
    assert.equal(disabledJson.is_demo_otp, false);
    assert.equal(disabledJson.demo_otp, null);
  } finally {
    if (prevFlag === undefined) {
      delete process.env.DEMO_OTP_DISPLAY_ENABLED;
    } else {
      process.env.DEMO_OTP_DISPLAY_ENABLED = prevFlag;
    }
    await stopServer(server);
    cleanupDbFiles(dbPath);
  }
});

test('Google OAuth 2.0 + PKCE: enforces CSRF state binding, exact Origin check, single-use ticket handoff, least-privilege signup, and preserves existing roles', async () => {
  const dbPath = tempDbPath('agrinexus-google-oauth');
  const prevEnv = {
    APP_URL: process.env.APP_URL,
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET
  };
  const originalFetch = globalThis.fetch;

  resetGoogleOAuthStores();

  // Unit check: browser-bound CSRF state and single-use session ticket
  const { state: s1, nonce: n1, codeChallenge: cc1 } = createOAuthState();
  assert.ok(s1 && n1 && cc1);
  assert.equal(consumeOAuthState(s1, 'wrong-nonce'), null); // Wrong nonce consumes & rejects
  assert.equal(consumeOAuthState(s1, n1), null); // Replay fails

  const t1 = createSessionTicket(42);
  assert.equal(consumeSessionTicket(t1), 42);
  assert.equal(consumeSessionTicket(t1), null); // Single-use

  // Integration check: start server unconfigured first
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
  process.env.APP_URL = 'https://agrinexus.example.test';

  const { server, baseUrl } = await startServer(dbPath);
  try {
    // 1. Unconfigured status and URL endpoint
    const statusOff = await (await originalFetch(`${baseUrl}/api/auth/google/status`)).json();
    assert.equal(statusOff.configured, false);

    const urlOff = await originalFetch(`${baseUrl}/api/auth/google/url`);
    assert.equal(urlOff.status, 503);

    // 2. Configure Google OAuth env vars
    process.env.GOOGLE_CLIENT_ID = 'test-google-client-id.apps.googleusercontent.com';
    process.env.GOOGLE_CLIENT_SECRET = 'test-google-client-secret';

    const statusOn = await (await originalFetch(`${baseUrl}/api/auth/google/status`)).json();
    assert.equal(statusOn.configured, true);

    // Helper to extract cookie value from Set-Cookie array
    function getCookiePair(resp, name) {
      const list = resp.headers.getSetCookie ? resp.headers.getSetCookie() : [];
      for (const raw of list) {
        const pair = raw.split(';')[0];
        if (pair.startsWith(`${name}=`)) return pair;
      }
      return '';
    }

    // 3. /google/url returns Google auth URL with PKCE S256 & APP_URL callback + HttpOnly state cookie
    const urlResp = await originalFetch(`${baseUrl}/api/auth/google/url`);
    assert.equal(urlResp.status, 200);
    const { url: authUrlStr } = await urlResp.json();
    const authUrl = new URL(authUrlStr);
    assert.equal(authUrl.origin, 'https://accounts.google.com');
    assert.equal(authUrl.searchParams.get('client_id'), process.env.GOOGLE_CLIENT_ID);
    assert.equal(authUrl.searchParams.get('redirect_uri'), 'https://agrinexus.example.test/api/auth/google/callback');
    assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(authUrl.searchParams.get('code_challenge'));
    const stateParam = authUrl.searchParams.get('state');
    const stateCookie = getCookiePair(urlResp, 'oauth_state_nonce');
    assert.ok(stateCookie);

    const rawSetCookies = urlResp.headers.getSetCookie();
    const stateSetCookie = rawSetCookies.find((c) => c.startsWith('oauth_state_nonce='));
    assert.match(stateSetCookie, /HttpOnly/i);
    assert.match(stateSetCookie, /SameSite=None/i);
    assert.match(stateSetCookie, /Secure/i);

    // 4. Callback with missing/wrong cookie fails 400 with OAUTH_AUTH_ERROR HTML
    const badCb = await originalFetch(
      `${baseUrl}/api/auth/google/callback?code=fake&state=${encodeURIComponent(stateParam)}`
    );
    assert.equal(badCb.status, 400);
    const badHtml = await badCb.text();
    assert.ok(badHtml.includes('OAUTH_AUTH_ERROR'));

    // 5. Mock Google token & userinfo endpoints for a brand-new verified Google user
    const makeIdToken = (claims) => {
      const h = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
      const p = Buffer.from(JSON.stringify(claims)).toString('base64url');
      return `${h}.${p}.sig`;
    };
    const mockGoogleFetch = (profile) => async (url, init) => {
      const u = String(url);
      if (u.startsWith('https://oauth2.googleapis.com/token')) {
        return new Response(
          JSON.stringify({
            access_token: 'mock-google-access-token',
            id_token: makeIdToken({
              iss: 'https://accounts.google.com',
              aud: process.env.GOOGLE_CLIENT_ID,
              exp: Math.floor(Date.now() / 1000) + 3600,
              sub: profile.sub,
              email_verified: profile.email_verified
            })
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.startsWith('https://openidconnect.googleapis.com/v1/userinfo')) {
        return new Response(JSON.stringify(profile), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return originalFetch(url, init);
    };

    const urlResp2 = await originalFetch(`${baseUrl}/api/auth/google/url`);
    const state2 = new URL((await urlResp2.json()).url).searchParams.get('state');
    const cookie2 = getCookiePair(urlResp2, 'oauth_state_nonce');

    globalThis.fetch = mockGoogleFetch({
      sub: 'google-sub-123',
      email: 'new.google.farmer@gmail.com',
      email_verified: true,
      name: 'Google Farmer Test'
    });

    const goodCb = await originalFetch(
      `${baseUrl}/api/auth/google/callback?code=authcode123&state=${encodeURIComponent(state2)}`,
      { headers: { Cookie: cookie2 } }
    );
    assert.equal(goodCb.status, 200);
    const goodHtml = await goodCb.text();
    assert.ok(goodHtml.includes('OAUTH_AUTH_SUCCESS'));
    assert.ok(!goodHtml.includes('access_token'), 'Callback HTML must never leak tokens');
    const ticketCookie = getCookiePair(goodCb, 'agrinexus_oauth_sid');
    assert.ok(ticketCookie);

    // 6. Session handoff strictly enforces exact APP_URL Origin
    const badOriginSession = await originalFetch(`${baseUrl}/api/auth/google/session`, {
      method: 'POST',
      headers: { Cookie: ticketCookie, Origin: 'https://evil.example.com' }
    });
    assert.equal(badOriginSession.status, 403);

    const goodSession = await originalFetch(`${baseUrl}/api/auth/google/session`, {
      method: 'POST',
      headers: { Cookie: ticketCookie, Origin: 'https://agrinexus.example.test' }
    });
    assert.equal(goodSession.status, 200);
    const sessionJson = await goodSession.json();
    assert.ok(sessionJson.access_token);
    assert.equal(sessionJson.user.role, 'farmer'); // Least-privilege public signup
    assert.equal(sessionJson.user.email, 'new.google.farmer@gmail.com');

    // Replay of the same session ticket fails 401
    const replaySession = await originalFetch(`${baseUrl}/api/auth/google/session`, {
      method: 'POST',
      headers: { Cookie: ticketCookie, Origin: 'https://agrinexus.example.test' }
    });
    assert.equal(replaySession.status, 401);

    // 7. Existing admin keeps admin role when signing in via verified Google email
    const urlResp3 = await originalFetch(`${baseUrl}/api/auth/google/url`);
    const state3 = new URL((await urlResp3.json()).url).searchParams.get('state');
    const cookie3 = getCookiePair(urlResp3, 'oauth_state_nonce');
    globalThis.fetch = mockGoogleFetch({
      sub: 'google-sub-admin',
      email: 'superadmin@agrinexus.gov.in',
      email_verified: true,
      name: 'System Administrator'
    });
    const adminCb = await originalFetch(
      `${baseUrl}/api/auth/google/callback?code=authcode456&state=${encodeURIComponent(state3)}`,
      { headers: { Cookie: cookie3 } }
    );
    assert.equal(adminCb.status, 200);
    const adminTicket = getCookiePair(adminCb, 'agrinexus_oauth_sid');
    const adminSession = await (
      await originalFetch(`${baseUrl}/api/auth/google/session`, {
        method: 'POST',
        headers: { Cookie: adminTicket, Origin: 'https://agrinexus.example.test' }
      })
    ).json();
    assert.equal(adminSession.user.role, 'admin');

    // 8. Unverified Google email is rejected cleanly
    const urlResp4 = await originalFetch(`${baseUrl}/api/auth/google/url`);
    const state4 = new URL((await urlResp4.json()).url).searchParams.get('state');
    const cookie4 = getCookiePair(urlResp4, 'oauth_state_nonce');
    globalThis.fetch = mockGoogleFetch({
      sub: 'google-sub-unverified',
      email: 'unverified@gmail.com',
      email_verified: false,
      name: 'Unverified User'
    });
    const unverifiedCb = await originalFetch(
      `${baseUrl}/api/auth/google/callback?code=authcode789&state=${encodeURIComponent(state4)}`,
      { headers: { Cookie: cookie4 } }
    );
    assert.equal(unverifiedCb.status, 400);
    assert.ok((await unverifiedCb.text()).includes('OAUTH_AUTH_ERROR'));
  } finally {
    globalThis.fetch = originalFetch;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetGoogleOAuthStores();
    await stopServer(server);
    cleanupDbFiles(dbPath);
  }
});

test('Location reverse geocoding validates coordinates, permits self geolocation, and falls back honestly', async () => {
  resetRateLimits();
  resetLocationCache();
  const dbPath = tempDbPath('agrinexus-location');
  const { server, baseUrl } = await startServer(dbPath);
  const originalFetch = globalThis.fetch;

  try {
    // 1. Permissions-Policy header allows same-origin geolocation
    const healthResp = await originalFetch(`${baseUrl}/api/health`);
    assert.equal(healthResp.status, 200);
    const permPolicy = healthResp.headers.get('permissions-policy') || '';
    assert.ok(permPolicy.includes('geolocation=(self)'), `Unexpected Permissions-Policy: ${permPolicy}`);

    // 2. Rejects missing or out-of-range coordinates with 400
    assert.equal((await originalFetch(`${baseUrl}/api/location/reverse`)).status, 400);
    assert.equal((await originalFetch(`${baseUrl}/api/location/reverse?lat=999&lng=78`)).status, 400);
    assert.equal((await originalFetch(`${baseUrl}/api/location/reverse?lat=13&lng=abc`)).status, 400);

    // 3. Formats mocked Nominatim + Open-Meteo responses cleanly
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (url.startsWith('https://nominatim.openstreetmap.org/reverse')) {
        return new Response(
          JSON.stringify({
            address: {
              village: 'Malur',
              state_district: 'Kolar',
              state: 'Karnataka'
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.startsWith('https://api.open-meteo.com/v1/forecast')) {
        return new Response(
          JSON.stringify({
            current: { temperature_2m: 26.4 }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return originalFetch(input, init);
    };

    const okResp = await originalFetch(`${baseUrl}/api/location/reverse?lat=13.0044&lng=77.9377`);
    assert.equal(okResp.status, 200);
    const okData = await okResp.json();
    assert.equal(okData.locality, 'Malur');
    assert.equal(okData.label, 'Malur, Kolar, Karnataka');
    assert.equal(okData.location, 'Malur, Kolar Farm Gate');
    assert.equal(okData.source, 'nominatim');
    assert.equal(okData.temperature_c, 26.4);
    assert.equal(okData.weather_source, 'open_meteo');

    // 4. Falls back honestly to GPS coordinates and null temperature when upstreams fail
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (
        url.startsWith('https://nominatim.openstreetmap.org/reverse') ||
        url.startsWith('https://api.open-meteo.com/v1/forecast') ||
        url.startsWith('https://wttr.in/')
      ) {
        throw new Error('Upstream offline');
      }
      return originalFetch(input, init);
    };

    const fbResp = await originalFetch(`${baseUrl}/api/location/reverse?lat=22.7196&lng=75.8577`);
    assert.equal(fbResp.status, 200);
    const fbData = await fbResp.json();
    assert.equal(fbData.source, 'coordinates_fallback');
    assert.equal(fbData.locality, '22.7196, 75.8577');
    assert.equal(fbData.label, 'GPS (22.7196, 75.8577)');
    assert.equal(fbData.temperature_c, null);
    assert.equal(fbData.weather_source, null);

    // 5. /api/location/weather validates locality name and fetches live temperature
    assert.equal((await originalFetch(`${baseUrl}/api/location/weather`)).status, 400);
    assert.equal((await originalFetch(`${baseUrl}/api/location/weather?locality=a`)).status, 400);

    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (url.startsWith('https://geocoding-api.open-meteo.com/v1/search')) {
        return new Response(
          JSON.stringify({
            results: [{ name: 'Indore', admin1: 'Madhya Pradesh', latitude: 22.7196, longitude: 75.8577 }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.startsWith('https://api.open-meteo.com/v1/forecast')) {
        return new Response(
          JSON.stringify({ current: { temperature_2m: 19.5 } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return originalFetch(input, init);
    };

    const wxResp = await originalFetch(`${baseUrl}/api/location/weather?locality=Indore`);
    assert.equal(wxResp.status, 200);
    const wxData = await wxResp.json();
    assert.equal(wxData.locality, 'Indore');
    assert.equal(wxData.label, 'Indore, Madhya Pradesh');
    assert.equal(wxData.temperature_c, 19.5);
    assert.equal(wxData.weather_source, 'open_meteo');

    // 6. Falls back to wttr.in when Open-Meteo returns HTTP 429 (Render shared IP rate-limit)
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (url.startsWith('https://geocoding-api.open-meteo.com/v1/search')) {
        return new Response(
          JSON.stringify({
            results: [{ name: 'Bhopal', admin1: 'Madhya Pradesh', latitude: 23.2599, longitude: 77.4126 }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.startsWith('https://api.open-meteo.com/v1/forecast')) {
        return new Response(JSON.stringify({ error: true, reason: 'Hourly limit exceeded' }), {
          status: 429,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.startsWith('https://wttr.in/')) {
        return new Response(JSON.stringify({ current_condition: [{ temp_C: '21' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return originalFetch(input, init);
    };

    const backupResp = await originalFetch(`${baseUrl}/api/location/weather?locality=Bhopal`);
    assert.equal(backupResp.status, 200);
    const backupData = await backupResp.json();
    assert.equal(backupData.locality, 'Bhopal');
    assert.equal(backupData.temperature_c, 21);
    assert.equal(backupData.weather_source, 'wttr_in');
  } finally {
    globalThis.fetch = originalFetch;
    resetLocationCache();
    await stopServer(server);
    cleanupDbFiles(dbPath);
  }
});

test('Live Agmarknet market sync converts ₹/quintal to ₹/kg, preserves FPO overrides, and fails cleanly when unconfigured', async () => {
  resetRateLimits();
  const prevKey = process.env.DATA_GOV_API_KEY;
  const prevDemoOtp = process.env.DEMO_OTP_DISPLAY_ENABLED;
  delete process.env.DATA_GOV_API_KEY;
  process.env.DEMO_OTP_DISPLAY_ENABLED = 'true';

  const dbPath = tempDbPath('agrinexus-live-market');
  const { server, baseUrl } = await startServer(dbPath);
  const originalFetch = globalThis.fetch;

  try {
    // Authenticate via farmer demo account
    const otpReq = await (
      await originalFetch(`${baseUrl}/api/auth/request-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '9876543210' })
      })
    ).json();
    const farmerAuth = await (
      await originalFetch(`${baseUrl}/api/auth/login-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '9876543210', otp: otpReq.demo_otp })
      })
    ).json();
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${farmerAuth.access_token}`
    };

    // 1. Unconfigured status and 503 sync response
    const stOff = await (await originalFetch(`${baseUrl}/api/market/status`, { headers: authHeaders })).json();
    assert.equal(stOff.live_configured, false);
    assert.equal(stOff.live_count, 0);

    const syncOff = await originalFetch(`${baseUrl}/api/market/sync-live`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({})
    });
    assert.equal(syncOff.status, 503);
    const syncOffJson = await syncOff.json();
    assert.ok(!/DATA_GOV_API_KEY|Render/i.test(syncOffJson.detail || ''), `Leaked internal jargon: ${syncOffJson.detail}`);
    assert.match(syncOffJson.detail || '', /temporarily unavailable/i);

    // 2. Apply an FPO override on an existing entry to ensure live sync preserves it
    const fpoOtp = await (
      await originalFetch(`${baseUrl}/api/auth/request-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '9876543299' })
      })
    ).json();
    const fpoAuth = await (
      await originalFetch(`${baseUrl}/api/auth/login-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '9876543299', otp: fpoOtp.demo_otp })
      })
    ).json();
    const pricesBefore = await (
      await originalFetch(`${baseUrl}/api/market/prices`, { headers: authHeaders })
    ).json();
    const kolarTomato = pricesBefore.find((p) => p.crop === 'Tomato' && p.mandi === 'Kolar APMC Mandi');
    assert.ok(kolarTomato);
    const ovResp = await originalFetch(`${baseUrl}/api/market/override-price`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fpoAuth.access_token}`
      },
      body: JSON.stringify({ market_price_id: kolarTomato.id, new_modal_price: 55 })
    });
    assert.equal(ovResp.status, 200);

    // 3. Enable DATA_GOV_API_KEY and mock api.data.gov.in response
    process.env.DATA_GOV_API_KEY = 'test-data-gov-key';
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (url.startsWith('https://api.data.gov.in/resource/')) {
        return new Response(
          JSON.stringify({
            records: [
              {
                commodity: 'Tomato',
                market: 'Kolar APMC Mandi',
                state: 'Karnataka',
                min_price: '2000',
                max_price: '3000',
                modal_price: '2500',
                arrival_date: '30/12/2026'
              },
              {
                commodity: 'Onion',
                market: 'Indore',
                state: 'Madhya Pradesh',
                min_price: '1800',
                max_price: '2600',
                modal_price: '2200',
                arrival_date: '30/12/2026'
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return originalFetch(input, init);
    };

    const syncResp = await originalFetch(`${baseUrl}/api/market/sync-live`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({})
    });
    assert.equal(syncResp.status, 200);
    const syncData = await syncResp.json();
    assert.equal(syncData.synced_count, 1);
    assert.equal(syncData.skipped_overrides, 1);

    const pricesAfter = await (
      await originalFetch(`${baseUrl}/api/market/prices`, { headers: authHeaders })
    ).json();
    const indoreOnion = pricesAfter.find((p) => p.crop === 'Onion' && p.mandi === 'Indore APMC Mandi');
    assert.ok(indoreOnion);
    assert.equal(indoreOnion.modal_price_per_kg, 22);
    assert.equal(indoreOnion.min_price_per_kg, 18);
    assert.equal(indoreOnion.max_price_per_kg, 26);
    assert.equal(indoreOnion.source_type, 'agmarknet_live');

    const kolarAfter = pricesAfter.find((p) => p.id === kolarTomato.id);
    assert.equal(kolarAfter.modal_price_per_kg, 55);
    assert.equal(kolarAfter.source_type, 'admin_override');

    const stOn = await (await originalFetch(`${baseUrl}/api/market/status`, { headers: authHeaders })).json();
    assert.equal(stOn.live_configured, true);
    assert.equal(stOn.live_count, 1);
    assert.equal(stOn.override_count, 1);
  } finally {
    globalThis.fetch = originalFetch;
    if (prevKey === undefined) delete process.env.DATA_GOV_API_KEY;
    else process.env.DATA_GOV_API_KEY = prevKey;
    if (prevDemoOtp === undefined) delete process.env.DEMO_OTP_DISPLAY_ENABLED;
    else process.env.DEMO_OTP_DISPLAY_ENABLED = prevDemoOtp;
    await stopServer(server);
    cleanupDbFiles(dbPath);
  }
});

test('Harvest categories, live_only market feed (no demo seed), category filter, and GPS Haversine distance work accurately', async () => {
  // 1. All 22 harvest profiles across 6 categories are registered
  for (const [cropName, expectedCat] of [
    ['Tomato', 'Vegetables'],
    ['Mango', 'Fruits'],
    ['Wheat', 'Grains'],
    ['Rice', 'Grains'],
    ['Maize', 'Grains'],
    ['Bajra', 'Grains'],
    ['Chana', 'Pulses'],
    ['Toor Dal', 'Pulses'],
    ['Moong', 'Pulses'],
    ['Masoor', 'Pulses'],
    ['Soybean', 'Oilseeds'],
    ['Mustard', 'Oilseeds'],
    ['Groundnut', 'Oilseeds'],
    ['Turmeric', 'Spices'],
    ['Chilli', 'Spices'],
    ['Coriander', 'Spices']
  ]) {
    assert.ok(DEFAULT_CROP_PROFILES[cropName], `Missing crop profile: ${cropName}`);
    assert.equal(DEFAULT_CROP_PROFILES[cropName].category, expectedCat);
  }

  // 2. Agmarknet commodity alias category inference
  assert.equal(inferCropCategory('Paddy(Dhan)(Common)'), 'Grains');
  assert.equal(inferCropCategory('Bengal Gram(Gram)(Whole)'), 'Pulses');
  assert.equal(inferCropCategory('Arhar (Tur/Red Gram)(Whole)'), 'Pulses');
  assert.equal(inferCropCategory('Soyabean'), 'Oilseeds');
  assert.equal(inferCropCategory('Turmeric'), 'Spices');
  assert.equal(inferCropCategory('Tomato'), 'Vegetables');
  assert.equal(inferCropCategory('Mango'), 'Fruits');

  // 3. Distance honesty: invalid coords return null, Indore to Indore is ~0 km, Indore to Kolar is >1000 km
  assert.equal(resolveMandiDistance('Indore APMC Mandi', 'Madhya Pradesh', null, null).distance_km, null);
  const indoreSelf = resolveMandiDistance('Indore APMC Mandi', 'Madhya Pradesh', 22.7196, 75.8577);
  assert.equal(indoreSelf.distance_is_live, true);
  assert.equal(indoreSelf.distance_approx, false);
  assert.equal(indoreSelf.distance_km, 0);
  const indoreToKolar = resolveMandiDistance('Kolar APMC Mandi', 'Karnataka', 22.7196, 75.8577);
  assert.ok(indoreToKolar.distance_km > 1000 && indoreToKolar.distance_km < 1200);

  // 4. Integration: ?live_only=true excludes demo_seed, filters by category, and returns GPS distances
  resetRateLimits();
  const prevKey = process.env.DATA_GOV_API_KEY;
  const prevDemoOtp = process.env.DEMO_OTP_DISPLAY_ENABLED;
  process.env.DATA_GOV_API_KEY = 'test-data-gov-key';
  process.env.DEMO_OTP_DISPLAY_ENABLED = 'true';

  const dbPath = tempDbPath('agrinexus-live-categories');
  const { server, baseUrl } = await startServer(dbPath);
  const originalFetch = globalThis.fetch;

  try {
    const fpoOtp = await (
      await originalFetch(`${baseUrl}/api/auth/request-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '9876543299' })
      })
    ).json();
    const fpoAuth = await (
      await originalFetch(`${baseUrl}/api/auth/login-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '9876543299', otp: fpoOtp.demo_otp })
      })
    ).json();
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${fpoAuth.access_token}`
    };

    // Before syncing live, live_only=true returns zero rows (no Demo Feed!)
    const emptyLive = await (
      await originalFetch(`${baseUrl}/api/market/prices?live_only=true`, { headers: authHeaders })
    ).json();
    assert.equal(emptyLive.length, 0);

    // Sync mixed Agmarknet records across Grains, Pulses, Oilseeds, Spices
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (url.startsWith('https://api.data.gov.in/resource/')) {
        return new Response(
          JSON.stringify({
            records: [
              {
                commodity: 'Wheat',
                market: 'Indore',
                state: 'Madhya Pradesh',
                min_price: '2400',
                max_price: '2800',
                modal_price: '2600',
                arrival_date: '30/12/2026'
              },
              {
                commodity: 'Bengal Gram(Gram)(Whole)',
                market: 'Kolar',
                state: 'Karnataka',
                min_price: '5800',
                max_price: '6400',
                modal_price: '6100',
                arrival_date: '30/12/2026'
              },
              {
                commodity: 'Soyabean',
                market: 'Ujjain',
                state: 'Madhya Pradesh',
                min_price: '4200',
                max_price: '4700',
                modal_price: '4500',
                arrival_date: '30/12/2026'
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return originalFetch(input, init);
    };

    const syncRes = await originalFetch(`${baseUrl}/api/market/sync-live`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ limit: 100 })
    });
    assert.equal(syncRes.status, 200);

    // Apply an FPO override on a seeded row (Kolar Tomato) to verify overrides stay visible in live_only
    const allPrices = await (
      await originalFetch(`${baseUrl}/api/market/prices`, { headers: authHeaders })
    ).json();
    const kolarTomato = allPrices.find((p) => p.crop === 'Tomato' && p.mandi === 'Kolar APMC Mandi');
    assert.ok(kolarTomato);
    const ovRes = await originalFetch(`${baseUrl}/api/market/override-price`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ market_price_id: kolarTomato.id, new_modal_price: 49 })
    });
    assert.equal(ovRes.status, 200);

    // Query live_only=true WITH Indore GPS coordinates
    const liveWithGps = await (
      await originalFetch(`${baseUrl}/api/market/prices?live_only=true&lat=22.7196&lng=75.8577`, {
        headers: authHeaders
      })
    ).json();
    assert.equal(liveWithGps.length, 4); // 3 agmarknet_live + 1 admin_override
    assert.ok(liveWithGps.every((p) => p.source_type !== 'demo_seed'));

    const indoreWheat = liveWithGps.find((p) => p.crop === 'Wheat');
    assert.ok(indoreWheat);
    assert.equal(indoreWheat.category, 'Grains');
    assert.equal(indoreWheat.distance_km, 0);
    assert.equal(indoreWheat.distance_is_live, true);

    const kolarChana = liveWithGps.find((p) => p.crop === 'Chana');
    assert.ok(kolarChana);
    assert.equal(kolarChana.category, 'Pulses');
    assert.ok(kolarChana.distance_km > 1000);

    // Query live_only=true WITHOUT GPS coordinates -> distance_km is null (never fake 0 km)
    const liveNoGps = await (
      await originalFetch(`${baseUrl}/api/market/prices?live_only=true`, { headers: authHeaders })
    ).json();
    assert.ok(liveNoGps.every((p) => p.distance_km === null && p.distance_is_live === false));

    // Query category filter
    const pulsesOnly = await (
      await originalFetch(`${baseUrl}/api/market/prices?live_only=true&category=Pulses`, {
        headers: authHeaders
      })
    ).json();
    assert.equal(pulsesOnly.length, 1);
    assert.equal(pulsesOnly[0].crop, 'Chana');

    // Status exposes category breakdown
    const status = await (
      await originalFetch(`${baseUrl}/api/market/status`, { headers: authHeaders })
    ).json();
    assert.equal(status.categories.Grains, 1);
    assert.equal(status.categories.Pulses, 1);
    assert.equal(status.categories.Oilseeds, 1);
    assert.equal(status.categories.Vegetables, 1);
  } finally {
    globalThis.fetch = originalFetch;
    if (prevKey === undefined) delete process.env.DATA_GOV_API_KEY;
    else process.env.DATA_GOV_API_KEY = prevKey;
    if (prevDemoOtp === undefined) delete process.env.DEMO_OTP_DISPLAY_ENABLED;
    else process.env.DEMO_OTP_DISPLAY_ENABLED = prevDemoOtp;
    await stopServer(server);
    cleanupDbFiles(dbPath);
  }
});

test('Auth session cookie persists across page reloads and clears on explicit logout', async () => {
  resetRateLimits();
  const prevDemoOtp = process.env.DEMO_OTP_DISPLAY_ENABLED;
  process.env.DEMO_OTP_DISPLAY_ENABLED = 'true';

  const dbPath = tempDbPath('agrinexus-session-cookie');
  const { server, baseUrl } = await startServer(dbPath);

  try {
    // 1. Unauthenticated /api/auth/session returns authenticated: false cleanly (HTTP 200)
    const anonSessRes = await fetch(`${baseUrl}/api/auth/session`);
    assert.equal(anonSessRes.status, 200);
    const anonSess = await anonSessRes.json();
    assert.equal(anonSess.authenticated, false);
    assert.equal(anonSess.user, null);

    // 2. Sign in via Demo OTP and capture HttpOnly agrinexus_session cookie
    const otpReq = await (
      await fetch(`${baseUrl}/api/auth/request-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '9876543210' })
      })
    ).json();

    const loginRes = await fetch(`${baseUrl}/api/auth/login-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '9876543210', otp: otpReq.demo_otp })
    });
    assert.equal(loginRes.status, 200);

    const setCookies = loginRes.headers.getSetCookie ? loginRes.headers.getSetCookie() : [];
    const sessionSetCookie = setCookies.find((c) => c.startsWith('agrinexus_session='));
    assert.ok(sessionSetCookie, 'Expected agrinexus_session Set-Cookie header');
    assert.match(sessionSetCookie, /HttpOnly/i);
    assert.match(sessionSetCookie, /Path=\/api/i);
    const sessionCookiePair = sessionSetCookie.split(';')[0];

    // 3. Simulated page reload: call GET /api/auth/session with cookie only (no Bearer header)
    const restoredRes = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { Cookie: sessionCookiePair }
    });
    assert.equal(restoredRes.status, 200);
    const restored = await restoredRes.json();
    assert.equal(restored.authenticated, true);
    assert.ok(restored.access_token);
    assert.equal(restored.user.phone, '9876543210');

    // 4. Protected API accepts HttpOnly cookie directly as well
    const batchesRes = await fetch(`${baseUrl}/api/batches`, {
      headers: { Cookie: sessionCookiePair }
    });
    assert.equal(batchesRes.status, 200);

    // 5. Logout clears cookie cleanly
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: sessionCookiePair }
    });
    assert.equal(logoutRes.status, 200);
    const clearedSetCookies = logoutRes.headers.getSetCookie ? logoutRes.headers.getSetCookie() : [];
    const clearedCookie = clearedSetCookies.find((c) => c.startsWith('agrinexus_session='));
    assert.ok(clearedCookie, 'Expected logout to clear agrinexus_session cookie');
    assert.match(clearedCookie, /Expires=Thu, 01 Jan 1970|Max-Age=0/i);
  } finally {
    if (prevDemoOtp === undefined) delete process.env.DEMO_OTP_DISPLAY_ENABLED;
    else process.env.DEMO_OTP_DISPLAY_ENABLED = prevDemoOtp;
    await stopServer(server);
    cleanupDbFiles(dbPath);
  }
});

test('Database schema, PostgreSQL SQL translator, PII masking, login_history, assist_logs, and admin database overview RBAC work end-to-end', async () => {
  // 1. Unit tests: PostgreSQL parameter translator ignores '?' inside string literals
  assert.equal(
    translateSqlForPg("SELECT * FROM users WHERE email = ? AND note = '?' AND id = ?"),
    "SELECT * FROM users WHERE email = $1 AND note = '?' AND id = $2"
  );
  assert.equal(maskAuthIdentifier('ramesh.farmer@agrinexus.org'), 'ra***@agrinexus.org');
  assert.equal(maskAuthIdentifier('9876543210'), '98******10');

  resetRateLimits();
  const dbPath = tempDbPath('agrinexus-db-audit');
  const { server, baseUrl } = await startServer(dbPath);

  try {
    setGeminiInteractionsOverrideForTests(async () => ({
      output_text: JSON.stringify({
        answer: 'To decide between cold storage and selling tomato now, compare net returns based on your Q10 spoilage risk and prevailing mandi prices.',
        grounded: true,
        uncertain: false,
        escalate_to_helpdesk: false,
        confidence_score: 0.95,
        follow_up_question: 'Would you like to check terminal mandi prices?'
      })
    }));

    // 2. Claim admin & check login_history / last_login_at
    const claimRes = await fetch(`${baseUrl}/api/auth/admin-setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'AdminStrongPassword1!' })
    });
    assert.equal(claimRes.status, 200);
    const claimJson = await claimRes.json();
    const adminToken = claimJson.access_token;
    assert.ok(claimJson.user.last_login_at);

    // 3. Farmer signup + failed password attempt + assist Q&A persistence
    const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Audit Test Farmer',
        phone: '9333322222',
        email: 'audit.farmer@example.com',
        password: 'AuditPassword123!',
        role: 'farmer'
      })
    });
    assert.equal(signupRes.status, 201);
    const signupJson = await signupRes.json();
    const farmerToken = signupJson.access_token;
    assert.ok(signupJson.user.last_login_at);

    // Trigger failed password attempt to confirm failed audit event recorded cleanly
    const badLogin = await fetch(`${baseUrl}/api/auth/login-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'audit.farmer@example.com',
        password: 'WrongPassword123!'
      })
    });
    assert.equal(badLogin.status, 401);

    // Farmer sends AgriNexus Assist query -> persisted in assist_logs & readable via /history
    const assistRes = await fetch(`${baseUrl}/api/assist/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${farmerToken}`
      },
      body: JSON.stringify({
        query: 'How should I decide between cold storage and selling tomato now?',
        language: 'en'
      })
    });
    assert.equal(assistRes.status, 200);

    const historyRes = await fetch(`${baseUrl}/api/assist/history`, {
      headers: { Authorization: `Bearer ${farmerToken}` }
    });
    assert.equal(historyRes.status, 200);
    const historyJson = await historyRes.json();
    assert.ok(historyJson.length >= 1);
    assert.match(historyJson[0].query_text, /cold storage/i);

    // 4. RBAC: Farmer is strictly forbidden from viewing /api/admin/database-overview
    const farmerDbRes = await fetch(`${baseUrl}/api/admin/database-overview`, {
      headers: { Authorization: `Bearer ${farmerToken}` }
    });
    assert.equal(farmerDbRes.status, 403);

    // 5. Admin views full 14-table database overview + masked recent_logins
    const adminDbRes = await fetch(`${baseUrl}/api/admin/database-overview`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(adminDbRes.status, 200);
    const dbOverview = await adminDbRes.json();

    assert.equal(dbOverview.total_tables, 14);
    assert.ok(dbOverview.total_records > 0);
    const tableNames = dbOverview.tables.map((t) => t.name);
    for (const expectedTable of [
      'users',
      'login_history',
      'otp_records',
      'batches',
      'recommendations',
      'outcomes',
      'clusters',
      'market_prices',
      'crop_constants',
      'notifications',
      'assist_logs',
      'escalations',
      'error_logs',
      'diagnostic_runs'
    ]) {
      assert.ok(tableNames.includes(expectedTable), `Missing table ${expectedTable}`);
    }

    const assistTable = dbOverview.tables.find((t) => t.name === 'assist_logs');
    assert.ok(assistTable.row_count >= 1);

    assert.ok(Array.isArray(dbOverview.recent_logins) && dbOverview.recent_logins.length >= 3);
    const failedEvent = dbOverview.recent_logins.find((e) => e.status === 'failed');
    assert.ok(failedEvent, 'Expected failed login attempt in login_history');
    assert.equal(failedEvent.identifier_masked, 'au***@example.com');
    assert.ok(
      !JSON.stringify(dbOverview.recent_logins).includes('audit.farmer@example.com'),
      'Raw email must never appear in masked login_history'
    );
  } finally {
    setGeminiInteractionsOverrideForTests(null);
    await stopServer(server);
    cleanupDbFiles(dbPath);
  }
});
