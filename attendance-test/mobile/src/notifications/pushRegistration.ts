import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { apiUpdateDeviceToken } from '../api/client';

const CHANNEL_ID = 'attendance-alerts';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

/**
 * Best-effort FCM push token registration.
 * Never throws or blocks sign-in if notification permission is denied or Firebase is unavailable.
 */
export async function registerForAttendancePushBestEffort(): Promise<string | null> {
  try {
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
        name: 'Attendance Alerts',
        importance: Notifications.AndroidImportance.HIGH,
        sound: 'default',
        vibrationPattern: [0, 250, 250, 250],
      });
    }

    const existing = await Notifications.getPermissionsAsync();
    let finalStatus = existing.status;
    if (finalStatus !== 'granted') {
      const requested = await Notifications.requestPermissionsAsync();
      finalStatus = requested.status;
    }
    if (finalStatus !== 'granted') {
      return null;
    }

    const tokenRes = await Notifications.getDevicePushTokenAsync();
    const token = typeof tokenRes.data === 'string' ? tokenRes.data.trim() : '';
    if (token.length >= 10) {
      await apiUpdateDeviceToken(token);
      return token;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Subscribes to notification taps so tapping an attendance push triggers an immediate BLE scan.
 */
export function subscribeNotificationTap(onTap: () => void): () => void {
  const sub = Notifications.addNotificationResponseReceivedListener(() => {
    onTap();
  });
  return () => sub.remove();
}
