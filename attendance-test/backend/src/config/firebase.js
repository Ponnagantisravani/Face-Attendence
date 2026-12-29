const fs = require('fs');
const path = require('path');
const admin = require('firebase-admin');
const { env } = require('./env');

let messagingClient = null;
let initialized = false;

function getMessagingClient() {
  if (initialized) return messagingClient;
  initialized = true;

  try {
    let serviceAccount = null;

    if (env.firebaseServiceAccountJson) {
      serviceAccount = JSON.parse(env.firebaseServiceAccountJson);
    } else if (env.firebaseServiceAccountPath) {
      const resolved = path.resolve(env.firebaseServiceAccountPath);
      if (fs.existsSync(resolved)) {
        serviceAccount = JSON.parse(fs.readFileSync(resolved, 'utf8'));
      }
    }

    if (serviceAccount) {
      if (!admin.apps.length) {
        admin.initializeApp({
          credential: admin.credential.cert(serviceAccount),
        });
      }
      messagingClient = admin.messaging();
      console.log('[FCM] Firebase Admin initialized.');
    } else {
      console.log('[FCM] No Firebase credentials configured; push notifications will run in dry-run log mode.');
    }
  } catch (err) {
    console.warn('[FCM] Failed to initialize Firebase Admin; falling back to dry-run mode:', err.message);
    messagingClient = null;
  }

  return messagingClient;
}

module.exports = { getMessagingClient };
