import AsyncStorage from '@react-native-async-storage/async-storage';

const DEVICE_ID_KEY = '@attendance_test/device_id';
const API_URL_KEY = '@attendance_test/api_url';
const AUTH_TOKEN_KEY = '@attendance_test/auth_token';

const DEFAULT_API_URL = (process.env.EXPO_PUBLIC_API_URL || 'https://face-attendence-a1y2.onrender.com').replace(/\/+$/, '');

function generateUuidV4(): string {
  // RFC 4122 v4 UUID using JS randomness (sufficient for persistent per-install device ID)
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, char => {
    const rand = Math.floor(Math.random() * 16);
    const val = char === 'x' ? rand : (rand & 0x3) | 0x8;
    return val.toString(16);
  });
}

let cachedDeviceId: string | null = null;

export async function getOrCreateDeviceId(): Promise<string> {
  if (cachedDeviceId) return cachedDeviceId;

  const existing = await AsyncStorage.getItem(DEVICE_ID_KEY);
  if (existing && existing.length >= 4) {
    cachedDeviceId = existing;
    return existing;
  }

  const created = `android-${generateUuidV4()}`;
  await AsyncStorage.setItem(DEVICE_ID_KEY, created);
  cachedDeviceId = created;
  return created;
}

export async function getApiBaseUrl(): Promise<string> {
  const stored = await AsyncStorage.getItem(API_URL_KEY);
  if (stored && stored.trim().length > 0) {
    return stored.trim().replace(/\/+$/, '');
  }
  return DEFAULT_API_URL;
}

export async function setApiBaseUrl(url: string): Promise<string> {
  const cleaned = url.trim().replace(/\/+$/, '');
  if (!cleaned) {
    await AsyncStorage.removeItem(API_URL_KEY);
    return DEFAULT_API_URL;
  }
  await AsyncStorage.setItem(API_URL_KEY, cleaned);
  return cleaned;
}

export async function getAuthToken(): Promise<string | null> {
  return AsyncStorage.getItem(AUTH_TOKEN_KEY);
}

export async function setAuthToken(token: string): Promise<void> {
  await AsyncStorage.setItem(AUTH_TOKEN_KEY, token);
}

export async function clearAuthToken(): Promise<void> {
  await AsyncStorage.removeItem(AUTH_TOKEN_KEY);
}
