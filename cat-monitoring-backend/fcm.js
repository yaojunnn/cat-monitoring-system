/**
 * FCM Push Notification helper
 *
 * Setup (one-time):
 *  1. Go to https://console.firebase.google.com → create project "CatMonitor"
 *  2. Project Settings → Service accounts → Generate new private key
 *  3. Save the downloaded JSON as  cat-monitoring-backend/firebase-service-account.json
 *  4. In .env add:  FCM_ENABLED=true
 *
 * The Flutter app registers its FCM token and POSTs it to /api/auth/fcm-token.
 * This module reads that token from MongoDB and sends push notifications.
 */

const path = require('path');
const fs   = require('fs');

const SERVICE_ACCOUNT = path.join(__dirname, 'firebase-service-account.json');
const enabled = process.env.FCM_ENABLED === 'true' && fs.existsSync(SERVICE_ACCOUNT);

let _admin = null;

if (enabled) {
  try {
    const admin = require('firebase-admin');
    admin.initializeApp({
      credential: admin.credential.cert(require(SERVICE_ACCOUNT)),
    });
    _admin = admin;
    console.log('[FCM] Firebase Admin initialised');
  } catch (err) {
    console.warn('[FCM] Init failed:', err.message);
  }
}

/**
 * Send a push notification to a user's registered device token.
 * @param {string} fcmToken  - device token stored in User.fcmToken
 * @param {string} title
 * @param {string} body
 */
async function sendPush(fcmToken, title, body) {
  if (!_admin || !fcmToken) return;
  try {
    await _admin.messaging().send({
      token: fcmToken,
      notification: { title, body },
      android: { priority: 'high' },
    });
    console.log('[FCM] Push sent');
  } catch (err) {
    console.warn('[FCM] Send failed:', err.message);
  }
}

module.exports = { sendPush, fcmEnabled: !!_admin };
