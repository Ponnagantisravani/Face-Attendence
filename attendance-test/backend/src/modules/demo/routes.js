const express = require('express');
const { requireAuth, requireRole } = require('../auth/middleware');

/**
 * Development-only routes for the localhost browser demo (`/demo/student` "Class found" button).
 * Never mounted when NODE_ENV !== 'development'.
 */
function createDemoRouter({ attendanceService }) {
  const router = express.Router();

  // GET /api/demo/active-room-code
  router.get(
    '/active-room-code',
    requireAuth,
    requireRole('student', 'coordinator'),
    async (req, res, next) => {
      try {
        const result = await attendanceService.discoverDemoRoomCode(req.auth.userId);
        return res.json(result);
      } catch (err) {
        return next(err);
      }
    }
  );

  return router;
}

module.exports = { createDemoRouter };
