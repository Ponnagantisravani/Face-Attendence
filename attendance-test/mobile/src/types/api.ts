export type UserRole = 'student' | 'coordinator' | 'faculty';

export interface UserProfile {
  id: string;
  rollNumber: string;
  email: string;
  fullName: string;
  section: string | null;
  role: UserRole;
  roles?: UserRole[];
  consentGiven: boolean;
  faceEnrolled: boolean;
  deviceBound: boolean;
  mustChangePassword?: boolean;
}

export interface Subject {
  id: string;
  code: string;
  name: string;
  is_lab: boolean;
}

export interface RoomCodeSlot {
  slot: number;
  uuid: string;
  validFrom: string;
  validUntil: string;
}

export type DisplayStatus =
  | 'Present'
  | 'Absent'
  | 'Camera not opened'
  | 'Face mismatch'
  | 'Not connected';

export interface ActiveSession {
  id: string;
  subjectId: string;
  section: string;
  subjectCode?: string;
  subjectName?: string;
  sessionType: 'LECTURE' | 'LAB';
  sessionLabel?: 'Theory' | 'Lab';
  durationMinutes: number;
  roomCodeUuid?: string;
  roomCodeRotationSeconds?: number;
  roomCodeSchedule?: RoomCodeSlot[];
  startedAt: string;
  codeExpiresAt: string;
  endsAt: string;
  status: 'ACTIVE' | 'CLOSED';
}

export interface LoginResponse {
  token: string;
  user: UserProfile;
}

export interface ApiErrorPayload {
  error?: string;
  code?: string;
  retryAfterSeconds?: number;
}

export interface CoordinatorRosterItem {
  studentId: string;
  rollNumber: string;
  fullName: string;
  displayStatus: DisplayStatus;
  markedAt: string | null;
}

export interface SessionDashboardSummary {
  session: {
    id: string;
    section: string;
    status: 'ACTIVE' | 'CLOSED';
    codeActive: boolean;
  };
  summary: {
    totalEnrolled: number;
    presentCount: number;
    absentCount: number;
    cameraNotOpenedCount: number;
    faceMismatchCount: number;
    notConnectedCount: number;
    reviewCount: number;
    failedAttemptsCount: number;
  };
  roster?: CoordinatorRosterItem[];
}

export interface StudentSubjectStat {
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  isLab: boolean;
  attended: number;
  total: number;
  percentage: number | null;
}

export interface StudentAttendanceStats {
  section: string | null;
  totalSessions: number;
  totalAttended: number;
  overallPercentage: number | null;
  subjectsBelow75: number;
  subjects: StudentSubjectStat[];
}

export type LivenessChallenge = 'BLINK' | 'TURN_LEFT' | 'TURN_RIGHT';

export interface EnrollFaceResponse {
  enrolled: boolean;
  enrolledAt: string;
  modelVersion: string;
  demo?: boolean;
}

export interface MarkAttendanceResponse {
  status: 'PRESENT';
  similarityScore: number;
  markedAt: string;
  sessionId: string;
}
