import React, { useEffect, useRef, useState } from 'react';
import {
  analyzeWebcamFrame,
  BlinkDetector,
  type DetectedFaceBox,
  ensureDemoFaceModelLoaded,
  renderCameraPreviewFrame,
} from '../utils/browserFaceModel';

const BOX_HOLD_MS = 900;
const ML_LOOP_INTERVAL_MS = 180;

interface Props {
  mode: 'enroll' | 'checkin';
  subjectLabel?: string;
  busy: boolean;
  error: string | null;
  onCancel?: () => void;
  onSubmitEmbedding: (params: {
    embedding: number[];
    consentAccepted: boolean;
    livenessChallenge: 'BLINK';
    livenessPassed: boolean;
  }) => void;
}

export const FaceCaptureModal: React.FC<Props> = ({
  mode,
  subjectLabel,
  busy,
  error,
  onCancel,
  onSubmitEmbedding,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const blinkDetectorRef = useRef(new BlinkDetector());
  const latestEmbeddingRef = useRef<number[] | null>(null);
  const lastDetectedBoxRef = useRef<DetectedFaceBox | null>(null);
  const lastDetectedAtRef = useRef(0);
  const isLowLightRef = useRef(false);

  const [statusPhase, setStatusPhase] = useState<'loading_camera' | 'ready' | 'camera_error'>(
    'loading_camera'
  );
  const [modelStatus, setModelStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [cameraErrorMsg, setCameraErrorMsg] = useState<string | null>(null);
  const [hasFace, setHasFace] = useState(false);
  const [faceCount, setFaceCount] = useState(0);
  const [isLowLight, setIsLowLight] = useState(false);
  const [blinkPassed, setBlinkPassed] = useState(mode === 'enroll');
  const [blinkInstruction, setBlinkInstruction] = useState(
    mode === 'enroll'
      ? 'Center your face clearly in the frame'
      : 'Look at the camera and blink naturally'
  );
  const [earDisplay, setEarDisplay] = useState<number | null>(null);
  const [consentChecked, setConsentChecked] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let rafId: number | null = null;
    let mlTimer: ReturnType<typeof setTimeout> | null = null;
    blinkDetectorRef.current.reset();
    latestEmbeddingRef.current = null;
    lastDetectedBoxRef.current = null;
    lastDetectedAtRef.current = 0;
    isLowLightRef.current = false;

    const startPreviewLoop = () => {
      const tick = () => {
        if (cancelled) return;
        const v = videoRef.current;
        const c = canvasRef.current;
        if (v && c && v.readyState >= 2) {
          const activeBox =
            lastDetectedBoxRef.current && Date.now() - lastDetectedAtRef.current <= BOX_HOLD_MS
              ? lastDetectedBoxRef.current
              : null;
          renderCameraPreviewFrame(v, c, activeBox, isLowLightRef.current);
        }
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    };

    const startMlLoop = () => {
      const runStep = async () => {
        if (cancelled) return;
        const v = videoRef.current;
        if (v && v.readyState >= 2) {
          try {
            const result = await analyzeWebcamFrame(v);
            if (!cancelled) {
              const now = Date.now();
              isLowLightRef.current = result.isLowLight;
              setIsLowLight(result.isLowLight);

              if (result.largestBox) {
                lastDetectedBoxRef.current = result.largestBox;
                lastDetectedAtRef.current = now;
              } else if (now - lastDetectedAtRef.current > BOX_HOLD_MS) {
                lastDetectedBoxRef.current = null;
              }

              setHasFace(result.hasFace);
              setFaceCount(result.faceCount);
              setEarDisplay(result.ear);
              if (result.embedding128) {
                latestEmbeddingRef.current = result.embedding128;
              }
              if (mode === 'checkin') {
                const blink = blinkDetectorRef.current.update(result.ear, now);
                setBlinkInstruction(blink.state);
                if (blink.blinked) {
                  setBlinkPassed(true);
                }
              }
            }
          } catch {
            // ignore transient frame error
          }
        }
        if (!cancelled) {
          mlTimer = setTimeout(runStep, ML_LOOP_INTERVAL_MS);
        }
      };

      runStep();
    };

    async function init() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setStatusPhase('camera_error');
        setCameraErrorMsg('Webcam access is not available in this browser.');
        return;
      }

      // Kick off model loading in parallel so the live camera preview opens immediately
      setModelStatus('loading');
      const modelPromise = ensureDemoFaceModelLoaded()
        .then(() => {
          if (!cancelled) setModelStatus('ready');
          return true;
        })
        .catch(() => {
          if (!cancelled) {
            setModelStatus('error');
            setLocalError('Failed to load browser face recognition model.');
          }
          return false;
        });

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach(t => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setStatusPhase('ready');
        startPreviewLoop();

        const loaded = await modelPromise;
        if (!cancelled && loaded) {
          startMlLoop();
        }
      } catch {
        if (!cancelled) {
          setStatusPhase('camera_error');
          setCameraErrorMsg(
            'Camera permission was denied or no webcam was detected. Please allow camera access in your browser address bar.'
          );
        }
      }
    }

    init();

    return () => {
      cancelled = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (mlTimer) clearTimeout(mlTimer);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(t => t.stop());
        streamRef.current = null;
      }
    };
  }, [mode]);

  const handleConfirm = () => {
    setLocalError(null);

    if (mode === 'enroll' && !consentChecked) {
      setLocalError('Please check the consent box before enrolling your face.');
      return;
    }

    if (modelStatus !== 'ready') {
      setLocalError('Face recognition model is still loading. Please wait a moment.');
      return;
    }

    if (!hasFace || !latestEmbeddingRef.current) {
      setLocalError('No face detected. Face the webcam in clear lighting.');
      return;
    }

    if (mode === 'checkin' && !blinkPassed) {
      setLocalError('Please blink naturally once to pass the liveness check.');
      return;
    }

    onSubmitEmbedding({
      embedding: latestEmbeddingRef.current,
      consentAccepted: mode === 'enroll' ? consentChecked : true,
      livenessChallenge: 'BLINK',
      livenessPassed: mode === 'enroll' ? true : blinkPassed,
    });
  };

  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <div style={{ fontSize: 17, fontWeight: 800, color: 'var(--green-dark)' }}>
            {mode === 'enroll'
              ? 'Enroll Demo Student Face'
              : `Face Check-In • ${subjectLabel || 'Session'}`}
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
            Largest face only • Background & other faces blurred • Zero photos saved
          </div>
        </div>
        {onCancel ? (
          <button
            type="button"
            className="modal-close"
            onClick={onCancel}
            aria-label="Close camera"
          >
            ×
          </button>
        ) : null}
      </div>

      <div className="camera-stage">
        <video
          ref={videoRef}
          width={640}
          height={480}
          playsInline
          muted
          autoPlay
          style={{
            position: 'fixed',
            left: -9999,
            top: 0,
            width: 640,
            height: 480,
            opacity: 0,
            pointerEvents: 'none',
          }}
        />

        {statusPhase === 'loading_camera' ? (
          <div className="camera-fallback-box">
            <div style={{ fontWeight: 700 }}>Starting webcam...</div>
            <div style={{ fontSize: 12, opacity: 0.8, marginTop: 4 }}>
              Allow camera access if prompted
            </div>
          </div>
        ) : statusPhase === 'camera_error' ? (
          <div className="camera-fallback-box">
            <div style={{ fontWeight: 700, marginBottom: 6 }}>Webcam unavailable</div>
            <div style={{ fontSize: 12, opacity: 0.85 }}>{cameraErrorMsg}</div>
          </div>
        ) : (
          <>
            <canvas
              ref={canvasRef}
              style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
            />
            {modelStatus === 'loading' ? (
              <div className="camera-status-pill">Loading face model...</div>
            ) : null}
          </>
        )}
      </div>

      {statusPhase === 'ready' ? (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            fontSize: 12,
            color: 'var(--text-secondary)',
          }}
        >
          <span>
            {modelStatus === 'loading'
              ? 'Loading face model...'
              : modelStatus === 'error'
              ? 'Face model unavailable'
              : hasFace
              ? faceCount > 1
                ? `Largest face selected (${faceCount - 1} other face blurred)`
                : '✓ Face detected in frame'
              : isLowLight
              ? 'Low light detected — boosting brightness...'
              : 'Waiting for face...'}
          </span>
          {earDisplay !== null ? (
            <span style={{ fontVariantNumeric: 'tabular-nums' }}>
              Eye openness (EAR): {earDisplay.toFixed(2)}
            </span>
          ) : null}
        </div>
      ) : null}

      {mode === 'checkin' ? (
        <div className={`liveness-banner ${blinkPassed ? 'ready' : ''}`}>
          <div>
            <strong>Blink check:</strong> {blinkInstruction}
          </div>
          <span
            className={`status-badge ${blinkPassed ? 'status-present' : 'status-camera'}`}
          >
            {blinkPassed ? 'Blink verified' : 'Waiting for blink'}
          </span>
        </div>
      ) : (
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={consentChecked}
            onChange={e => setConsentChecked(e.target.checked)}
          />
          <span>
            I consent to enrolling an encrypted 128-d demo face embedding. No photos are stored.
          </span>
        </label>
      )}

      {localError || error ? (
        <div className="error-banner" role="alert">
          {localError || error}
        </div>
      ) : null}

      <button
        type="button"
        className="btn-primary"
        disabled={
          busy ||
          statusPhase !== 'ready' ||
          modelStatus !== 'ready' ||
          !hasFace ||
          (mode === 'checkin' && !blinkPassed)
        }
        onClick={handleConfirm}
      >
        {busy
          ? 'Comparing on server...'
          : mode === 'enroll'
          ? 'Enroll Face (Save Encrypted Vector)'
          : 'Compare Face on Server & Check In'}
      </button>
    </div>
  );
};
