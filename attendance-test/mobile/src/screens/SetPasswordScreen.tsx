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
import { ApiError, apiSetPassword } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { theme } from '../theme/tokens';

export const SetPasswordScreen: React.FC = () => {
  const { user, signOut, refreshProfile } = useAuth();
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSave = async () => {
    const cleaned = newPassword.trim();
    const confirm = confirmPassword.trim();
    setErrorMsg(null);

    if (cleaned.length < 6) {
      setErrorMsg('Choose a password with at least 6 characters.');
      return;
    }
    if (cleaned !== confirm) {
      setErrorMsg('Passwords do not match. Please re-enter them.');
      return;
    }

    setBusy(true);
    try {
      await apiSetPassword(cleaned);
      await refreshProfile();
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === 'PASSWORD_SAME_AS_COMMON') {
          setErrorMsg('Choose your own password — it cannot be the common first-time password.');
        } else if (err.code === 'NETWORK_ERROR') {
          setErrorMsg('Could not reach the server. Check your internet connection and try again.');
        } else {
          setErrorMsg(err.message || 'Could not update password.');
        }
      } else {
        setErrorMsg('Could not update password. Please try again.');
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
            <Text style={styles.brandSubtitle}>Set Personal Password</Text>
          </View>
        </View>
        <Pressable style={styles.signOutBtn} onPress={signOut} disabled={busy}>
          <Text style={styles.signOutText}>Sign out</Text>
        </Pressable>
      </View>

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
          <View>
            <Text style={styles.pageTitle}>Create your own password</Text>
            <Text style={styles.subtitle}>
              {user?.fullName || 'Student'} • {user?.rollNumber || '—'}
            </Text>
          </View>

          <View style={styles.card}>
            <Text style={styles.cardDesc}>
              Your face is enrolled. Before you can mark attendance or start a session, replace the
              common first-time password with your own password (at least 6 characters).
            </Text>

            <View style={styles.fieldGroup}>
              <Text style={styles.label}>New Password</Text>
              <TextInput
                style={styles.input}
                value={newPassword}
                onChangeText={setNewPassword}
                placeholder="At least 6 characters"
                placeholderTextColor={theme.colors.textMuted}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                editable={!busy}
              />
            </View>

            <View style={styles.fieldGroup}>
              <Text style={styles.label}>Confirm New Password</Text>
              <TextInput
                style={styles.input}
                value={confirmPassword}
                onChangeText={setConfirmPassword}
                placeholder="Re-enter your new password"
                placeholderTextColor={theme.colors.textMuted}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                editable={!busy}
              />
            </View>

            {errorMsg ? (
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>{errorMsg}</Text>
              </View>
            ) : null}

            <Pressable
              style={({ pressed }) => [
                styles.primaryButton,
                pressed && styles.primaryButtonPressed,
                busy && styles.buttonDisabled,
              ]}
              onPress={handleSave}
              disabled={busy}
            >
              {busy ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <Text style={styles.primaryButtonText}>Save my password</Text>
              )}
            </Pressable>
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
  pageTitle: { fontSize: 26, fontWeight: '800', color: theme.colors.primaryDark },
  subtitle: { fontSize: 14, color: theme.colors.primary, fontWeight: '600', marginTop: 2 },
  card: {
    backgroundColor: theme.colors.surface,
    borderRadius: theme.radii.card,
    padding: theme.spacing.cardPadding,
    borderWidth: 1,
    borderColor: theme.colors.border,
    gap: theme.spacing.sectionGap,
    ...theme.cardShadow,
  },
  cardDesc: { fontSize: 14, color: theme.colors.textSecondary, lineHeight: 20 },
  fieldGroup: { gap: theme.spacing.tightGap },
  label: { fontSize: 14, fontWeight: '700', color: theme.colors.textPrimary },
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
  errorBox: {
    backgroundColor: theme.colors.dangerSoft,
    borderWidth: 1,
    borderColor: theme.colors.dangerBorder,
    borderRadius: theme.radii.control,
    padding: 12,
  },
  errorText: { fontSize: 14, color: theme.colors.danger, lineHeight: 20, fontWeight: '500' },
  primaryButton: {
    height: theme.sizes.buttonHeight,
    backgroundColor: theme.colors.primary,
    borderRadius: theme.radii.control,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButtonPressed: { backgroundColor: theme.colors.primaryPressed },
  buttonDisabled: { opacity: 0.6 },
  primaryButtonText: { color: '#FFFFFF', fontSize: 17, fontWeight: '700' },
});
