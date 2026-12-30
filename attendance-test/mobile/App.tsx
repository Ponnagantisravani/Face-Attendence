import React, { useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { AuthProvider, useAuth } from './src/context/AuthContext';
import { theme } from './src/theme/tokens';
import { LoginScreen } from './src/screens/LoginScreen';
import { CoordinatorScreen } from './src/screens/CoordinatorScreen';
import { StudentHomeScreen } from './src/screens/StudentHomeScreen';
import { FaceEnrollmentScreen } from './src/screens/FaceEnrollmentScreen';
import { SetPasswordScreen } from './src/screens/SetPasswordScreen';

type RootStackParamList = {
  Login: undefined;
  FaceEnroll: undefined;
  SetPassword: undefined;
  Coordinator: undefined;
  StudentHome: undefined;
};

const Stack = createNativeStackNavigator<RootStackParamList>();

function AppNavigator() {
  const { user, loading } = useAuth();
  const [coordinatorInStudentMode, setCoordinatorInStudentMode] = useState(false);

  if (loading) {
    return (
      <View style={styles.loading}>
        <ActivityIndicator size="large" color={theme.colors.primary} />
      </View>
    );
  }

  const isFaculty =
    Boolean(user) && (user!.role === 'faculty' || Boolean(user!.roles?.includes('faculty')));
  const isCoordinator =
    Boolean(user) && (user!.role === 'coordinator' || Boolean(user!.roles?.includes('coordinator')));
  const needsFaceEnrollment = Boolean(user) && !user!.faceEnrolled;
  const needsPasswordChange = Boolean(user) && !isFaculty && Boolean(user!.mustChangePassword);

  return (
    <NavigationContainer>
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        {!user ? (
          <Stack.Screen name="Login" component={LoginScreen} />
        ) : !isFaculty && needsFaceEnrollment ? (
          <Stack.Screen name="FaceEnroll">
            {() => <FaceEnrollmentScreen />}
          </Stack.Screen>
        ) : !isFaculty && needsPasswordChange ? (
          <Stack.Screen name="SetPassword" component={SetPasswordScreen} />
        ) : isCoordinator && !coordinatorInStudentMode ? (
          <Stack.Screen name="Coordinator">
            {() => (
              <CoordinatorScreen
                onSwitchToStudentView={() => setCoordinatorInStudentMode(true)}
              />
            )}
          </Stack.Screen>
        ) : needsFaceEnrollment ? (
          <Stack.Screen name="FaceEnroll">
            {() => (
              <FaceEnrollmentScreen
                onBackToCoordinator={
                  isCoordinator ? () => setCoordinatorInStudentMode(false) : undefined
                }
              />
            )}
          </Stack.Screen>
        ) : (
          <Stack.Screen name="StudentHome">
            {() => (
              <StudentHomeScreen
                onBackToCoordinator={
                  isCoordinator
                    ? () => setCoordinatorInStudentMode(false)
                    : undefined
                }
              />
            )}
          </Stack.Screen>
        )}
      </Stack.Navigator>
    </NavigationContainer>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <AuthProvider>
        <StatusBar style="auto" />
        <AppNavigator />
      </AuthProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  loading: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: theme.colors.bg,
  },
});
