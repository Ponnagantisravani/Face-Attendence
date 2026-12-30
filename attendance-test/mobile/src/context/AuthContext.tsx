import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { ApiError, apiGetMe, apiLogin } from '../api/client';
import {
  clearAuthToken,
  getApiBaseUrl,
  getAuthToken,
  getOrCreateDeviceId,
  setApiBaseUrl,
  setAuthToken,
} from '../api/storage';
import { UserProfile } from '../types/api';
import { registerForAttendancePushBestEffort } from '../notifications/pushRegistration';

interface AuthContextValue {
  user: UserProfile | null;
  loading: boolean;
  deviceId: string;
  apiBaseUrl: string;
  updateApiBaseUrl: (url: string) => Promise<string>;
  signIn: (rollNumber: string, pin?: string) => Promise<UserProfile>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [deviceId, setDeviceId] = useState('');
  const [apiBaseUrl, setApiBaseUrlState] = useState('https://face-attendence-a1y2.onrender.com');

  useEffect(() => {
    let active = true;

    async function bootstrap() {
      try {
        const [id, baseUrl, token] = await Promise.all([
          getOrCreateDeviceId(),
          getApiBaseUrl(),
          getAuthToken(),
        ]);

        if (!active) return;
        setDeviceId(id);
        setApiBaseUrlState(baseUrl);

        if (token) {
          try {
            const { user: profile } = await apiGetMe();
            if (active) setUser(profile);
          } catch (err) {
            if (err instanceof ApiError && err.status === 401) {
              await clearAuthToken();
            }
          }
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    bootstrap();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!user) return;
    registerForAttendancePushBestEffort().catch(() => {});
  }, [user]);

  const updateApiBaseUrl = useCallback(async (url: string) => {
    const saved = await setApiBaseUrl(url);
    setApiBaseUrlState(saved);
    return saved;
  }, []);

  const signIn = useCallback(async (rollNumber: string, pin?: string) => {
    const result = await apiLogin({ rollNumber, pin });
    await setAuthToken(result.token);
    setUser(result.user);
    return result.user;
  }, []);

  const signOut = useCallback(async () => {
    await clearAuthToken();
    setUser(null);
  }, []);

  const refreshProfile = useCallback(async () => {
    const { user: profile } = await apiGetMe();
    setUser(profile);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        deviceId,
        apiBaseUrl,
        updateApiBaseUrl,
        signIn,
        signOut,
        refreshProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
