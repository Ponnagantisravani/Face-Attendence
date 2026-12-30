import {
  EnrollmentWindowItem,
  FacultyStudentItem,
  PortalUser,
  SessionDashboardResponse,
  SessionSummaryItem,
  StudentStatsResponse,
  SubjectItem,
  userHasRole,
} from '../types/attendance';

const API_BASE = (
  import.meta.env.VITE_API_URL ||
  (import.meta.env.DEV ? 'http://localhost:4000' : window.location.origin)
).replace(/\/+$/, '');

// Stored in sessionStorage so 3 browser tabs (Coordinator, Student, Faculty) stay isolated!
const TAB_TOKEN_KEY = 'attendance_tab_token';
const TAB_DEVICE_KEY = 'attendance_tab_device_id';
// Persistent virtual phone ID map per roll number so second login works without PIN
const VIRTUAL_PHONES_KEY = 'attendance_virtual_phones_v1';

export class ApiError extends Error {
  status: number;
  code: string;
  retryAfterSeconds?: number;

  constructor(message: string, status: number, code: string, retryAfterSeconds?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function randomHex(len = 16): string {
  const bytes = new Uint8Array(len / 2);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

export function getOrAssignVirtualPhoneId(rollNumber: string, simulateDifferentPhone = false): string {
  if (simulateDifferentPhone) {
    return `web-other-phone-${randomHex(12)}`;
  }

  const key = rollNumber.trim().toUpperCase();
  let map: Record<string, string> = {};
  try {
    const raw = localStorage.getItem(VIRTUAL_PHONES_KEY);
    if (raw) map = JSON.parse(raw) as Record<string, string>;
  } catch {
    map = {};
  }

  if (!map[key]) {
    map[key] = `web-phone-${key}-${randomHex(10)}`;
    try {
      localStorage.setItem(VIRTUAL_PHONES_KEY, JSON.stringify(map));
    } catch {
      // ignore storage quota errors
    }
  }
  return map[key];
}

export function getStoredToken(): string | null {
  try {
    return sessionStorage.getItem(TAB_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string, deviceId?: string): void {
  sessionStorage.setItem(TAB_TOKEN_KEY, token);
  if (deviceId) {
    sessionStorage.setItem(TAB_DEVICE_KEY, deviceId);
  }
}

export function getTabDeviceId(): string | null {
  try {
    return sessionStorage.getItem(TAB_DEVICE_KEY);
  } catch {
    return null;
  }
}

export function clearStoredToken(): void {
  sessionStorage.removeItem(TAB_TOKEN_KEY);
  sessionStorage.removeItem(TAB_DEVICE_KEY);
}

async function request<T>(
  path: string,
  options: {
    method?: string;
    body?: Record<string, unknown>;
    auth?: boolean;
    deviceIdOverride?: string;
    simulateOffline?: boolean;
  } = {}
): Promise<T> {
  const { method = 'GET', body, auth = true, deviceIdOverride, simulateOffline = false } = options;

  if (simulateOffline) {
    throw new ApiError(
      'No network connection (simulated offline mode is ON). Turn Network back to Online to retry.',
      0,
      'NETWORK_ERROR'
    );
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };

  const devId = deviceIdOverride || getTabDeviceId();
  if (devId) {
    headers['x-device-id'] = devId;
  }

  if (auth) {
    const token = getStoredToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(
      `Cannot connect to backend server at ${API_BASE}. Make sure the backend is running on port 4000.`,
      0,
      'NETWORK_ERROR'
    );
  }

  let data: Record<string, unknown> | null = null;
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    data = null;
  }

  if (!res.ok) {
    throw new ApiError(
      String(data?.error || `Request failed (${res.status})`),
      res.status,
      String(data?.code || `HTTP_${res.status}`),
      typeof data?.retryAfterSeconds === 'number' ? data.retryAfterSeconds : undefined
    );
  }

  return data as T;
}

export async function loginFaculty(identifier: string, password: string): Promise<{ token: string; user: PortalUser }> {
  const res = await request<{ token: string; user: PortalUser }>('/api/auth/login', {
    method: 'POST',
    auth: false,
    body: { identifier: identifier.trim(), password },
  });

  if (!userHasRole(res.user, 'faculty')) {
    throw new ApiError('This tab is set to Faculty login. Switch to Student or Coordinator above.', 403, 'FACULTY_ONLY');
  }
  return res;
}

export async function loginWithRollNumber(params: {
  rollNumber: string;
  pin?: string;
  expectedRole?: 'student' | 'coordinator';
  simulateDifferentPhone?: boolean;
}): Promise<{ token: string; user: PortalUser; deviceId: string }> {
  const cleanRoll = params.rollNumber.trim();
  const deviceId = getOrAssignVirtualPhoneId(cleanRoll, Boolean(params.simulateDifferentPhone));
  const body: Record<string, unknown> = {
    rollNumber: cleanRoll,
  };
  if (params.pin && params.pin.trim()) {
    body.pin = params.pin.trim();
  }

  const res = await request<{ token: string; user: PortalUser }>('/api/auth/login', {
    method: 'POST',
    auth: false,
    deviceIdOverride: deviceId,
    body,
  });

  if (params.expectedRole === 'coordinator' && res.user.role !== 'coordinator') {
    throw new ApiError(
      'This roll number is a Student account, not a Coordinator. Use one of the 4 coordinator roll numbers or switch to the Student tab.',
      403,
      'COORDINATOR_ONLY'
    );
  }

  return { ...res, deviceId };
}

export async function getMe(): Promise<{ user: PortalUser }> {
  return request<{ user: PortalUser }>('/api/auth/me');
}

export async function getSubjects(): Promise<{ subjects: SubjectItem[] }> {
  return request<{ subjects: SubjectItem[] }>('/api/attendance/subjects');
}

export async function enrollFace(payload: {
  consentAccepted: boolean;
  embedding: number[];
  modelVersion?: string;
}): Promise<{ enrolled: boolean; enrolledAt: string }> {
  return request('/api/attendance/enroll', {
    method: 'POST',
    body: {
      consentAccepted: payload.consentAccepted,
      embedding: payload.embedding,
      modelVersion: payload.modelVersion || 'browser-faceapi-128d',
    },
  });
}

export interface DiscoveredDemoSession {
  id: string;
  section: string;
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  sessionType: 'LECTURE' | 'LAB';
  sessionLabel: 'Theory' | 'Lab';
  codeExpiresAt: string;
  currentRoomCodeUuid: string;
  slotNumber: number;
  totalSlots: number;
}

export async function discoverDemoRoomCode(): Promise<{
  found: boolean;
  alreadyMarked?: boolean;
  session: DiscoveredDemoSession | null;
}> {
  if (!import.meta.env.DEV) {
    throw new ApiError('Demo Bluetooth simulation is disabled in production.', 403, 'DEMO_DISABLED');
  }
  return request('/api/demo/active-room-code');
}

export async function startSession(payload: {
  subjectId: string;
  section: string;
  isLab: boolean;
}): Promise<{ session: SessionSummaryItem }> {
  return request('/api/attendance/sessions', {
    method: 'POST',
    body: {
      subjectId: payload.subjectId,
      section: payload.section,
      isLab: payload.isLab,
      sessionType: payload.isLab ? 'LAB' : 'THEORY',
    },
  });
}

export async function closeSession(sessionId: string): Promise<{ session: SessionSummaryItem }> {
  return request(`/api/attendance/sessions/${sessionId}/close`, {
    method: 'POST',
  });
}

export async function reportCameraNotOpened(sessionId: string): Promise<void> {
  await request(`/api/attendance/sessions/${sessionId}/status`, {
    method: 'POST',
    body: { stage: 'CAMERA_NOT_OPENED' },
  });
}

export async function submitAttendanceMark(
  sessionId: string,
  payload: {
    roomCodeUuid: string;
    embedding: number[];
    livenessChallenge: string;
    livenessPassed: boolean;
    simulateOffline?: boolean;
  }
): Promise<{ status: 'PRESENT'; similarityScore: number; markedAt: string }> {
  return request(`/api/attendance/sessions/${sessionId}/mark`, {
    method: 'POST',
    simulateOffline: payload.simulateOffline,
    body: {
      roomCodeUuid: payload.roomCodeUuid,
      embedding: payload.embedding,
      livenessChallenge: payload.livenessChallenge,
      livenessPassed: payload.livenessPassed,
    },
  });
}

export async function getMyAttendanceStats(simulateOffline = false): Promise<StudentStatsResponse> {
  return request<StudentStatsResponse>('/api/attendance/me/stats', { simulateOffline });
}

export async function listSessions(params?: { section?: string; limit?: number }): Promise<{ sessions: SessionSummaryItem[] }> {
  const search = new URLSearchParams();
  if (params?.section) search.set('section', params.section);
  if (params?.limit) search.set('limit', String(params.limit));
  const qs = search.toString();
  return request<{ sessions: SessionSummaryItem[] }>(`/api/attendance/sessions${qs ? `?${qs}` : ''}`);
}

export async function getSessionDashboard(sessionId: string): Promise<SessionDashboardResponse> {
  return request<SessionDashboardResponse>(`/api/attendance/sessions/${sessionId}/dashboard`);
}

export async function overrideStudentMark(
  sessionId: string,
  payload: { studentId: string; newStatus: 'PRESENT' | 'ABSENT'; reason: string }
): Promise<unknown> {
  return request(`/api/attendance/sessions/${sessionId}/override`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function resetStudentDevice(
  studentId: string,
  reason: string
): Promise<{ studentId: string; rollNumber: string; newOneTimePin?: string }> {
  return request(`/api/attendance/students/${studentId}/reset-device`, {
    method: 'POST',
    body: { reason },
  });
}

export async function resetStudentFace(
  studentId: string,
  reason: string
): Promise<{ studentId: string; faceReset: boolean; hadEmbedding: boolean }> {
  return request(`/api/attendance/students/${studentId}/reset-face`, {
    method: 'POST',
    body: { reason },
  });
}

export async function resetStudentPassword(
  studentId: string,
  reason: string
): Promise<{ studentId: string; rollNumber: string; passwordReset: boolean; mustChangePassword: boolean }> {
  return request(`/api/attendance/students/${studentId}/reset-password`, {
    method: 'POST',
    body: { reason },
  });
}

export async function getEnrollmentWindows(): Promise<{
  activeWindow: EnrollmentWindowItem | null;
  windows: EnrollmentWindowItem[];
}> {
  return request('/api/attendance/enrollment-windows');
}

export async function openEnrollmentWindow(
  section: string
): Promise<{ window: EnrollmentWindowItem }> {
  return request('/api/attendance/enrollment-windows', {
    method: 'POST',
    body: { section },
  });
}

export async function closeEnrollmentWindow(
  windowId: string
): Promise<{ window: EnrollmentWindowItem }> {
  return request(`/api/attendance/enrollment-windows/${windowId}/close`, {
    method: 'POST',
  });
}

export async function listFacultyStudents(params?: {
  section?: string;
  search?: string;
  limit?: number;
}): Promise<{ students: FacultyStudentItem[] }> {
  const qs = new URLSearchParams();
  if (params?.section) qs.set('section', params.section);
  if (params?.search) qs.set('search', params.search);
  if (params?.limit) qs.set('limit', String(params.limit));
  const suffix = qs.toString();
  return request(`/api/attendance/students${suffix ? `?${suffix}` : ''}`);
}

export function getApiBaseDisplay(): string {
  return API_BASE;
}
