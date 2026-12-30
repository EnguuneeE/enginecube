import { countMetrics } from './cube';
import { effectiveTimeMs, Penalty, SolveRecord } from './stats';

/**
 * Local anticheat: motion attestation from the camera plus a tamper-evident
 * hash chain over solve records. This cannot stop a determined cheater with
 * full control of the device, but it makes casual tampering and fake times
 * easy to spot, and gives online opponents verifiable attestations.
 */

export interface CameraMetricsSummary {
  /** Fraction of sampled frames during the solve with hand/cube motion. */
  coverage: number;
  /** Rolling hash of quantized frame fingerprints (v2 seals). */
  frameHash?: string | null;
  /** Standard deviation of frame brightness across samples. */
  lumaStd?: number | null;
  /** Fraction of samples whose frame fingerprint barely changed. */
  staticRatio?: number | null;
  /** Whether a directional liveness challenge was passed shortly before the solve. */
  livenessPassed?: boolean | null;
  /** Longest stretch without detected motion, in ms. */
  longestStillGapMs: number;
  /** Number of motion samples taken during the solve. */
  samples: number;
  /** Wall-clock duration covered by the samples, in ms. */
  durationMs: number;
  /** Fraction of samples that were near-black (camera covered/dark). */
  darkRatio: number;
  /** Estimated dropped analysis frames. */
  droppedFrames: number;
}

export interface SolveIntegrity {
  /** v1 = legacy FNV hash; v2 = SHA-256 with frame/liveness attestation. */
  v: 1 | 2;
  hash: string;
  prevHash: string;
  camera: boolean;
  coverage: number | null;
  longestStillGapMs: number | null;
  darkRatio: number | null;
  samples: number | null;
  droppedFrames: number | null;
  frameHash?: string | null;
  lumaStd?: number | null;
  staticRatio?: number | null;
  livenessPassed?: boolean | null;
}

export type LivenessDirection = 'left' | 'right' | 'up' | 'down';

export type AcVerdict = 'trusted' | 'review' | 'flagged';

export interface SolveAssessment {
  verdict: AcVerdict;
  riskScore: number;
  reasons: string[];
  chainOk: boolean;
  chainIssues: string[];
}

export const GENESIS_HASH = 'GENESIS';

function fnv1a(str: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
    hash ^= hash >>> 13;
  }
  return hash >>> 0;
}

/** Small deterministic 64-bit-style hash (two FNV passes) rendered as hex. */
export function hashString(input: string): string {
  const a = fnv1a(input, 0x811c9dc5).toString(16).padStart(8, '0');
  const b = fnv1a(input, 0x27d4eb2f).toString(16).padStart(8, '0');
  return a + b;
}

const r4 = (n: number) => Math.round(n * 10000) / 10000;
const r2 = (n: number) => Math.round(n * 100) / 100;

function firstPrimes(n: number): number[] {
  const primes: number[] = [];
  let candidate = 2;
  while (primes.length < n) {
    let prime = true;
    for (const p of primes) {
      if (p * p > candidate) break;
      if (candidate % p === 0) {
        prime = false;
        break;
      }
    }
    if (prime) primes.push(candidate);
    candidate++;
  }
  return primes;
}

const SHA256_PRIMES = firstPrimes(64);
const frac32 = (x: number) => Math.floor((x - Math.floor(x)) * 4294967296) >>> 0;
/** SHA-256 initial hash values: fractional parts of square roots of the first 8 primes. */
const SHA256_H0 = SHA256_PRIMES.slice(0, 8).map((p) => frac32(Math.sqrt(p)));
/** SHA-256 round constants: fractional parts of cube roots of the first 64 primes. */
const SHA256_K = SHA256_PRIMES.map((p) => frac32(Math.cbrt(p)));

/** Synchronous SHA-256 (UTF-8 input) returning lowercase hex — used for v2 seals. */
export function sha256Sync(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buffer = new Uint8Array(paddedLen);
  buffer.set(bytes);
  buffer[bytes.length] = 0x80;
  const view = new DataView(buffer.buffer);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 4294967296), false);

  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  const H = [...SHA256_H0];
  const w = new Uint32Array(64);

  for (let block = 0; block < paddedLen; block += 64) {
    for (let t = 0; t < 16; t++) w[t] = view.getUint32(block + t * 4, false);
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
      const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[t] + w[t]) | 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) | 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) | 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) | 0;
    }
    H[0] = (H[0] + a) | 0;
    H[1] = (H[1] + b) | 0;
    H[2] = (H[2] + c) | 0;
    H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0;
    H[5] = (H[5] + f) | 0;
    H[6] = (H[6] + g) | 0;
    H[7] = (H[7] + h) | 0;
  }
  return H.map((x) => (x >>> 0).toString(16).padStart(8, '0')).join('');
}

/**
 * Dominant motion direction from quadrant motion energies, or null when no
 * side dominates enough (used for the camera liveness challenge).
 */
export function dominantQuadrantDirection(
  energies: { tl: number; tr: number; bl: number; br: number },
  dominance = 0.62
): LivenessDirection | null {
  const total = energies.tl + energies.tr + energies.bl + energies.br;
  if (total <= 0) return null;
  const left = (energies.tl + energies.bl) / total;
  const right = (energies.tr + energies.br) / total;
  const up = (energies.tl + energies.tr) / total;
  const down = (energies.bl + energies.br) / total;
  const best: Array<[LivenessDirection, number]> = [
    ['left', left],
    ['right', right],
    ['up', up],
    ['down', down],
  ];
  best.sort((a, b) => b[1] - a[1]);
  return best[0][1] >= dominance ? best[0][0] : null;
}

export function serializeMetrics(metrics: CameraMetricsSummary | null): string {
  if (!metrics || metrics.samples === 0) return 'cam=0';
  const parts = [
    'cam=1',
    `cov=${r4(metrics.coverage)}`,
    `gap=${Math.round(metrics.longestStillGapMs)}`,
    `n=${metrics.samples}`,
    `dark=${r4(metrics.darkRatio)}`,
    `drop=${metrics.droppedFrames}`,
  ];
  // New attestation fields are included only when present, so legacy (v1)
  // metrics objects serialize exactly as they did when their seals were made.
  if (metrics.frameHash) parts.push(`fh=${metrics.frameHash}`);
  if (metrics.lumaStd != null) parts.push(`ls=${r2(metrics.lumaStd)}`);
  if (metrics.staticRatio != null) parts.push(`st=${r4(metrics.staticRatio)}`);
  if (metrics.livenessPassed != null) parts.push(`live=${metrics.livenessPassed ? 1 : 0}`);
  return parts.join('|');
}

export interface SealableSolve {
  timeMs: number;
  penalty: Penalty;
  scramble: string;
  puzzle: string;
  timestamp: number;
}

export function canonicalSolveString(
  prevHash: string,
  solve: SealableSolve,
  metrics: CameraMetricsSummary | null
): string {
  // Penalty is deliberately excluded: it is legitimately adjustable after the
  // solve (post-solve OK/+2/DNF bar), so sealing it would flag honest edits.
  void solve.penalty;
  return [
    prevHash,
    solve.timeMs,
    solve.scramble,
    solve.puzzle,
    solve.timestamp,
    serializeMetrics(metrics),
  ].join('|');
}

export function metricsFromIntegrity(integrity: SolveIntegrity): CameraMetricsSummary | null {
  if (!integrity.camera || integrity.samples === null) return null;
  return {
    coverage: integrity.coverage ?? 0,
    longestStillGapMs: integrity.longestStillGapMs ?? 0,
    samples: integrity.samples,
    durationMs: 0,
    darkRatio: integrity.darkRatio ?? 0,
    droppedFrames: integrity.droppedFrames ?? 0,
    ...(integrity.frameHash ? { frameHash: integrity.frameHash } : {}),
    ...(integrity.lumaStd != null ? { lumaStd: integrity.lumaStd } : {}),
    ...(integrity.staticRatio != null ? { staticRatio: integrity.staticRatio } : {}),
    ...(integrity.livenessPassed != null ? { livenessPassed: integrity.livenessPassed } : {}),
  };
}

export function sealSolve(
  solve: SealableSolve,
  prevHash: string,
  metrics: CameraMetricsSummary | null
): SolveIntegrity {
  const usable = metrics && metrics.samples > 0 ? metrics : null;
  return {
    v: 2,
    hash: sha256Sync(canonicalSolveString(prevHash, solve, usable)),
    prevHash,
    camera: usable !== null,
    coverage: usable ? r4(usable.coverage) : null,
    longestStillGapMs: usable ? Math.round(usable.longestStillGapMs) : null,
    darkRatio: usable ? r4(usable.darkRatio) : null,
    samples: usable ? usable.samples : null,
    droppedFrames: usable ? usable.droppedFrames : null,
    frameHash: usable?.frameHash ?? null,
    lumaStd: usable?.lumaStd != null ? r2(usable.lumaStd) : null,
    staticRatio: usable?.staticRatio != null ? r4(usable.staticRatio) : null,
    livenessPassed: usable?.livenessPassed ?? null,
  };
}

export function lastSealedHash(solves: SolveRecord[]): string {
  for (let i = solves.length - 1; i >= 0; i--) {
    if (solves[i].integrity) return solves[i].integrity!.hash;
  }
  return GENESIS_HASH;
}

export function estimateMoveCount(scramble: string): number {
  try {
    const htm = countMetrics(scramble.replace(/\n/g, ' ')).htm;
    if (htm > 0) return htm;
  } catch {
    // fall through to token count
  }
  return scramble.split(/\s+/).filter(Boolean).length;
}

function verdictForRisk(riskScore: number): AcVerdict {
  if (riskScore >= 50) return 'flagged';
  if (riskScore >= 25) return 'review';
  return 'trusted';
}

export interface AssessableSolve {
  timeMs: number;
  penalty: Penalty;
  scramble: string;
  puzzle: string;
}

/**
 * Heuristic risk assessment for a single solve. `metrics` is the camera
 * attestation captured during the solve (null when no camera was used).
 */
export function assessSolve(
  solve: AssessableSolve,
  metrics: CameraMetricsSummary | null
): SolveAssessment {
  const reasons: string[] = [];
  let risk = 0;

  if (solve.penalty === 'DNF') {
    return {
      verdict: 'review',
      riskScore: 10,
      reasons: ['DNF — excluded from pace checks'],
      chainOk: true,
      chainIssues: [],
    };
  }

  const effMs = effectiveTimeMs(solve as SolveRecord);
  const moves = estimateMoveCount(solve.scramble);
  if (moves >= 8 && Number.isFinite(effMs)) {
    if (effMs < moves * 55) {
      risk += 60;
      reasons.push(
        `Faster than physically plausible (${moves} moves in ${(effMs / 1000).toFixed(2)}s)`
      );
    } else if (effMs < moves * 80) {
      risk += 30;
      reasons.push('Extremely fast for the scramble length — worth a look');
    }
  }

  if (metrics && metrics.samples > 0) {
    if (metrics.darkRatio > 0.8) {
      risk += 50;
      reasons.push('Camera was covered or dark for most of the solve');
    } else if (metrics.darkRatio > 0.4) {
      risk += 20;
      reasons.push('Camera view was dark for much of the solve');
    }

    if (metrics.coverage < 0.3) {
      risk += 55;
      reasons.push('Almost no hand/cube motion detected during the solve');
    } else if (metrics.coverage < 0.45) {
      risk += 40;
      reasons.push('Very little hand/cube motion detected during the solve');
    } else if (metrics.coverage < 0.65) {
      risk += 25;
      reasons.push(`Motion coverage only ${Math.round(metrics.coverage * 100)}%`);
    }

    if (metrics.longestStillGapMs > 4000) {
      risk += 35;
      reasons.push(
        `Still for ${(metrics.longestStillGapMs / 1000).toFixed(1)}s mid-solve (pause or outside help?)`
      );
    } else if (metrics.longestStillGapMs > 2000) {
      risk += 18;
      reasons.push(`Still for ${(metrics.longestStillGapMs / 1000).toFixed(1)}s mid-solve`);
    }

    if (metrics.droppedFrames > Math.max(10, metrics.samples * 0.25)) {
      risk += 15;
      reasons.push('Many dropped camera frames (tab switch or freeze?)');
    }

    if (metrics.durationMs > 3000 && metrics.samples < 10) {
      risk += 15;
      reasons.push('Too few camera samples for a solve of this length');
    }

    if (metrics.livenessPassed === false) {
      risk += 30;
      reasons.push('No live-motion liveness check was passed before this solve');
    }

    if (metrics.staticRatio != null && metrics.staticRatio > 0.8 && metrics.coverage >= 0.5) {
      risk += 35;
      reasons.push('Camera frames barely changed despite claimed motion (shake or replay?)');
    }

    if (metrics.lumaStd != null && metrics.lumaStd < 1.5 && metrics.coverage >= 0.5) {
      risk += 20;
      reasons.push('Scene brightness never varied during the solve (possible artificial motion)');
    }
  } else {
    risk += 30;
    reasons.push('No camera attestation for this solve');
  }

  if (reasons.length === 0) reasons.push('Pace and camera attestation look normal');

  return { verdict: verdictForRisk(risk), riskScore: risk, reasons, chainOk: true, chainIssues: [] };
}

/** True when the last `window` valid times are suspiciously identical (metronome/bot). */
export function hasMetronomeTimes(times: number[]): boolean {
  const valid = times.filter((t) => Number.isFinite(t));
  if (valid.length < 4) return false;
  const window = valid.slice(-5);
  const mean = window.reduce((a, b) => a + b, 0) / window.length;
  if (mean <= 0) return false;
  const variance = window.reduce((acc, t) => acc + (t - mean) ** 2, 0) / window.length;
  const cv = Math.sqrt(variance) / mean;
  return cv < 0.012;
}

/**
 * Full-session assessment: per-solve heuristics, trailing metronome check,
 * and hash-chain verification. Keyed by solve id.
 */
export function assessSolves(solves: SolveRecord[]): Map<string, SolveAssessment> {
  const out = new Map<string, SolveAssessment>();
  let expectedPrev = GENESIS_HASH;
  const trailingTimes: number[] = [];

  for (const solve of solves) {
    const metrics = solve.integrity ? metricsFromIntegrity(solve.integrity) : null;
    const base = assessSolve(solve, metrics);
    const reasons = [...base.reasons];
    let risk = base.riskScore;

    const chainIssues: string[] = [];
    let chainOk = true;
    if (solve.integrity) {
      if (solve.integrity.prevHash !== expectedPrev) {
        chainIssues.push('Hash-chain link broken before this solve');
      }
      const canonical = canonicalSolveString(solve.integrity.prevHash, solve, metrics);
      const recomputed =
        solve.integrity.v === 2 ? sha256Sync(canonical) : hashString(canonical);
      if (recomputed !== solve.integrity.hash) {
        chainIssues.push('Integrity hash mismatch — record was altered');
      }
      expectedPrev = solve.integrity.hash;
      chainOk = chainIssues.length === 0;
      if (!chainOk) {
        risk += 60;
        reasons.push(...chainIssues);
      }
    }

    const eff = effectiveTimeMs(solve);
    if (Number.isFinite(eff) && solve.penalty !== 'DNF') {
      // Sudden jump far beyond the cuber's own recent level.
      if (trailingTimes.length >= 8) {
        const recent = [...trailingTimes.slice(-20)].sort((a, b) => a - b);
        const median = recent[Math.floor(recent.length / 2)];
        if (median > 0) {
          const ratio = eff / median;
          if (ratio <= 0.55) {
            risk += 50;
            reasons.push(
              `Far faster than your recent solves (median ${(median / 1000).toFixed(2)}s) — sudden jump`
            );
          } else if (ratio <= 0.65) {
            risk += 25;
            reasons.push('Much faster than your recent median — worth a look');
          }
        }
      }
      // Exact same effective time repeated again and again.
      const repeats = trailingTimes.filter((t) => t === eff).length;
      if (repeats >= 3) {
        risk += 20;
        reasons.push(`Exact same time recorded ${repeats + 1} times`);
      }
    }
    if (Number.isFinite(eff)) trailingTimes.push(eff);
    if (solve.penalty !== 'DNF' && hasMetronomeTimes(trailingTimes)) {
      risk += 25;
      reasons.push('Last solves are suspiciously identical (metronome pattern)');
    }

    out.set(solve.id, {
      verdict: chainOk ? verdictForRisk(risk) : 'flagged',
      riskScore: Math.min(100, risk),
      reasons,
      chainOk,
      chainIssues,
    });
  }
  return out;
}
