import { useEffect, useRef, useState } from 'react';
import {
  CameraMetricsSummary,
  dominantQuadrantDirection,
  hashString,
  LivenessDirection,
} from '../engine/anticheat';

interface CameraPanelProps {
  /** True while a solve timer is running on this device. */
  running: boolean;
  /** Called when the camera detects the solve finished (hands went still). */
  onAutoStop?: () => void;
  /** Receives cumulative motion metrics for the current solve, ~10x/sec. */
  onMetrics: (metrics: CameraMetricsSummary) => void;
  rankedDirection?: LivenessDirection;
  onLivenessPass?: () => void;
  onCameraUnavailable?: () => void;
  lockFacing?: boolean;
}

const ANALYZE_W = 160;
const ANALYZE_H = 120;
const SAMPLE_MS = 100;
const AUTO_STOP_STILL_MS = 900;
/** How long a passed liveness wave stays valid for the next solve. */
const LIVENESS_VALID_MS = 120000;
const LIVENESS_STREAK = 5;

const DIRECTION_ARROWS: Record<LivenessDirection, string> = {
  left: '←',
  right: '→',
  up: '↑',
  down: '↓',
};
const DIRECTIONS: LivenessDirection[] = ['left', 'right', 'up', 'down'];

function emptySummary(): CameraMetricsSummary {
  return {
    coverage: 0,
    longestStillGapMs: 0,
    samples: 0,
    durationMs: 0,
    darkRatio: 0,
    droppedFrames: 0,
  };
}

export function CameraPanel({ running, onAutoStop, onMetrics, rankedDirection, onLivenessPass, onCameraUnavailable, lockFacing }: CameraPanelProps) {
  const [enabled, setEnabled] = useState(true);
  const [retry, setRetry] = useState(0);
  const [facing, setFacing] = useState<'user' | 'environment'>('user');
  const [starting, setStarting] = useState(false);
  const [live, setLive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sensitivity, setSensitivity] = useState(55);
  const [autoStop, setAutoStop] = useState(!rankedDirection);
  const [motionPct, setMotionPct] = useState(0);
  const [liveSummary, setLiveSummary] = useState<CameraMetricsSummary>(emptySummary());
  const [challengeDir, setChallengeDir] = useState<LivenessDirection | null>(rankedDirection ?? null);
  const [lastPassAt, setLastPassAt] = useState(0);

  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const prevGrayRef = useRef<Float32Array | null>(null);
  const smoothMotionRef = useRef(0);
  const runningRef = useRef(running);
  const onMetricsRef = useRef(onMetrics);
  const onAutoStopRef = useRef(onAutoStop);
  const onLivenessPassRef = useRef(onLivenessPass);
  const onCameraUnavailableRef = useRef(onCameraUnavailable);
  const thresholdRef = useRef(0.02);
  const autoStopRef = useRef(autoStop);

  // Per-solve accumulators (reset when a solve starts)
  const runStartRef = useRef(0);
  const lastSampleAtRef = useRef(0);
  const totalRef = useRef(0);
  const activeRef = useRef(0);
  const darkRef = useRef(0);
  const droppedRef = useRef(0);
  const stillMsRef = useRef(0);
  const longestStillRef = useRef(0);
  const motionSeenRef = useRef(false);
  const autoStoppedRef = useRef(false);
  // Frame fingerprint / scene-variation accumulators
  const frameChainRef = useRef('');
  const prevFpRef = useRef<number | null>(null);
  const staticRef = useRef(0);
  const lumaMeanRef = useRef(0);
  const lumaM2Ref = useRef(0);
  const lumaCountRef = useRef(0);
  // Liveness challenge state
  const challengeRef = useRef<LivenessDirection | null>(null);
  const passStreakRef = useRef(0);
  const lastPassAtRef = useRef(0);
  const nextChallengeAtRef = useRef(0);
  const prevChallengeDirRef = useRef<LivenessDirection | null>(null);
  const runLivenessRef = useRef(false);

  runningRef.current = running;
  onMetricsRef.current = onMetrics;
  onAutoStopRef.current = onAutoStop;
  onLivenessPassRef.current = onLivenessPass;
  onCameraUnavailableRef.current = onCameraUnavailable;
  thresholdRef.current = Math.max(0.004, 0.04 - (sensitivity / 100) * 0.036);
  autoStopRef.current = autoStop;
  challengeRef.current = challengeDir;

  const summary = (): CameraMetricsSummary => {
    const total = totalRef.current;
    return {
      coverage: total > 0 ? activeRef.current / total : 0,
      longestStillGapMs: longestStillRef.current,
      samples: total,
      durationMs: runStartRef.current > 0 ? performance.now() - runStartRef.current : 0,
      darkRatio: total > 0 ? darkRef.current / total : 0,
      droppedFrames: droppedRef.current,
      frameHash: frameChainRef.current || null,
      lumaStd:
        lumaCountRef.current > 1
          ? Math.sqrt(Math.max(0, lumaM2Ref.current / lumaCountRef.current))
          : null,
      staticRatio: total > 0 ? staticRef.current / total : null,
      livenessPassed: runLivenessRef.current,
    };
  };

  const resetRun = () => {
    runStartRef.current = performance.now();
    lastSampleAtRef.current = performance.now();
    totalRef.current = 0;
    activeRef.current = 0;
    darkRef.current = 0;
    droppedRef.current = 0;
    stillMsRef.current = 0;
    longestStillRef.current = 0;
    motionSeenRef.current = false;
    autoStoppedRef.current = false;
    prevGrayRef.current = null;
    frameChainRef.current = '';
    prevFpRef.current = null;
    staticRef.current = 0;
    lumaMeanRef.current = 0;
    lumaM2Ref.current = 0;
    lumaCountRef.current = 0;
    runLivenessRef.current =
      lastPassAtRef.current > 0 &&
      performance.now() - lastPassAtRef.current <= LIVENESS_VALID_MS;
    setLiveSummary(emptySummary());
  };

  // Reset accumulators at solve start; publish final summary at solve end.
  const prevRunningRef = useRef(running);
  useEffect(() => {
    const was = prevRunningRef.current;
    prevRunningRef.current = running;
    if (running && !was) {
      resetRun();
      onMetricsRef.current(summary());
    } else if (!running && was) {
      onMetricsRef.current(summary());
      setLiveSummary(summary());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running]);

  // Camera stream lifecycle
  useEffect(() => {
    const resetLiveness = () => {
      passStreakRef.current = 0;
      lastPassAtRef.current = 0;
      nextChallengeAtRef.current = 0;
      setLastPassAt(0);
      setChallengeDir(rankedDirection ?? null);
    };
    resetLiveness();
    if (!enabled) {
      setLive(false);
      setStarting(false);
      return;
    }
    let cancelled = false;
    setLive(false);
    setStarting(true);
    setError(null);
    const unavailable = (message: string) => {
      resetLiveness();
      runLivenessRef.current = false;
      setError(message);
      setLive(false);
      onCameraUnavailableRef.current?.();
    };
    const onEnded = () => {
      if (!cancelled) unavailable('The camera disconnected. Start it again to continue.');
    };
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          unavailable(window.isSecureContext ? 'Camera access is unavailable in this browser.' : 'Camera access requires HTTPS or localhost.');
          return;
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        const tracks = stream.getVideoTracks();
        if (!tracks.some((track) => track.readyState === 'live')) {
          unavailable('No live camera feed was available. Try starting the camera again.');
          return;
        }
        for (const track of tracks) track.addEventListener('ended', onEnded, { once: true });
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
        }
        setLive(true);
      } catch (err) {
        if (cancelled) return;
        const name = err instanceof DOMException ? err.name : '';
        unavailable(
          name === 'NotAllowedError'
            ? 'Camera permission denied. Allow access in your browser settings.'
            : name === 'NotFoundError'
              ? 'No camera found on this device.'
              : 'Could not start the camera.'
        );
      } finally {
        if (!cancelled) setStarting(false);
      }
    })();

    return () => {
      cancelled = true;
      for (const track of streamRef.current?.getTracks() ?? []) {
        track.removeEventListener('ended', onEnded);
        track.stop();
      }
      if (videoRef.current) videoRef.current.srcObject = null;
      streamRef.current = null;
      prevGrayRef.current = null;
    };
  }, [enabled, facing, rankedDirection, retry]);

  useEffect(() => {
    if (live) void videoRef.current?.play().catch(() => undefined);
  }, [live, facing]);

  // Motion analysis loop (~10 fps on a downscaled grayscale frame)
  useEffect(() => {
    if (!enabled || !live) return;
    const timer = window.setInterval(() => {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (!video || !canvas || video.readyState < 2) return;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      let data: ImageData;
      try {
        ctx.drawImage(video, 0, 0, ANALYZE_W, ANALYZE_H);
        data = ctx.getImageData(0, 0, ANALYZE_W, ANALYZE_H);
      } catch {
        return;
      }
      const px = data.data;
      const n = ANALYZE_W * ANALYZE_H;
      const gray = new Float32Array(n);
      let lumaSum = 0;
      let fp = 2166136261;
      for (let i = 0; i < n; i++) {
        const o = i * 4;
        const luma = 0.299 * px[o] + 0.587 * px[o + 1] + 0.114 * px[o + 2];
        gray[i] = luma;
        lumaSum += luma;
        if (i % 16 === 0) fp = Math.imul(fp ^ (luma >> 4), 16777619) >>> 0;
      }
      const meanLuma = lumaSum / n;
      let rawMotion = 0;
      const energies = { tl: 0, tr: 0, bl: 0, br: 0 };
      const prev = prevGrayRef.current;
      if (prev) {
        let diff = 0;
        for (let i = 0; i < n; i++) {
          const d = Math.abs(gray[i] - prev[i]);
          diff += d;
          const x = i % ANALYZE_W;
          const y = (i / ANALYZE_W) | 0;
          if (y < ANALYZE_H / 2) {
            if (x < ANALYZE_W / 2) energies.tl += d;
            else energies.tr += d;
          } else if (x < ANALYZE_W / 2) energies.bl += d;
          else energies.br += d;
        }
        rawMotion = diff / n / 255;
      }
      prevGrayRef.current = gray;
      smoothMotionRef.current = smoothMotionRef.current * 0.55 + rawMotion * 0.45;
      setMotionPct(Math.min(100, Math.round(smoothMotionRef.current * 400)));

      const now = performance.now();
      if (!runningRef.current) {
        // Liveness challenge: prompt a directional wave while idle; a pass is
        // valid for the next solve started within LIVENESS_VALID_MS.
        if (!challengeRef.current) {
          if (rankedDirection) return;
          if (nextChallengeAtRef.current === 0) {
            nextChallengeAtRef.current = now + 1500;
          } else if (now >= nextChallengeAtRef.current) {
            const options = DIRECTIONS.filter((d) => d !== prevChallengeDirRef.current);
            const dir = options[Math.floor(Math.random() * options.length)];
            prevChallengeDirRef.current = dir;
            challengeRef.current = dir;
            passStreakRef.current = 0;
            setChallengeDir(dir);
          }
        } else {
          const direction = dominantQuadrantDirection(energies);
          const dir = facing === 'user' && direction === 'left' ? 'right'
            : facing === 'user' && direction === 'right' ? 'left' : direction;
          if (dir === challengeRef.current) {
            passStreakRef.current++;
            if (passStreakRef.current >= LIVENESS_STREAK) {
              lastPassAtRef.current = now;
              setLastPassAt(now);
              challengeRef.current = null;
              passStreakRef.current = 0;
              setChallengeDir(null);
              nextChallengeAtRef.current = now + LIVENESS_VALID_MS;
              onLivenessPassRef.current?.();
            }
          } else {
            passStreakRef.current = 0;
          }
        }
        return;
      }
      if (runStartRef.current === 0) resetRun();
      const gap = now - lastSampleAtRef.current;
      lastSampleAtRef.current = now;
      if (gap > SAMPLE_MS * 1.8) {
        droppedRef.current += Math.max(0, Math.round(gap / SAMPLE_MS) - 1);
      }
      const step = Math.min(Math.max(gap, SAMPLE_MS), 1000);
      totalRef.current++;
      if (meanLuma < 10) darkRef.current++;
      if (prevFpRef.current !== null && fp === prevFpRef.current) staticRef.current++;
      prevFpRef.current = fp;
      frameChainRef.current = hashString(
        `${frameChainRef.current}:${fp.toString(16)}:${totalRef.current}`
      );
      lumaCountRef.current++;
      const lumaDelta = meanLuma - lumaMeanRef.current;
      lumaMeanRef.current += lumaDelta / lumaCountRef.current;
      lumaM2Ref.current += lumaDelta * (meanLuma - lumaMeanRef.current);
      if (smoothMotionRef.current >= thresholdRef.current) {
        activeRef.current++;
        stillMsRef.current = 0;
        motionSeenRef.current = true;
      } else {
        stillMsRef.current += step;
        longestStillRef.current = Math.max(longestStillRef.current, stillMsRef.current);
      }
      const snap = summary();
      setLiveSummary(snap);
      onMetricsRef.current(snap);

      const runDuration = now - runStartRef.current;
      if (
        autoStopRef.current &&
        !autoStoppedRef.current &&
        motionSeenRef.current &&
        runDuration > AUTO_STOP_STILL_MS &&
        stillMsRef.current >= AUTO_STOP_STILL_MS
      ) {
        autoStoppedRef.current = true;
        onAutoStopRef.current?.();
      }
    }, SAMPLE_MS);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, live, facing, rankedDirection]);

  const statusText = error
    ? 'Camera error'
    : starting
      ? 'Starting…'
      : live
        ? running
          ? `Live · motion ${motionPct}%`
          : 'Live'
        : 'Off';

  return (
    <section className="camera-panel" aria-label="Camera input">
      <div className="camera-head">
        <span className="detail-label">Camera input</span>
        <span className="pill-tag mono">
          <span className={`cam-dot ${live ? 'on' : ''}`} aria-hidden="true" /> {statusText}
        </span>
      </div>

      <div className="camera-stage">
        <video
          ref={videoRef}
          className={`camera-video ${facing === 'user' ? 'mirror' : ''} ${live ? '' : 'hidden-video'}`}
          autoPlay
          playsInline
          muted
        />
        {live && challengeDir && !running && (
          <div className="camera-challenge mono">
            Wave on the {challengeDir} side of the preview {DIRECTION_ARROWS[challengeDir]}
          </div>
        )}
        {live &&
          !challengeDir &&
          !running &&
          lastPassAt > 0 &&
          performance.now() - lastPassAt <= LIVENESS_VALID_MS && (
            <div className="camera-live-ok mono">Live check passed</div>
          )}
        {!live && (
          <div className="camera-placeholder">
            {error ? <p>{error}</p> : <p>{starting ? 'Requesting camera…' : 'Camera is off.'}</p>}
            {!starting && (
              <button className="btn-sm primary" onClick={() => {
                if (enabled) setRetry((value) => value + 1);
                else setEnabled(true);
              }}>
                Start camera
              </button>
            )}
          </div>
        )}
        <canvas ref={canvasRef} width={ANALYZE_W} height={ANALYZE_H} hidden aria-hidden="true" />
      </div>

      <div className="camera-controls">
        <div className="row-gap-xs">
          <button
            className={`btn-sm ${facing === 'user' ? 'active-btn' : ''}`}
            disabled={lockFacing}
            onClick={() => setFacing('user')}
          >
            Front
          </button>
          <button
            className={`btn-sm ${facing === 'environment' ? 'active-btn' : ''}`}
            disabled={lockFacing}
            onClick={() => setFacing('environment')}
          >
            Back
          </button>
          {!rankedDirection && <button
            className="btn-sm"
            onClick={() => {
              setEnabled((v) => !v);
              if (enabled) setLive(false);
            }}
          >
            {enabled ? 'Stop camera' : 'Start camera'}
          </button>}
        </div>
        <label className="opt-item camera-sens">
          <span>Motion sensitivity</span>
          <input
            type="range"
            min={0}
            max={100}
            value={sensitivity}
            onChange={(e) => setSensitivity(Number(e.target.value))}
            aria-label="Motion sensitivity"
          />
        </label>
        {!rankedDirection && <label className="opt-item">
          <input
            type="checkbox"
            checked={autoStop}
            onChange={(e) => setAutoStop(e.target.checked)}
          />
          <span>Auto-stop when hands go still</span>
        </label>}
      </div>

      {liveSummary.samples > 0 && (
        <div className="camera-metrics mono">
          <span>coverage {Math.round(liveSummary.coverage * 100)}%</span>
          <span>longest still {(liveSummary.longestStillGapMs / 1000).toFixed(1)}s</span>
          <span>dark {Math.round(liveSummary.darkRatio * 100)}%</span>
          <span>samples {liveSummary.samples}</span>
          <span>liveness {liveSummary.livenessPassed ? 'passed' : 'missing'}</span>
        </div>
      )}

      <p className="muted camera-note">
        Video is analyzed on-device at 10 fps and never recorded or uploaded — only motion
        statistics are attached to your solves for anticheat. Wave on the prompted side
        before a solve to pass the liveness check.
      </p>
    </section>
  );
}
