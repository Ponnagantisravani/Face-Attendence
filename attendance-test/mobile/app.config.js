export default {
  expo: {
    name: 'Attendance Test',
    slug: 'attendance-test',
    version: '1.3.0',
    orientation: 'portrait',
    scheme: 'attendancetest',
    userInterfaceStyle: 'light',
    newArchEnabled: false,
    plugins: [
      './plugins/withLocalCleartextTestConfig',
      './plugins/withBleAttendanceModule',
      './plugins/withFaceRecognitionModule',
      'expo-notifications',
      'expo-asset',
    ],
    android: {
      package: 'com.attendancetest.app',
      versionCode: 3,
      googleServicesFile: './google-services.json',
      permissions: [
        'android.permission.INTERNET',
        'android.permission.CAMERA',
        'android.permission.BLUETOOTH',
        'android.permission.BLUETOOTH_ADMIN',
        'android.permission.BLUETOOTH_SCAN',
        'android.permission.BLUETOOTH_ADVERTISE',
        'android.permission.BLUETOOTH_CONNECT',
        'android.permission.ACCESS_FINE_LOCATION',
        'android.permission.POST_NOTIFICATIONS',
      ],
    },
    extra: {
      apiUrl: process.env.EXPO_PUBLIC_API_URL || 'https://face-attendence-a1y2.onrender.com',
    },
  },
};
