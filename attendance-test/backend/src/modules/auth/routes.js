const express = require('express');
const bcrypt = require('bcryptjs');
const { resolveUserRoles, signAccessToken, requireAuth } = require('./middleware');
const { KeyedRateLimiter } = require('../../middleware/rateLimiter');
const { env } = require('../../config/env');

/**
 * Auth routes (login-only; NO sign-up endpoint per requirements).
 * - Demo accounts (`section === 'DEMO'`) are strictly blocked whenever `nodeEnv !== 'development'`.
 * - Multi-role accounts (e.g. student + coordinator + faculty) work on both Faculty Web
 *   (no deviceId required) and Mobile (deviceId bound on first login).
 */
function createAuthRouter({ userProvider, attendanceRepository, loginRateLimiter, config = env }) {
  const router = express.Router();
  const limiter =
    loginRateLimiter ||
    new KeyedRateLimiter({
      maxAttempts: config.loginMaxFailedAttempts || env.loginMaxFailedAttempts,
      windowMs: config.loginRateWindowMs || env.loginRateWindowMs,
    });

  async function checkFaceEnrolledForUser(user) {
    if (user.section === 'DEMO') {
      if (typeof attendanceRepository.hasDemoFaceEmbedding === 'function') {
        return attendanceRepository.hasDemoFaceEmbedding(user.id);
      }
      return false;
    }
    return attendanceRepository.hasFaceEmbedding(user.id);
  }

  function getCommonPassword() {
    return String(config.commonFirstLoginPassword || env.commonFirstLoginPassword || '123456');
  }

  // POST /api/auth/login
  router.post('/login', async (req, res, next) => {
    try {
      const { rollNumber, identifier, email, pin, password, deviceId: bodyDeviceId } = req.body || {};
      const loginId = String(rollNumber || identifier || email || '').trim();
      const suppliedPin = pin !== undefined && pin !== null ? String(pin).trim() : '';
      const suppliedPassword = password !== undefined && password !== null ? String(password) : '';
      const deviceId = String(req.headers['x-device-id'] || bodyDeviceId || '').trim();
      const commonPassword = getCommonPassword();

      if (!loginId) {
        return res.status(400).json({ error: 'rollNumber (or identifier/email) is required.' });
      }

      const rateKey = loginId.toLowerCase();
      const limitCheck = limiter.isBlocked(rateKey);
      if (limitCheck.blocked) {
        res.set('Retry-After', String(limitCheck.retryAfterSeconds));
        return res.status(429).json({
          error: `Too many failed login attempts for this account. Try again in ${limitCheck.retryAfterSeconds}s.`,
          code: 'RATE_LIMITED',
          retryAfterSeconds: limitCheck.retryAfterSeconds,
        });
      }

      const user = await userProvider.findByIdentifier(loginId);
      if (!user) {
        limiter.recordFailure(rateKey);
        return res.status(401).json({ error: 'Invalid credentials.' });
      }

      // Hard block: Demo accounts are IMPOSSIBLE to use outside development mode
      if (user.section === 'DEMO' && config.nodeEnv !== 'development') {
        return res.status(403).json({
          error: 'Demo accounts are disabled outside development mode.',
          code: 'DEMO_DISABLED',
        });
      }

      const userRoles = resolveUserRoles(user);
      const hasFaculty = userRoles.includes('faculty');
      const hasMobileRole = userRoles.includes('student') || userRoles.includes('coordinator');
      const candidateSecretInput = suppliedPassword || suppliedPin;
      let boundDeviceId = user.bound_device_id || null;

      // Hard block: Faculty accounts MUST NEVER use the common first-time password
      if (hasFaculty && candidateSecretInput && candidateSecretInput === commonPassword) {
        limiter.recordFailure(rateKey);
        return res.status(403).json({
          error: 'Faculty accounts cannot use the common first-time password. Use your faculty password.',
          code: 'FACULTY_COMMON_PASSWORD_FORBIDDEN',
        });
      }

      // Case A: One-time PIN student/coordinator account (password_hash is null)
      if (!user.password_hash) {
        if (!deviceId || deviceId.length < 4) {
          return res.status(400).json({
            error: 'deviceId (body.deviceId or x-device-id header) is required for student login.',
            code: 'DEVICE_ID_REQUIRED',
          });
        }

        if (!user.pin_used_at) {
          const candidatePin = suppliedPin || suppliedPassword;
          if (!candidatePin) {
            return res.status(400).json({
              error: 'One-time PIN is required for your first login.',
              code: 'PIN_REQUIRED',
            });
          }
          if (!user.pin_hash || !(await bcrypt.compare(candidatePin, user.pin_hash))) {
            limiter.recordFailure(rateKey);
            return res.status(401).json({ error: 'Invalid one-time PIN.', code: 'INVALID_PIN' });
          }

          const bound = await userProvider.consumeOneTimePinAndBindDevice(user.id, deviceId);
          boundDeviceId = bound.boundDeviceId;
        } else if (!boundDeviceId || boundDeviceId !== deviceId) {
          limiter.recordFailure(rateKey);
          return res.status(403).json({
            error: 'This account is bound to another device. Ask faculty to reset your device binding.',
            code: 'DEVICE_MISMATCH',
          });
        }
      } else {
        // Case B: Password-based account (faculty, common-first-time student/coordinator, or multi-role)
        const candidateSecret = candidateSecretInput;
        const requiresWindowForFirstLogin =
          !hasFaculty &&
          Boolean(user.must_change_password) &&
          user.section !== 'DEMO' &&
          typeof attendanceRepository.getOpenEnrollmentWindowForSection === 'function';

        if (!deviceId && hasFaculty) {
          // Faculty Web login (no deviceId required)
          if (!candidateSecret) {
            return res.status(400).json({ error: 'password is required.' });
          }
          const ok = await bcrypt.compare(candidateSecret, user.password_hash);
          if (!ok) {
            limiter.recordFailure(rateKey);
            return res.status(401).json({ error: 'Invalid credentials.' });
          }
        } else if (hasMobileRole) {
          // Mobile login for student/coordinator/multi-role account
          if (!deviceId || deviceId.length < 4) {
            return res.status(400).json({
              error: 'deviceId (body.deviceId or x-device-id header) is required for student and coordinator logins.',
              code: 'DEVICE_ID_REQUIRED',
            });
          }

          if (requiresWindowForFirstLogin) {
            const openWin = await attendanceRepository.getOpenEnrollmentWindowForSection(user.section);
            if (!openWin) {
              return res.status(403).json({
                error: `Enrollment window is closed for Section ${user.section}. Ask faculty to open the 15-minute enrollment window to sign in for the first time.`,
                code: 'ENROLLMENT_WINDOW_CLOSED',
              });
            }
          }

          if (!boundDeviceId) {
            if (!candidateSecret) {
              return res.status(400).json({
                error: 'Password or PIN is required for your first login on this device.',
                code: 'PIN_REQUIRED',
              });
            }
            const ok = await bcrypt.compare(candidateSecret, user.password_hash);
            if (!ok) {
              limiter.recordFailure(rateKey);
              return res.status(401).json({ error: 'Invalid credentials.' });
            }
            const bound = await userProvider.bindDeviceIfUnbound(user.id, deviceId);
            boundDeviceId = bound.boundDeviceId;
          } else {
            if (boundDeviceId !== deviceId) {
              limiter.recordFailure(rateKey);
              return res.status(403).json({
                error: 'This account is bound to another device. Ask faculty to reset your device binding.',
                code: 'DEVICE_MISMATCH',
              });
            }
            if (candidateSecret) {
              const ok = await bcrypt.compare(candidateSecret, user.password_hash);
              if (!ok) {
                limiter.recordFailure(rateKey);
                return res.status(401).json({ error: 'Invalid credentials.' });
              }
            }
          }
        } else {
          // Pure faculty with or without deviceId
          if (!candidateSecret) {
            return res.status(400).json({ error: 'password is required.' });
          }
          const ok = await bcrypt.compare(candidateSecret, user.password_hash);
          if (!ok) {
            limiter.recordFailure(rateKey);
            return res.status(401).json({ error: 'Invalid credentials.' });
          }
        }
      }

      limiter.reset(rateKey);
      const faceEnrolled = await checkFaceEnrolledForUser(user);
      const token = signAccessToken(user);

      return res.json({
        token,
        user: {
          id: user.id,
          rollNumber: user.roll_number,
          email: user.email,
          fullName: user.full_name,
          section: user.section || null,
          role: user.role,
          roles: userRoles,
          consentGiven: Boolean(user.consent_given_at),
          faceEnrolled,
          deviceBound: Boolean(boundDeviceId),
          mustChangePassword: Boolean(user.must_change_password) && !hasFaculty,
        },
      });
    } catch (err) {
      return next(err);
    }
  });

  // POST /api/auth/set-password (mandatory personal password after face enrollment)
  router.post('/set-password', requireAuth, async (req, res, next) => {
    try {
      const { newPassword } = req.body || {};
      const cleaned = typeof newPassword === 'string' ? newPassword.trim() : '';
      const commonPassword = getCommonPassword();

      if (cleaned.length < 6) {
        return res.status(400).json({
          error: 'Password must be at least 6 characters long.',
          code: 'INVALID_PASSWORD',
        });
      }
      if (cleaned === commonPassword) {
        return res.status(400).json({
          error: 'Choose your own password — it cannot be the common first-time password.',
          code: 'PASSWORD_SAME_AS_COMMON',
        });
      }

      const user = await userProvider.findById(req.auth.userId);
      if (!user) {
        return res.status(404).json({ error: 'User not found.' });
      }

      const userRoles = resolveUserRoles(user);
      const hasFaculty = userRoles.includes('faculty');
      const faceEnrolled = await checkFaceEnrolledForUser(user);

      if (!hasFaculty && !faceEnrolled) {
        return res.status(403).json({
          error: 'Complete face enrollment before setting your personal password.',
          code: 'FACE_ENROLLMENT_REQUIRED',
        });
      }

      const passwordHash = await bcrypt.hash(cleaned, 10);
      await userProvider.updateUserPassword(user.id, passwordHash);

      return res.json({
        passwordUpdated: true,
        mustChangePassword: false,
      });
    } catch (err) {
      return next(err);
    }
  });

  // GET /api/auth/me
  router.get('/me', requireAuth, async (req, res, next) => {
    try {
      const user = await userProvider.findById(req.auth.userId);
      if (!user) {
        return res.status(404).json({ error: 'User not found.' });
      }
      if (user.section === 'DEMO' && config.nodeEnv !== 'development') {
        return res.status(403).json({ error: 'Demo accounts are disabled outside development mode.', code: 'DEMO_DISABLED' });
      }

      const userRoles = resolveUserRoles(user);
      const hasFaculty = userRoles.includes('faculty');
      const faceEnrolled = await checkFaceEnrolledForUser(user);
      return res.json({
        user: {
          id: user.id,
          rollNumber: user.roll_number,
          email: user.email,
          fullName: user.full_name,
          section: user.section || null,
          role: user.role,
          roles: userRoles,
          consentGiven: Boolean(user.consent_given_at),
          faceEnrolled,
          deviceBound: Boolean(user.bound_device_id),
          mustChangePassword: Boolean(user.must_change_password) && !hasFaculty,
        },
      });
    } catch (err) {
      return next(err);
    }
  });

  // PUT /api/auth/device-token
  router.put('/device-token', requireAuth, async (req, res, next) => {
    try {
      const { fcmToken } = req.body || {};
      if (!fcmToken || typeof fcmToken !== 'string' || fcmToken.trim().length < 10) {
        return res.status(400).json({ error: 'A valid fcmToken string is required.' });
      }
      await userProvider.updateFcmToken(req.auth.userId, fcmToken.trim());
      return res.json({ updated: true });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = { createAuthRouter };
