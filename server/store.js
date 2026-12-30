import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { DatabaseSync } from 'node:sqlite';
import { Pool } from 'pg';
import { ADMIN_BOOTSTRAP_PASSWORD, DATABASE_PATH, DATABASE_URL, IS_PRODUCTION } from './config.js';
import { DEFAULT_CROP_PROFILES, DecayEngine } from './services/decayEngine.js';
import { DecisionEngine } from './services/decisionEngine.js';
import { ClusterOptimizer } from './services/clusterOptimizer.js';
import { INITIAL_MANDI_FEED } from './services/marketService.js';

let sqliteDb = null;
let pgPool = null;
let activeEngine = 'sqlite'; // 'sqlite' | 'postgresql'
let activeDbPath = DATABASE_PATH;
let sqliteTxQueue = Promise.resolve();

export const SCHEMA_TABLES_META = [
  {
    name: 'users',
    category: 'Authentication & Accounts',
    description: 'User credentials (PBKDF2 hashes), roles, locality, approval state, lockouts & last login tracking',
    primary_key: 'id',
    foreign_keys: []
  },
  {
    name: 'login_history',
    category: 'Authentication & Accounts',
    description: 'Audit trail of sign-ins, OTP verifications, Google OAuth & failed attempts (masked PII)',
    primary_key: 'id',
    foreign_keys: ['user_id -> users.id']
  },
  {
    name: 'otp_records',
    category: 'Authentication & Accounts',
    description: 'Short-lived SHA-256 hashed 6-digit OTP verification codes with attempt limits',
    primary_key: 'phone',
    foreign_keys: []
  },
  {
    name: 'batches',
    category: 'Harvest & Digital Twin',
    description: 'Registered harvest lots with ambient temp, Q10 quality decay, shelf life & spoilage risk',
    primary_key: 'id',
    foreign_keys: ['farmer_id -> users.id', 'cluster_id -> clusters.id']
  },
  {
    name: 'recommendations',
    category: 'Decision Intelligence',
    description: 'Four-pathway net realization calculations (Sell, Store, Process, Redirect) & EN/HI rationale',
    primary_key: 'id',
    foreign_keys: ['batch_id -> batches.id']
  },
  {
    name: 'outcomes',
    category: 'Decision Intelligence',
    description: 'Actual farmer sale outcomes & prediction accuracy feedback loop',
    primary_key: 'id',
    foreign_keys: ['batch_id -> batches.id']
  },
  {
    name: 'clusters',
    category: 'Logistics & Pooling',
    description: 'FPO pooled freight dispatch groups, vehicle selection & per-kg savings',
    primary_key: 'id',
    foreign_keys: ['confirmed_by_id -> users.id']
  },
  {
    name: 'market_prices',
    category: 'Market Intelligence',
    description: 'Live Agmarknet mandi rates, FPO overrides & baseline crop price entries',
    primary_key: 'id',
    foreign_keys: []
  },
  {
    name: 'crop_constants',
    category: 'Physics & Economics',
    description: 'Crop-specific Q10 thermal acceleration, shelf-life hours, cold storage & processing rates',
    primary_key: 'crop',
    foreign_keys: []
  },
  {
    name: 'notifications',
    category: 'Alerts & Advisory',
    description: 'Spoilage risk warnings, mandi price updates & cluster dispatch notices',
    primary_key: 'id',
    foreign_keys: ['user_id -> users.id', 'batch_id -> batches.id']
  },
  {
    name: 'assist_logs',
    category: 'Alerts & Advisory',
    description: 'Saved AgriNexus Assist Q&A history grounded in farmer batches and market prices',
    primary_key: 'id',
    foreign_keys: ['user_id -> users.id', 'batch_id -> batches.id']
  },
  {
    name: 'escalations',
    category: 'Alerts & Advisory',
    description: 'FPO agronomist helpdesk escalation tickets raised for out-of-scope queries',
    primary_key: 'id',
    foreign_keys: ['user_id -> users.id', 'batch_id -> batches.id']
  },
  {
    name: 'error_logs',
    category: 'Operations & Diagnostics',
    description: 'Sanitized backend & UI error log feed with root cause & resolution status',
    primary_key: 'id',
    foreign_keys: []
  },
  {
    name: 'diagnostic_runs',
    category: 'Operations & Diagnostics',
    description: 'Automated system verification & integrity suite execution history',
    primary_key: 'id',
    foreign_keys: ['triggered_by_user_id -> users.id']
  }
];

export function translateSqlForPg(sql) {
  let index = 0;
  let inSingleQuote = false;
  let out = '';
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (ch === "'") {
      if (inSingleQuote && sql[i + 1] === "'") {
        out += "''";
        i += 1;
        continue;
      }
      inSingleQuote = !inSingleQuote;
      out += ch;
      continue;
    }
    if (!inSingleQuote && ch === '?') {
      index += 1;
      out += `$${index}`;
      continue;
    }
    out += ch;
  }
  return out;
}

export function maskAuthIdentifier(raw) {
  const value = String(raw || '').trim();
  if (!value) return 'unknown';
  if (value.includes('@')) {
    const [local, domain] = value.split('@');
    if (!domain) return '***';
    const prefix = local.slice(0, Math.min(2, local.length));
    return `${prefix}***@${domain}`;
  }
  const digits = value.replace(/\D/g, '');
  if (digits.length >= 6) {
    return `${digits.slice(0, 2)}******${digits.slice(-2)}`;
  }
  return `${value.slice(0, 2)}***`;
}

function shouldUsePgSsl(connectionString) {
  const lower = String(connectionString || '').toLowerCase();
  if (lower.includes('sslmode=disable')) return false;
  if (lower.includes('localhost') || lower.includes('127.0.0.1')) return false;
  return true;
}

function hashPasswordRaw(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const key = crypto.pbkdf2Sync(password, salt, 100000, 32, 'sha256');
  return `pbkdf2:sha256:100000$${salt}$${key.toString('hex')}`;
}

async function ensureInitialized() {
  if (!sqliteDb && !pgPool) {
    await initStore();
  }
}

function makeSqliteTx(conn) {
  return {
    engine: 'sqlite',
    async queryOne(sql, params = []) {
      return conn.prepare(sql).get(...params) || null;
    },
    async queryAll(sql, params = []) {
      return conn.prepare(sql).all(...params);
    },
    async execute(sql, params = []) {
      const info = conn.prepare(sql).run(...params);
      return { changes: Number(info.changes || 0) };
    },
    async insertAndGetId(sql, params = []) {
      const info = conn.prepare(sql).run(...params);
      return Number(info.lastInsertRowid);
    }
  };
}

function makePgTx(client) {
  return {
    engine: 'postgresql',
    async queryOne(sql, params = []) {
      const res = await client.query(translateSqlForPg(sql), params);
      return res.rows[0] || null;
    },
    async queryAll(sql, params = []) {
      const res = await client.query(translateSqlForPg(sql), params);
      return res.rows;
    },
    async execute(sql, params = []) {
      const res = await client.query(translateSqlForPg(sql), params);
      return { changes: Number(res.rowCount || 0) };
    },
    async insertAndGetId(sql, params = []) {
      const clean = sql.trim().replace(/;$/, '');
      const withReturning = /\bRETURNING\b/i.test(clean) ? clean : `${clean} RETURNING id`;
      const res = await client.query(translateSqlForPg(withReturning), params);
      return Number(res.rows[0]?.id);
    }
  };
}

async function queryOne(sql, params = []) {
  await ensureInitialized();
  if (activeEngine === 'postgresql') {
    const res = await pgPool.query(translateSqlForPg(sql), params);
    return res.rows[0] || null;
  }
  return sqliteDb.prepare(sql).get(...params) || null;
}

async function queryAll(sql, params = []) {
  await ensureInitialized();
  if (activeEngine === 'postgresql') {
    const res = await pgPool.query(translateSqlForPg(sql), params);
    return res.rows;
  }
  return sqliteDb.prepare(sql).all(...params);
}

async function execute(sql, params = []) {
  await ensureInitialized();
  if (activeEngine === 'postgresql') {
    const res = await pgPool.query(translateSqlForPg(sql), params);
    return { changes: Number(res.rowCount || 0) };
  }
  const info = sqliteDb.prepare(sql).run(...params);
  return { changes: Number(info.changes || 0) };
}

async function insertAndGetId(sql, params = []) {
  await ensureInitialized();
  if (activeEngine === 'postgresql') {
    const clean = sql.trim().replace(/;$/, '');
    const withReturning = /\bRETURNING\b/i.test(clean) ? clean : `${clean} RETURNING id`;
    const res = await pgPool.query(translateSqlForPg(withReturning), params);
    return Number(res.rows[0]?.id);
  }
  const info = sqliteDb.prepare(sql).run(...params);
  return Number(info.lastInsertRowid);
}

async function withTransaction(fn) {
  await ensureInitialized();
  if (activeEngine === 'postgresql') {
    const client = await pgPool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(makePgTx(client));
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      throw err;
    } finally {
      client.release();
    }
  }

  // Serialize SQLite transactions to prevent nested BEGIN errors under concurrent async requests
  const run = async () => {
    sqliteDb.exec('BEGIN');
    try {
      const result = await fn(makeSqliteTx(sqliteDb));
      sqliteDb.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        sqliteDb.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      throw err;
    }
  };
  const next = sqliteTxQueue.then(run, run);
  sqliteTxQueue = next.catch(() => {});
  return next;
}

function mapUser(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    name: row.name,
    phone: row.phone,
    email: row.email,
    password_hash: row.password_hash,
    role: row.role,
    auth_provider: row.auth_provider || 'password',
    fpo_id: row.fpo_id,
    locality: row.locality,
    language_preference: row.language_preference,
    is_approved: Boolean(row.is_approved),
    failed_attempts: Number(row.failed_attempts || 0),
    locked_until: row.locked_until ? new Date(row.locked_until) : null,
    last_login_at: row.last_login_at ? new Date(row.last_login_at) : null,
    last_login_ip: row.last_login_ip || null,
    created_at: new Date(row.created_at)
  };
}

function mapBatch(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    batch_code: row.batch_code,
    farmer_id: Number(row.farmer_id),
    crop: row.crop,
    variety: row.variety,
    quantity_kg: Number(row.quantity_kg),
    harvest_time: new Date(row.harvest_time),
    location: row.location,
    locality: row.locality,
    ambient_temp_c: Number(row.ambient_temp_c),
    storage_type: row.storage_type,
    initial_quality: Number(row.initial_quality),
    current_quality: Number(row.current_quality),
    shelf_life_hrs: Number(row.shelf_life_hrs),
    spoilage_risk: Number(row.spoilage_risk),
    photo_url: row.photo_url,
    status: row.status,
    cluster_id: row.cluster_id !== null && row.cluster_id !== undefined ? Number(row.cluster_id) : null,
    created_at: new Date(row.created_at),
    updated_at: new Date(row.updated_at)
  };
}

function mapMarketPrice(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    crop: row.crop,
    mandi: row.mandi,
    state: row.state,
    distance_km: Number(row.distance_km),
    modal_price_per_kg: Number(row.modal_price_per_kg),
    min_price_per_kg: Number(row.min_price_per_kg),
    max_price_per_kg: Number(row.max_price_per_kg),
    trend: row.trend,
    price_change_pct: Number(row.price_change_pct),
    arrivals_tonnes: Number(row.arrivals_tonnes),
    demand_index: row.demand_index,
    is_manual_override: Boolean(row.is_manual_override),
    source_type: row.source_type || 'demo_seed',
    fetched_at: new Date(row.fetched_at)
  };
}

function mapCluster(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    cluster_code: row.cluster_code,
    crop: row.crop,
    locality: row.locality,
    destination_mandi: row.destination_mandi,
    total_quantity_kg: Number(row.total_quantity_kg),
    individual_transport_cost_per_kg: Number(row.individual_transport_cost_per_kg),
    pooled_transport_cost_per_kg: Number(row.pooled_transport_cost_per_kg),
    cost_savings_pct: Number(row.cost_savings_pct),
    vehicle_type: row.vehicle_type,
    capacity_utilization_pct: Number(row.capacity_utilization_pct),
    status: row.status,
    confirmed_by_id:
      row.confirmed_by_id !== null && row.confirmed_by_id !== undefined
        ? Number(row.confirmed_by_id)
        : null,
    dispatch_date: row.dispatch_date ? new Date(row.dispatch_date) : null,
    created_at: new Date(row.created_at)
  };
}

function mapRecommendation(row) {
  if (!row) return null;
  let breakdown = null;
  try {
    breakdown = JSON.parse(row.formula_breakdown_json);
  } catch {
    breakdown = null;
  }
  return {
    id: Number(row.id),
    batch_id: Number(row.batch_id),
    recommended_action: row.recommended_action,
    net_value_sell: Number(row.net_value_sell),
    net_value_store: Number(row.net_value_store),
    net_value_process: Number(row.net_value_process),
    net_value_redirect: Number(row.net_value_redirect),
    best_expected_value: Number(row.best_expected_value),
    formula_breakdown: breakdown,
    explanation_en: row.explanation_en,
    explanation_hi: row.explanation_hi,
    confidence_score: Number(row.confidence_score),
    generated_at: new Date(row.generated_at)
  };
}

function mapNotification(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    user_id: Number(row.user_id),
    batch_id: row.batch_id !== null && row.batch_id !== undefined ? Number(row.batch_id) : null,
    title: row.title,
    title_hi: row.title_hi,
    message: row.message,
    message_hi: row.message_hi,
    type: row.type,
    severity: row.severity,
    is_read: Boolean(row.is_read),
    sent_sms: Boolean(row.sent_sms),
    created_at: new Date(row.created_at)
  };
}

function mapLoginHistory(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    user_id: row.user_id !== null && row.user_id !== undefined ? Number(row.user_id) : null,
    auth_method: row.auth_method,
    identifier_masked: row.identifier_masked,
    role: row.role || null,
    status: row.status,
    failure_reason: row.failure_reason || null,
    ip_address: row.ip_address || null,
    created_at: row.created_at
  };
}

function buildSchemaSql(engine) {
  const idCol =
    engine === 'postgresql'
      ? 'INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY'
      : 'INTEGER PRIMARY KEY AUTOINCREMENT';
  const floatCol = engine === 'postgresql' ? 'DOUBLE PRECISION' : 'REAL';

  return `
    CREATE TABLE IF NOT EXISTS users (
      id ${idCol},
      name TEXT NOT NULL,
      phone TEXT UNIQUE,
      email TEXT UNIQUE,
      password_hash TEXT,
      role TEXT NOT NULL CHECK (role IN ('farmer', 'fpo_admin', 'buyer', 'admin')),
      auth_provider TEXT NOT NULL DEFAULT 'password',
      fpo_id TEXT NOT NULL DEFAULT 'FPO-KOLAR-01',
      locality TEXT NOT NULL DEFAULT 'Kolar, Karnataka',
      language_preference TEXT NOT NULL DEFAULT 'en',
      is_approved INTEGER NOT NULL DEFAULT 1,
      failed_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until TEXT,
      last_login_at TEXT,
      last_login_ip TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS login_history (
      id ${idCol},
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      auth_method TEXT NOT NULL,
      identifier_masked TEXT NOT NULL,
      role TEXT,
      status TEXT NOT NULL CHECK (status IN ('success', 'failed')),
      failure_reason TEXT,
      ip_address TEXT,
      user_agent TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS crop_constants (
      crop TEXT PRIMARY KEY,
      name_hi TEXT NOT NULL,
      base_shelf_life_hours ${floatCol} NOT NULL,
      base_fresh_price_per_kg ${floatCol} NOT NULL,
      processing_rate_per_kg ${floatCol} NOT NULL,
      processing_cost_per_kg ${floatCol} NOT NULL,
      cold_storage_rate_per_day_kg ${floatCol} NOT NULL,
      transport_base_per_kg_km ${floatCol} NOT NULL DEFAULT 0.035,
      q10_factor ${floatCol} NOT NULL,
      optimal_temp_c ${floatCol} NOT NULL DEFAULT 12.0
    );

    CREATE TABLE IF NOT EXISTS market_prices (
      id ${idCol},
      crop TEXT NOT NULL,
      mandi TEXT NOT NULL,
      state TEXT NOT NULL,
      distance_km ${floatCol} NOT NULL,
      modal_price_per_kg ${floatCol} NOT NULL,
      min_price_per_kg ${floatCol} NOT NULL,
      max_price_per_kg ${floatCol} NOT NULL,
      trend TEXT NOT NULL,
      price_change_pct ${floatCol} NOT NULL,
      arrivals_tonnes ${floatCol} NOT NULL,
      demand_index TEXT NOT NULL,
      is_manual_override INTEGER NOT NULL DEFAULT 0,
      source_type TEXT NOT NULL DEFAULT 'demo_seed',
      fetched_at TEXT NOT NULL,
      UNIQUE (crop, mandi)
    );

    CREATE TABLE IF NOT EXISTS clusters (
      id ${idCol},
      cluster_code TEXT NOT NULL UNIQUE,
      crop TEXT NOT NULL,
      locality TEXT NOT NULL,
      destination_mandi TEXT NOT NULL,
      total_quantity_kg ${floatCol} NOT NULL,
      individual_transport_cost_per_kg ${floatCol} NOT NULL,
      pooled_transport_cost_per_kg ${floatCol} NOT NULL,
      cost_savings_pct ${floatCol} NOT NULL,
      vehicle_type TEXT NOT NULL,
      capacity_utilization_pct ${floatCol} NOT NULL,
      status TEXT NOT NULL DEFAULT 'candidate',
      confirmed_by_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      dispatch_date TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS batches (
      id ${idCol},
      batch_code TEXT NOT NULL UNIQUE,
      farmer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      crop TEXT NOT NULL,
      variety TEXT NOT NULL,
      quantity_kg ${floatCol} NOT NULL,
      harvest_time TEXT NOT NULL,
      location TEXT NOT NULL,
      locality TEXT NOT NULL,
      ambient_temp_c ${floatCol} NOT NULL,
      storage_type TEXT NOT NULL,
      initial_quality ${floatCol} NOT NULL,
      current_quality ${floatCol} NOT NULL,
      shelf_life_hrs ${floatCol} NOT NULL,
      spoilage_risk ${floatCol} NOT NULL,
      photo_url TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      cluster_id INTEGER REFERENCES clusters(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS recommendations (
      id ${idCol},
      batch_id INTEGER NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
      recommended_action TEXT NOT NULL,
      net_value_sell ${floatCol} NOT NULL,
      net_value_store ${floatCol} NOT NULL,
      net_value_process ${floatCol} NOT NULL,
      net_value_redirect ${floatCol} NOT NULL,
      best_expected_value ${floatCol} NOT NULL,
      formula_breakdown_json TEXT NOT NULL,
      explanation_en TEXT NOT NULL,
      explanation_hi TEXT NOT NULL,
      confidence_score ${floatCol} NOT NULL,
      generated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS outcomes (
      id ${idCol},
      batch_id INTEGER NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
      actual_action TEXT NOT NULL,
      predicted_action TEXT NOT NULL,
      actual_value_realised ${floatCol} NOT NULL,
      predicted_value ${floatCol} NOT NULL,
      error_pct ${floatCol} NOT NULL,
      feedback_notes TEXT,
      recorded_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id ${idCol},
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      batch_id INTEGER REFERENCES batches(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      title_hi TEXT,
      message TEXT NOT NULL,
      message_hi TEXT,
      type TEXT NOT NULL,
      severity TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      sent_sms INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS otp_records (
      phone TEXT PRIMARY KEY,
      otp_hash TEXT NOT NULL,
      created_at ${floatCol} NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      used INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS escalations (
      id ${idCol},
      ticket_id TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      batch_id INTEGER REFERENCES batches(id) ON DELETE SET NULL,
      issue_topic TEXT NOT NULL,
      query_text TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assist_logs (
      id ${idCol},
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      batch_id INTEGER REFERENCES batches(id) ON DELETE SET NULL,
      language TEXT NOT NULL DEFAULT 'en',
      query_text TEXT NOT NULL,
      answer_text TEXT NOT NULL,
      escalated INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS error_logs (
      id ${idCol},
      timestamp TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'backend',
      severity TEXT NOT NULL DEFAULT 'error',
      module TEXT NOT NULL,
      method TEXT,
      endpoint TEXT,
      status_code INTEGER,
      message TEXT NOT NULL,
      root_cause TEXT,
      recommended_fix TEXT,
      resolved INTEGER NOT NULL DEFAULT 0,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS diagnostic_runs (
      id ${idCol},
      run_id TEXT NOT NULL UNIQUE,
      triggered_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      scope TEXT NOT NULL,
      status TEXT NOT NULL,
      total_checks INTEGER NOT NULL,
      passed_checks INTEGER NOT NULL,
      warning_checks INTEGER NOT NULL,
      failed_checks INTEGER NOT NULL,
      duration_ms ${floatCol} NOT NULL,
      results_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(email));
    CREATE INDEX IF NOT EXISTS idx_login_history_created ON login_history (created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_login_history_user ON login_history (user_id);
    CREATE INDEX IF NOT EXISTS idx_batches_farmer ON batches (farmer_id);
    CREATE INDEX IF NOT EXISTS idx_batches_status ON batches (status);
    CREATE INDEX IF NOT EXISTS idx_recommendations_batch ON recommendations (batch_id);
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications (user_id);
    CREATE INDEX IF NOT EXISTS idx_assist_logs_user ON assist_logs (user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_error_logs_resolved ON error_logs (resolved, timestamp DESC);
  `;
}

async function applySchemaMigrations() {
  if (activeEngine === 'postgresql') {
    await pgPool.query(buildSchemaSql('postgresql'));
    await pgPool.query(`
      ALTER TABLE users ADD COLUMN IF NOT EXISTS auth_provider TEXT NOT NULL DEFAULT 'password';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_ip TEXT;
    `);
    return;
  }

  sqliteDb.exec(buildSchemaSql('sqlite'));
  const cols = sqliteDb.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!cols.includes('auth_provider')) {
    sqliteDb.exec("ALTER TABLE users ADD COLUMN auth_provider TEXT NOT NULL DEFAULT 'password';");
  }
  if (!cols.includes('last_login_at')) {
    sqliteDb.exec('ALTER TABLE users ADD COLUMN last_login_at TEXT;');
  }
  if (!cols.includes('last_login_ip')) {
    sqliteDb.exec('ALTER TABLE users ADD COLUMN last_login_ip TEXT;');
  }
}

async function seedInitialData() {
  const countRow = await queryOne('SELECT COUNT(*) AS cnt FROM users');
  if (countRow && Number(countRow.cnt) > 0) {
    if (ADMIN_BOOTSTRAP_PASSWORD && ADMIN_BOOTSTRAP_PASSWORD.length >= 8) {
      await execute('UPDATE users SET password_hash = ? WHERE role = ?', [
        hashPasswordRaw(ADMIN_BOOTSTRAP_PASSWORD),
        'admin'
      ]);
    }
    return;
  }

  const now = new Date();
  const nowIso = now.toISOString();

  await withTransaction(async (tx) => {
    for (const [cropName, data] of Object.entries(DEFAULT_CROP_PROFILES)) {
      await tx.execute(
        `
        INSERT INTO crop_constants (
          crop, name_hi, base_shelf_life_hours, base_fresh_price_per_kg,
          processing_rate_per_kg, processing_cost_per_kg, cold_storage_rate_per_day_kg,
          transport_base_per_kg_km, q10_factor, optimal_temp_c
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (crop) DO NOTHING
      `,
        [
          cropName,
          data.name_hi || cropName,
          data.base_shelf_life_hours,
          data.base_fresh_price_per_kg,
          data.processing_rate_per_kg,
          data.processing_cost_per_kg,
          data.cold_storage_rate_per_day_kg,
          data.transport_base_per_kg_km ?? 0.035,
          data.q10_factor,
          data.optimal_temp_c ?? 12.0
        ]
      );
    }

    const adminPasswordHash =
      ADMIN_BOOTSTRAP_PASSWORD && ADMIN_BOOTSTRAP_PASSWORD.length >= 8
        ? hashPasswordRaw(ADMIN_BOOTSTRAP_PASSWORD)
        : null;

    const seedUsers = [
      {
        name: 'Ramesh Kumar',
        phone: '9876543210',
        email: 'ramesh.farmer@agrinexus.org',
        password_hash: null,
        role: 'farmer',
        auth_provider: 'otp',
        fpo_id: 'FPO-KOLAR-01',
        locality: 'Kolar, Karnataka',
        language_preference: 'hi'
      },
      {
        name: 'Suresh Patel',
        phone: '9876543211',
        email: 'suresh.farmer@agrinexus.org',
        password_hash: null,
        role: 'farmer',
        auth_provider: 'otp',
        fpo_id: 'FPO-KOLAR-01',
        locality: 'Malur, Kolar',
        language_preference: 'en'
      },
      {
        name: 'Anita Devi',
        phone: '9876543212',
        email: 'anita.farmer@agrinexus.org',
        password_hash: null,
        role: 'farmer',
        auth_provider: 'otp',
        fpo_id: 'FPO-KOLAR-01',
        locality: 'Bangarapet, Kolar',
        language_preference: 'hi'
      },
      {
        name: 'Rajesh Sharma (FPO Admin)',
        phone: '9876543299',
        email: 'admin@kisankalyan.org',
        password_hash: null,
        role: 'fpo_admin',
        auth_provider: 'otp',
        fpo_id: 'FPO-KOLAR-01',
        locality: 'Kolar Regional Office',
        language_preference: 'en'
      },
      {
        name: 'AgroFresh Foods Procurement',
        phone: '9876543300',
        email: 'procurement@agrofresh.in',
        password_hash: null,
        role: 'buyer',
        auth_provider: 'otp',
        fpo_id: 'BUYER-CORP-99',
        locality: 'Bengaluru Terminal Hub',
        language_preference: 'en'
      },
      {
        name: 'System Administrator',
        phone: '9876543399',
        email: 'superadmin@agrinexus.gov.in',
        password_hash: adminPasswordHash,
        role: 'admin',
        auth_provider: 'admin_bootstrap',
        fpo_id: 'HQ-01',
        locality: 'National Operations',
        language_preference: 'en'
      }
    ];

    const insertedUsers = [];
    for (const u of seedUsers) {
      const uid = await tx.insertAndGetId(
        `
        INSERT INTO users (
          name, phone, email, password_hash, role, auth_provider, fpo_id, locality,
          language_preference, is_approved, failed_attempts, locked_until, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, NULL, ?)
      `,
        [
          u.name,
          u.phone,
          u.email,
          u.password_hash,
          u.role,
          u.auth_provider,
          u.fpo_id,
          u.locality,
          u.language_preference,
          nowIso
        ]
      );
      insertedUsers.push({ id: uid, ...u });
    }

    const [farmer1, farmer2, farmer3] = insertedUsers;

    for (const mp of INITIAL_MANDI_FEED) {
      await tx.execute(
        `
        INSERT INTO market_prices (
          crop, mandi, state, distance_km, modal_price_per_kg, min_price_per_kg,
          max_price_per_kg, trend, price_change_pct, arrivals_tonnes, demand_index,
          is_manual_override, source_type, fetched_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
        ON CONFLICT (crop, mandi) DO NOTHING
      `,
        [
          mp.crop,
          mp.mandi,
          mp.state,
          mp.distance_km,
          mp.modal_price_per_kg,
          mp.min_price_per_kg,
          mp.max_price_per_kg,
          mp.trend,
          mp.price_change_pct,
          mp.arrivals_tonnes,
          mp.demand_index,
          mp.source_type || 'demo_seed',
          nowIso
        ]
      );
    }

    const batchSeeds = [
      {
        code: 'BATCH-TOM-101',
        farmer: farmer1,
        crop: 'Tomato',
        variety: 'Arka Rakshak (Hybrid)',
        quantity: 1200.0,
        harvest_offset_hrs: 22.0,
        temp: 28.0,
        locality: 'Kolar, Karnataka',
        status: 'active'
      },
      {
        code: 'BATCH-ONI-102',
        farmer: farmer1,
        crop: 'Onion',
        variety: 'Bhima Dark Red',
        quantity: 2500.0,
        harvest_offset_hrs: 72.0,
        temp: 26.0,
        locality: 'Kolar, Karnataka',
        status: 'active'
      },
      {
        code: 'BATCH-TOM-CRIT-103',
        farmer: farmer1,
        crop: 'Tomato',
        variety: 'Local Standard',
        quantity: 480.0,
        harvest_offset_hrs: 68.0,
        temp: 34.0,
        locality: 'Kolar, Karnataka',
        status: 'active'
      },
      {
        code: 'BATCH-POT-104',
        farmer: farmer2,
        crop: 'Potato',
        variety: 'Kufri Jyoti',
        quantity: 1800.0,
        harvest_offset_hrs: 40.0,
        temp: 24.0,
        locality: 'Malur, Kolar',
        status: 'active'
      },
      {
        code: 'BATCH-TOM-105',
        farmer: farmer3,
        crop: 'Tomato',
        variety: 'Arka Rakshak',
        quantity: 1500.0,
        harvest_offset_hrs: 18.0,
        temp: 27.0,
        locality: 'Bangarapet, Kolar',
        status: 'active'
      }
    ];

    const createdBatches = [];
    for (const spec of batchSeeds) {
      const harvestDt = new Date(now.getTime() - spec.harvest_offset_hrs * 3600000);
      const dtCalc = DecayEngine.computeBatchDigitalTwin({
        crop: spec.crop,
        harvestTime: harvestDt,
        ambientTempC: spec.temp,
        initialQuality: 98.0,
        currentTime: now
      });

      const batchId = await tx.insertAndGetId(
        `
        INSERT INTO batches (
          batch_code, farmer_id, crop, variety, quantity_kg, harvest_time,
          location, locality, ambient_temp_c, storage_type, initial_quality,
          current_quality, shelf_life_hrs, spoilage_risk, photo_url, status,
          cluster_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
      `,
        [
          spec.code,
          spec.farmer.id,
          spec.crop,
          spec.variety,
          spec.quantity,
          harvestDt.toISOString(),
          `${spec.locality} Farm Cluster`,
          spec.locality,
          spec.temp,
          'Ambient Farm Shed',
          98.0,
          dtCalc.current_quality,
          dtCalc.remaining_shelf_life_hrs,
          dtCalc.spoilage_risk,
          null,
          spec.status,
          nowIso,
          nowIso
        ]
      );

      const localPrice = spec.crop === 'Tomato' ? 26.5 : spec.crop === 'Onion' ? 34.0 : 22.0;
      const altPrice = spec.crop === 'Tomato' ? 42.0 : spec.crop === 'Onion' ? 38.0 : 25.0;

      const decCalc = DecisionEngine.evaluateBatchDecision({
        crop: spec.crop,
        quantityKg: spec.quantity,
        currentQuality: dtCalc.current_quality,
        ambientTempC: spec.temp,
        hoursElapsed: spec.harvest_offset_hrs,
        localMandiPricePerKg: localPrice,
        alternateMandiPricePerKg: altPrice
      });

      await tx.execute(
        `
        INSERT INTO recommendations (
          batch_id, recommended_action, net_value_sell, net_value_store,
          net_value_process, net_value_redirect, best_expected_value,
          formula_breakdown_json, explanation_en, explanation_hi, confidence_score,
          generated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
        [
          batchId,
          decCalc.recommended_action,
          decCalc.net_values.sell_now,
          decCalc.net_values.store,
          decCalc.net_values.process,
          decCalc.net_values.redirect,
          decCalc.best_expected_value,
          JSON.stringify(decCalc.formula_breakdown),
          decCalc.explanation_en,
          decCalc.explanation_hi,
          0.96,
          nowIso
        ]
      );

      if (dtCalc.spoilage_risk >= 70.0) {
        await tx.execute(
          `
          INSERT INTO notifications (
            user_id, batch_id, title, title_hi, message, message_hi, type,
            severity, is_read, sent_sms, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
        `,
          [
            spec.farmer.id,
            batchId,
            `CRITICAL SPOILAGE RISK (${Math.round(dtCalc.spoilage_risk)}%) on ${spec.code}`,
            `अत्यधिक सड़न जोखिम चेतावनी (${Math.round(dtCalc.spoilage_risk)}%): ${spec.code}`,
            `Produce ambient temperature (${spec.temp}°C) has accelerated decay. Divert to Processing unit immediately to save ₹${decCalc.net_values.process.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}.`,
            `अधिक तापमान (${spec.temp}°C) के कारण फसल तेजी से खराब हो रही है। तुरंत प्रोसेसिंग में भेजकर ₹${decCalc.net_values.process.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} की आय सुरक्षित करें।`,
            'spoilage_alert',
            'critical',
            1,
            nowIso
          ]
        );
      }

      createdBatches.push({
        id: batchId,
        batch_code: spec.code,
        farmer_id: spec.farmer.id,
        crop: spec.crop,
        quantity_kg: spec.quantity,
        spoilage_risk: dtCalc.spoilage_risk
      });
    }

    const tomatoBatches = createdBatches.filter(
      (b) => b.crop === 'Tomato' && b.spoilage_risk < 70.0
    );
    if (tomatoBatches.length > 0) {
      const batchDicts = tomatoBatches.map((b) => ({
        id: b.id,
        batch_code: b.batch_code,
        farmer_id: b.farmer_id,
        farmer_name: 'Ramesh / Suresh',
        quantity_kg: b.quantity_kg
      }));
      const evalRes = ClusterOptimizer.evaluateClusterFreightSavings(batchDicts, 140.0);

      const clusterId = await tx.insertAndGetId(
        `
        INSERT INTO clusters (
          cluster_code, crop, locality, destination_mandi, total_quantity_kg,
          individual_transport_cost_per_kg, pooled_transport_cost_per_kg,
          cost_savings_pct, vehicle_type, capacity_utilization_pct, status,
          confirmed_by_id, dispatch_date, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'candidate', NULL, NULL, ?)
      `,
        [
          'CLUS-KOLAR-TOM-01',
          'Tomato',
          'Kolar District Hub',
          'Azadpur Mandi, Delhi',
          evalRes.total_quantity_kg,
          evalRes.individual_cost_per_kg,
          evalRes.pooled_cost_per_kg,
          evalRes.savings_pct,
          evalRes.vehicle_type,
          evalRes.capacity_utilization_pct,
          nowIso
        ]
      );
      for (const b of tomatoBatches) {
        await tx.execute('UPDATE batches SET cluster_id = ? WHERE id = ?', [clusterId, b.id]);
      }
    }
  });
}

export async function initStore(customPath = null) {
  if (!customPath && (sqliteDb || pgPool)) {
    return { engine: activeEngine };
  }
  if (customPath && (sqliteDb || pgPool)) {
    await closeStore();
  }

  // Use PostgreSQL whenever DATABASE_URL is configured and tests did not pass an explicit SQLite path
  if (!customPath && DATABASE_URL) {
    try {
      activeEngine = 'postgresql';
      activeDbPath = 'postgresql://cloud-managed';
      pgPool = new Pool({
        connectionString: DATABASE_URL,
        ssl: shouldUsePgSsl(DATABASE_URL) ? { rejectUnauthorized: false } : false,
        max: 10,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 8000
      });
      await applySchemaMigrations();
      await seedInitialData();
      return { engine: 'postgresql' };
    } catch (pgErr) {
      const isLocalProxyTarget = /127\.0\.0\.1|localhost/i.test(DATABASE_URL);
      if (pgPool) {
        try {
          await pgPool.end();
        } catch {
          // Ignore pool teardown error
        }
        pgPool = null;
      }
      if (IS_PRODUCTION && !isLocalProxyTarget) {
        throw pgErr;
      }
      console.warn(
        '[AgriNexus DB] PostgreSQL unavailable in local/preview runtime; falling back to persistent SQLite:',
        pgErr?.code || pgErr?.message || 'connection error'
      );
    }
  }

  activeEngine = 'sqlite';
  activeDbPath = customPath || DATABASE_PATH;
  if (activeDbPath !== ':memory:') {
    const dir = path.dirname(activeDbPath);
    fs.mkdirSync(dir, { recursive: true });
  }

  sqliteDb = new DatabaseSync(activeDbPath);
  if (activeDbPath !== ':memory:') {
    sqliteDb.exec('PRAGMA journal_mode = WAL;');
  }
  sqliteDb.exec('PRAGMA foreign_keys = ON;');
  sqliteDb.exec('PRAGMA busy_timeout = 5000;');

  await applySchemaMigrations();
  await seedInitialData();
  return { engine: 'sqlite' };
}

export async function closeStore() {
  if (sqliteDb) {
    sqliteDb.close();
    sqliteDb = null;
  }
  if (pgPool) {
    await pgPool.end();
    pgPool = null;
  }
}

export async function getDatabaseStatus() {
  await ensureInitialized();
  const t0 = performance.now();

  if (activeEngine === 'postgresql') {
    const pingRow = await queryOne('SELECT current_database() AS db_name, 1 AS ok');
    const latencyMs = Math.round((performance.now() - t0) * 100) / 100;
    return {
      engine: 'PostgreSQL Cloud Persistent (Free Tier)',
      engine_type: 'postgresql',
      path: 'Cloud PostgreSQL (DATABASE_URL)',
      connected: Boolean(pingRow && Number(pingRow.ok) === 1),
      integrity: 'ok',
      journal_mode: 'mvcc',
      foreign_keys_enabled: true,
      query_latency_ms: latencyMs,
      file_size_bytes: 0,
      database_name: pingRow?.db_name || 'agrinexus'
    };
  }

  const quickCheckRow = sqliteDb.prepare('PRAGMA quick_check(1)').get();
  const journalRow = sqliteDb.prepare('PRAGMA journal_mode').get();
  const fkRow = sqliteDb.prepare('PRAGMA foreign_keys').get();
  const latencyMs = Math.round((performance.now() - t0) * 100) / 100;

  let fileSizeBytes = 0;
  if (activeDbPath !== ':memory:' && fs.existsSync(activeDbPath)) {
    fileSizeBytes = fs.statSync(activeDbPath).size;
  }

  const integrityVal = quickCheckRow ? Object.values(quickCheckRow)[0] : 'unknown';
  const journalVal = journalRow ? Object.values(journalRow)[0] : 'unknown';
  const fkVal = fkRow ? Boolean(Object.values(fkRow)[0]) : false;

  return {
    engine:
      activeDbPath === ':memory:'
        ? 'SQLite (In-Memory Test)'
        : `SQLite Persistent (${String(journalVal).toUpperCase()})`,
    engine_type: 'sqlite',
    path: activeDbPath,
    connected: true,
    integrity: String(integrityVal),
    journal_mode: String(journalVal),
    foreign_keys_enabled: fkVal,
    query_latency_ms: latencyMs,
    file_size_bytes: fileSizeBytes,
    database_name: activeDbPath === ':memory:' ? ':memory:' : path.basename(activeDbPath)
  };
}

// --- Users ---
export async function getUserById(userId) {
  const row = await queryOne('SELECT * FROM users WHERE id = ?', [Number(userId)]);
  return mapUser(row);
}

export async function getUserByPhone(phone) {
  if (!phone) return null;
  const row = await queryOne('SELECT * FROM users WHERE phone = ?', [String(phone)]);
  return mapUser(row);
}

export async function getUserByEmail(email) {
  if (!email) return null;
  const row = await queryOne('SELECT * FROM users WHERE LOWER(email) = LOWER(?)', [String(email).trim()]);
  return mapUser(row);
}

export async function listUsers() {
  const rows = await queryAll('SELECT * FROM users ORDER BY id ASC');
  return rows.map(mapUser);
}

export async function createUser({
  name,
  phone = null,
  email = null,
  password_hash = null,
  role = 'farmer',
  auth_provider = 'password',
  fpo_id = 'FPO-KOLAR-01',
  locality = 'Kolar, Karnataka',
  language_preference = 'en',
  is_approved = true
}) {
  const nowIso = new Date().toISOString();
  const cleanEmail = email ? String(email).trim().toLowerCase() : null;
  const newId = await insertAndGetId(
    `
    INSERT INTO users (
      name, phone, email, password_hash, role, auth_provider, fpo_id, locality,
      language_preference, is_approved, failed_attempts, locked_until, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?)
  `,
    [
      name,
      phone || null,
      cleanEmail,
      password_hash,
      role,
      auth_provider || 'password',
      fpo_id,
      locality,
      language_preference || 'en',
      is_approved ? 1 : 0,
      nowIso
    ]
  );
  return getUserById(newId);
}

export async function updateUserAuthState(userId, failedAttempts, lockedUntil) {
  await execute('UPDATE users SET failed_attempts = ?, locked_until = ? WHERE id = ?', [
    failedAttempts || 0,
    lockedUntil ? new Date(lockedUntil).toISOString() : null,
    Number(userId)
  ]);
}

export async function updateUserPassword(userId, passwordHash) {
  await execute(
    'UPDATE users SET password_hash = ?, failed_attempts = 0, locked_until = NULL WHERE id = ?',
    [passwordHash, Number(userId)]
  );
}

export async function updateUserApproval(userId, isApproved) {
  const info = await execute('UPDATE users SET is_approved = ? WHERE id = ?', [
    isApproved ? 1 : 0,
    Number(userId)
  ]);
  return info.changes > 0;
}

export async function adminNeedsSetup() {
  if (ADMIN_BOOTSTRAP_PASSWORD && ADMIN_BOOTSTRAP_PASSWORD.length >= 8) {
    return false;
  }
  const row = await queryOne(
    "SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND password_hash IS NOT NULL"
  );
  return !row || Number(row.cnt) === 0;
}

export async function claimInitialAdminPassword(passwordHash) {
  return withTransaction(async (tx) => {
    const existing = await tx.queryOne(
      "SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND password_hash IS NOT NULL"
    );
    if (existing && Number(existing.cnt) > 0) {
      return null;
    }
    const admin = await tx.queryOne("SELECT * FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1");
    if (!admin) return null;
    await tx.execute(
      'UPDATE users SET password_hash = ?, failed_attempts = 0, locked_until = NULL WHERE id = ?',
      [passwordHash, Number(admin.id)]
    );
    const updated = await tx.queryOne('SELECT * FROM users WHERE id = ?', [Number(admin.id)]);
    return mapUser(updated);
  });
}

// --- Login Audit History ---
export async function recordLoginEvent({
  user_id = null,
  auth_method = 'password',
  identifier = '',
  role = null,
  status = 'success',
  failure_reason = null,
  ip_address = null,
  user_agent = null
}) {
  const nowIso = new Date().toISOString();
  const masked = maskAuthIdentifier(identifier);
  const safeIp = ip_address ? String(ip_address).slice(0, 64) : null;
  const safeUa = user_agent ? String(user_agent).slice(0, 200) : null;

  await withTransaction(async (tx) => {
    await tx.execute(
      `
      INSERT INTO login_history (
        user_id, auth_method, identifier_masked, role, status,
        failure_reason, ip_address, user_agent, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
      [
        user_id ? Number(user_id) : null,
        String(auth_method || 'password').slice(0, 32),
        masked,
        role ? String(role).slice(0, 32) : null,
        status === 'failed' ? 'failed' : 'success',
        failure_reason ? String(failure_reason).slice(0, 240) : null,
        safeIp,
        safeUa,
        nowIso
      ]
    );

    if (status === 'success' && user_id) {
      await tx.execute('UPDATE users SET last_login_at = ?, last_login_ip = ? WHERE id = ?', [
        nowIso,
        safeIp,
        Number(user_id)
      ]);
    }

    // Keep audit trail compact (latest 500 rows)
    await tx.execute(
      'DELETE FROM login_history WHERE id NOT IN (SELECT id FROM login_history ORDER BY id DESC LIMIT 500)'
    );
  });
}

export async function listLoginHistory(limit = 25) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 25));
  const rows = await queryAll('SELECT * FROM login_history ORDER BY id DESC LIMIT ?', [safeLimit]);
  return rows.map(mapLoginHistory);
}

// --- Crop Constants ---
export async function listCropConstants() {
  return queryAll('SELECT * FROM crop_constants ORDER BY crop ASC');
}

export async function getCropConstant(crop) {
  if (!crop) return null;
  return queryOne('SELECT * FROM crop_constants WHERE crop = ?', [String(crop)]);
}

export async function upsertCropConstant(data) {
  await execute(
    `
    INSERT INTO crop_constants (
      crop, name_hi, base_shelf_life_hours, base_fresh_price_per_kg,
      processing_rate_per_kg, processing_cost_per_kg, cold_storage_rate_per_day_kg,
      transport_base_per_kg_km, q10_factor, optimal_temp_c
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(crop) DO UPDATE SET
      name_hi = excluded.name_hi,
      base_shelf_life_hours = excluded.base_shelf_life_hours,
      base_fresh_price_per_kg = excluded.base_fresh_price_per_kg,
      processing_rate_per_kg = excluded.processing_rate_per_kg,
      processing_cost_per_kg = excluded.processing_cost_per_kg,
      cold_storage_rate_per_day_kg = excluded.cold_storage_rate_per_day_kg,
      transport_base_per_kg_km = excluded.transport_base_per_kg_km,
      q10_factor = excluded.q10_factor,
      optimal_temp_c = excluded.optimal_temp_c
  `,
    [
      data.crop,
      data.name_hi || data.crop,
      data.base_shelf_life_hours,
      data.base_fresh_price_per_kg,
      data.processing_rate_per_kg,
      data.processing_cost_per_kg,
      data.cold_storage_rate_per_day_kg,
      data.transport_base_per_kg_km ?? 0.035,
      data.q10_factor,
      data.optimal_temp_c ?? 12.0
    ]
  );
}

// --- Market Prices ---
export async function listMarketPrices(cropFilter = null) {
  if (cropFilter) {
    const q = `%${String(cropFilter).toLowerCase()}%`;
    const rows = await queryAll(
      'SELECT * FROM market_prices WHERE LOWER(crop) LIKE ? ORDER BY modal_price_per_kg DESC',
      [q]
    );
    return rows.map(mapMarketPrice);
  }
  const rows = await queryAll('SELECT * FROM market_prices ORDER BY modal_price_per_kg DESC');
  return rows.map(mapMarketPrice);
}

export async function getMarketPriceById(id) {
  const row = await queryOne('SELECT * FROM market_prices WHERE id = ?', [Number(id)]);
  return mapMarketPrice(row);
}

export async function updateMarketPriceAndNotifyFarmers(
  marketPriceId,
  { modal_price_per_kg, min_price_per_kg, max_price_per_kg, trend, price_change_pct },
  notifications
) {
  const nowIso = new Date().toISOString();
  return withTransaction(async (tx) => {
    await tx.execute(
      `
      UPDATE market_prices
      SET modal_price_per_kg = ?,
          min_price_per_kg = COALESCE(?, min_price_per_kg),
          max_price_per_kg = COALESCE(?, max_price_per_kg),
          trend = ?, price_change_pct = ?,
          is_manual_override = 1, source_type = 'admin_override', fetched_at = ?
      WHERE id = ?
    `,
      [
        modal_price_per_kg,
        min_price_per_kg ?? null,
        max_price_per_kg ?? null,
        trend,
        price_change_pct,
        nowIso,
        Number(marketPriceId)
      ]
    );

    for (const n of notifications) {
      await tx.execute(
        `
        INSERT INTO notifications (
          user_id, batch_id, title, title_hi, message, message_hi, type,
          severity, is_read, sent_sms, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      `,
        [
          n.user_id,
          n.batch_id ?? null,
          n.title,
          n.title_hi || null,
          n.message,
          n.message_hi || null,
          n.type,
          n.severity,
          n.sent_sms ? 1 : 0,
          nowIso
        ]
      );
    }
    const row = await tx.queryOne('SELECT * FROM market_prices WHERE id = ?', [Number(marketPriceId)]);
    return mapMarketPrice(row);
  });
}

export async function upsertLiveMarketPrices(entries = []) {
  const nowIso = new Date().toISOString();
  let syncedCount = 0;
  let skippedOverrides = 0;

  return withTransaction(async (tx) => {
    for (const entry of entries) {
      const existing = await tx.queryOne(
        'SELECT * FROM market_prices WHERE LOWER(crop) = LOWER(?) AND LOWER(mandi) = LOWER(?)',
        [entry.crop, entry.mandi]
      );
      if (existing && (existing.is_manual_override === 1 || existing.source_type === 'admin_override')) {
        skippedOverrides += 1;
        continue;
      }

      const prevPrice = existing ? Number(existing.modal_price_per_kg) : entry.modal_price_per_kg;
      const diffPct = existing
        ? Math.round(((entry.modal_price_per_kg - prevPrice) / Math.max(0.01, prevPrice)) * 1000) / 10
        : 0;
      const trend = diffPct > 0.2 ? 'rising' : diffPct < -0.2 ? 'falling' : 'flat';
      const fetchedAt = entry.fetched_at || nowIso;

      if (existing) {
        await tx.execute(
          `
          UPDATE market_prices
          SET state = ?,
              modal_price_per_kg = ?,
              min_price_per_kg = ?,
              max_price_per_kg = ?,
              trend = ?,
              price_change_pct = ?,
              is_manual_override = 0,
              source_type = 'agmarknet_live',
              fetched_at = ?
          WHERE id = ?
        `,
          [
            entry.state,
            entry.modal_price_per_kg,
            entry.min_price_per_kg,
            entry.max_price_per_kg,
            trend,
            diffPct,
            fetchedAt,
            Number(existing.id)
          ]
        );
      } else {
        await tx.execute(
          `
          INSERT INTO market_prices (
            crop, mandi, state, distance_km, modal_price_per_kg, min_price_per_kg,
            max_price_per_kg, trend, price_change_pct, arrivals_tonnes, demand_index,
            is_manual_override, source_type, fetched_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'agmarknet_live', ?)
        `,
          [
            entry.crop,
            entry.mandi,
            entry.state,
            entry.distance_km ?? 0,
            entry.modal_price_per_kg,
            entry.min_price_per_kg,
            entry.max_price_per_kg,
            trend,
            diffPct,
            entry.arrivals_tonnes ?? 0,
            entry.demand_index || 'Moderate',
            fetchedAt
          ]
        );
      }
      syncedCount += 1;
    }

    return { synced_count: syncedCount, skipped_overrides: skippedOverrides, fetched_at: nowIso };
  });
}

export async function insertRecommendationForBatch(batchId, recData) {
  const nowIso = new Date().toISOString();
  await execute(
    `
      INSERT INTO recommendations (
        batch_id, recommended_action, net_value_sell, net_value_store,
        net_value_process, net_value_redirect, best_expected_value,
        formula_breakdown_json, explanation_en, explanation_hi,
        confidence_score, generated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
    [
      Number(batchId),
      recData.recommended_action,
      recData.net_value_sell,
      recData.net_value_store,
      recData.net_value_process,
      recData.net_value_redirect,
      recData.best_expected_value,
      JSON.stringify(recData.formula_breakdown),
      recData.explanation_en,
      recData.explanation_hi,
      recData.confidence_score ?? 0.96,
      nowIso
    ]
  );
}

// --- Batches ---
export async function listBatches({ farmerId = null, status = 'all' } = {}) {
  const clauses = [];
  const params = [];

  if (farmerId !== null && farmerId !== undefined) {
    clauses.push('farmer_id = ?');
    params.push(Number(farmerId));
  }
  if (status && status !== 'all') {
    clauses.push('status = ?');
    params.push(String(status));
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = await queryAll(`SELECT * FROM batches ${where} ORDER BY created_at DESC, id DESC`, params);
  return rows.map(mapBatch);
}

export async function getBatchById(batchId) {
  const row = await queryOne('SELECT * FROM batches WHERE id = ?', [Number(batchId)]);
  return mapBatch(row);
}

export async function batchCodeExists(code) {
  const row = await queryOne('SELECT 1 AS found FROM batches WHERE batch_code = ?', [String(code)]);
  return Boolean(row);
}

export async function createBatchWithTwinAndRec(batchData, recData, notificationData = null) {
  const nowIso = new Date().toISOString();
  return withTransaction(async (tx) => {
    const batchId = await tx.insertAndGetId(
      `
      INSERT INTO batches (
        batch_code, farmer_id, crop, variety, quantity_kg, harvest_time,
        location, locality, ambient_temp_c, storage_type, initial_quality,
        current_quality, shelf_life_hrs, spoilage_risk, photo_url, status,
        cluster_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?)
    `,
      [
        batchData.batch_code,
        batchData.farmer_id,
        batchData.crop,
        batchData.variety,
        batchData.quantity_kg,
        new Date(batchData.harvest_time).toISOString(),
        batchData.location,
        batchData.locality,
        batchData.ambient_temp_c,
        batchData.storage_type,
        batchData.initial_quality,
        batchData.current_quality,
        batchData.shelf_life_hrs,
        batchData.spoilage_risk,
        batchData.photo_url || null,
        nowIso,
        nowIso
      ]
    );

    await tx.execute(
      `
      INSERT INTO recommendations (
        batch_id, recommended_action, net_value_sell, net_value_store,
        net_value_process, net_value_redirect, best_expected_value,
        formula_breakdown_json, explanation_en, explanation_hi,
        confidence_score, generated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
      [
        batchId,
        recData.recommended_action,
        recData.net_value_sell,
        recData.net_value_store,
        recData.net_value_process,
        recData.net_value_redirect,
        recData.best_expected_value,
        JSON.stringify(recData.formula_breakdown),
        recData.explanation_en,
        recData.explanation_hi,
        recData.confidence_score ?? 0.96,
        nowIso
      ]
    );

    if (notificationData) {
      await tx.execute(
        `
        INSERT INTO notifications (
          user_id, batch_id, title, title_hi, message, message_hi, type,
          severity, is_read, sent_sms, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      `,
        [
          notificationData.user_id,
          batchId,
          notificationData.title,
          notificationData.title_hi || null,
          notificationData.message,
          notificationData.message_hi || null,
          notificationData.type,
          notificationData.severity,
          notificationData.sent_sms ? 1 : 0,
          nowIso
        ]
      );
    }

    const row = await tx.queryOne('SELECT * FROM batches WHERE id = ?', [batchId]);
    return mapBatch(row);
  });
}

export async function updateBatchStatus(batchId, status) {
  const nowIso = new Date().toISOString();
  const info = await execute('UPDATE batches SET status = ?, updated_at = ? WHERE id = ?', [
    String(status),
    nowIso,
    Number(batchId)
  ]);
  return info.changes > 0;
}

// --- Recommendations & Outcomes ---
export async function getLatestRecommendation(batchId) {
  const row = await queryOne(
    'SELECT * FROM recommendations WHERE batch_id = ? ORDER BY id DESC LIMIT 1',
    [Number(batchId)]
  );
  return mapRecommendation(row);
}

export async function createOutcomeAndCompleteBatch(outcomeData) {
  const nowIso = new Date().toISOString();
  return withTransaction(async (tx) => {
    await tx.execute(
      `
      INSERT INTO outcomes (
        batch_id, actual_action, predicted_action, actual_value_realised,
        predicted_value, error_pct, feedback_notes, recorded_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `,
      [
        outcomeData.batch_id,
        outcomeData.actual_action,
        outcomeData.predicted_action,
        outcomeData.actual_value_realised,
        outcomeData.predicted_value,
        outcomeData.error_pct,
        outcomeData.feedback_notes || null,
        nowIso
      ]
    );

    await tx.execute("UPDATE batches SET status = 'completed', updated_at = ? WHERE id = ?", [
      nowIso,
      outcomeData.batch_id
    ]);
  });
}

// --- Clusters ---
export async function listClusters(status = null) {
  if (status && status !== 'all') {
    const rows = await queryAll(
      'SELECT * FROM clusters WHERE status = ? ORDER BY created_at DESC, id DESC',
      [String(status)]
    );
    return rows.map(mapCluster);
  }
  const rows = await queryAll('SELECT * FROM clusters ORDER BY created_at DESC, id DESC');
  return rows.map(mapCluster);
}

export async function getClusterById(clusterId) {
  const row = await queryOne('SELECT * FROM clusters WHERE id = ?', [Number(clusterId)]);
  return mapCluster(row);
}

export async function listBatchesInCluster(clusterId) {
  const rows = await queryAll('SELECT * FROM batches WHERE cluster_id = ? ORDER BY id ASC', [
    Number(clusterId)
  ]);
  return rows.map(mapBatch);
}

export async function createClusterWithBatches(clusterData, batchIds) {
  const nowIso = new Date().toISOString();
  return withTransaction(async (tx) => {
    const clusterId = await tx.insertAndGetId(
      `
      INSERT INTO clusters (
        cluster_code, crop, locality, destination_mandi, total_quantity_kg,
        individual_transport_cost_per_kg, pooled_transport_cost_per_kg,
        cost_savings_pct, vehicle_type, capacity_utilization_pct, status,
        confirmed_by_id, dispatch_date, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'candidate', NULL, NULL, ?)
    `,
      [
        clusterData.cluster_code,
        clusterData.crop,
        clusterData.locality,
        clusterData.destination_mandi,
        clusterData.total_quantity_kg,
        clusterData.individual_transport_cost_per_kg,
        clusterData.pooled_transport_cost_per_kg,
        clusterData.cost_savings_pct,
        clusterData.vehicle_type,
        clusterData.capacity_utilization_pct,
        nowIso
      ]
    );
    for (const bid of batchIds) {
      await tx.execute('UPDATE batches SET cluster_id = ?, updated_at = ? WHERE id = ?', [
        clusterId,
        nowIso,
        Number(bid)
      ]);
    }
    const row = await tx.queryOne('SELECT * FROM clusters WHERE id = ?', [clusterId]);
    return mapCluster(row);
  });
}

export async function confirmClusterAndNotify(
  clusterId,
  confirmedById,
  dispatchDate,
  destinationMandi,
  notifications
) {
  const nowIso = new Date().toISOString();
  return withTransaction(async (tx) => {
    await tx.execute(
      `
      UPDATE clusters
      SET status = 'confirmed', confirmed_by_id = ?, dispatch_date = ?, destination_mandi = ?
      WHERE id = ?
    `,
      [
        Number(confirmedById),
        new Date(dispatchDate).toISOString(),
        destinationMandi,
        Number(clusterId)
      ]
    );

    for (const n of notifications) {
      await tx.execute(
        `
        INSERT INTO notifications (
          user_id, batch_id, title, title_hi, message, message_hi, type,
          severity, is_read, sent_sms, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      `,
        [
          n.user_id,
          n.batch_id ?? null,
          n.title,
          n.title_hi || null,
          n.message,
          n.message_hi || null,
          n.type,
          n.severity,
          n.sent_sms ? 1 : 0,
          nowIso
        ]
      );
    }

    const row = await tx.queryOne('SELECT * FROM clusters WHERE id = ?', [Number(clusterId)]);
    return mapCluster(row);
  });
}

// --- Notifications ---
export async function listNotificationsForUser(userId) {
  const rows = await queryAll(
    'SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC, id DESC',
    [Number(userId)]
  );
  return rows.map(mapNotification);
}

export async function getNotificationById(notifId) {
  const row = await queryOne('SELECT * FROM notifications WHERE id = ?', [Number(notifId)]);
  return mapNotification(row);
}

export async function markNotificationRead(notifId) {
  await execute('UPDATE notifications SET is_read = 1 WHERE id = ?', [Number(notifId)]);
}

export async function markAllNotificationsRead(userId) {
  await execute('UPDATE notifications SET is_read = 1 WHERE user_id = ?', [Number(userId)]);
}

// --- OTP Records ---
export async function getOtpRecord(phone) {
  const row = await queryOne('SELECT * FROM otp_records WHERE phone = ?', [String(phone)]);
  if (!row) return null;
  return {
    phone: row.phone,
    otpHash: row.otp_hash,
    createdAt: Number(row.created_at),
    attempts: Number(row.attempts),
    used: Boolean(row.used)
  };
}

export async function upsertOtpRecord(phone, { otpHash, createdAt, attempts = 0, used = false }) {
  await execute(
    `
    INSERT INTO otp_records (phone, otp_hash, created_at, attempts, used)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(phone) DO UPDATE SET
      otp_hash = excluded.otp_hash,
      created_at = excluded.created_at,
      attempts = excluded.attempts,
      used = excluded.used
  `,
    [String(phone), otpHash, createdAt, attempts, used ? 1 : 0]
  );
}

export async function updateOtpRecordState(phone, attempts, used) {
  await execute('UPDATE otp_records SET attempts = ?, used = ? WHERE phone = ?', [
    attempts,
    used ? 1 : 0,
    String(phone)
  ]);
}

export async function deleteOtpRecord(phone) {
  await execute('DELETE FROM otp_records WHERE phone = ?', [String(phone)]);
}

// --- Escalations & Assist Logs ---
export async function createEscalation({ ticket_id, user_id, batch_id = null, issue_topic, query_text }) {
  const nowIso = new Date().toISOString();
  await execute(
    `
    INSERT INTO escalations (ticket_id, user_id, batch_id, issue_topic, query_text, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `,
    [
      ticket_id,
      Number(user_id),
      batch_id ? Number(batch_id) : null,
      issue_topic || 'Post-Harvest Escalation',
      query_text || '',
      nowIso
    ]
  );
}

export async function createAssistLog({
  user_id,
  batch_id = null,
  language = 'en',
  query_text,
  answer_text,
  escalated = false
}) {
  const nowIso = new Date().toISOString();
  const id = await insertAndGetId(
    `
    INSERT INTO assist_logs (user_id, batch_id, language, query_text, answer_text, escalated, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `,
    [
      Number(user_id),
      batch_id ? Number(batch_id) : null,
      language === 'hi' ? 'hi' : 'en',
      String(query_text || '').slice(0, 1000),
      String(answer_text || '').slice(0, 4000),
      escalated ? 1 : 0,
      nowIso
    ]
  );
  return { id, created_at: nowIso };
}

export async function listAssistLogsForUser(userId, limit = 20) {
  const safeLimit = Math.max(1, Math.min(50, Number(limit) || 20));
  return queryAll(
    'SELECT * FROM assist_logs WHERE user_id = ? ORDER BY id DESC LIMIT ?',
    [Number(userId), safeLimit]
  );
}

// --- System Counts & Database Overview ---
export async function getSystemCounts() {
  const [
    usersRow,
    batchesRow,
    activeBatchesRow,
    clustersRow,
    marketRow,
    notifRow,
    errRow,
    loginsRow
  ] = await Promise.all([
    queryOne('SELECT COUNT(*) AS cnt FROM users'),
    queryOne('SELECT COUNT(*) AS cnt FROM batches'),
    queryOne("SELECT COUNT(*) AS cnt FROM batches WHERE status = 'active'"),
    queryOne('SELECT COUNT(*) AS cnt FROM clusters'),
    queryOne('SELECT COUNT(*) AS cnt FROM market_prices'),
    queryOne('SELECT COUNT(*) AS cnt FROM notifications'),
    queryOne('SELECT COUNT(*) AS cnt FROM error_logs WHERE resolved = 0'),
    queryOne('SELECT COUNT(*) AS cnt FROM login_history')
  ]);

  return {
    totalUsers: Number(usersRow?.cnt || 0),
    totalBatches: Number(batchesRow?.cnt || 0),
    activeBatches: Number(activeBatchesRow?.cnt || 0),
    totalClusters: Number(clustersRow?.cnt || 0),
    marketPrices: Number(marketRow?.cnt || 0),
    notifications: Number(notifRow?.cnt || 0),
    unresolvedErrors: Number(errRow?.cnt || 0),
    loginEvents: Number(loginsRow?.cnt || 0)
  };
}

export async function getDatabaseOverview({ includeLoginHistory = true } = {}) {
  const status = await getDatabaseStatus();
  const tableResults = await Promise.all(
    SCHEMA_TABLES_META.map(async (meta) => {
      const row = await queryOne(`SELECT COUNT(*) AS cnt FROM ${meta.name}`);
      return {
        ...meta,
        row_count: Number(row?.cnt || 0)
      };
    })
  );

  const recentLogins = includeLoginHistory ? await listLoginHistory(15) : [];

  return {
    engine: status,
    total_tables: tableResults.length,
    total_records: tableResults.reduce((sum, t) => sum + t.row_count, 0),
    tables: tableResults,
    recent_logins: recentLogins
  };
}

// --- Error Logs & Diagnostics ---
function mapErrorLog(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    timestamp: row.timestamp,
    source: row.source,
    severity: row.severity,
    module: row.module,
    method: row.method,
    endpoint: row.endpoint,
    status_code:
      row.status_code !== null && row.status_code !== undefined ? Number(row.status_code) : null,
    message: row.message,
    root_cause: row.root_cause,
    recommended_fix: row.recommended_fix,
    resolved: Boolean(row.resolved),
    resolved_at: row.resolved_at
  };
}

export async function insertErrorLog({
  source = 'backend',
  severity = 'error',
  module = 'api',
  method = null,
  endpoint = null,
  status_code = null,
  message,
  root_cause = null,
  recommended_fix = null
}) {
  const nowIso = new Date().toISOString();
  const newId = await insertAndGetId(
    `
      INSERT INTO error_logs (
        timestamp, source, severity, module, method, endpoint, status_code,
        message, root_cause, recommended_fix, resolved, resolved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)
    `,
    [
      nowIso,
      String(source).slice(0, 32),
      String(severity).slice(0, 20),
      String(module).slice(0, 80),
      method ? String(method).slice(0, 12) : null,
      endpoint ? String(endpoint).slice(0, 200) : null,
      status_code !== null && status_code !== undefined ? Number(status_code) : null,
      String(message || 'Unexpected error').slice(0, 500),
      root_cause ? String(root_cause).slice(0, 500) : null,
      recommended_fix ? String(recommended_fix).slice(0, 500) : null
    ]
  );

  // Retain latest 300 logs
  await execute(
    'DELETE FROM error_logs WHERE id NOT IN (SELECT id FROM error_logs ORDER BY id DESC LIMIT 300)'
  );

  return getErrorLogById(newId);
}

export async function getErrorLogById(id) {
  const row = await queryOne('SELECT * FROM error_logs WHERE id = ?', [Number(id)]);
  return mapErrorLog(row);
}

export async function listErrorLogs({ limit = 50, includeResolved = true } = {}) {
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
  const where = includeResolved ? '' : 'WHERE resolved = 0';
  const rows = await queryAll(`SELECT * FROM error_logs ${where} ORDER BY id DESC LIMIT ?`, [safeLimit]);
  return rows.map(mapErrorLog);
}

export async function resolveErrorLog(id) {
  const nowIso = new Date().toISOString();
  const info = await execute('UPDATE error_logs SET resolved = 1, resolved_at = ? WHERE id = ?', [
    nowIso,
    Number(id)
  ]);
  return info.changes > 0;
}

export async function clearResolvedErrorLogs() {
  const info = await execute('DELETE FROM error_logs WHERE resolved = 1');
  return info.changes;
}

function mapDiagnosticRun(row) {
  if (!row) return null;
  let results = [];
  try {
    results = JSON.parse(row.results_json);
  } catch {
    results = [];
  }
  return {
    id: Number(row.id),
    run_id: row.run_id,
    triggered_by_user_id:
      row.triggered_by_user_id !== null && row.triggered_by_user_id !== undefined
        ? Number(row.triggered_by_user_id)
        : null,
    scope: row.scope,
    status: row.status,
    total_checks: Number(row.total_checks),
    passed_checks: Number(row.passed_checks),
    warning_checks: Number(row.warning_checks),
    failed_checks: Number(row.failed_checks),
    duration_ms: Number(row.duration_ms),
    results,
    created_at: row.created_at
  };
}

export async function insertDiagnosticRun(run) {
  const nowIso = new Date().toISOString();
  const newId = await insertAndGetId(
    `
      INSERT INTO diagnostic_runs (
        run_id, triggered_by_user_id, scope, status, total_checks,
        passed_checks, warning_checks, failed_checks, duration_ms,
        results_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
    [
      run.run_id,
      run.triggered_by_user_id ? Number(run.triggered_by_user_id) : null,
      run.scope,
      run.status,
      run.total_checks,
      run.passed_checks,
      run.warning_checks,
      run.failed_checks,
      run.duration_ms,
      JSON.stringify(run.results || []),
      nowIso
    ]
  );

  await execute(
    'DELETE FROM diagnostic_runs WHERE id NOT IN (SELECT id FROM diagnostic_runs ORDER BY id DESC LIMIT 50)'
  );

  const row = await queryOne('SELECT * FROM diagnostic_runs WHERE id = ?', [newId]);
  return mapDiagnosticRun(row);
}

export async function listDiagnosticRuns(limit = 15) {
  const safeLimit = Math.max(1, Math.min(50, Number(limit) || 15));
  const rows = await queryAll('SELECT * FROM diagnostic_runs ORDER BY id DESC LIMIT ?', [safeLimit]);
  return rows.map(mapDiagnosticRun);
}
