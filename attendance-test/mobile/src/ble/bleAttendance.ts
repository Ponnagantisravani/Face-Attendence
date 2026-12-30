import {
  NativeEventEmitter,
  NativeModules,
  PermissionsAndroid,
  Platform,
} from 'react-native';

export type BluetoothPowerState = 'POWERED_ON' | 'POWERED_OFF' | 'UNSUPPORTED';

export interface BluetoothStatus {
  state: BluetoothPowerState;
  canAdvertise: boolean;
  sdkInt: number;
}

export interface BleBeaconEvent {
  roomCodeUuid: string;
  sessionId: string | null;
  section: string;
  slotNumber: number;
  rssi: number;
  detectedAt: number;
}

export interface BlePermissionResult {
  granted: boolean;
  blocked: boolean;
}

interface NativeBleAttendance {
  getBluetoothState(): Promise<BluetoothStatus>;
  startAdvertising(
    serviceUuid: string,
    section: string,
    slotNumber: number,
    sessionId: string
  ): Promise<{ serviceUuid: string; slotNumber: number; section: string }>;
  stopAdvertising(): Promise<boolean>;
  startScanning(targetSection: string | null): Promise<boolean>;
  stopScanning(): Promise<boolean>;
}

const nativeBle: NativeBleAttendance | undefined = NativeModules.BleAttendance;
const emitter = nativeBle ? new NativeEventEmitter(NativeModules.BleAttendance) : null;

export function isBleNativeAvailable(): boolean {
  return Platform.OS === 'android' && Boolean(nativeBle);
}

export async function requestCoordinatorBlePermissions(): Promise<BlePermissionResult> {
  if (Platform.OS !== 'android') {
    return { granted: false, blocked: false };
  }
  const sdkInt = typeof Platform.Version === 'number' ? Platform.Version : parseInt(String(Platform.Version), 10);
  if (sdkInt < 31) {
    return { granted: true, blocked: false };
  }

  const results = await PermissionsAndroid.requestMultiple([
    PermissionsAndroid.PERMISSIONS.BLUETOOTH_ADVERTISE,
    PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
  ]);
  const statuses = Object.values(results);
  const granted = statuses.every(s => s === PermissionsAndroid.RESULTS.GRANTED);
  const blocked = statuses.some(s => s === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN);
  return { granted, blocked };
}

export async function requestStudentBlePermissions(): Promise<BlePermissionResult> {
  if (Platform.OS !== 'android') {
    return { granted: false, blocked: false };
  }
  const sdkInt = typeof Platform.Version === 'number' ? Platform.Version : parseInt(String(Platform.Version), 10);
  const permissions =
    sdkInt >= 31
      ? [
          PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
          PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
        ]
      : [PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION];

  const results = await PermissionsAndroid.requestMultiple(permissions);
  const statuses = Object.values(results);
  const granted = statuses.every(s => s === PermissionsAndroid.RESULTS.GRANTED);
  const blocked = statuses.some(s => s === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN);
  return { granted, blocked };
}

export async function getBluetoothState(): Promise<BluetoothStatus> {
  if (!nativeBle) {
    return { state: 'UNSUPPORTED', canAdvertise: false, sdkInt: 0 };
  }
  return nativeBle.getBluetoothState();
}

export async function startAdvertising(params: {
  serviceUuid: string;
  section: string;
  slotNumber: number;
  sessionId: string;
}): Promise<{ serviceUuid: string; slotNumber: number; section: string }> {
  if (!nativeBle) {
    const err = new Error('Native Bluetooth module is not available in this build.');
    (err as Error & { code?: string }).code = 'ADVERTISING_UNSUPPORTED';
    throw err;
  }
  return nativeBle.startAdvertising(
    params.serviceUuid,
    params.section,
    params.slotNumber,
    params.sessionId
  );
}

export async function stopAdvertising(): Promise<void> {
  if (!nativeBle) return;
  try {
    await nativeBle.stopAdvertising();
  } catch {
    // ignore shutdown errors
  }
}

export async function startScanning(targetSection?: string | null): Promise<void> {
  if (!nativeBle) {
    const err = new Error('Native Bluetooth module is not available in this build.');
    (err as Error & { code?: string }).code = 'SCANNING_UNSUPPORTED';
    throw err;
  }
  await nativeBle.startScanning(targetSection ?? null);
}

export async function stopScanning(): Promise<void> {
  if (!nativeBle) return;
  try {
    await nativeBle.stopScanning();
  } catch {
    // ignore shutdown errors
  }
}

export function subscribeBleBeacons(cb: (event: BleBeaconEvent) => void): () => void {
  if (!emitter) return () => {};
  const sub = emitter.addListener('BleBeaconDetected', cb);
  return () => sub.remove();
}

export function subscribeBleState(cb: (event: { state: string }) => void): () => void {
  if (!emitter) return () => {};
  const sub = emitter.addListener('BleStateChanged', cb);
  return () => sub.remove();
}
