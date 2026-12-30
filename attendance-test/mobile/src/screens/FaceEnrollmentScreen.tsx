import React, { useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ApiError, apiEnrollFace } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { captureFaceForEnrollment, FaceCaptureError } from '../face/faceRecognition';
import { theme } from '../theme/tokens';

interface Props {
  onEnrolled?: () => void;
  onBackToCoordinator?: () => void;
}

export const FaceEnrollmentScreen: React.FC<Props> = ({ onEnrolled, onBackToCoordinator }) => {
  const { user, signOut, refreshProfile } = useAuth();
  const [consentAccepted, setConsentAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusLabel, setStatusLabel] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [permissionBlocked, setPermissionBlocked] = useState(false);

  const handleEnroll = async () => {
    setErrorMsg(null);
    setPermissionBlocked(false);

    if (!consentAccepted) {
      setErrorMsg('Please check the consent box before enrolling your face.');
      return;
    }

    setBusy(true);
    setStatusLabel('Opening front camera...');
    try {
      const captured = await captureFaceForEnrollment();
      setStatusLabel('Encrypting & saving your face template on server...');
      await apiEnrollFace({
        consentAccepted: true,
        embedding: captured.embedding,
        modelVersion: captured.modelVersion,
      });
      await refreshProfile();
      setStatusLabel(null);
      onEnrolled?.();
    } catch (err) {
      setStatusLabel(null);
      if (err instanceof FaceCaptureError) {
        if (err.code === 'CANCELLED') {
          setErrorMsg(null);
          return;
        }
        if (err.code === 'CAMERA_PERMISSION_BLOCKED') {
          setPermissionBlocked(true);
        }
        setErrorMsg(err.message);
      } else if (err instanceof ApiError) {
        if (err.code === 'NETWORK_ERROR') {
          setErrorMsg('Could not reach the server. Check your internet connection and try again.');
        } else {
          setErrorMsg(err.message || 'Face enrollment failed. Please try again.');
        }
      } else {
        setErrorMsg('Could not complete face enrollment. Please try again.');
      }
    } finally {
      setBusy(false);
    }
  };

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
            <Text style={styles.brandSubtitle}>First-Time Face Setup</Text>
          </View>
        </View>
        <Pressable style={styles.signOutBtn} onPress={signOut} disabled={busy}>
          <Text style={styles.signOutText}>Sign out</Text>
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.container}>
        {onBackToCoordinator ? (
          <Pressable style={styles.backLink} onPress={onBackToCoordinator} disabled={busy}>
            <Text style={styles.backLinkText}>← Back to Coordinator</Text>
          </Pressable>
        ) : null}

        <View>
          <Text style={styles.pageTitle}>Consent & Face Setup</Text>
          <Text style={styles.subtitle}>
            {user?.fullName || 'Student'} • {user?.rollNumber || '—'}
            {user?.section ? ` • Section ${user.section}` : ''}
          </Text>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>How your face data stays private</Text>

          <View style={styles.pointRow}>
            <Text style={styles.pointDot}>1</Text>
            <Text style={styles.pointText}>
              Your phone runs the TensorFlow Lite model (<Text style={styles.bold}>MobileFaceNet</Text>) on-device to turn your face into <Text style={styles.bold}>192 numbers</Text> (an embedding).
            </Text>
          </View>

          <View style={styles.pointRow}>
            <Text style={styles.pointDot}>2</Text>
            <Text style={styles.pointText}>
              <Text style={styles.bold}>No photos are ever saved</Text> on your phone or sent to the server. Only the encrypted 192-value vector is stored.
            </Text>
          </View>

          <View style={styles.pointRow}>
            <Text style={styles.pointDot}>3</Text>
            <Text style={styles.pointText}>
              Only the <Text style={styles.bold}>largest face</Text> in the camera is used; the background and any other faces are blurred.
            </Text>
          </View>

          <View style={styles.pointRow}>
            <Text style={styles.pointDot}>4</Text>
            <Text style={styles.pointText}>
              To change your enrolled face later, ask faculty to reset your face enrollment.
            </Text>
          </View>
        </View>

        <Pressable
          style={[styles.consentBox, consentAccepted && styles.consentBoxChecked]}
          onPress={() => {
            setConsentAccepted(prev => !prev);
            setErrorMsg(null);
          }}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: consentAccepted }}
          disabled={busy}
        >
          <View style={[styles.checkbox, consentAccepted && styles.checkboxChecked]}>
            {consentAccepted ? <Text style={styles.checkMark}>✓</Text> : null}
          </View>
          <Text style={styles.consentText}>
            I give consent to enroll an encrypted 192-value mathematical face template for classroom attendance verification. I understand no photos are stored.
          </Text>
        </Pressable>

        {errorMsg ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{errorMsg}</Text>
            {permissionBlocked ? (
              <Pressable
                style={styles.settingsBtn}
                onPress={() => Linking.openSettings().catch(() => {})}
              >
                <Text style={styles.settingsBtnText}>Open App Settings</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {statusLabel ? (
          <View style={styles.statusBox}>
            <ActivityIndicator color={theme.colors.primary} size="small" />
            <Text style={styles.statusText}>{statusLabel}</Text>
          </View>
        ) : null}

        <Pressable
          style={({ pressed }) => [
            styles.primaryButton,
            pressed && styles.primaryButtonPressed,
            (!consentAccepted || busy) && styles.buttonDisabled,
          ]}
          onPress={handleEnroll}
          disabled={!consentAccepted || busy}
        >
          {busy ? (
            <ActivityIndicator color="#FFFFFF" />
          ) : (
            <Text style={styles.primaryButtonText}>Open camera & enroll face</Text>
          )}
        </Pressable>

        <Text style={styles.tipText}>
          Tip: Face good indoor lighting, hold the phone at eye level, and keep only your face in front of the camera.
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: theme.colors.bg },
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
    gap: 12,
    ...theme.cardShadow,
  },
  cardTitle: { fontSize: 17, fontWeight: '800', color: theme.colors.textPrimary },
  pointRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  pointDot: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: theme.colors.primarySoft,
    color: theme.colors.primaryDark,
    fontWeight: '800',
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 24,
    overflow: 'hidden',
  },
  pointText: { flex: 1, fontSize: 14, lineHeight: 20, color: theme.colors.textSecondary },
  bold: { fontWeight: '700', color: theme.colors.textPrimary },
  consentBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    backgroundColor: theme.colors.surface,
    borderRadius: theme.radii.card,
    borderWidth: 1.5,
    borderColor: theme.colors.border,
    padding: 14,
  },
  consentBoxChecked: {
    borderColor: theme.colors.primary,
    backgroundColor: theme.colors.primarySoft,
  },
  checkbox: {
    width: 24,
    height: 24,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: theme.colors.inputBorder,
    backgroundColor: theme.colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
  },
  checkboxChecked: {
    backgroundColor: theme.colors.primary,
    borderColor: theme.colors.primary,
  },
  checkMark: { color: '#FFFFFF', fontSize: 15, fontWeight: '800' },
  consentText: { flex: 1, fontSize: 14, lineHeight: 20, color: theme.colors.textPrimary },
  errorBox: {
    backgroundColor: theme.colors.dangerSoft,
    borderWidth: 1,
    borderColor: theme.colors.dangerBorder,
    borderRadius: theme.radii.control,
    padding: 12,
    gap: 8,
  },
  errorText: { fontSize: 14, color: theme.colors.danger, lineHeight: 20, fontWeight: '500' },
  settingsBtn: {
    alignSelf: 'flex-start',
    backgroundColor: theme.colors.primary,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  settingsBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  statusBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: theme.colors.primarySoft,
    borderWidth: 1,
    borderColor: theme.colors.primaryBorder,
    borderRadius: theme.radii.control,
    padding: 12,
  },
  statusText: { flex: 1, fontSize: 14, color: theme.colors.primaryDark, fontWeight: '600' },
  primaryButton: {
    height: theme.sizes.buttonHeight,
    backgroundColor: theme.colors.primary,
    borderRadius: theme.radii.control,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButtonPressed: { backgroundColor: theme.colors.primaryPressed },
  buttonDisabled: { opacity: 0.55 },
  primaryButtonText: { color: '#FFFFFF', fontSize: 17, fontWeight: '700' },
  tipText: { fontSize: 13, color: theme.colors.textMuted, textAlign: 'center', lineHeight: 19 },
});
