import {
  ActiveSession,
  ApiErrorPayload,
  EnrollFaceResponse,
  LivenessChallenge,
  LoginResponse,
  MarkAttendanceResponse,
  SessionDashboardSummary,
  StudentAttendanceStats,
  Subject,
  UserProfile,
} from '../types/api';
import { getApiBaseUrl, getAuthToken, getOrCreateDeviceId } from './storage';

const REQUEST_TIMEOUT_MS = 45_000;

export class ApiError extends Error {
  status: number;
  code: string;
  retryAfterSeconds?: number;

  constructor(message: string, status: number, code: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: Record<string, unknown>;
  auth?: boolean;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, auth = true } = options;
  const [baseUrl, deviceId, token] = await Promise.all([
    getApiBaseUrl(),
    getOrCreateDeviceId(),
    auth ? getAuthToken() : Promise.resolve(null),
  ]);

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'x-device-id': deviceId,
  };

  if (auth && token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch (err: unknown) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    throw new ApiError(
      isAbort
        ? `Request timed out while contacting ${baseUrl}. Check server URL and connection.`
        : `Cannot reach server at ${baseUrl}. Check Wi-Fi/USB adb reverse and confirm the backend is running.`,
      0,
      'NETWORK_ERROR'
    );
  } finally {
    clearTimeout(timeoutId);
  }

  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    const payload = (data || {}) as ApiErrorPayload;
    throw new ApiError(
      payload.error || `Request failed with status ${response.status}`,
      response.status,
      payload.code || `HTTP_${response.status}`,
      payload.retryAfterSeconds
    );
  }

  return data as T;
}

export async function apiLogin(params: { rollNumber: string; pin?: string }): Promise<LoginResponse> {
  const body: Record<string, unknown> = {
    rollNumber: params.rollNumber.trim(),
  };
  if (params.pin && params.pin.trim().length > 0) {
    body.pin = params.pin.trim();
  }

  return request<LoginResponse>('/api/auth/login', {
    method: 'POST',
    body,
    auth: false,
  });
}

export async function apiGetMe(): Promise<{ user: UserProfile }> {
  return request<{ user: UserProfile }>('/api/auth/me');
}

export async function apiGetSubjects(): Promise<{ subjects: Subject[] }> {
  return request<{ subjects: Subject[] }>('/api/attendance/subjects');
}

export async function apiStartSession(params: {
  subjectId: string;
  section: string;
  isLab: boolean;
}): Promise<{ session: ActiveSession }> {
  return request<{ session: ActiveSession }>('/api/attendance/sessions', {
    method: 'POST',
    body: {
      subjectId: params.subjectId,
      section: params.section,
      isLab: params.isLab,
    },
  });
}

export async function apiCloseSession(sessionId: string): Promise<{ session: ActiveSession }> {
  return request<{ session: ActiveSession }>(`/api/attendance/sessions/${sessionId}/close`, {
    method: 'POST',
  });
}

export async function apiGetSessionDashboard(sessionId: string): Promise<SessionDashboardSummary> {
  return request<SessionDashboardSummary>(`/api/attendance/sessions/${sessionId}/dashboard`);
}

export async function apiGetMyAttendanceStats(): Promise<StudentAttendanceStats> {
  return request<StudentAttendanceStats>('/api/attendance/me/stats');
}

export async function apiRecordCheckInStage(
  sessionId: string,
  stage: 'CAMERA_NOT_OPENED'
): Promise<{ recorded: boolean; stage: string; sessionId: string }> {
  return request<{ recorded: boolean; stage: string; sessionId: string }>(
    `/api/attendance/sessions/${sessionId}/status`,
    {
      method: 'POST',
      body: { stage },
    }
  );
}

export async function apiUpdateDeviceToken(fcmToken: string): Promise<{ updated: boolean }> {
  return request<{ updated: boolean }>('/api/auth/device-token', {
    method: 'PUT',
    body: { fcmToken },
  });
}

export async function apiSetPassword(newPassword: string): Promise<{
  passwordUpdated: boolean;
  mustChangePassword: boolean;
}> {
  return request<{ passwordUpdated: boolean; mustChangePassword: boolean }>(
    '/api/auth/set-password',
    {
      method: 'POST',
      body: { newPassword },
    }
  );
}

export async function apiEnrollFace(params: {
  consentAccepted: boolean;
  embedding: number[];
  modelVersion?: string;
}): Promise<EnrollFaceResponse> {
  return request<EnrollFaceResponse>('/api/attendance/enroll', {
    method: 'POST',
    body: {
      consentAccepted: params.consentAccepted,
      embedding: params.embedding,
      modelVersion: params.modelVersion || 'mobilefacenet-v1',
    },
  });
}

export async function apiMarkAttendance(
  sessionId: string,
  params: {
    roomCodeUuid: string;
    embedding: number[];
    livenessChallenge: LivenessChallenge;
    livenessPassed: boolean;
  }
): Promise<MarkAttendanceResponse> {
  return request<MarkAttendanceResponse>(`/api/attendance/sessions/${sessionId}/mark`, {
    method: 'POST',
    body: {
      roomCodeUuid: params.roomCodeUuid,
      embedding: params.embedding,
      livenessChallenge: params.livenessChallenge,
      livenessPassed: params.livenessPassed,
    },
  });
}
