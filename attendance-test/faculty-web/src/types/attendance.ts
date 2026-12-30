export type UserRole = 'student' | 'coordinator' | 'faculty';

export interface PortalUser {
  id: string;
  rollNumber: string;
  email: string;
  fullName: string;
  section?: string | null;
  role: UserRole;
  roles?: UserRole[];
  consentGiven?: boolean;
  faceEnrolled?: boolean;
  deviceBound?: boolean;
  mustChangePassword?: boolean;
}

export function userHasRole(user: PortalUser | null | undefined, role: UserRole): boolean {
  return Boolean(user && (user.role === role || user.roles?.includes(role)));
}

export type FacultyUser = PortalUser;

export type DisplayStatus =
  | 'Present'
  | 'Absent'
  | 'Camera not opened'
  | 'Face mismatch'
  | 'Not connected';

export interface SubjectItem {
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

export interface SessionSummaryItem {
  id: string;
  subjectId: string;
  section: string;
  subjectCode: string;
  subjectName: string;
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
  codeActive?: boolean;
}

export interface RosterEntry {
  studentId: string;
  rollNumber: string;
  fullName: string;
  status: 'PRESENT' | 'ABSENT';
  displayStatus: DisplayStatus;
  similarityScore: number | null;
  markedBy: 'SYSTEM' | 'FACULTY' | null;
  markedAt: string | null;
  lastFailureReason: string | null;
  lastAttemptAt: string | null;
}

export interface FailedAttemptItem {
  id: string;
  studentId: string;
  rollNumber: string;
  fullName: string;
  failureReason: string;
  similarityScore: number | null;
  attemptedAt: string;
}

export interface AuditLogItem {
  id: string;
  studentId: string;
  studentRollNumber: string;
  studentName: string;
  facultyId: string;
  facultyName: string;
  previousStatus: string;
  newStatus: string;
  reason: string;
  changedAt: string;
}

export interface SessionDashboardResponse {
  session: SessionSummaryItem & { codeActive: boolean };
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
  roster: RosterEntry[];
  failedAttempts: FailedAttemptItem[];
  auditLogs: AuditLogItem[];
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

export interface StudentStatsResponse {
  section: string | null;
  totalSessions: number;
  totalAttended: number;
  overallPercentage: number | null;
  subjectsBelow75: number;
  subjects: StudentSubjectStat[];
}

export interface EnrollmentWindowItem {
  id: string;
  section: string;
  status: 'OPEN' | 'CLOSED';
  durationMinutes: number;
  openedBy: string;
  closedBy: string | null;
  openedAt: string;
  expiresAt: string;
  closedAt: string | null;
}

export interface FacultyStudentItem {
  id: string;
  rollNumber: string;
  fullName: string;
  section: string | null;
  role: UserRole;
  roles: UserRole[];
  deviceBound: boolean;
  faceEnrolled: boolean;
  mustChangePassword: boolean;
}
