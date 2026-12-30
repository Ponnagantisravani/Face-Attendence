import { NativeModules, PermissionsAndroid, Platform } from 'react-native';
import {
  DEFAULT_FACE_MODEL_VERSION,
  LivenessChallenge,
  pickRandomLivenessChallenge,
  validateEmbedding192,
} from './faceModelUtils';

export interface FaceCaptureResult {
  embedding: number[];
  livenessChallenge: LivenessChallenge;
  livenessPassed: boolean;
  modelVersion: string;
}

interface NativeFaceCaptureOptions {
  mode: 'enroll' | 'checkin';
  challenge: string;
  title: string;
  subtitle: string;
}

interface NativeFaceRecognition {
  startFaceCapture(options: NativeFaceCaptureOptions): Promise<{
    embedding: number[];
    livenessChallenge?: string;
    livenessPassed?: boolean;
    modelVersion?: string;
  }>;
}

const nativeFace: NativeFaceRecognition | undefined = NativeModules.FaceRecognition;

export class FaceCaptureError extends Error {
  code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = 'FaceCaptureError';
    this.code = code;
  }
}

async function ensureCameraPermission(): Promise<void> {
  if (Platform.OS !== 'android') {
    throw new FaceCaptureError(
      'On-device TFLite face capture is currently built for Android first.',
      'PLATFORM_UNSUPPORTED'
    );
  }

  const already = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.CAMERA);
  if (already) return;

  const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA, {
    title: 'Camera permission needed',
    message:
      'Attendance Test needs your front camera for on-device face verification. No photos are ever saved.',
    buttonPositive: 'Allow',
    buttonNegative: 'Cancel',
  });

  if (result === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) {
    throw new FaceCaptureError(
      'Camera permission is blocked. Open app Settings to allow camera access.',
      'CAMERA_PERMISSION_BLOCKED'
    );
  }
  if (result !== PermissionsAndroid.RESULTS.GRANTED) {
    throw new FaceCaptureError(
      'Camera permission was denied. Allow camera access to continue.',
      'CAMERA_PERMISSION_DENIED'
    );
  }
}

function normalizeError(err: unknown): FaceCaptureError {
  if (err instanceof FaceCaptureError) return err;
  const code = String((err as { code?: string })?.code || 'CAPTURE_FAILED');
  const message =
    err instanceof Error && err.message
      ? err.message
      : 'Could not complete face capture. Please try again.';
  return new FaceCaptureError(message, code);
}

export async function captureFaceForEnrollment(): Promise<FaceCaptureResult> {
  await ensureCameraPermission();
  if (!nativeFace) {
    throw new FaceCaptureError(
      'Native face recognition module is not available in this build.',
      'MODULE_UNAVAILABLE'
    );
  }

  try {
    const raw = await nativeFace.startFaceCapture({
      mode: 'enroll',
      challenge: 'ENROLL',
      title: 'Enroll your face',
      subtitle: 'Hold still and look straight at the camera. No photo is saved.',
    });

    const check = validateEmbedding192(raw.embedding);
    if (!check.valid) {
      throw new FaceCaptureError(
        check.error || 'Invalid face embedding generated.',
        'INVALID_EMBEDDING'
      );
    }

    return {
      embedding: raw.embedding,
      livenessChallenge: 'BLINK',
      livenessPassed: true,
      modelVersion: raw.modelVersion || DEFAULT_FACE_MODEL_VERSION,
    };
  } catch (err) {
    throw normalizeError(err);
  }
}

export async function captureFaceForCheckIn(subjectLabel?: string): Promise<FaceCaptureResult> {
  await ensureCameraPermission();
  if (!nativeFace) {
    throw new FaceCaptureError(
      'Native face recognition module is not available in this build.',
      'MODULE_UNAVAILABLE'
    );
  }

  const challenge = pickRandomLivenessChallenge();

  try {
    const raw = await nativeFace.startFaceCapture({
      mode: 'checkin',
      challenge,
      title: subjectLabel ? `Check in • ${subjectLabel}` : 'Face check-in',
      subtitle: 'Largest face only • Background blurred • No photo saved',
    });

    if (raw.livenessPassed !== true) {
      throw new FaceCaptureError(
        'Liveness check did not complete. Please retry.',
        'LIVENESS_FAILED'
      );
    }

    const check = validateEmbedding192(raw.embedding);
    if (!check.valid) {
      throw new FaceCaptureError(
        check.error || 'Invalid face embedding generated.',
        'INVALID_EMBEDDING'
      );
    }

    const resolvedChallenge =
      raw.livenessChallenge === 'TURN_LEFT' || raw.livenessChallenge === 'TURN_RIGHT'
        ? raw.livenessChallenge
        : 'BLINK';

    return {
      embedding: raw.embedding,
      livenessChallenge: resolvedChallenge,
      livenessPassed: true,
      modelVersion: raw.modelVersion || DEFAULT_FACE_MODEL_VERSION,
    };
  } catch (err) {
    throw normalizeError(err);
  }
}
