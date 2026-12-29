const { getMessagingClient } = require('../../config/firebase');

const MAX_FCM_BATCH = 500;

/**
 * Sends a multicast push notification to enrolled students when a session starts.
 *
 * SECURITY: Never include `roomCodeUuid` in the push payload. Students MUST
 * physically receive the BLE Service UUID in the classroom.
 */
async function notifySessionStarted({ tokens, session, subject }) {
  if (!tokens || tokens.length === 0) {
    return { sent: 0, mode: 'no-tokens' };
  }

  const messaging = getMessagingClient();
  const payload = {
    notification: {
      title: `Attendance Open: ${subject.code}`,
      body: `${subject.name} (${session.session_type === 'LAB' ? '3h Lab' : 'Lecture'}) — tap to mark attendance within 2 minutes.`,
    },
    data: {
      type: 'ATTENDANCE_SESSION_STARTED',
      sessionId: String(session.id),
      subjectId: String(subject.id),
      subjectCode: String(subject.code),
      subjectName: String(subject.name),
      sessionType: String(session.session_type),
      codeExpiresAt: new Date(session.code_expires_at).toISOString(),
    },
    android: {
      priority: 'high',
      notification: {
        channelId: 'attendance_alerts',
        clickAction: 'OPEN_ATTENDANCE_CHECKIN',
      },
    },
  };

  if (!messaging) {
    console.log(
      `[FCM Dry-Run] Would notify ${tokens.length} device(s) for session ${session.id} (${subject.code}).`
    );
    return { sent: tokens.length, mode: 'dry-run' };
  }

  let totalSuccess = 0;
  for (let i = 0; i < tokens.length; i += MAX_FCM_BATCH) {
    const chunk = tokens.slice(i, i + MAX_FCM_BATCH);
    const response = await messaging.sendEachForMulticast({
      tokens: chunk,
      ...payload,
    });
    totalSuccess += response.successCount;
  }

  return { sent: totalSuccess, mode: 'fcm' };
}

module.exports = { notifySessionStarted };
