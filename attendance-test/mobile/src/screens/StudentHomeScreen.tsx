import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  ApiError,
  apiGetMyAttendanceStats,
  apiMarkAttendance,
  apiRecordCheckInStage,
} from '../api/client';
import {
  BleBeaconEvent,
  getBluetoothState,
  requestStudentBlePermissions,
  startScanning,
  stopScanning,
  subscribeBleBeacons,
  subscribeBleState,
} from '../ble/bleAttendance';
import { useAuth } from '../context/AuthContext';
import { captureFaceForCheckIn, FaceCaptureError } from '../face/faceRecognition';
import { subscribeNotificationTap } from '../notifications/pushRegistration';
import { theme } from '../theme/tokens';
import { StudentAttendanceStats } from '../types/api';

interface Props {
  onBackToCoordinator?: () => void;
}

type ScanState =
  | 'idle'
  | 'scanning'
  | 'found'
  | 'not_found'
  | 'bt_off'
  | 'permission_denied'
  | 'unsupported'
  | 'error';

const NOT_FOUND_TIMEOUT_MS = 15_000;

function getInitials(name?: string): string {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'ST';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export const StudentHomeScreen: React.FC<Props> = ({ onBackToCoordinator }) => {
  const { user, signOut } = useAuth();
  const [stats, setStats] = useState<StudentAttendanceStats | null>(null);
  const [loadingStats, setLoadingStats] = useState(true);
  const [statsError, setStatsError] = useState<string | null>(null);

  const [scanState, setScanState] = useState<ScanState>('idle');
  const [permBlocked, setPermBlocked] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [detectedBeacon, setDetectedBeacon] = useState<BleBeaconEvent | null>(null);
  const [lastSignalSecAgo, setLastSignalSecAgo] = useState(0);

  const [checkingIn, setCheckingIn] = useState(false);
  const [markedSessionIds, setMarkedSessionIds] = useState<Set<string>>(() => new Set());
  const [checkInOutcome, setCheckInOutcome] = useState<{
    kind: 'present' | 'mismatch' | 'error';
    title: string;
    detail: string;
    permissionBlocked?: boolean;
  } | null>(null);

  const notFoundTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reportedSessionsRef = useRef<Set<string>>(new Set());
  const detectedBeaconRef = useRef<BleBeaconEvent | null>(null);

  const clearNotFoundTimer = useCallback(() => {
    if (notFoundTimerRef.current) {
      clearTimeout(notFoundTimerRef.current);
      notFoundTimerRef.current = null;
    }
  }, []);

  const loadStats = useCallback(async () => {
    setLoadingStats(true);
    setStatsError(null);
    try {
      const data = await apiGetMyAttendanceStats();
      setStats(data);
    } catch (err) {
      setStatsError(
        err instanceof ApiError && err.code === 'NETWORK_ERROR'
          ? 'Could not load attendance right now. Check your connection.'
          : 'Could not load attendance records right now.'
      );
    } finally {
      setLoadingStats(false);
    }
  }, []);

  useEffect(() => {
    loadStats();
  }, [loadStats]);

  const stopBleScan = useCallback(async () => {
    clearNotFoundTimer();
    await stopScanning();
    setScanState(prev => (prev === 'scanning' ? 'idle' : prev));
  }, [clearNotFoundTimer]);

  const beginBleScan = useCallback(async () => {
    clearNotFoundTimer();
    setScanError(null);

    const perm = await requestStudentBlePermissions();
    if (!perm.granted) {
      setPermBlocked(perm.blocked);
      setScanState('permission_denied');
      return;
    }
    setPermBlocked(false);

    const bt = await getBluetoothState();
    if (bt.state === 'UNSUPPORTED') {
      setScanState('unsupported');
      return;
    }
    if (bt.state !== 'POWERED_ON') {
      setScanState('bt_off');
      return;
    }

    try {
      await startScanning(user?.section || null);
      if (!detectedBeaconRef.current) {
        setScanState('scanning');
      }
      notFoundTimerRef.current = setTimeout(() => {
        if (!detectedBeaconRef.current) {
          setScanState('not_found');
        }
      }, NOT_FOUND_TIMEOUT_MS);
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      if (code === 'BLUETOOTH_OFF') {
        setScanState('bt_off');
      } else if (code === 'PERMISSION_DENIED') {
        setScanState('permission_denied');
      } else if (code === 'SCANNING_UNSUPPORTED') {
        setScanState('unsupported');
      } else {
        setScanError(err instanceof Error ? err.message : 'Unable to start Bluetooth scan.');
        setScanState('error');
      }
    }
  }, [clearNotFoundTimer, user?.section]);

  // Subscribe to rotating BLE beacons
  useEffect(() => {
    const unsubBeacon = subscribeBleBeacons(beacon => {
      clearNotFoundTimer();
      const prev = detectedBeaconRef.current;
      const mergedBeacon: BleBeaconEvent = {
        ...beacon,
        sessionId:
          beacon.sessionId ||
          (prev && prev.section === beacon.section ? prev.sessionId : null),
      };
      detectedBeaconRef.current = mergedBeacon;
      setDetectedBeacon(mergedBeacon);
      setLastSignalSecAgo(0);
      setScanState('found');
      setScanError(null);

      const sessionId = mergedBeacon.sessionId;
      if (sessionId && !reportedSessionsRef.current.has(sessionId)) {
        reportedSessionsRef.current.add(sessionId);
        apiRecordCheckInStage(sessionId, 'CAMERA_NOT_OPENED').catch(() => {
          // Retry on next beacon packet if temporary network blip
          reportedSessionsRef.current.delete(sessionId);
        });
      }
    });

    const unsubState = subscribeBleState(event => {
      if (event.state === 'POWERED_OFF') {
        clearNotFoundTimer();
        detectedBeaconRef.current = null;
        setDetectedBeacon(null);
        setScanState('bt_off');
      } else if (event.state === 'POWERED_ON') {
        beginBleScan();
      }
    });

    const unsubTap = subscribeNotificationTap(() => {
      beginBleScan();
    });

    // Auto-start scan on mount so students don't have to type anything
    beginBleScan();

    return () => {
      unsubBeacon();
      unsubState();
      unsubTap();
      clearNotFoundTimer();
      stopScanning();
    };
  }, [beginBleScan, clearNotFoundTimer]);

  // Tick "Last signal Xs ago" while a beacon is detected
  useEffect(() => {
    if (!detectedBeacon) return;
    const timer = setInterval(() => {
      setLastSignalSecAgo(Math.max(0, Math.floor((Date.now() - detectedBeacon.detectedAt) / 1000)));
    }, 1000);
    return () => clearInterval(timer);
  }, [detectedBeacon]);

  const handleSignOut = async () => {
    await stopBleScan();
    await signOut();
  };

  const handleOpenCameraAndCheckIn = async () => {
    const activeBeacon = detectedBeaconRef.current || detectedBeacon;
    if (!activeBeacon || !activeBeacon.sessionId) {
      setCheckInOutcome({
        kind: 'error',
        title: 'No class signal yet',
        detail: 'Stay near your coordinator until Class found appears, then try again.',
      });
      return;
    }

    const sessionId = activeBeacon.sessionId;
    if (markedSessionIds.has(sessionId)) {
      return;
    }

    setCheckingIn(true);
    setCheckInOutcome(null);
    try {
      const captured = await captureFaceForCheckIn(`Section ${activeBeacon.section}`);
      // Use the LATEST rotating BLE room code in case 30s slot rolled over during liveness check
      const latestBeacon = detectedBeaconRef.current || activeBeacon;
      const roomCodeUuid = latestBeacon.roomCodeUuid;

      const result = await apiMarkAttendance(sessionId, {
        roomCodeUuid,
        embedding: captured.embedding,
        livenessChallenge: captured.livenessChallenge,
        livenessPassed: captured.livenessPassed,
      });

      setMarkedSessionIds(prev => {
        const next = new Set(prev);
        next.add(sessionId);
        return next;
      });
      setCheckInOutcome({
        kind: 'present',
        title: 'Marked Present',
        detail: `Server verified your face (${Math.round(result.similarityScore * 100)}% match) and live room code.`,
      });
      loadStats();
    } catch (err) {
      if (err instanceof FaceCaptureError) {
        if (err.code === 'CANCELLED') {
          return;
        }
        setCheckInOutcome({
          kind: 'error',
          title:
            err.code === 'CAMERA_PERMISSION_BLOCKED' || err.code === 'CAMERA_PERMISSION_DENIED'
              ? 'Camera permission needed'
              : 'Camera check-in interrupted',
          detail: err.message,
          permissionBlocked: err.code === 'CAMERA_PERMISSION_BLOCKED',
        });
      } else if (err instanceof ApiError) {
        if (err.code === 'FACE_MISMATCH') {
          setCheckInOutcome({
            kind: 'mismatch',
            title: 'Face mismatch',
            detail:
              'Your face did not match the enrolled template. Retry in clear lighting with only your face visible.',
          });
        } else if (err.code === 'DUPLICATE_ATTEMPT') {
          setMarkedSessionIds(prev => {
            const next = new Set(prev);
            next.add(sessionId);
            return next;
          });
          setCheckInOutcome({
            kind: 'present',
            title: 'Already marked Present',
            detail: 'Your attendance was already recorded for this session.',
          });
          loadStats();
        } else if (err.code === 'CODE_EXPIRED') {
          setCheckInOutcome({
            kind: 'error',
            title: 'Session code expired',
            detail: 'The 2-minute check-in window has closed.',
          });
        } else if (err.code === 'INVALID_CODE') {
          setCheckInOutcome({
            kind: 'error',
            title: 'Room code out of date',
            detail: 'Wait 1–2 seconds for the latest Bluetooth code and tap Try again.',
          });
        } else if (err.code === 'RATE_LIMITED') {
          setCheckInOutcome({
            kind: 'error',
            title: 'Too many attempts',
            detail: err.message,
          });
        } else if (err.code === 'NETWORK_ERROR') {
          setCheckInOutcome({
            kind: 'error',
            title: 'No network connection',
            detail: 'Check your internet connection and tap Open camera and check in again.',
          });
        } else {
          setCheckInOutcome({
            kind: 'error',
            title: 'Check-in failed',
            detail: err.message || 'Please try again.',
          });
        }
      } else {
        setCheckInOutcome({
          kind: 'error',
          title: 'Check-in failed',
          detail: 'Something went wrong. Please try again.',
        });
      }
    } finally {
      setCheckingIn(false);
    }
  };

  const sectionLabel = user?.section ? `Section ${user.section}` : 'Section —';
  const currentSessionId = detectedBeacon?.sessionId || null;
  const isCurrentSessionMarked = Boolean(currentSessionId && markedSessionIds.has(currentSessionId));
  const canCheckInNow =
    !checkingIn &&
    !isCurrentSessionMarked &&
    scanState === 'found' &&
    Boolean(detectedBeacon?.sessionId && detectedBeacon?.roomCodeUuid);

  const statusPill = (() => {
    switch (scanState) {
      case 'found':
        return { label: 'Class found', bg: theme.colors.successSoft, color: theme.colors.success };
      case 'scanning':
        return { label: 'Scanning...', bg: theme.colors.primarySoft, color: theme.colors.primaryDark };
      case 'bt_off':
        return { label: 'Bluetooth off', bg: theme.colors.dangerSoft, color: theme.colors.danger };
      case 'permission_denied':
        return { label: 'Permission needed', bg: theme.colors.warningSoft, color: theme.colors.warning };
      case 'not_found':
        return { label: 'Code not found', bg: theme.colors.warningSoft, color: theme.colors.warning };
      case 'unsupported':
        return { label: 'No BLE', bg: theme.colors.neutralPillBg, color: theme.colors.neutralPillText };
      case 'error':
        return { label: 'Scan error', bg: theme.colors.dangerSoft, color: theme.colors.danger };
      default:
        return { label: 'Idle', bg: theme.colors.neutralPillBg, color: theme.colors.neutralPillText };
    }
  })();

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.brandHeader}>
        <View style={styles.brandLeft}>
          <Image
            source={require('../../assets/gvpcew-logo.png')}
            style={styles.brandLogo}
            accessibilityLabel="GVPCEW logo"
          />
          <Text style={styles.brandTitle}>Attendance</Text>
        </View>
        <View style={styles.headerRight}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>{getInitials(user?.fullName)}</Text>
          </View>
          <Pressable style={styles.signOutBtn} onPress={handleSignOut}>
            <Text style={styles.signOutText}>Sign out</Text>
          </Pressable>
        </View>
      </View>

      <ScrollView contentContainerStyle={styles.container}>
        {onBackToCoordinator ? (
          <Pressable
            style={styles.backLink}
            onPress={() => {
              stopBleScan();
              onBackToCoordinator();
            }}
          >
            <Text style={styles.backLinkText}>← Back to Coordinator</Text>
          </Pressable>
        ) : null}

        <View>
          <Text style={styles.pageTitle}>My attendance</Text>
          <Text style={styles.subtitle}>
            {user?.fullName || 'Student'}, {user?.rollNumber || '—'} • {sectionLabel}
          </Text>
        </View>

        <View style={styles.card}>
          <View style={styles.sessionTop}>
            <Text style={styles.sessionTitle}>Bluetooth class scanner</Text>
            <Text
              style={[
                styles.statusBadge,
                { backgroundColor: statusPill.bg, color: statusPill.color },
              ]}
            >
              {statusPill.label}
            </Text>
          </View>

          {scanState === 'found' && detectedBeacon ? (
            <View style={styles.beaconBox}>
              <View style={styles.beaconRow}>
                <Text style={styles.beaconTitle}>
                  Section {detectedBeacon.section} • Slot {detectedBeacon.slotNumber}/4
                </Text>
                <Text style={styles.beaconMeta}>
                  {detectedBeacon.rssi} dBm • {lastSignalSecAgo}s ago
                </Text>
              </View>
              <Text style={styles.uuidLabel}>Detected rotating room code</Text>
              <Text style={styles.uuidText} selectable>
                {detectedBeacon.roomCodeUuid}
              </Text>
              <Text style={styles.beaconHint}>
                {isCurrentSessionMarked
                  ? '✓ Attendance marked Present for this session.'
                  : !detectedBeacon.sessionId
                  ? 'Class detected — waiting 1–2s for session details...'
                  : 'Ready — tap below for a quick blink or head-turn check.'}
              </Text>
            </View>
          ) : scanState === 'scanning' ? (
            <View style={styles.scanRow}>
              <ActivityIndicator color={theme.colors.primary} size="small" />
              <Text style={styles.cardDesc}>
                Scanning for {sectionLabel} class nearby. Stay near your coordinator...
              </Text>
            </View>
          ) : scanState === 'bt_off' ? (
            <View style={styles.warnBox}>
              <Text style={styles.warnText}>
                Bluetooth is turned off. Turn on Bluetooth, then tap Retry.
              </Text>
            </View>
          ) : scanState === 'permission_denied' ? (
            <View style={styles.warnBox}>
              <Text style={styles.warnText}>
                {permBlocked
                  ? 'Bluetooth permission is blocked. Open app settings to allow Bluetooth scanning.'
                  : 'Bluetooth permission is needed to detect your classroom code automatically.'}
              </Text>
            </View>
          ) : scanState === 'not_found' ? (
            <View style={styles.warnBox}>
              <Text style={styles.warnText}>
                No class found nearby. Check that Bluetooth is on and stay near your coordinator.
              </Text>
            </View>
          ) : scanState === 'unsupported' ? (
            <Text style={styles.cardDesc}>
              This phone does not support Bluetooth LE scanning.
            </Text>
          ) : scanState === 'error' ? (
            <View style={styles.warnBox}>
              <Text style={styles.warnText}>{scanError || 'Could not start Bluetooth scan.'}</Text>
            </View>
          ) : (
            <Text style={styles.cardDesc}>
              When your coordinator starts attendance for {sectionLabel}, your phone detects the
              room code automatically.
            </Text>
          )}

          <View style={styles.scanActionsRow}>
            {scanState === 'permission_denied' ? (
              <Pressable
                style={styles.secondaryButton}
                onPress={() => {
                  if (permBlocked) {
                    Linking.openSettings().catch(() => {});
                  } else {
                    beginBleScan();
                  }
                }}
              >
                <Text style={styles.secondaryButtonText}>
                  {permBlocked ? 'Open Settings' : 'Grant Bluetooth permission'}
                </Text>
              </Pressable>
            ) : scanState === 'scanning' ? (
              <Pressable style={styles.secondaryButton} onPress={stopBleScan}>
                <Text style={styles.secondaryButtonText}>Stop scanning</Text>
              </Pressable>
            ) : scanState === 'found' ? (
              <Pressable style={styles.secondaryButton} onPress={stopBleScan}>
                <Text style={styles.secondaryButtonText}>Pause scan</Text>
              </Pressable>
            ) : (
              <Pressable style={styles.secondaryButton} onPress={beginBleScan}>
                <Text style={styles.secondaryButtonText}>
                  {scanState === 'bt_off'
                    ? 'Retry'
                    : scanState === 'not_found'
                    ? 'Scan again'
                    : 'Scan for class'}
                </Text>
              </Pressable>
            )}
          </View>

          {checkInOutcome ? (
            <View
              style={[
                styles.outcomeBox,
                checkInOutcome.kind === 'present'
                  ? styles.outcomePresent
                  : checkInOutcome.kind === 'mismatch'
                  ? styles.outcomeMismatch
                  : styles.outcomeError,
              ]}
            >
              <Text
                style={[
                  styles.outcomeTitle,
                  checkInOutcome.kind === 'present'
                    ? { color: theme.colors.success }
                    : { color: theme.colors.danger },
                ]}
              >
                {checkInOutcome.title}
              </Text>
              <Text style={styles.outcomeDetail}>{checkInOutcome.detail}</Text>
              {checkInOutcome.permissionBlocked ? (
                <Pressable
                  style={styles.outcomeSettingsBtn}
                  onPress={() => Linking.openSettings().catch(() => {})}
                >
                  <Text style={styles.outcomeSettingsText}>Open App Settings</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}

          <Pressable
            style={({ pressed }) => [
              styles.checkInButton,
              !canCheckInNow && styles.disabledButton,
              pressed && canCheckInNow && styles.checkInButtonPressed,
            ]}
            disabled={!canCheckInNow}
            onPress={handleOpenCameraAndCheckIn}
          >
            {checkingIn ? (
              <ActivityIndicator color="#FFFFFF" />
            ) : (
              <Text
                style={[
                  styles.checkInButtonText,
                  !canCheckInNow && styles.disabledButtonText,
                ]}
              >
                {isCurrentSessionMarked
                  ? 'Marked Present'
                  : checkInOutcome?.kind === 'mismatch'
                  ? 'Try again (Open camera)'
                  : 'Open camera and check in'}
              </Text>
            )}
          </Pressable>
          <Text style={styles.phaseNote}>
            On-device MobileFaceNet (192 values) • Random blink or head-turn • Zero photos saved • v1.3
          </Text>
        </View>

        <View style={styles.statsRow}>
          <View style={styles.statCard}>
            <Text style={styles.statValue}>
              {stats?.overallPercentage !== null && stats?.overallPercentage !== undefined
                ? `${stats.overallPercentage}%`
                : '—'}
            </Text>
            <Text style={styles.statLabel}>Overall attendance</Text>
          </View>
          <View style={styles.statCard}>
            <Text style={[styles.statValue, { color: theme.colors.danger }]}>
              {stats ? stats.subjectsBelow75 : '—'}
            </Text>
            <Text style={styles.statLabel}>Subjects below 75%</Text>
          </View>
        </View>

        <View style={styles.tableCard}>
          <View style={styles.tableHeader}>
            <Text style={[styles.th, styles.flex]}>Subject</Text>
            <Text style={[styles.th, styles.colAttended]}>Attended</Text>
            <Text style={[styles.th, styles.colPct]}>%</Text>
          </View>

          {loadingStats ? (
            <View style={styles.tableState}>
              <ActivityIndicator color={theme.colors.primary} />
              <Text style={styles.stateText}>Loading attendance records...</Text>
            </View>
          ) : statsError ? (
            <View style={styles.tableState}>
              <Text style={styles.errorText}>{statsError}</Text>
              <Pressable style={styles.retryBtn} onPress={loadStats}>
                <Text style={styles.retryText}>Try again</Text>
              </Pressable>
            </View>
          ) : !stats || stats.subjects.length === 0 ? (
            <View style={styles.tableState}>
              <Text style={styles.emptyTitle}>No attendance records yet</Text>
              <Text style={styles.stateText}>
                Percentages appear here once real sessions are completed for {sectionLabel}.
              </Text>
            </View>
          ) : (
            stats.subjects.map(item => {
              const low = item.percentage !== null && item.percentage < 75;
              return (
                <View key={item.subjectId} style={styles.tableRow}>
                  <View style={styles.flex}>
                    <Text style={styles.subjName}>{item.subjectName}</Text>
                    <Text style={styles.subjCode}>{item.subjectCode}</Text>
                  </View>
                  <Text style={styles.colAttended}>
                    {item.attended}/{item.total}
                  </Text>
                  <Text
                    style={[
                      styles.colPct,
                      styles.pctText,
                      { color: low ? theme.colors.danger : theme.colors.success },
                    ]}
                  >
                    {item.percentage !== null ? `${item.percentage}%` : '—'}
                  </Text>
                </View>
              );
            })
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: theme.colors.bg },
  flex: { flex: 1 },
  brandHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: theme.colors.primaryDark,
    paddingHorizontal: theme.spacing.screenPadding,
    paddingVertical: 14,
  },
  brandLeft: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  brandLogo: { width: 38, height: 38, borderRadius: 19 },
  brandTitle: { fontSize: 18, fontWeight: '700', color: '#FFFFFF' },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  avatar: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: theme.colors.gold,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { fontSize: 12, fontWeight: '800', color: theme.colors.primaryDark },
  signOutBtn: {
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.3)',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: theme.radii.control,
  },
  signOutText: { fontSize: 12, fontWeight: '700', color: '#FFFFFF' },
  container: {
    flexGrow: 1,
    padding: theme.spacing.screenPadding,
    gap: theme.spacing.sectionGap,
  },
  backLink: {
    alignSelf: 'flex-start',
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: theme.radii.pill,
    backgroundColor: theme.colors.primarySoft,
    borderWidth: 1,
    borderColor: theme.colors.primaryBorder,
  },
  backLinkText: { fontSize: 13, fontWeight: '700', color: theme.colors.primaryDark },
  pageTitle: { fontSize: 26, fontWeight: '800', color: theme.colors.primaryDark },
  subtitle: { fontSize: 14, color: theme.colors.primary, fontWeight: '600', marginTop: 2 },
  card: {
    backgroundColor: theme.colors.surface,
    borderRadius: theme.radii.card,
    padding: theme.spacing.cardPadding,
    borderWidth: 1,
    borderColor: theme.colors.border,
    gap: 10,
    ...theme.cardShadow,
  },
  sessionTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  sessionTitle: { fontSize: 17, fontWeight: '700', color: theme.colors.textPrimary },
  statusBadge: {
    fontSize: 11,
    fontWeight: '700',
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: theme.radii.pill,
    overflow: 'hidden',
  },
  cardDesc: { fontSize: 14, color: theme.colors.textSecondary, lineHeight: 20, flexShrink: 1 },
  scanRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  beaconBox: {
    backgroundColor: theme.colors.successSoft,
    borderWidth: 1,
    borderColor: theme.colors.successBorder,
    borderRadius: theme.radii.control,
    padding: 12,
    gap: 6,
  },
  beaconRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  beaconTitle: { fontSize: 14, fontWeight: '800', color: theme.colors.primaryDark },
  beaconMeta: { fontSize: 12, fontWeight: '600', color: theme.colors.success, fontVariant: ['tabular-nums'] },
  uuidLabel: { fontSize: 11, fontWeight: '700', color: theme.colors.textSecondary, marginTop: 2 },
  uuidText: {
    fontSize: 11,
    fontFamily: Platform.OS === 'android' ? 'monospace' : 'Courier',
    color: theme.colors.textPrimary,
    backgroundColor: theme.colors.surface,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  beaconHint: { fontSize: 12, color: theme.colors.success, fontWeight: '600' },
  warnBox: {
    backgroundColor: theme.colors.warningSoft,
    borderWidth: 1,
    borderColor: theme.colors.warningBorder,
    borderRadius: theme.radii.control,
    padding: 12,
  },
  warnText: { fontSize: 13, color: theme.colors.warning, lineHeight: 19, fontWeight: '600' },
  scanActionsRow: { flexDirection: 'row', gap: 10 },
  secondaryButton: {
    flex: 1,
    height: 46,
    borderRadius: theme.radii.control,
    borderWidth: 1.5,
    borderColor: theme.colors.primary,
    backgroundColor: theme.colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryButtonText: { fontSize: 15, fontWeight: '700', color: theme.colors.primary },
  checkInButton: {
    height: theme.sizes.buttonHeight,
    borderRadius: theme.radii.control,
    backgroundColor: theme.colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkInButtonPressed: {
    backgroundColor: theme.colors.primaryPressed,
  },
  checkInButtonText: {
    fontSize: 16,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  outcomeBox: {
    borderRadius: theme.radii.control,
    borderWidth: 1,
    padding: 12,
    gap: 4,
  },
  outcomePresent: {
    backgroundColor: theme.colors.successSoft,
    borderColor: theme.colors.successBorder,
  },
  outcomeMismatch: {
    backgroundColor: theme.colors.dangerSoft,
    borderColor: theme.colors.dangerBorder,
  },
  outcomeError: {
    backgroundColor: theme.colors.warningSoft,
    borderColor: theme.colors.warningBorder,
  },
  outcomeTitle: {
    fontSize: 14,
    fontWeight: '800',
  },
  outcomeDetail: {
    fontSize: 13,
    lineHeight: 18,
    color: theme.colors.textPrimary,
  },
  outcomeSettingsBtn: {
    alignSelf: 'flex-start',
    marginTop: 4,
    backgroundColor: theme.colors.primary,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
  },
  outcomeSettingsText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  disabledButton: {
    height: theme.sizes.buttonHeight,
    borderRadius: theme.radii.control,
    backgroundColor: theme.colors.disabledBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  disabledButtonText: { fontSize: 16, fontWeight: '700', color: theme.colors.disabledText },
  phaseNote: { fontSize: 12, color: theme.colors.textMuted, textAlign: 'center' },
  statsRow: { flexDirection: 'row', gap: 12 },
  statCard: {
    flex: 1,
    backgroundColor: theme.colors.surface,
    borderRadius: theme.radii.card,
    borderWidth: 1,
    borderColor: theme.colors.border,
    padding: 16,
    ...theme.cardShadow,
  },
  statValue: {
    fontSize: 32,
    fontWeight: '800',
    color: theme.colors.success,
    fontVariant: ['tabular-nums'],
  },
  statLabel: { fontSize: 13, color: theme.colors.textSecondary, marginTop: 4, fontWeight: '500' },
  tableCard: {
    backgroundColor: theme.colors.surface,
    borderRadius: theme.radii.card,
    borderWidth: 1,
    borderColor: theme.colors.border,
    overflow: 'hidden',
    ...theme.cardShadow,
  },
  tableHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: theme.colors.surfaceSubtle,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  th: { fontSize: 13, fontWeight: '700', color: theme.colors.textSecondary },
  tableRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  subjName: { fontSize: 14, fontWeight: '700', color: theme.colors.textPrimary },
  subjCode: { fontSize: 12, color: theme.colors.textMuted, marginTop: 2 },
  colAttended: {
    width: 72,
    textAlign: 'center',
    fontSize: 14,
    color: theme.colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  colPct: { width: 56, textAlign: 'right' },
  pctText: { fontSize: 14, fontWeight: '800', fontVariant: ['tabular-nums'] },
  tableState: { padding: 20, alignItems: 'center', gap: 8 },
  emptyTitle: { fontSize: 15, fontWeight: '700', color: theme.colors.textPrimary },
  stateText: { fontSize: 13, color: theme.colors.textSecondary, textAlign: 'center' },
  errorText: { fontSize: 13, color: theme.colors.danger, textAlign: 'center', fontWeight: '500' },
  retryBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: theme.colors.primary,
  },
  retryText: { color: '#FFFFFF', fontSize: 13, fontWeight: '600' },
});
