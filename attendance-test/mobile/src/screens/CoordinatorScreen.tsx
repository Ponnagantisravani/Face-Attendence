import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Linking,
  Modal,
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
  apiCloseSession,
  apiGetSessionDashboard,
  apiGetSubjects,
  apiStartSession,
} from '../api/client';
import {
  getBluetoothState,
  requestCoordinatorBlePermissions,
  startAdvertising,
  stopAdvertising,
  subscribeBleState,
} from '../ble/bleAttendance';
import { useAuth } from '../context/AuthContext';
import { theme } from '../theme/tokens';
import {
  ActiveSession,
  CoordinatorRosterItem,
  DisplayStatus,
  RoomCodeSlot,
  Subject,
} from '../types/api';

const SECTIONS = ['1', '2', '3', '4'] as const;

interface Props {
  onSwitchToStudentView: () => void;
}

function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function getStatusColors(status: DisplayStatus): { bg: string; text: string } {
  switch (status) {
    case 'Present':
      return { bg: theme.colors.successSoft, text: theme.colors.success };
    case 'Camera not opened':
      return { bg: theme.colors.warningSoft, text: theme.colors.warning };
    case 'Face mismatch':
    case 'Absent':
      return { bg: theme.colors.dangerSoft, text: theme.colors.danger };
    default:
      return { bg: theme.colors.neutralPillBg, text: theme.colors.neutralPillText };
  }
}

export const CoordinatorScreen: React.FC<Props> = ({ onSwitchToStudentView }) => {
  const { user, signOut } = useAuth();

  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [loadingSubjects, setLoadingSubjects] = useState(true);
  const [subjectsError, setSubjectsError] = useState<string | null>(null);
  const [subjectModalOpen, setSubjectModalOpen] = useState(false);

  const [selectedSection, setSelectedSection] = useState<string>('1');
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>('');
  const [isLab, setIsLab] = useState(false);

  const [activeSession, setActiveSession] = useState<ActiveSession | null>(null);
  const [counts, setCounts] = useState({
    total: 0,
    present: 0,
    absent: 0,
    cameraNotOpened: 0,
    faceMismatch: 0,
    notConnected: 0,
  });
  const [roster, setRoster] = useState<CoordinatorRosterItem[]>([]);
  const [nowMs, setNowMs] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  const [bleStatus, setBleStatus] = useState<
    'idle' | 'broadcasting' | 'bt_off' | 'permission_denied' | 'unsupported' | 'error'
  >('idle');
  const [bleBlocked, setBleBlocked] = useState(false);
  const [bleMessage, setBleMessage] = useState<string | null>(null);
  const [bleRetryTick, setBleRetryTick] = useState(0);

  const loadSubjects = useCallback(async () => {
    setLoadingSubjects(true);
    setSubjectsError(null);
    try {
      const { subjects: list } = await apiGetSubjects();
      setSubjects(list);
      if (list.length > 0 && !selectedSubjectId) {
        setSelectedSubjectId(list[0].id);
        setIsLab(list[0].is_lab);
      }
    } catch (err) {
      setSubjectsError(
        err instanceof ApiError && err.code === 'NETWORK_ERROR'
          ? 'Could not load subjects. Check your Wi-Fi connection and try again.'
          : 'Could not load subjects right now. Please try again.'
      );
    } finally {
      setLoadingSubjects(false);
    }
  }, [selectedSubjectId]);

  useEffect(() => {
    loadSubjects();
  }, [loadSubjects]);

  // 1-second timer tick while a session is active
  useEffect(() => {
    if (!activeSession || activeSession.status !== 'ACTIVE') return;

    const timer = setInterval(() => {
      const tick = Date.now();
      setNowMs(tick);

      const expiresMs = new Date(activeSession.codeExpiresAt).getTime();
      if (tick >= expiresMs) {
        setActiveSession(prev => (prev ? { ...prev, status: 'CLOSED' } : null));
        setInfoMessage('The 2-minute check-in window ended. Session is now closed.');
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [activeSession]);

  // Poll live counts & names ONLY (NO photos, NO override controls)
  useEffect(() => {
    if (!activeSession) return;

    let cancelled = false;
    const fetchCounts = async () => {
      try {
        const dash = await apiGetSessionDashboard(activeSession.id);
        if (!cancelled) {
          setCounts({
            total: dash.summary.totalEnrolled,
            present: dash.summary.presentCount,
            absent: dash.summary.absentCount,
            cameraNotOpened: dash.summary.cameraNotOpenedCount,
            faceMismatch: dash.summary.faceMismatchCount,
            notConnected: dash.summary.notConnectedCount,
          });
          setRoster(dash.roster || []);
        }
      } catch {
        // Keep last known counts if temporarily offline
      }
    };

    fetchCounts();
    if (activeSession.status !== 'ACTIVE') {
      return () => {
        cancelled = true;
      };
    }

    const poller = setInterval(fetchCounts, 4000);
    return () => {
      cancelled = true;
      clearInterval(poller);
    };
  }, [activeSession]);

  const selectedSubject = useMemo(
    () => subjects.find(s => s.id === selectedSubjectId) || null,
    [subjects, selectedSubjectId]
  );

  const currentSlotInfo = useMemo<{
    slot: RoomCodeSlot | null;
    slotNumber: number;
    totalSlots: number;
    nextRotationSec: number;
  }>(() => {
    const schedule = activeSession?.roomCodeSchedule || [];
    if (!activeSession || schedule.length === 0) {
      return { slot: null, slotNumber: 1, totalSlots: 1, nextRotationSec: 0 };
    }

    const found =
      schedule.find(item => {
        const from = new Date(item.validFrom).getTime();
        const until = new Date(item.validUntil).getTime();
        return nowMs >= from && nowMs < until;
      }) || schedule[schedule.length - 1];

    const untilMs = new Date(found.validUntil).getTime();
    return {
      slot: found,
      slotNumber: found.slot + 1,
      totalSlots: schedule.length,
      nextRotationSec: Math.max(0, Math.ceil((untilMs - nowMs) / 1000)),
    };
  }, [activeSession, nowMs]);

  const activeSessionId = activeSession?.id ?? null;
  const activeSessionSection = activeSession?.section ?? null;
  const activeSessionOpen = activeSession?.status === 'ACTIVE';
  const activeSlotUuid = currentSlotInfo.slot?.uuid ?? null;
  const activeSlotNumber = currentSlotInfo.slotNumber;

  // Listen for Bluetooth ON/OFF toggles so advertising auto-recovers or warns immediately
  useEffect(() => {
    return subscribeBleState(event => {
      if (event.state === 'POWERED_OFF') {
        setBleStatus('bt_off');
        setBleMessage('Bluetooth is turned off. Turn on Bluetooth so nearby students can detect this session.');
      } else if (event.state === 'POWERED_ON') {
        setBleRetryTick(t => t + 1);
      }
    });
  }, []);

  // Automatically advertise the current 30-second rotating UUID while session is ACTIVE
  useEffect(() => {
    if (!activeSessionOpen || !activeSessionId || !activeSessionSection || !activeSlotUuid) {
      stopAdvertising();
      if (!activeSessionOpen) {
        setBleStatus('idle');
        setBleMessage(null);
      }
      return;
    }

    let cancelled = false;
    async function syncAdvertise() {
      const perm = await requestCoordinatorBlePermissions();
      if (cancelled) return;
      if (!perm.granted) {
        setBleStatus('permission_denied');
        setBleBlocked(perm.blocked);
        setBleMessage('Allow Bluetooth advertising permission so students can detect this room code automatically.');
        return;
      }
      setBleBlocked(false);

      const bt = await getBluetoothState();
      if (cancelled) return;
      if (bt.state === 'UNSUPPORTED' || !bt.canAdvertise) {
        setBleStatus('unsupported');
        setBleMessage(
          bt.state === 'POWERED_OFF'
            ? 'Bluetooth is turned off. Turn on Bluetooth to broadcast the attendance code.'
            : 'This phone does not support Bluetooth LE advertising.'
        );
        if (bt.state === 'POWERED_OFF') {
          setBleStatus('bt_off');
        }
        return;
      }
      if (bt.state !== 'POWERED_ON') {
        setBleStatus('bt_off');
        setBleMessage('Bluetooth is turned off. Turn on Bluetooth to broadcast the attendance code.');
        return;
      }

      try {
        await startAdvertising({
          serviceUuid: activeSlotUuid!,
          section: activeSessionSection!,
          slotNumber: activeSlotNumber,
          sessionId: activeSessionId!,
        });
        if (!cancelled) {
          setBleStatus('broadcasting');
          setBleMessage(`Broadcasting Code ${activeSlotNumber} of ${currentSlotInfo.totalSlots} via Bluetooth`);
        }
      } catch (err: unknown) {
        if (cancelled) return;
        const code = (err as { code?: string })?.code;
        if (code === 'BLUETOOTH_OFF') {
          setBleStatus('bt_off');
          setBleMessage('Bluetooth is turned off. Turn on Bluetooth to broadcast the attendance code.');
        } else if (code === 'PERMISSION_DENIED') {
          setBleStatus('permission_denied');
          setBleMessage('Allow Bluetooth advertising permission to broadcast this session.');
        } else if (code === 'ADVERTISING_UNSUPPORTED') {
          setBleStatus('unsupported');
          setBleMessage('This phone does not support Bluetooth LE advertising.');
        } else {
          setBleStatus('error');
          setBleMessage(err instanceof Error ? err.message : 'Could not start Bluetooth broadcast.');
        }
      }
    }

    syncAdvertise();
    return () => {
      cancelled = true;
    };
  }, [
    activeSessionOpen,
    activeSessionId,
    activeSessionSection,
    activeSlotUuid,
    activeSlotNumber,
    currentSlotInfo.totalSlots,
    bleRetryTick,
  ]);

  // Always stop advertising on unmount
  useEffect(() => {
    return () => {
      stopAdvertising();
    };
  }, []);

  const handleSelectSubject = (subj: Subject) => {
    setSelectedSubjectId(subj.id);
    setIsLab(subj.is_lab);
    setSubjectModalOpen(false);
  };

  const handleStartSession = async () => {
    if (!selectedSubjectId) {
      setErrorMessage('Please pick a subject first.');
      return;
    }

    setBusy(true);
    setErrorMessage(null);
    setInfoMessage(null);
    try {
      const { session } = await apiStartSession({
        subjectId: selectedSubjectId,
        section: selectedSection,
        isLab,
      });
      setCounts({
        total: 0,
        present: 0,
        absent: 0,
        cameraNotOpened: 0,
        faceMismatch: 0,
        notConnected: 0,
      });
      setRoster([]);
      setNowMs(Date.now());
      setActiveSession(session);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'SECTION_SESSION_ACTIVE') {
        setErrorMessage(
          `Section ${selectedSection} already has an open session. Wait for it to finish or end it first.`
        );
      } else if (err instanceof ApiError && err.code === 'NETWORK_ERROR') {
        setErrorMessage('Could not reach the server. Check your Wi-Fi connection and try again.');
      } else {
        setErrorMessage(err instanceof Error ? err.message : 'Could not start the session.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleEndEarly = async () => {
    if (!activeSession) return;
    setBusy(true);
    setErrorMessage(null);
    await stopAdvertising();
    try {
      const { session } = await apiCloseSession(activeSession.id);
      setActiveSession(prev => (prev ? { ...prev, status: session.status } : null));
      setBleStatus('idle');
      setBleMessage(null);
      setInfoMessage(`Session for Section ${activeSession.section} has ended.`);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Could not end the session right now.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleResetToForm = () => {
    stopAdvertising();
    setActiveSession(null);
    setRoster([]);
    setBleStatus('idle');
    setBleMessage(null);
    setErrorMessage(null);
    setInfoMessage(null);
  };

  const handleSignOut = async () => {
    await stopAdvertising();
    await signOut();
  };

  const remainingMs = activeSession
    ? Math.max(0, new Date(activeSession.codeExpiresAt).getTime() - nowMs)
    : 0;
  const isOpen = activeSession?.status === 'ACTIVE';

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.brandHeader}>
        <View style={styles.brandLeft}>
          <Image
            source={require('../../assets/gvpcew-logo.png')}
            style={styles.brandLogo}
            accessibilityLabel="GVPCEW logo"
          />
          <View>
            <Text style={styles.brandTitle}>Attendance</Text>
            <Text style={styles.brandSubtitle}>Student coordinator portal</Text>
          </View>
        </View>
        <Pressable style={styles.signOutBtn} onPress={handleSignOut}>
          <Text style={styles.signOutText}>Sign out</Text>
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.container}>
        <View style={styles.introRow}>
          <View style={styles.flex}>
            <Text style={styles.pageTitle}>
              {activeSession ? `Section ${activeSession.section} live` : 'Attendance Session'}
            </Text>
            <Text style={styles.userMeta}>
              {user?.fullName} • {user?.rollNumber} • Own Section {user?.section || '3'}
            </Text>
          </View>
        </View>

        <Pressable style={styles.studentLink} onPress={onSwitchToStudentView}>
          <Text style={styles.studentLinkText}>
            {user?.faceEnrolled
              ? `My attendance (Section ${user?.section || '3'}) →`
              : `Enroll my face & check in (Section ${user?.section || '3'}) →`}
          </Text>
        </Pressable>

        {errorMessage ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{errorMessage}</Text>
          </View>
        ) : null}

        {infoMessage ? (
          <View style={styles.infoBox}>
            <Text style={styles.infoText}>{infoMessage}</Text>
          </View>
        ) : null}

        {!activeSession ? (
          <View style={styles.card}>
            <View>
              <Text style={styles.cardTitle}>Start attendance session</Text>
              <Text style={styles.cardDesc}>
                Theory lasts 1 hour; Lab lasts 3 hours. The check-in code stays open for 2 minutes.
              </Text>
            </View>

            <View style={styles.fieldGroup}>
              <Text style={styles.label}>Section</Text>
              <View style={styles.chipRow}>
                {SECTIONS.map(sec => {
                  const selected = selectedSection === sec;
                  return (
                    <Pressable
                      key={sec}
                      style={[styles.chip, selected && styles.chipSelected]}
                      onPress={() => setSelectedSection(sec)}
                    >
                      <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                        {sec}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={styles.fieldGroup}>
              <Text style={styles.label}>Subject</Text>
              {loadingSubjects ? (
                <View style={styles.stateWell}>
                  <ActivityIndicator color={theme.colors.primary} />
                  <Text style={styles.stateText}>Loading subjects...</Text>
                </View>
              ) : subjectsError ? (
                <View style={styles.errorStateWell}>
                  <Text style={styles.errorText}>{subjectsError}</Text>
                  <Pressable style={styles.retryButton} onPress={loadSubjects}>
                    <Text style={styles.retryText}>Try again</Text>
                  </Pressable>
                </View>
              ) : subjects.length === 0 ? (
                <View style={styles.stateWell}>
                  <Text style={styles.stateText}>No subjects are available right now.</Text>
                </View>
              ) : (
                <Pressable style={styles.dropdown} onPress={() => setSubjectModalOpen(true)}>
                  <View style={styles.flex}>
                    <Text style={styles.dropdownCode}>
                      {selectedSubject ? selectedSubject.code : 'Select subject'}
                    </Text>
                    {selectedSubject ? (
                      <Text style={styles.dropdownName} numberOfLines={1}>
                        {selectedSubject.name}
                      </Text>
                    ) : null}
                  </View>
                  <Text style={styles.dropdownChevron}>▾</Text>
                </Pressable>
              )}
            </View>

            <View style={styles.fieldGroup}>
              <Text style={styles.label}>Session type</Text>
              <View style={styles.segmentTrack}>
                <Pressable
                  style={[styles.segmentOption, !isLab && styles.segmentOptionActive]}
                  onPress={() => setIsLab(false)}
                >
                  <Text style={[styles.segmentText, !isLab && styles.segmentTextActive]}>
                    Theory • 1 hr
                  </Text>
                </Pressable>
                <Pressable
                  style={[styles.segmentOption, isLab && styles.segmentOptionActive]}
                  onPress={() => setIsLab(true)}
                >
                  <Text style={[styles.segmentText, isLab && styles.segmentTextActive]}>
                    Lab • 3 hrs
                  </Text>
                </Pressable>
              </View>
            </View>

            <Pressable
              style={({ pressed }) => [
                styles.primaryButton,
                pressed && styles.primaryButtonPressed,
                (busy || loadingSubjects || subjects.length === 0) && styles.buttonDisabled,
              ]}
              onPress={handleStartSession}
              disabled={busy || loadingSubjects || subjects.length === 0}
            >
              {busy ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <Text style={styles.primaryButtonText}>Start session</Text>
              )}
            </Pressable>
          </View>
        ) : (
          <View style={styles.activeGroup}>
            <View style={styles.card}>
              <View style={styles.countdownWell}>
                <Text style={styles.countdownLabel}>
                  {isOpen ? 'Check-in time left' : 'Session ended'}
                </Text>
                <Text style={styles.countdownValue}>
                  {isOpen ? formatCountdown(remainingMs) : '0:00'}
                </Text>
                <Text style={styles.codeMeta}>
                  {activeSession.subjectCode} •{' '}
                  {activeSession.sessionType === 'LAB' ? 'Lab (3 hrs)' : 'Theory (1 hr)'}
                </Text>
                <Text style={styles.codeMeta}>
                  Code {currentSlotInfo.slotNumber} of {currentSlotInfo.totalSlots}
                  {isOpen ? ` • rotates in ${currentSlotInfo.nextRotationSec}s` : ''}
                </Text>
                <Text style={styles.uuidText} selectable>
                  {currentSlotInfo.slot?.uuid || activeSession.roomCodeUuid || '—'}
                </Text>
              </View>

              {isOpen ? (
                <View
                  style={[
                    styles.bleBanner,
                    bleStatus === 'broadcasting'
                      ? styles.bleBannerOk
                      : bleStatus === 'idle'
                      ? styles.bleBannerNeutral
                      : styles.bleBannerWarn,
                  ]}
                >
                  <Text
                    style={[
                      styles.bleBannerText,
                      bleStatus === 'broadcasting'
                        ? { color: theme.colors.success }
                        : bleStatus === 'idle'
                        ? { color: theme.colors.textSecondary }
                        : { color: theme.colors.danger },
                    ]}
                  >
                    {bleStatus === 'broadcasting'
                      ? `● ${bleMessage || 'Broadcasting via Bluetooth'}`
                      : bleMessage || 'Starting Bluetooth broadcast...'}
                  </Text>
                  {(bleStatus === 'bt_off' ||
                    bleStatus === 'permission_denied' ||
                    bleStatus === 'error') ? (
                    <Pressable
                      style={styles.bleActionBtn}
                      onPress={() => {
                        if (bleStatus === 'permission_denied' && bleBlocked) {
                          Linking.openSettings().catch(() => {});
                        } else {
                          setBleRetryTick(t => t + 1);
                        }
                      }}
                    >
                      <Text style={styles.bleActionText}>
                        {bleStatus === 'permission_denied'
                          ? bleBlocked
                            ? 'Open Settings'
                            : 'Allow Permission'
                          : 'Retry Broadcast'}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : null}
            </View>

            <View style={styles.countsGrid}>
              <View style={styles.countCard}>
                <Text style={[styles.countNum, { color: theme.colors.success }]}>
                  {counts.present}
                </Text>
                <Text style={styles.countLabel}>Present</Text>
              </View>
              {isOpen ? (
                <>
                  <View style={styles.countCard}>
                    <Text style={[styles.countNum, { color: theme.colors.warning }]}>
                      {counts.cameraNotOpened}
                    </Text>
                    <Text style={styles.countLabel}>Camera closed</Text>
                  </View>
                  <View style={styles.countCard}>
                    <Text style={[styles.countNum, { color: theme.colors.danger }]}>
                      {counts.faceMismatch}
                    </Text>
                    <Text style={styles.countLabel}>Mismatch</Text>
                  </View>
                  <View style={styles.countCard}>
                    <Text style={[styles.countNum, { color: theme.colors.neutralPillText }]}>
                      {counts.notConnected}
                    </Text>
                    <Text style={styles.countLabel}>Not connected</Text>
                  </View>
                </>
              ) : (
                <View style={styles.countCard}>
                  <Text style={[styles.countNum, { color: theme.colors.danger }]}>
                    {counts.absent}
                  </Text>
                  <Text style={styles.countLabel}>Absent</Text>
                </View>
              )}
            </View>

            <View style={styles.card}>
              <Text style={styles.cardTitle}>
                Students ({counts.total || roster.length})
              </Text>
              <Text style={styles.cardDesc}>
                Live counts and names only. No photos are stored; only faculty can correct marks.
              </Text>

              {roster.length === 0 ? (
                <Text style={styles.stateText}>Loading section roster...</Text>
              ) : (
                <View style={styles.rosterList}>
                  {roster.map(item => {
                    const colors = getStatusColors(item.displayStatus);
                    return (
                      <View key={item.studentId} style={styles.rosterRow}>
                        <View style={styles.flex}>
                          <Text style={styles.rosterName}>{item.fullName}</Text>
                          <Text style={styles.rosterRoll}>{item.rollNumber}</Text>
                        </View>
                        <Text
                          style={[
                            styles.statusPill,
                            { backgroundColor: colors.bg, color: colors.text },
                          ]}
                        >
                          {item.displayStatus}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              )}
            </View>

            {isOpen ? (
              <Pressable
                style={({ pressed }) => [
                  styles.endButton,
                  pressed && styles.endButtonPressed,
                  busy && styles.buttonDisabled,
                ]}
                onPress={handleEndEarly}
                disabled={busy}
              >
                {busy ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <Text style={styles.endButtonText}>End session</Text>
                )}
              </Pressable>
            ) : (
              <Pressable
                style={({ pressed }) => [
                  styles.primaryButton,
                  pressed && styles.primaryButtonPressed,
                ]}
                onPress={handleResetToForm}
              >
                <Text style={styles.primaryButtonText}>Start another session</Text>
              </Pressable>
            )}
          </View>
        )}

        <Modal
          visible={subjectModalOpen}
          transparent
          animationType="fade"
          onRequestClose={() => setSubjectModalOpen(false)}
        >
          <Pressable style={styles.modalBackdrop} onPress={() => setSubjectModalOpen(false)}>
            <View style={styles.modalCard}>
              <Text style={styles.modalTitle}>Select subject</Text>
              {subjects.map(subj => {
                const selected = subj.id === selectedSubjectId;
                return (
                  <Pressable
                    key={subj.id}
                    style={[styles.modalItem, selected && styles.modalItemSelected]}
                    onPress={() => handleSelectSubject(subj)}
                  >
                    <View style={styles.flex}>
                      <Text
                        style={[
                          styles.modalItemCode,
                          selected && styles.modalItemCodeSelected,
                        ]}
                      >
                        {subj.code}
                      </Text>
                      <Text style={styles.modalItemName}>{subj.name}</Text>
                    </View>
                    <Text style={styles.modalTag}>{subj.is_lab ? 'Lab' : 'Theory'}</Text>
                  </Pressable>
                );
              })}
              <Pressable style={styles.modalCancel} onPress={() => setSubjectModalOpen(false)}>
                <Text style={styles.modalCancelText}>Close</Text>
              </Pressable>
            </View>
          </Pressable>
        </Modal>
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
  brandLogo: {
    width: 38,
    height: 38,
    borderRadius: 19,
  },
  brandBadge: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: theme.colors.gold,
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandBadgeText: { fontSize: 12, fontWeight: '800', color: theme.colors.primaryDark },
  brandTitle: { fontSize: 18, fontWeight: '700', color: '#FFFFFF' },
  brandSubtitle: { fontSize: 12, fontWeight: '600', color: theme.colors.gold },
  signOutBtn: {
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.3)',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: theme.radii.control,
  },
  signOutText: { fontSize: 12, fontWeight: '700', color: '#FFFFFF' },
  container: {
    flexGrow: 1,
    padding: theme.spacing.screenPadding,
    gap: theme.spacing.sectionGap,
  },
  introRow: { flexDirection: 'row', alignItems: 'center' },
  pageTitle: { fontSize: 24, fontWeight: '800', color: theme.colors.primaryDark },
  userMeta: { fontSize: 13, color: theme.colors.textSecondary, marginTop: 2 },
  studentLink: {
    alignSelf: 'flex-start',
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: theme.radii.pill,
    backgroundColor: theme.colors.primarySoft,
    borderWidth: 1,
    borderColor: theme.colors.primaryBorder,
  },
  studentLinkText: { fontSize: 13, fontWeight: '700', color: theme.colors.primaryDark },
  errorBox: {
    backgroundColor: theme.colors.dangerSoft,
    borderWidth: 1,
    borderColor: theme.colors.dangerBorder,
    borderRadius: theme.radii.control,
    padding: 12,
  },
  errorText: { color: theme.colors.danger, fontSize: 14, lineHeight: 20, fontWeight: '500' },
  infoBox: {
    backgroundColor: theme.colors.primarySoft,
    borderWidth: 1,
    borderColor: theme.colors.primaryBorder,
    borderRadius: theme.radii.control,
    padding: 12,
  },
  infoText: { color: theme.colors.primaryDark, fontSize: 14, lineHeight: 20, fontWeight: '500' },
  card: {
    backgroundColor: theme.colors.surface,
    borderRadius: theme.radii.card,
    padding: theme.spacing.cardPadding,
    borderWidth: 1,
    borderColor: theme.colors.border,
    gap: theme.spacing.sectionGap,
    ...theme.cardShadow,
  },
  activeGroup: { gap: theme.spacing.sectionGap },
  cardTitle: { fontSize: 19, fontWeight: '800', color: theme.colors.textPrimary },
  cardDesc: { fontSize: 13, color: theme.colors.textSecondary, marginTop: 4, lineHeight: 19 },
  fieldGroup: { gap: theme.spacing.tightGap },
  label: { fontSize: 14, fontWeight: '700', color: theme.colors.textPrimary },
  chipRow: { flexDirection: 'row', gap: 8 },
  chip: {
    flex: 1,
    height: 46,
    borderRadius: theme.radii.control,
    borderWidth: 1.5,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipSelected: { borderColor: theme.colors.primary, backgroundColor: theme.colors.primary },
  chipText: { fontSize: 16, fontWeight: '700', color: theme.colors.textPrimary },
  chipTextSelected: { color: '#FFFFFF' },
  stateWell: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 14,
    borderRadius: theme.radii.control,
    backgroundColor: theme.colors.bg,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  stateText: { fontSize: 14, color: theme.colors.textSecondary },
  errorStateWell: {
    gap: 8,
    padding: 14,
    borderRadius: theme.radii.control,
    backgroundColor: theme.colors.dangerSoft,
    borderWidth: 1,
    borderColor: theme.colors.dangerBorder,
  },
  retryButton: {
    alignSelf: 'flex-start',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: theme.colors.primary,
  },
  retryText: { color: '#FFFFFF', fontSize: 13, fontWeight: '600' },
  dropdown: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: theme.colors.inputBorder,
    borderRadius: theme.radii.control,
    backgroundColor: theme.colors.bg,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 8,
  },
  dropdownCode: { fontSize: 16, fontWeight: '700', color: theme.colors.textPrimary },
  dropdownName: { fontSize: 13, color: theme.colors.textSecondary, marginTop: 2 },
  dropdownChevron: { fontSize: 18, color: theme.colors.textSecondary },
  segmentTrack: {
    flexDirection: 'row',
    backgroundColor: theme.colors.bg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radii.control,
    padding: 4,
    gap: 4,
  },
  segmentOption: {
    flex: 1,
    height: 44,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentOptionActive: { backgroundColor: theme.colors.primary },
  segmentText: { fontSize: 14, fontWeight: '700', color: theme.colors.textSecondary },
  segmentTextActive: { color: '#FFFFFF' },
  primaryButton: {
    height: theme.sizes.buttonHeight,
    backgroundColor: theme.colors.primary,
    borderRadius: theme.radii.control,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButtonPressed: { backgroundColor: theme.colors.primaryPressed },
  primaryButtonText: { color: '#FFFFFF', fontSize: 17, fontWeight: '700' },
  endButton: {
    height: theme.sizes.buttonHeight,
    backgroundColor: theme.colors.danger,
    borderRadius: theme.radii.control,
    alignItems: 'center',
    justifyContent: 'center',
  },
  endButtonPressed: { backgroundColor: theme.colors.dangerPressed },
  endButtonText: { color: '#FFFFFF', fontSize: 17, fontWeight: '700' },
  buttonDisabled: { opacity: 0.6 },
  countdownWell: {
    alignItems: 'center',
    paddingVertical: 18,
    paddingHorizontal: 14,
    borderRadius: theme.radii.control,
    backgroundColor: theme.colors.primarySoft,
    borderWidth: 1,
    borderColor: theme.colors.primaryBorder,
    gap: 4,
  },
  countdownLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: theme.colors.primaryDark,
    textTransform: 'uppercase',
    letterSpacing: 0.8,
  },
  countdownValue: {
    fontSize: 52,
    fontWeight: '800',
    color: theme.colors.primaryDark,
    fontVariant: ['tabular-nums'],
    lineHeight: 60,
  },
  codeMeta: { fontSize: 13, fontWeight: '600', color: theme.colors.textSecondary },
  uuidText: {
    fontSize: 11,
    fontFamily: Platform.OS === 'android' ? 'monospace' : 'Courier',
    color: theme.colors.textSecondary,
    backgroundColor: theme.colors.surface,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.colors.border,
    marginTop: 4,
  },
  countsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  countCard: {
    flexGrow: 1,
    minWidth: '45%',
    backgroundColor: theme.colors.surface,
    borderRadius: theme.radii.card,
    borderWidth: 1,
    borderColor: theme.colors.border,
    padding: 14,
  },
  countNum: { fontSize: 28, fontWeight: '800', fontVariant: ['tabular-nums'] },
  countLabel: { fontSize: 13, color: theme.colors.textSecondary, marginTop: 2, fontWeight: '600' },
  rosterList: { gap: 8 },
  rosterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  rosterName: { fontSize: 15, fontWeight: '700', color: theme.colors.textPrimary },
  rosterRoll: { fontSize: 12, color: theme.colors.textSecondary, marginTop: 2 },
  statusPill: {
    fontSize: 12,
    fontWeight: '700',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: theme.radii.pill,
    overflow: 'hidden',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 20, 0.5)',
    justifyContent: 'center',
    padding: theme.spacing.screenPadding,
  },
  modalCard: {
    backgroundColor: theme.colors.surface,
    borderRadius: theme.radii.card,
    padding: theme.spacing.cardPadding,
    gap: 10,
  },
  modalTitle: { fontSize: 18, fontWeight: '800', color: theme.colors.textPrimary },
  modalItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 14,
    borderRadius: theme.radii.control,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.bg,
  },
  modalItemSelected: {
    borderColor: theme.colors.primary,
    backgroundColor: theme.colors.primarySoft,
  },
  modalItemCode: { fontSize: 15, fontWeight: '700', color: theme.colors.textPrimary },
  modalItemCodeSelected: { color: theme.colors.primaryDark },
  modalItemName: { fontSize: 13, color: theme.colors.textSecondary, marginTop: 2 },
  modalTag: {
    fontSize: 12,
    fontWeight: '700',
    color: theme.colors.primaryDark,
    backgroundColor: theme.colors.primarySoft,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: theme.radii.pill,
    overflow: 'hidden',
  },
  modalCancel: {
    height: 44,
    borderRadius: theme.radii.control,
    borderWidth: 1,
    borderColor: theme.colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  modalCancelText: { fontSize: 15, fontWeight: '600', color: theme.colors.textPrimary },
  bleBanner: {
    borderRadius: theme.radii.control,
    padding: 12,
    borderWidth: 1,
    gap: 8,
  },
  bleBannerOk: {
    backgroundColor: theme.colors.successSoft,
    borderColor: theme.colors.successBorder,
  },
  bleBannerWarn: {
    backgroundColor: theme.colors.dangerSoft,
    borderColor: theme.colors.dangerBorder,
  },
  bleBannerNeutral: {
    backgroundColor: theme.colors.neutralPillBg,
    borderColor: theme.colors.border,
  },
  bleBannerText: {
    fontSize: 13,
    fontWeight: '700',
    lineHeight: 18,
  },
  bleActionBtn: {
    alignSelf: 'flex-start',
    backgroundColor: theme.colors.primary,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
  },
  bleActionText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
});
