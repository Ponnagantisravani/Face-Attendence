export default {
  expo: {
    name: 'Attendance Test',
    slug: 'attendance-test',
    version: '1.0.0',
    orientation: 'portrait',
    scheme: 'attendancetest',
    userInterfaceStyle: 'light',
    newArchEnabled: false,
    plugins: ['./plugins/withLocalCleartextTestConfig'],
    android: {
      package: 'com.attendancetest.app',
      permissions: [
        'android.permission.INTERNET',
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
      apiUrl: process.env.EXPO_PUBLIC_API_URL || 'http://10.100.13.124:4000',
    },
  },
};
