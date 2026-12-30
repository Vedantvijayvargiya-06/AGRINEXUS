import { Router } from 'express';
import {
  getUserById,
  getUserByPhone,
  getUserByEmail,
  listUsers,
  createUser,
  updateUserAuthState,
  updateUserPassword,
  adminNeedsSetup,
  claimInitialAdminPassword,
  recordLoginEvent
} from '../store.js';
import {
  DEMO_MODE,
  DEMO_OTP_PHONES,
  OTP_EXPIRY_SECONDS,
  JWT_ACCESS_TOKEN_EXPIRE_MINUTES,
  IS_PRODUCTION,
  RATE_LIMIT_AUTH_PER_MINUTE,
  isDemoOtpDisplayEnabled
} from '../config.js';
import {
  HttpError,
  AUTH_SESSION_COOKIE_NAME,
  hashPassword,
  verifyPassword,
  createAccessToken,
  decodeAccessToken,
  extractRequestAuthToken,
  generateOtp,
  verifyOtp,
  deliverOtp,
  checkRateLimit,
  requireAuth,
  requireRole
} from '../security.js';
import {
  GOOGLE_CALLBACK_PATH,
  GOOGLE_TOKEN_URL,
  GOOGLE_USERINFO_URL,
  OAUTH_STATE_COOKIE_NAME,
  OAUTH_SESSION_TICKET_COOKIE_NAME,
  getGoogleOAuthConfig,
  getGoogleRedirectUri,
  isAllowedRequestOrigin,
  parseCookieHeader,
  shouldUseSecureCookie,
  createOAuthState,
  consumeOAuthState,
  createSessionTicket,
  consumeSessionTicket,
  verifyGoogleIdTokenClaims,
  buildGoogleAuthorizeUrl,
  renderOAuthCallbackHtml
} from '../services/googleOAuth.js';
import {
  VALID_LANGUAGES,
  sanitizeControlChars,
  validateStringField,
  validateEnumField
} from '../validators.js';

const router = Router();

const PUBLIC_ALLOWED_ROLES = new Set(['farmer', 'buyer']);
const ALL_VALID_ROLES = new Set(['farmer', 'buyer', 'fpo_admin', 'admin']);

function formatUser(user) {
  return {
    id: user.id,
    name: user.name,
    phone: user.phone,
    email: user.email,
    role: user.role,
    auth_provider: user.auth_provider || 'password',
    fpo_id: user.fpo_id,
    locality: user.locality,
    language_preference: user.language_preference,
    last_login_at: user.last_login_at ? new Date(user.last_login_at).toISOString() : null
  };
}

async function recordSafeLogin(req, payload) {
  try {
    await recordLoginEvent({
      ...payload,
      ip_address: req.ip || null,
      user_agent: req.get('user-agent') || null
    });
  } catch (err) {
    console.error('[AgriNexus Login Audit Warning]', err?.message || err);
  }
}

function getAuthSessionCookieOptions(req) {
  const secureCookie = shouldUseSecureCookie(req);
  return {
    httpOnly: true,
    secure: secureCookie,
    sameSite: secureCookie ? 'none' : 'lax',
    path: '/api'
  };
}

function setAuthSessionCookie(req, res, accessToken) {
  res.cookie(AUTH_SESSION_COOKIE_NAME, accessToken, {
    ...getAuthSessionCookieOptions(req),
    maxAge: JWT_ACCESS_TOKEN_EXPIRE_MINUTES * 60 * 1000
  });
}

function clearAuthSessionCookie(req, res) {
  res.clearCookie(AUTH_SESSION_COOKIE_NAME, getAuthSessionCookieOptions(req));
}

function normalizePhone(phone) {
  if (phone === null || phone === undefined || phone === '') return null;
  const cleaned = String(phone).replace(/\s+/g, '').trim();
  if (!/^\d{10}$/.test(cleaned)) {
    throw new HttpError(400, 'Phone number must be exactly 10 digits');
  }
  return cleaned;
}

function normalizeEmail(email) {
  if (email === null || email === undefined || email === '') return null;
  const cleaned = String(email).trim().toLowerCase();
  if (cleaned.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
    throw new HttpError(400, 'Please enter a valid email address');
  }
  return cleaned;
}

function validatePasswordInput(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 128 || !password.trim()) {
    throw new HttpError(400, 'Password must be between 8 and 128 characters long');
  }
  if (/[\u0000-\u001F\u007F]/.test(password)) {
    throw new HttpError(400, 'Password contains invalid control characters');
  }
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    throw new HttpError(400, 'Password must include at least one letter and one number');
  }
  return password;
}

function validateNameInput(name) {
  const cleaned = sanitizeControlChars(name).trim();
  if (cleaned.length < 2 || cleaned.length > 120) {
    throw new HttpError(400, 'Full name must be between 2 and 120 characters');
  }
  return cleaned;
}

router.get('/admin-setup-status', async (req, res, next) => {
  try {
    const needsSetup = await adminNeedsSetup();
    res.json({
      needs_setup: needsSetup,
      demo_mode: DEMO_MODE && !IS_PRODUCTION
    });
  } catch (err) {
    next(err);
  }
});

router.post('/admin-setup', async (req, res, next) => {
  try {
    const clientIp = req.ip || 'unknown';
    checkRateLimit(`admin_setup:${clientIp}`, RATE_LIMIT_AUTH_PER_MINUTE, 60);

    if (!(await adminNeedsSetup())) {
      throw new HttpError(
        409,
        'Initial administrator password is already configured. Sign in using Email & Password.'
      );
    }

    const { password } = req.body || {};
    const validPassword = validatePasswordInput(password);
    const claimedAdmin = await claimInitialAdminPassword(hashPassword(validPassword));
    if (!claimedAdmin) {
      throw new HttpError(409, 'Administrator account has already been claimed.');
    }

    await recordSafeLogin(req, {
      user_id: claimedAdmin.id,
      auth_method: 'admin_setup',
      identifier: claimedAdmin.email || claimedAdmin.phone,
      role: claimedAdmin.role,
      status: 'success'
    });

    const refreshedAdmin = (await getUserById(claimedAdmin.id)) || claimedAdmin;
    const accessToken = createAccessToken(refreshedAdmin.id, refreshedAdmin.role);
    setAuthSessionCookie(req, res, accessToken);
    return res.json({
      message: 'Initial administrator password configured successfully.',
      access_token: accessToken,
      token_type: 'bearer',
      user: formatUser(refreshedAdmin)
    });
  } catch (err) {
    next(err);
  }
});

router.post('/request-otp', async (req, res, next) => {
  try {
    const cleanPhone = normalizePhone(req.body?.phone);
    if (!cleanPhone) throw new HttpError(400, 'Phone number is required');

    const clientIp = req.ip || 'unknown';
    checkRateLimit(`otp_request:${clientIp}`, RATE_LIMIT_AUTH_PER_MINUTE, 60);
    checkRateLimit(`otp_request:${cleanPhone}`, 5, 60);

    const isPredefinedDemo = DEMO_OTP_PHONES.has(cleanPhone);
    const demoInlineActive = isPredefinedDemo && isDemoOtpDisplayEnabled();

    let user = await getUserByPhone(cleanPhone);
    if (!user) {
      if (DEMO_MODE && !IS_PRODUCTION && !demoInlineActive) {
        user = await createUser({
          name: `Farmer ${cleanPhone.slice(-4)}`,
          phone: cleanPhone,
          email: null,
          password_hash: null,
          role: 'farmer',
          auth_provider: 'otp',
          locality: 'Kolar, Karnataka',
          fpo_id: 'FPO-KOLAR-01',
          language_preference: 'hi',
          is_approved: true
        });
      } else {
        const hasSmsProvider = Boolean((process.env.SMS_PROVIDER_API_KEY || '').trim());
        return res.json({
          message: hasSmsProvider
            ? 'If this phone number is registered, an OTP has been sent.'
            : 'SMS gateway is not configured in this environment. Set SMS_PROVIDER_API_KEY or use email/password login.',
          channel: 'sms',
          delivered: hasSmsProvider,
          expires_in_seconds: OTP_EXPIRY_SECONDS,
          is_demo_otp: false,
          demo_otp: null,
          demo_note: null,
          phone: cleanPhone
        });
      }
    }

    if (!user.is_approved) {
      throw new HttpError(403, 'Account is pending administrator approval');
    }

    const now = new Date();
    if (user.locked_until && user.locked_until > now) {
      const remainingMins = Math.max(1, Math.floor((user.locked_until - now) / 60000));
      throw new HttpError(
        403,
        `Account locked due to repeated failed attempts. Try again in ${remainingMins} minutes.`
      );
    }

    const { otpCode } = await generateOtp(cleanPhone);
    const deliveryResult = deliverOtp(cleanPhone, otpCode, { isPredefinedDemo });

    return res.json({
      message: deliveryResult.message,
      channel: deliveryResult.channel,
      delivered: deliveryResult.delivered,
      expires_in_seconds: OTP_EXPIRY_SECONDS,
      is_demo_otp: Boolean(deliveryResult.is_demo_otp),
      demo_otp: deliveryResult.is_demo_otp ? deliveryResult.demo_otp : null,
      demo_note: DEMO_MODE && !IS_PRODUCTION && !deliveryResult.is_demo_otp ? `Demo OTP: ${otpCode}` : null,
      phone: cleanPhone
    });
  } catch (err) {
    next(err);
  }
});

router.post('/login-otp', async (req, res, next) => {
  try {
    const cleanPhone = normalizePhone(req.body?.phone);
    if (!cleanPhone) throw new HttpError(400, 'Phone number is required');
    const otp = String(req.body?.otp || '').trim();
    if (!/^\d{6}$/.test(otp)) {
      throw new HttpError(400, 'OTP must be a 6-digit code');
    }

    const clientIp = req.ip || 'unknown';
    checkRateLimit(`otp_verify:${clientIp}`, 15, 60);
    checkRateLimit(`otp_verify:${cleanPhone}`, 10, 60);

    const user = await getUserByPhone(cleanPhone);
    if (!user) {
      await recordSafeLogin(req, {
        user_id: null,
        auth_method: 'otp',
        identifier: cleanPhone,
        role: null,
        status: 'failed',
        failure_reason: 'Unregistered phone number'
      });
      throw new HttpError(401, 'Invalid phone number or OTP');
    }
    if (!user.is_approved) {
      throw new HttpError(403, 'Account is pending administrator approval');
    }

    const now = new Date();
    if (user.locked_until && user.locked_until > now) {
      const remainingMins = Math.max(1, Math.floor((user.locked_until - now) / 60000));
      throw new HttpError(
        403,
        `Account locked due to failed attempts. Try again in ${remainingMins} minutes.`
      );
    }

    try {
      await verifyOtp(cleanPhone, otp);
    } catch (err) {
      if (err.status === 401) {
        const nextFailed = (user.failed_attempts || 0) + 1;
        if (nextFailed >= 5) {
          await updateUserAuthState(user.id, 0, new Date(now.getTime() + 15 * 60000));
        } else {
          await updateUserAuthState(user.id, nextFailed, null);
        }
      }
      await recordSafeLogin(req, {
        user_id: user.id,
        auth_method: 'otp',
        identifier: cleanPhone,
        role: user.role,
        status: 'failed',
        failure_reason: err.message || 'OTP verification failed'
      });
      throw err;
    }

    await updateUserAuthState(user.id, 0, null);
    await recordSafeLogin(req, {
      user_id: user.id,
      auth_method: 'otp',
      identifier: cleanPhone,
      role: user.role,
      status: 'success'
    });

    const refreshedUser = (await getUserById(user.id)) || user;
    const accessToken = createAccessToken(refreshedUser.id, refreshedUser.role);
    setAuthSessionCookie(req, res, accessToken);
    return res.json({
      access_token: accessToken,
      token_type: 'bearer',
      user: formatUser(refreshedUser)
    });
  } catch (err) {
    next(err);
  }
});

router.post('/login-password', async (req, res, next) => {
  try {
    const cleanEmail = normalizeEmail(req.body?.email);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!cleanEmail || !password) {
      throw new HttpError(400, 'Email and password are required');
    }

    const clientIp = req.ip || 'unknown';
    checkRateLimit(`password_login:${clientIp}`, RATE_LIMIT_AUTH_PER_MINUTE, 60);

    const user = await getUserByEmail(cleanEmail);
    const now = new Date();

    if (!user) {
      await recordSafeLogin(req, {
        user_id: null,
        auth_method: 'password',
        identifier: cleanEmail,
        role: null,
        status: 'failed',
        failure_reason: 'Unknown email address'
      });
      throw new HttpError(401, 'Invalid email or password');
    }

    if (!user.is_approved) {
      throw new HttpError(403, 'Account is pending administrator approval');
    }

    if (user.locked_until && user.locked_until > now) {
      const remainingMins = Math.max(1, Math.floor((user.locked_until - now) / 60000));
      throw new HttpError(
        403,
        `Account locked due to consecutive failed attempts. Try again in ${remainingMins} minutes.`
      );
    }

    if (!user.password_hash) {
      await recordSafeLogin(req, {
        user_id: user.id,
        auth_method: 'password',
        identifier: cleanEmail,
        role: user.role,
        status: 'failed',
        failure_reason: 'Password not configured'
      });
      throw new HttpError(
        401,
        'No password configured for this account. Complete administrator setup or authenticate via OTP.'
      );
    }

    if (!verifyPassword(password, user.password_hash)) {
      const nextFailed = (user.failed_attempts || 0) + 1;
      if (nextFailed >= 5) {
        await updateUserAuthState(user.id, 0, new Date(now.getTime() + 15 * 60000));
      } else {
        await updateUserAuthState(user.id, nextFailed, null);
      }
      await recordSafeLogin(req, {
        user_id: user.id,
        auth_method: 'password',
        identifier: cleanEmail,
        role: user.role,
        status: 'failed',
        failure_reason: 'Invalid password'
      });
      throw new HttpError(401, 'Invalid email or password');
    }

    await updateUserAuthState(user.id, 0, null);
    await recordSafeLogin(req, {
      user_id: user.id,
      auth_method: 'password',
      identifier: cleanEmail,
      role: user.role,
      status: 'success'
    });

    const refreshedUser = (await getUserById(user.id)) || user;
    const accessToken = createAccessToken(refreshedUser.id, refreshedUser.role);
    setAuthSessionCookie(req, res, accessToken);
    return res.json({
      access_token: accessToken,
      token_type: 'bearer',
      user: formatUser(refreshedUser)
    });
  } catch (err) {
    next(err);
  }
});

router.post('/set-password', requireAuth, async (req, res, next) => {
  try {
    const validPassword = validatePasswordInput(req.body?.password);
    await updateUserPassword(req.currentUser.id, hashPassword(validPassword));
    return res.json({ message: 'Password updated successfully.' });
  } catch (err) {
    next(err);
  }
});

router.post('/setup-password-with-otp', async (req, res, next) => {
  try {
    const clientIp = req.ip || 'unknown';
    checkRateLimit(`otp_setup_pw:${clientIp}`, RATE_LIMIT_AUTH_PER_MINUTE, 60);

    const cleanPhone = normalizePhone(req.body?.phone);
    if (!cleanPhone) throw new HttpError(400, 'Phone number is required');
    const otp = String(req.body?.otp || '').trim();
    if (!/^\d{6}$/.test(otp)) throw new HttpError(400, 'OTP must be a 6-digit code');
    const validPassword = validatePasswordInput(req.body?.new_password);

    const user = await getUserByPhone(cleanPhone);
    if (!user) throw new HttpError(404, 'User not found');
    if (!user.is_approved) {
      throw new HttpError(403, 'Account is pending administrator approval');
    }

    const now = new Date();
    if (user.locked_until && user.locked_until > now) {
      const remainingMins = Math.max(1, Math.floor((user.locked_until - now) / 60000));
      throw new HttpError(
        403,
        `Account locked due to failed attempts. Try again in ${remainingMins} minutes.`
      );
    }

    try {
      await verifyOtp(cleanPhone, otp);
    } catch (err) {
      const nextFailed = (user.failed_attempts || 0) + 1;
      if (nextFailed >= 5) {
        await updateUserAuthState(user.id, 0, new Date(now.getTime() + 15 * 60000));
      } else {
        await updateUserAuthState(user.id, nextFailed, null);
      }
      await recordSafeLogin(req, {
        user_id: user.id,
        auth_method: 'otp_password_reset',
        identifier: cleanPhone,
        role: user.role,
        status: 'failed',
        failure_reason: err.message || 'OTP verification failed'
      });
      throw err;
    }

    await updateUserPassword(user.id, hashPassword(validPassword));
    await recordSafeLogin(req, {
      user_id: user.id,
      auth_method: 'otp_password_reset',
      identifier: cleanPhone,
      role: user.role,
      status: 'success'
    });

    const refreshedUser = (await getUserById(user.id)) || user;
    const accessToken = createAccessToken(refreshedUser.id, refreshedUser.role);
    setAuthSessionCookie(req, res, accessToken);
    return res.json({
      message: 'Password configured successfully. Signed in.',
      access_token: accessToken,
      token_type: 'bearer',
      user: formatUser(refreshedUser)
    });
  } catch (err) {
    next(err);
  }
});

router.post('/demo-switch', async (req, res, next) => {
  try {
    if (IS_PRODUCTION || !DEMO_MODE) {
      throw new HttpError(
        403,
        'Demo switching is disabled. Set DEMO_MODE=true in a non-production environment only.'
      );
    }
    const targetId = Number(req.body?.user_id);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      throw new HttpError(400, 'Valid user_id is required');
    }
    const user = await getUserById(targetId);
    if (!user) throw new HttpError(404, 'User not found');
    if (!user.is_approved) {
      throw new HttpError(403, 'Account is pending administrator approval');
    }

    if (user.role === 'admin' || user.role === 'fpo_admin') {
      throw new HttpError(
        403,
        'Administrator and FPO administrator accounts require verified credential authentication.'
      );
    }

    await recordSafeLogin(req, {
      user_id: user.id,
      auth_method: 'demo_switch',
      identifier: user.email || user.phone || user.name,
      role: user.role,
      status: 'success'
    });

    const accessToken = createAccessToken(user.id, user.role);
    setAuthSessionCookie(req, res, accessToken);
    return res.json({
      access_token: accessToken,
      token_type: 'bearer',
      user: formatUser(user)
    });
  } catch (err) {
    next(err);
  }
});

router.post('/signup', async (req, res, next) => {
  try {
    const body = req.body || {};
    const clientIp = req.ip || 'unknown';
    checkRateLimit(`signup:${clientIp}`, 5, 60);

    const cleanName = validateNameInput(body.name);
    const cleanPhone = normalizePhone(body.phone);
    const cleanEmail = normalizeEmail(body.email);

    if (!cleanPhone && !cleanEmail) {
      throw new HttpError(400, 'Either a valid 10-digit phone number or email address is required');
    }

    const requestedRole = String(body.role || 'farmer').trim().toLowerCase();
    if (!PUBLIC_ALLOWED_ROLES.has(requestedRole)) {
      throw new HttpError(
        403,
        'Public registration only allows Farmer or Buyer accounts. Administrator accounts must be created by an authorized administrator.'
      );
    }

    const validPassword = validatePasswordInput(body.password);

    if (cleanPhone && (await getUserByPhone(cleanPhone))) {
      throw new HttpError(400, 'Phone number already registered');
    }
    if (cleanEmail && (await getUserByEmail(cleanEmail))) {
      throw new HttpError(400, 'Email already registered');
    }

    const locality = validateStringField(body.locality, {
      min: 2,
      max: 120,
      required: false,
      defaultValue: 'Kolar, Karnataka',
      label: 'Locality'
    });
    const fpoId = validateStringField(body.fpo_id, {
      min: 2,
      max: 60,
      required: false,
      defaultValue: 'FPO-KOLAR-01',
      label: 'FPO ID'
    });
    const langPref = validateEnumField(body.language_preference ?? 'en', VALID_LANGUAGES, {
      defaultValue: 'en',
      label: 'Language preference',
      caseInsensitive: true
    });

    const newUser = await createUser({
      name: cleanName,
      phone: cleanPhone,
      email: cleanEmail,
      password_hash: hashPassword(validPassword),
      role: requestedRole,
      auth_provider: 'password',
      fpo_id: fpoId,
      locality,
      language_preference: langPref,
      is_approved: true
    });

    await recordSafeLogin(req, {
      user_id: newUser.id,
      auth_method: 'signup',
      identifier: newUser.email || newUser.phone,
      role: newUser.role,
      status: 'success'
    });

    const refreshedUser = (await getUserById(newUser.id)) || newUser;
    const accessToken = createAccessToken(refreshedUser.id, refreshedUser.role);
    setAuthSessionCookie(req, res, accessToken);
    return res.status(201).json({
      message: 'User registered successfully',
      access_token: accessToken,
      token_type: 'bearer',
      user: formatUser(refreshedUser)
    });
  } catch (err) {
    next(err);
  }
});

router.post('/admin/create-user', requireRole('admin'), async (req, res, next) => {
  try {
    const body = req.body || {};
    const cleanName = validateNameInput(body.name);
    const cleanPhone = normalizePhone(body.phone);
    const cleanEmail = normalizeEmail(body.email);

    if (!cleanPhone && !cleanEmail) {
      throw new HttpError(400, 'Phone number or email address is required');
    }

    const requestedRole = String(body.role || 'fpo_admin').trim().toLowerCase();
    if (!ALL_VALID_ROLES.has(requestedRole)) {
      throw new HttpError(400, `Invalid role '${body.role}'`);
    }

    const validPassword = validatePasswordInput(body.password);

    if (cleanPhone && (await getUserByPhone(cleanPhone))) {
      throw new HttpError(400, 'Phone number already registered');
    }
    if (cleanEmail && (await getUserByEmail(cleanEmail))) {
      throw new HttpError(400, 'Email already registered');
    }

    if (body.is_approved !== undefined && typeof body.is_approved !== 'boolean') {
      throw new HttpError(400, 'is_approved must be a boolean');
    }

    const locality = validateStringField(body.locality, {
      min: 2,
      max: 120,
      required: false,
      defaultValue: 'Kolar, Karnataka',
      label: 'Locality'
    });
    const fpoId = validateStringField(body.fpo_id, {
      min: 2,
      max: 60,
      required: false,
      defaultValue: 'FPO-KOLAR-01',
      label: 'FPO ID'
    });
    const langPref = validateEnumField(body.language_preference ?? 'en', VALID_LANGUAGES, {
      defaultValue: 'en',
      label: 'Language preference',
      caseInsensitive: true
    });

    const newUser = await createUser({
      name: cleanName,
      phone: cleanPhone,
      email: cleanEmail,
      password_hash: hashPassword(validPassword),
      role: requestedRole,
      auth_provider: 'password',
      fpo_id: fpoId,
      locality,
      language_preference: langPref,
      is_approved: body.is_approved !== false
    });

    return res.status(201).json({
      message: `Account created for ${newUser.name} (${newUser.role})`,
      user: formatUser(newUser)
    });
  } catch (err) {
    next(err);
  }
});

router.get('/users', requireRole('admin', 'fpo_admin'), async (req, res, next) => {
  try {
    const users = await listUsers();
    res.json(
      users.map((u) => ({
        id: u.id,
        name: u.name,
        phone: u.phone,
        email: u.email,
        role: u.role,
        auth_provider: u.auth_provider || 'password',
        locality: u.locality,
        fpo_id: u.fpo_id,
        is_approved: u.is_approved,
        last_login_at: u.last_login_at ? new Date(u.last_login_at).toISOString() : null
      }))
    );
  } catch (err) {
    next(err);
  }
});

router.get('/google/status', (req, res) => {
  const { configured } = getGoogleOAuthConfig();
  res.json({ configured });
});

router.get('/google/url', (req, res, next) => {
  try {
    const clientIp = req.ip || 'unknown';
    checkRateLimit(`google_oauth_url:${clientIp}`, RATE_LIMIT_AUTH_PER_MINUTE, 60);

    const { clientId, configured } = getGoogleOAuthConfig();
    if (!configured) {
      throw new HttpError(
        503,
        'Google Sign-In is not configured on this server yet. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.'
      );
    }

    const { state, nonce, codeChallenge } = createOAuthState();
    const secureCookie = shouldUseSecureCookie(req);
    res.cookie(OAUTH_STATE_COOKIE_NAME, nonce, {
      httpOnly: true,
      secure: secureCookie,
      sameSite: secureCookie ? 'none' : 'lax',
      path: GOOGLE_CALLBACK_PATH,
      maxAge: 10 * 60 * 1000
    });

    const url = buildGoogleAuthorizeUrl({ clientId, state, codeChallenge });
    return res.json({ url });
  } catch (err) {
    next(err);
  }
});

router.get(['/google/callback', '/google/callback/'], async (req, res) => {
  const secureCookie = shouldUseSecureCookie(req);
  const stateCookieOptions = {
    httpOnly: true,
    secure: secureCookie,
    sameSite: secureCookie ? 'none' : 'lax',
    path: GOOGLE_CALLBACK_PATH
  };

  res.clearCookie(OAUTH_STATE_COOKIE_NAME, stateCookieOptions);

  const oauthError = typeof req.query?.error === 'string' ? req.query.error : '';
  const code = typeof req.query?.code === 'string' ? req.query.code : '';
  const state = typeof req.query?.state === 'string' ? req.query.state : '';
  const cookies = parseCookieHeader(req.headers.cookie);
  const stateNonce = cookies[OAUTH_STATE_COOKIE_NAME];

  if (oauthError) {
    return res
      .status(400)
      .type('html')
      .send(renderOAuthCallbackHtml(false, 'Google sign-in was cancelled or denied.'));
  }

  if (!code || !state || !stateNonce) {
    return res
      .status(400)
      .type('html')
      .send(renderOAuthCallbackHtml(false, 'Invalid or missing OAuth state cookie. Please try again.'));
  }

  const stateEntry = consumeOAuthState(state, stateNonce);
  if (!stateEntry) {
    return res
      .status(400)
      .type('html')
      .send(renderOAuthCallbackHtml(false, 'OAuth session expired or failed CSRF check. Please retry.'));
  }

  const { clientId, clientSecret, configured } = getGoogleOAuthConfig();
  if (!configured) {
    return res
      .status(500)
      .type('html')
      .send(renderOAuthCallbackHtml(false, 'Google Sign-In is not configured on this server.'));
  }

  try {
    const tokenResp = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId,
        client_secret: clientSecret,
        code,
        code_verifier: stateEntry.codeVerifier,
        redirect_uri: getGoogleRedirectUri()
      })
    });

    const tokenData = await tokenResp.json().catch(() => ({}));
    if (!tokenResp.ok || !tokenData.access_token) {
      return res
        .status(400)
        .type('html')
        .send(renderOAuthCallbackHtml(false, 'Failed to exchange Google authorization code.'));
    }

    const idClaims = tokenData.id_token
      ? verifyGoogleIdTokenClaims(tokenData.id_token, clientId)
      : null;
    if (tokenData.id_token && !idClaims) {
      return res
        .status(400)
        .type('html')
        .send(renderOAuthCallbackHtml(false, 'Google ID token verification failed.'));
    }

    const profileResp = await fetch(GOOGLE_USERINFO_URL, {
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        Accept: 'application/json'
      }
    });
    const profile = await profileResp.json().catch(() => ({}));
    if (!profileResp.ok || !profile.email) {
      return res
        .status(400)
        .type('html')
        .send(renderOAuthCallbackHtml(false, 'Could not fetch verified Google profile.'));
    }

    if (idClaims?.sub && profile.sub && idClaims.sub !== profile.sub) {
      return res
        .status(400)
        .type('html')
        .send(renderOAuthCallbackHtml(false, 'Google identity mismatch.'));
    }

    const emailVerified = profile.email_verified === true || idClaims?.email_verified === true;
    if (!emailVerified) {
      return res
        .status(400)
        .type('html')
        .send(renderOAuthCallbackHtml(false, 'Please use a verified Google email address.'));
    }

    const cleanEmail = normalizeEmail(profile.email);
    const displayName = String(profile.name || cleanEmail.split('@')[0] || 'AgriNexus Farmer')
      .trim()
      .slice(0, 120);

    let user = await getUserByEmail(cleanEmail);
    if (!user) {
      user = await createUser({
        name: displayName.length >= 2 ? displayName : 'AgriNexus Farmer',
        phone: null,
        email: cleanEmail,
        password_hash: null,
        role: 'farmer',
        auth_provider: 'google',
        fpo_id: 'FPO-KOLAR-01',
        locality: 'Kolar, Karnataka',
        language_preference: 'en',
        is_approved: true
      });
    } else {
      if (!user.is_approved) {
        return res
          .status(403)
          .type('html')
          .send(renderOAuthCallbackHtml(false, 'Account is pending administrator approval.'));
      }
      const now = new Date();
      if (user.locked_until && user.locked_until > now) {
        const remainingMins = Math.max(1, Math.floor((user.locked_until - now) / 60000));
        return res
          .status(403)
          .type('html')
          .send(
            renderOAuthCallbackHtml(
              false,
              `Account locked due to failed attempts. Try again in ${remainingMins} minutes.`
            )
          );
      }
      await updateUserAuthState(user.id, 0, null);
    }

    const ticketId = createSessionTicket(user.id);
    res.cookie(OAUTH_SESSION_TICKET_COOKIE_NAME, ticketId, {
      httpOnly: true,
      secure: secureCookie,
      sameSite: secureCookie ? 'none' : 'lax',
      path: '/api/auth/google',
      maxAge: 2 * 60 * 1000
    });

    return res.status(200).type('html').send(renderOAuthCallbackHtml(true));
  } catch (err) {
    console.error('[AgriNexus Google OAuth Callback Error]', err?.message || err);
    return res
      .status(500)
      .type('html')
      .send(renderOAuthCallbackHtml(false, 'Google sign-in failed. Please try again.'));
  }
});

router.post('/google/session', async (req, res, next) => {
  try {
    if (!isAllowedRequestOrigin(req.headers.origin)) {
      throw new HttpError(403, 'Forbidden request origin.');
    }

    const secureCookie = shouldUseSecureCookie(req);
    const cookies = parseCookieHeader(req.headers.cookie);
    const ticketId = cookies[OAUTH_SESSION_TICKET_COOKIE_NAME];

    res.clearCookie(OAUTH_SESSION_TICKET_COOKIE_NAME, {
      httpOnly: true,
      secure: secureCookie,
      sameSite: secureCookie ? 'none' : 'lax',
      path: '/api/auth/google'
    });

    const userId = consumeSessionTicket(ticketId);
    if (!userId) {
      throw new HttpError(401, 'No pending Google sign-in session found.');
    }

    const user = await getUserById(userId);
    if (!user) {
      throw new HttpError(401, 'User account not found.');
    }
    if (!user.is_approved) {
      throw new HttpError(403, 'Account is pending administrator approval.');
    }

    const now = new Date();
    if (user.locked_until && user.locked_until > now) {
      const remainingMins = Math.max(1, Math.floor((user.locked_until - now) / 60000));
      throw new HttpError(
        403,
        `Account locked due to failed attempts. Try again in ${remainingMins} minutes.`
      );
    }

    await recordSafeLogin(req, {
      user_id: user.id,
      auth_method: 'google',
      identifier: user.email || user.phone || user.name,
      role: user.role,
      status: 'success'
    });

    const refreshedUser = (await getUserById(user.id)) || user;
    const accessToken = createAccessToken(refreshedUser.id, refreshedUser.role);
    setAuthSessionCookie(req, res, accessToken);
    return res.json({
      access_token: accessToken,
      token_type: 'bearer',
      user: formatUser(refreshedUser)
    });
  } catch (err) {
    next(err);
  }
});

router.get('/session', async (req, res) => {
  const token = extractRequestAuthToken(req);
  if (!token) {
    return res.json({ authenticated: false, user: null });
  }
  try {
    const payload = decodeAccessToken(token);
    const userId = parseInt(payload.sub || '0', 10);
    const user = Number.isInteger(userId) && userId > 0 ? await getUserById(userId) : null;
    const now = new Date();
    if (!user || !user.is_approved || (user.locked_until && user.locked_until > now)) {
      clearAuthSessionCookie(req, res);
      return res.json({ authenticated: false, user: null });
    }
    return res.json({
      authenticated: true,
      access_token: token,
      token_type: 'bearer',
      user: formatUser(user)
    });
  } catch {
    clearAuthSessionCookie(req, res);
    return res.json({ authenticated: false, user: null });
  }
});

router.post('/logout', (req, res) => {
  clearAuthSessionCookie(req, res);
  return res.json({ message: 'Signed out successfully.' });
});

router.get('/me', requireAuth, (req, res) => {
  const u = req.currentUser;
  res.json({
    ...formatUser(u),
    is_approved: u.is_approved
  });
});

export default router;
