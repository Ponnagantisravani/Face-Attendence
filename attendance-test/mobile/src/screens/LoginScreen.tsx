import React, { useState } from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ApiError } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { theme } from '../theme/tokens';

const COLLEGE_NAME = process.env.EXPO_PUBLIC_COLLEGE_NAME || 'GVPCEW';

export const LoginScreen: React.FC = () => {
  const { signIn, deviceId, apiBaseUrl, updateApiBaseUrl } = useAuth();

  const [rollNumber, setRollNumber] = useState('');
  const [pin, setPin] = useState('');
  const [pinRequiredHint, setPinRequiredHint] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [showDevPanel, setShowDevPanel] = useState(false);
  const [urlDraft, setUrlDraft] = useState(apiBaseUrl);
  const [urlSavedNotice, setUrlSavedNotice] = useState<string | null>(null);

  const formatLoginError = (err: unknown): string => {
    if (err instanceof ApiError) {
      switch (err.code) {
        case 'ENROLLMENT_WINDOW_CLOSED':
          return err.message || 'The 15-minute enrollment window for your section is closed. Ask faculty to open it.';
        case 'FACULTY_COMMON_PASSWORD_FORBIDDEN':
          return 'Faculty accounts cannot use the common first-time password. Please use your faculty password.';
        case 'PASSWORD_CHANGE_REQUIRED':
          return 'Please set your personal password after face enrollment before continuing.';
        case 'PIN_REQUIRED':
          setPinRequiredHint(true);
          return 'Enter the first-time password (during an open enrollment window) to sign in on this phone.';
        case 'INVALID_PIN':
          return 'That password does not match. Please double-check and try again.';
        case 'DEVICE_MISMATCH':
          return 'This account is already linked to another phone. Please ask faculty to reset your device.';
        case 'RATE_LIMITED':
          return err.retryAfterSeconds
            ? `Too many failed attempts. Please wait ${err.retryAfterSeconds} seconds and try again.`
            : 'Too many failed attempts. Please wait a moment and try again.';
        case 'NETWORK_ERROR':
          return 'Could not connect to the server. Check your Wi-Fi and server settings below.';
        default:
          return err.message || 'Could not sign in. Please try again.';
      }
    }
    return 'Something went wrong while signing in. Please try again.';
  };

  const handleLogin = async () => {
    const cleanRoll = rollNumber.trim();
    if (!cleanRoll) {
      setErrorMessage('Please enter your roll number.');
      return;
    }

    setErrorMessage(null);
    setPinRequiredHint(false);
    setSubmitting(true);
    try {
      await signIn(cleanRoll, pin.trim() || undefined);
    } catch (err) {
      setErrorMessage(formatLoginError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveUrl = async () => {
    const saved = await updateApiBaseUrl(urlDraft);
    setUrlDraft(saved);
    setUrlSavedNotice('Server URL saved.');
    setTimeout(() => setUrlSavedNotice(null), 2500);
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.brandHeader}>
        <Image
          source={require('../../assets/gvpcew-logo.png')}
          style={styles.brandLogo}
          accessibilityLabel="GVPCEW logo"
        />
        <View>
          <Text style={styles.brandTitle}>Attendance</Text>
          <Text style={styles.brandSubtitle}>{COLLEGE_NAME} Campus Portal</Text>
        </View>
      </View>

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
          <View style={styles.mainContent}>
            <Text style={styles.title}>Sign in</Text>
            <Text style={styles.subtitle}>Use your college roll number to continue.</Text>

            <View style={styles.card}>
              <View style={styles.fieldGroup}>
                <Text style={styles.label}>Roll Number</Text>
                <TextInput
                  style={styles.input}
                  value={rollNumber}
                  onChangeText={setRollNumber}
                  placeholder="Enter your roll number"
                  placeholderTextColor={theme.colors.textMuted}
                  autoCapitalize="characters"
                  autoCorrect={false}
                  editable={!submitting}
                />
              </View>

              <View style={styles.fieldGroup}>
                <View style={styles.labelRow}>
                  <Text style={styles.label}>Password</Text>
                  <Text style={styles.labelTag}>reusable default password</Text>
                </View>
                <TextInput
                  style={[styles.input, pinRequiredHint && styles.inputHighlight]}
                  value={pin}
                  onChangeText={setPin}
                  placeholder="Enter your password"
                  placeholderTextColor={theme.colors.textMuted}
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!submitting}
                />
                <Text style={styles.helperText}>
                  First login on a new phone requires an open 15-minute enrollment window for your section. After that, you can sign in anytime on this bound phone.
                </Text>
              </View>

              {errorMessage ? (
                <View style={styles.errorBox}>
                  <Text style={styles.errorText}>{errorMessage}</Text>
                </View>
              ) : null}

              <Pressable
                style={({ pressed }) => [
                  styles.signInButton,
                  pressed && styles.signInButtonPressed,
                  submitting && styles.buttonDisabled,
                ]}
                onPress={handleLogin}
                disabled={submitting}
              >
                {submitting ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <Text style={styles.signInButtonText}>Sign In</Text>
                )}
              </Pressable>
            </View>
          </View>

          <View style={styles.footer}>
            <Pressable
              style={styles.settingsToggle}
              onPress={() => {
                setUrlDraft(apiBaseUrl);
                setShowDevPanel(prev => !prev);
              }}
            >
              <Text style={styles.settingsToggleText}>
                Server Settings {showDevPanel ? '▲' : '▾'}
              </Text>
            </Pressable>

            {showDevPanel ? (
              <View style={styles.settingsCard}>
                <Text style={styles.settingsLabel}>Server Address</Text>
                <TextInput
                  style={styles.settingsInput}
                  value={urlDraft}
                  onChangeText={setUrlDraft}
                  placeholder="https://face-attendence-a1y2.onrender.com"
                  placeholderTextColor={theme.colors.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <Pressable style={styles.settingsSaveButton} onPress={handleSaveUrl}>
                  <Text style={styles.settingsSaveText}>Save Address</Text>
                </Pressable>
                {urlSavedNotice ? <Text style={styles.settingsSaved}>{urlSavedNotice}</Text> : null}
                <Text style={styles.settingsMeta}>
                  Device ID: {deviceId ? `${deviceId.slice(0, 18)}...` : 'Setting up...'}
                </Text>
              </View>
            ) : null}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: theme.colors.bg },
  flex: { flex: 1 },
  brandHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: theme.colors.primaryDark,
    paddingHorizontal: theme.spacing.screenPadding,
    paddingVertical: 14,
  },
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
  brandBadgeText: {
    fontSize: 12,
    fontWeight: '800',
    color: theme.colors.primaryDark,
  },
  brandTitle: { fontSize: 18, fontWeight: '700', color: '#FFFFFF' },
  brandSubtitle: { fontSize: 12, fontWeight: '600', color: theme.colors.gold },
  container: {
    flexGrow: 1,
    justifyContent: 'space-between',
    padding: theme.spacing.screenPadding,
  },
  mainContent: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingVertical: 12,
  },
  title: { fontSize: 28, fontWeight: '800', color: theme.colors.primaryDark },
  subtitle: {
    fontSize: 15,
    color: theme.colors.textSecondary,
    marginTop: 4,
    marginBottom: 18,
  },
  card: {
    backgroundColor: theme.colors.surface,
    borderRadius: theme.radii.card,
    padding: theme.spacing.cardPadding,
    borderWidth: 1,
    borderColor: theme.colors.border,
    gap: theme.spacing.sectionGap,
    ...theme.cardShadow,
  },
  fieldGroup: { gap: theme.spacing.tightGap },
  labelRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  label: { fontSize: 15, fontWeight: '600', color: theme.colors.textPrimary },
  labelTag: {
    fontSize: 12,
    fontWeight: '700',
    color: theme.colors.primaryDark,
    backgroundColor: theme.colors.primarySoft,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: theme.radii.pill,
    overflow: 'hidden',
  },
  input: {
    height: theme.sizes.inputHeight,
    borderWidth: 1,
    borderColor: theme.colors.inputBorder,
    borderRadius: theme.radii.control,
    paddingHorizontal: 14,
    fontSize: 16,
    color: theme.colors.textPrimary,
    backgroundColor: theme.colors.bg,
  },
  inputHighlight: {
    borderColor: theme.colors.primary,
    borderWidth: 1.5,
    backgroundColor: theme.colors.primarySoft,
  },
  helperText: { fontSize: 13, color: theme.colors.textMuted, lineHeight: 18 },
  errorBox: {
    backgroundColor: theme.colors.dangerSoft,
    borderWidth: 1,
    borderColor: theme.colors.dangerBorder,
    borderRadius: theme.radii.control,
    padding: 12,
  },
  errorText: { color: theme.colors.danger, fontSize: 14, lineHeight: 20, fontWeight: '500' },
  signInButton: {
    height: theme.sizes.buttonHeight,
    backgroundColor: theme.colors.primary,
    borderRadius: theme.radii.control,
    alignItems: 'center',
    justifyContent: 'center',
  },
  signInButtonPressed: { backgroundColor: theme.colors.primaryPressed },
  buttonDisabled: { opacity: 0.65 },
  signInButtonText: { color: '#FFFFFF', fontSize: 17, fontWeight: '700' },
  footer: { alignItems: 'center', paddingTop: 14 },
  settingsToggle: { paddingVertical: 8, paddingHorizontal: 12 },
  settingsToggleText: { fontSize: 13, fontWeight: '600', color: theme.colors.textMuted },
  settingsCard: {
    width: '100%',
    marginTop: 8,
    padding: 14,
    borderRadius: theme.radii.control,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
    gap: 8,
  },
  settingsLabel: { fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary },
  settingsInput: {
    height: 42,
    borderWidth: 1,
    borderColor: theme.colors.inputBorder,
    borderRadius: 8,
    paddingHorizontal: 10,
    fontSize: 14,
    color: theme.colors.textPrimary,
    backgroundColor: theme.colors.bg,
  },
  settingsSaveButton: {
    height: 38,
    borderRadius: 8,
    backgroundColor: theme.colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  settingsSaveText: { color: '#FFFFFF', fontSize: 13, fontWeight: '600' },
  settingsSaved: { fontSize: 12, color: theme.colors.success, fontWeight: '600' },
  settingsMeta: { fontSize: 12, color: theme.colors.textMuted },
});
