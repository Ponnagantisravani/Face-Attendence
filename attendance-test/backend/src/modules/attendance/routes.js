const express = require('express');
const { requireAuth, requireRole } = require('../auth/middleware');

function createAttendanceRouter({ attendanceService }) {
  const router = express.Router();

  // GET /api/attendance/subjects
  router.get('/subjects', requireAuth, async (req, res, next) => {
    try {
      const subjects = await attendanceService.listSubjects();
      return res.json({ subjects });
    } catch (err) {
      return next(err);
    }
  });

  // POST /api/attendance/enroll (first-login consent + encrypted face embedding)
  router.post('/enroll', requireAuth, requireRole('student', 'coordinator'), async (req, res, next) => {
    try {
      const result = await attendanceService.enrollFace(req.auth.userId, req.body || {});
      return res.status(201).json(result);
    } catch (err) {
      return next(err);
    }
  });

  // POST /api/attendance/sessions (ONLY student coordinator can start a session)
  router.post('/sessions', requireAuth, requireRole('coordinator'), async (req, res, next) => {
    try {
      const result = await attendanceService.startSession(req.auth.userId, req.body || {});
      return res.status(201).json(result);
    } catch (err) {
      return next(err);
    }
  });

  // GET /api/attendance/sessions (faculty-only; coordinators cannot browse past sessions)
  router.get('/sessions', requireAuth, requireRole('faculty'), async (req, res, next) => {
    try {
      const sessions = await attendanceService.listSessions({
        subjectId: req.query.subjectId,
        section: req.query.section,
        limit: req.query.limit,
      });
      return res.json({ sessions });
    } catch (err) {
      return next(err);
    }
  });

  // GET /api/attendance/me/stats (real overall & per-subject attendance percentages)
  router.get('/me/stats', requireAuth, requireRole('student', 'coordinator'), async (req, res, next) => {
    try {
      const stats = await attendanceService.getMyAttendanceStats(req.auth.userId);
      return res.json(stats);
    } catch (err) {
      return next(err);
    }
  });

  // POST /api/attendance/sessions/:sessionId/status (live check-in progress, e.g. CAMERA_NOT_OPENED)
  router.post(
    '/sessions/:sessionId/status',
    requireAuth,
    requireRole('student', 'coordinator'),
    async (req, res, next) => {
      try {
        const result = await attendanceService.recordCheckInStage(
          req.auth.userId,
          req.params.sessionId,
          req.body || {}
        );
        return res.json(result);
      } catch (err) {
        return next(err);
      }
    }
  );

  // POST /api/attendance/sessions/:sessionId/close (coordinator ends session early)
  router.post(
    '/sessions/:sessionId/close',
    requireAuth,
    requireRole('coordinator'),
    async (req, res, next) => {
      try {
        const result = await attendanceService.closeSession(req.auth.userId, req.params.sessionId);
        return res.json(result);
      } catch (err) {
        return next(err);
      }
    }
  );

  // POST /api/attendance/sessions/:sessionId/mark (student submits BLE UUID + face embedding)
  router.post(
    '/sessions/:sessionId/mark',
    requireAuth,
    requireRole('student', 'coordinator'),
    async (req, res, next) => {
      try {
        const body = req.body || {};
        const deviceId = req.headers['x-device-id'] || body.deviceId;
        const result = await attendanceService.markAttendance(
          req.auth.userId,
          req.params.sessionId,
          { ...body, deviceId }
        );
        return res.json(result);
      } catch (err) {
        return next(err);
      }
    }
  );

  // GET /api/attendance/sessions/:sessionId/dashboard
  // Faculty receive full roster, failures, and audit logs; pure coordinators receive live counts ONLY.
  router.get(
    '/sessions/:sessionId/dashboard',
    requireAuth,
    requireRole('faculty', 'coordinator'),
    async (req, res, next) => {
      try {
        const isFaculty = Boolean(req.auth?.roles?.includes('faculty'));
        const dashboard = await attendanceService.getSessionDashboard(req.params.sessionId, {
          includeDetails: isFaculty,
        });
        return res.json(dashboard);
      } catch (err) {
        return next(err);
      }
    }
  );

  // PATCH /api/attendance/sessions/:sessionId/override (faculty correction + audit log)
  router.patch(
    '/sessions/:sessionId/override',
    requireAuth,
    requireRole('faculty'),
    async (req, res, next) => {
      try {
        const result = await attendanceService.overrideMark(
          req.auth.userId,
          req.params.sessionId,
          req.body || {}
        );
        return res.json(result);
      } catch (err) {
        return next(err);
      }
    }
  );

  // POST /api/attendance/students/:studentId/reset-device (faculty resets bound device)
  router.post(
    '/students/:studentId/reset-device',
    requireAuth,
    requireRole('faculty'),
    async (req, res, next) => {
      try {
        const result = await attendanceService.resetStudentDevice(
          req.auth.userId,
          req.params.studentId,
          req.body || {}
        );
        return res.json(result);
      } catch (err) {
        return next(err);
      }
    }
  );

  // POST /api/attendance/students/:studentId/reset-face (faculty resets face enrollment + audit log)
  router.post(
    '/students/:studentId/reset-face',
    requireAuth,
    requireRole('faculty'),
    async (req, res, next) => {
      try {
        const result = await attendanceService.resetStudentFace(
          req.auth.userId,
          req.params.studentId,
          req.body || {}
        );
        return res.json(result);
      } catch (err) {
        return next(err);
      }
    }
  );

  // POST /api/attendance/students/:studentId/reset-password (faculty resets password + audit log)
  router.post(
    '/students/:studentId/reset-password',
    requireAuth,
    requireRole('faculty'),
    async (req, res, next) => {
      try {
        const result = await attendanceService.resetStudentPassword(
          req.auth.userId,
          req.params.studentId,
          req.body || {}
        );
        return res.json(result);
      } catch (err) {
        return next(err);
      }
    }
  );

  // GET /api/attendance/students (faculty-only student account directory)
  router.get('/students', requireAuth, requireRole('faculty'), async (req, res, next) => {
    try {
      const result = await attendanceService.listStudentsForFaculty({
        section: req.query.section,
        search: req.query.search,
        limit: req.query.limit,
      });
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  });

  // GET /api/attendance/enrollment-windows (faculty-only status + history)
  router.get('/enrollment-windows', requireAuth, requireRole('faculty'), async (req, res, next) => {
    try {
      const result = await attendanceService.getEnrollmentWindowsStatus();
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  });

  // POST /api/attendance/enrollment-windows (faculty-only: open 15-min window for ONE section)
  router.post('/enrollment-windows', requireAuth, requireRole('faculty'), async (req, res, next) => {
    try {
      const result = await attendanceService.openEnrollmentWindow(req.auth.userId, req.body || {});
      return res.status(201).json(result);
    } catch (err) {
      return next(err);
    }
  });

  // POST /api/attendance/enrollment-windows/:windowId/close (faculty-only early close)
  router.post(
    '/enrollment-windows/:windowId/close',
    requireAuth,
    requireRole('faculty'),
    async (req, res, next) => {
      try {
        const result = await attendanceService.closeEnrollmentWindow(
          req.auth.userId,
          req.params.windowId
        );
        return res.json(result);
      } catch (err) {
        return next(err);
      }
    }
  );

  return router;
}

module.exports = { createAttendanceRouter };
