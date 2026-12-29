const jwt = require('jsonwebtoken');
const { env } = require('../../config/env');

function resolveUserRoles(userOrPayload) {
  if (!userOrPayload) return [];
  const rawRoles = Array.isArray(userOrPayload.roles) ? userOrPayload.roles : [];
  if (rawRoles.length > 0) {
    return [...new Set(rawRoles.filter(Boolean))];
  }
  const primary = userOrPayload.role;
  if (!primary) return [];
  if (primary === 'coordinator') return ['student', 'coordinator'];
  return [primary];
}

function signAccessToken(user) {
  return jwt.sign(
    {
      sub: user.id,
      role: user.role,
      roles: resolveUserRoles(user),
      rollNumber: user.roll_number,
    },
    env.jwtSecret,
    { expiresIn: env.jwtExpiresIn }
  );
}

function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) {
    return res.status(401).json({ error: 'Missing or invalid Authorization header.' });
  }

  try {
    const payload = jwt.verify(token, env.jwtSecret);
    req.auth = {
      userId: payload.sub,
      role: payload.role,
      roles: resolveUserRoles(payload),
      rollNumber: payload.rollNumber,
    };
    return next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token.' });
  }
}

function requireRole(...allowedRoles) {
  return (req, res, next) => {
    const roles = req.auth?.roles || (req.auth?.role ? [req.auth.role] : []);
    if (!req.auth || !roles.some(r => allowedRoles.includes(r))) {
      return res.status(403).json({
        error: `Forbidden. Requires one of roles: ${allowedRoles.join(', ')}`,
      });
    }
    return next();
  };
}

module.exports = { resolveUserRoles, signAccessToken, requireAuth, requireRole };
