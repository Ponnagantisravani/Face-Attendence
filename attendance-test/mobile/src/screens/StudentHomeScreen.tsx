import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ApiError, apiGetMyAttendanceStats } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { theme } from '../theme/tokens';
import { StudentAttendanceStats } from '../types/api';

interface Props {
  onBackToCoordinator?: () => void;
}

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

  const sectionLabel = user?.section ? `Section ${user.section}` : 'Section —';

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
          <Pressable style={styles.signOutBtn} onPress={signOut}>
            <Text style={styles.signOutText}>Sign out</Text>
          </Pressable>
        </View>
      </View>

      <ScrollView contentContainerStyle={styles.container}>
        {onBackToCoordinator ? (
          <Pressable style={styles.backLink} onPress={onBackToCoordinator}>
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
            <Text style={styles.sessionTitle}>Waiting for session</Text>
            <Text style={styles.sessionTag}>Phase 3</Text>
          </View>
          <Text style={styles.cardDesc}>
            When your coordinator starts attendance for {sectionLabel}, check-in opens here.
          </Text>
          <Pressable style={styles.disabledButton} disabled>
            <Text style={styles.disabledButtonText}>Open camera and check in</Text>
          </Pressable>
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
  sessionTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  sessionTitle: { fontSize: 17, fontWeight: '700', color: theme.colors.textPrimary },
  sessionTag: {
    fontSize: 11,
    fontWeight: '700',
    color: theme.colors.textMuted,
    backgroundColor: theme.colors.neutralPillBg,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: theme.radii.pill,
    overflow: 'hidden',
  },
  cardDesc: { fontSize: 14, color: theme.colors.textSecondary, lineHeight: 20 },
  disabledButton: {
    height: theme.sizes.buttonHeight,
    borderRadius: theme.radii.control,
    backgroundColor: theme.colors.disabledBg,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  disabledButtonText: { fontSize: 16, fontWeight: '700', color: theme.colors.disabledText },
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
