/**
 * Development-only browser face recognition & real eye-blink detector powered by @vladmandic/face-api.
 * - Dynamically imported ONLY when `import.meta.env.DEV === true` so production builds never ship it.
 * - Uses SsdMobilenetv1 + full 68-point FaceLandmark68Net + FaceRecognitionNet (128-d) for reliable
 *   detection even in dim indoor lighting, with luminance auto-boost on an offscreen ML canvas.
 * - Selects ONLY the largest detected face, blurs all other faces & background on the preview canvas,
 *   keeps the center guide oval sharp and bright immediately, and never saves or uploads photos.
 */

interface Point2D {
  x: number;
  y: number;
}

export interface DetectedFaceBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LiveFrameAnalysis {
  faceCount: number;
  hasFace: boolean;
  largestBox: DetectedFaceBox | null;
  isLowLight: boolean;
  ear: number | null;
  embedding128: number[] | null;
}

type FaceApiModule = typeof import('@vladmandic/face-api');

let faceApiPromise: Promise<FaceApiModule> | null = null;
let reusableDetectCanvas: HTMLCanvasElement | null = null;

export async function ensureDemoFaceModelLoaded(): Promise<FaceApiModule> {
  if (!import.meta.env.DEV) {
    throw new Error('Browser demo face model is disabled outside development mode.');
  }

  if (!faceApiPromise) {
    faceApiPromise = (async () => {
      const faceapi = await import('@vladmandic/face-api');
      await Promise.all([
        faceapi.nets.ssdMobilenetv1.loadFromUri('/demo-models'),
        faceapi.nets.faceLandmark68Net.loadFromUri('/demo-models'),
        faceapi.nets.faceRecognitionNet.loadFromUri('/demo-models'),
      ]);
      return faceapi;
    })();
  }
  return faceApiPromise;
}

function dist(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Computes standard 6-point Eye Aspect Ratio (Soukupova & Cech):
 * EAR = (||p1 - p5|| + ||p2 - p4||) / (2 * ||p0 - p3||)
 */
function computeSingleEyeEar(pts: Point2D[]): number {
  if (pts.length < 6) return 0.3;
  const vertical1 = dist(pts[1], pts[5]);
  const vertical2 = dist(pts[2], pts[4]);
  const horizontal = dist(pts[0], pts[3]);
  if (horizontal <= 1e-4) return 0.3;
  return (vertical1 + vertical2) / (2.0 * horizontal);
}

function l2Normalize(vec: Float32Array | number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    sumSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(sumSq) || 1;
  const out = new Array<number>(vec.length);
  for (let i = 0; i < vec.length; i++) {
    out[i] = Number((vec[i] / norm).toFixed(6));
  }
  return out;
}

function getDetectCanvas(vw: number, vh: number): HTMLCanvasElement {
  if (!reusableDetectCanvas) {
    reusableDetectCanvas = document.createElement('canvas');
  }
  if (reusableDetectCanvas.width !== vw || reusableDetectCanvas.height !== vh) {
    reusableDetectCanvas.width = vw;
    reusableDetectCanvas.height = vh;
  }
  return reusableDetectCanvas;
}

function sampleMeanLuminance(ctx: CanvasRenderingContext2D, vw: number, vh: number): number {
  try {
    const data = ctx.getImageData(0, 0, vw, vh).data;
    const pixelStep = 32; // sample every 32nd pixel for minimal CPU cost
    const byteStep = pixelStep * 4;
    let sum = 0;
    let count = 0;
    for (let i = 0; i < data.length; i += byteStep) {
      sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      count++;
    }
    return count > 0 ? sum / count : 128;
  } catch {
    return 128;
  }
}

/**
 * Draws the live mirrored camera preview at 60 FPS with a softly blurred outer background
 * and a crisp, bright oval cutout (centered on the largest detected face, or a centered guide
 * oval before a face locks on so the center is ALWAYS clear and un-darkened).
 */
export function renderCameraPreviewFrame(
  video: HTMLVideoElement,
  previewCanvas: HTMLCanvasElement,
  largestBox: DetectedFaceBox | null,
  boostBrightness = false
): void {
  const vw = video.videoWidth || 640;
  const vh = video.videoHeight || 480;
  if (previewCanvas.width !== vw || previewCanvas.height !== vh) {
    previewCanvas.width = vw;
    previewCanvas.height = vh;
  }

  const ctx = previewCanvas.getContext('2d');
  if (!ctx) return;

  const brightFilter = boostBrightness ? ' brightness(1.25)' : '';

  ctx.save();
  // Mirror horizontally like a front selfie camera
  ctx.translate(vw, 0);
  ctx.scale(-1, 1);

  // 1. Draw softly blurred outer background (no darkening)
  ctx.filter = `blur(12px)${brightFilter}`;
  ctx.drawImage(video, 0, 0, vw, vh);

  // 2. Always keep a sharp oval cutout (tracks largest face, or centered guide oval while searching)
  const cx = largestBox ? largestBox.x + largestBox.width / 2 : vw / 2;
  const cy = largestBox ? largestBox.y + largestBox.height / 2 : vh / 2;
  const rx = largestBox ? largestBox.width * 0.68 : vw * 0.28;
  const ry = largestBox ? largestBox.height * 0.78 : vh * 0.38;

  ctx.save();
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  ctx.clip();
  ctx.filter = boostBrightness ? 'brightness(1.25)' : 'none';
  ctx.drawImage(video, 0, 0, vw, vh);
  ctx.restore();

  // Subtle gold guide ring (solid when locked on largest face, dashed while centering)
  ctx.filter = 'none';
  ctx.strokeStyle = '#E3C766';
  ctx.lineWidth = 3;
  ctx.setLineDash(largestBox ? [] : [10, 8]);
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  ctx.stroke();

  ctx.restore();
}

/**
 * Runs face detection (SsdMobilenetv1) + full 68 landmarks + 128-d descriptor on a reusable
 * offscreen canvas (with automatic low-light brightness/contrast boost), returning ONLY the
 * largest face's bounding box, EAR, and 128-d unit vector.
 */
export async function analyzeWebcamFrame(video: HTMLVideoElement): Promise<LiveFrameAnalysis> {
  const faceapi = await ensureDemoFaceModelLoaded();

  const vw = video.videoWidth || 640;
  const vh = video.videoHeight || 480;
  const detectCanvas = getDetectCanvas(vw, vh);
  const dCtx = detectCanvas.getContext('2d', { willReadFrequently: true });

  let meanLum = 128;
  if (dCtx) {
    dCtx.filter = 'none';
    dCtx.drawImage(video, 0, 0, vw, vh);
    meanLum = sampleMeanLuminance(dCtx, vw, vh);

    if (meanLum < 115) {
      dCtx.filter = 'brightness(1.38) contrast(1.15)';
      dCtx.drawImage(video, 0, 0, vw, vh);
      dCtx.filter = 'none';
    }
  }

  const isLowLight = meanLum < 105;

  const detections = await faceapi
    .detectAllFaces(detectCanvas, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.24 }))
    .withFaceLandmarks(false)
    .withFaceDescriptors();

  if (detections.length === 0) {
    return {
      faceCount: 0,
      hasFace: false,
      largestBox: null,
      isLowLight,
      ear: null,
      embedding128: null,
    };
  }

  // Pick strictly the largest face
  const sorted = [...detections].sort(
    (a, b) =>
      b.detection.box.width * b.detection.box.height -
      a.detection.box.width * a.detection.box.height
  );
  const largest = sorted[0];
  const box = largest.detection.box;
  const leftEye = largest.landmarks.getLeftEye();
  const rightEye = largest.landmarks.getRightEye();
  const ear = (computeSingleEyeEar(leftEye) + computeSingleEyeEar(rightEye)) / 2.0;

  return {
    faceCount: detections.length,
    hasFace: true,
    largestBox: {
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
    },
    isLowLight,
    ear,
    embedding128: l2Normalize(largest.descriptor),
  };
}

/**
 * Adaptive real-time Eye Aspect Ratio (EAR) blink detector tuned for full 68-point landmarks:
 * 1. Learns the user's open-eye EAR baseline across initial open-eye frames.
 * 2. Detects a clear dip when eyelids close followed by reopening.
 */
export class BlinkDetector {
  private openFrames = 0;
  private baselineEar = 0.27;
  private sawDip = false;
  private dipTimestamp = 0;
  public blinked = false;

  reset(): void {
    this.openFrames = 0;
    this.baselineEar = 0.27;
    this.sawDip = false;
    this.dipTimestamp = 0;
    this.blinked = false;
  }

  update(ear: number | null, now = Date.now()): { blinked: boolean; baseline: number; state: string } {
    if (this.blinked) {
      return { blinked: true, baseline: this.baselineEar, state: 'Blink verified' };
    }
    if (ear === null) {
      return { blinked: false, baseline: this.baselineEar, state: 'Center your face in the frame' };
    }

    // Step 1: Establish open-eye baseline (at least 2 frames with open eyes)
    if (this.openFrames < 2) {
      if (ear >= 0.20) {
        this.baselineEar = this.openFrames === 0 ? ear : this.baselineEar * 0.5 + ear * 0.5;
        this.openFrames++;
      }
      return { blinked: false, baseline: this.baselineEar, state: 'Look at the camera and blink naturally' };
    }

    const closeThreshold = Math.min(0.235, this.baselineEar * 0.83);
    const reopenThreshold = Math.max(closeThreshold + 0.015, this.baselineEar * 0.89);

    if (!this.sawDip) {
      if (ear < closeThreshold || this.baselineEar - ear >= 0.032) {
        this.sawDip = true;
        this.dipTimestamp = now;
        return { blinked: false, baseline: this.baselineEar, state: 'Eyes closed — open eyes to complete blink' };
      }
      // Gently adapt open-eye baseline
      this.baselineEar = this.baselineEar * 0.88 + ear * 0.12;
      return { blinked: false, baseline: this.baselineEar, state: 'Blink your eyes naturally to verify liveness' };
    }

    // Expire stale dip if eyes stayed closed > 1.8s
    if (now - this.dipTimestamp > 1800) {
      this.sawDip = false;
      return { blinked: false, baseline: this.baselineEar, state: 'Blink naturally once to verify' };
    }

    if (ear >= reopenThreshold) {
      this.blinked = true;
      return { blinked: true, baseline: this.baselineEar, state: 'Blink verified!' };
    }

    return { blinked: false, baseline: this.baselineEar, state: 'Opening eyes...' };
  }
}
