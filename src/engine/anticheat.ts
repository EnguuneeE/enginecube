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
  v: 1;
  hash: string;
  prevHash: string;
  camera: boolean;
  coverage: number | null;
  longestStillGapMs: number | null;
  darkRatio: number | null;
  samples: number | null;
  droppedFrames: number | null;
}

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

export function serializeMetrics(metrics: CameraMetricsSummary | null): string {
  if (!metrics || metrics.samples === 0) return 'cam=0';
  return [
    'cam=1',
    `cov=${r4(metrics.coverage)}`,
    `gap=${Math.round(metrics.longestStillGapMs)}`,
    `n=${metrics.samples}`,
    `dark=${r4(metrics.darkRatio)}`,
    `drop=${metrics.droppedFrames}`,
  ].join('|');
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
  };
}

export function sealSolve(
  solve: SealableSolve,
  prevHash: string,
  metrics: CameraMetricsSummary | null
): SolveIntegrity {
  const usable = metrics && metrics.samples > 0 ? metrics : null;
  return {
    v: 1,
    hash: hashString(canonicalSolveString(prevHash, solve, usable)),
    prevHash,
    camera: usable !== null,
    coverage: usable ? r4(usable.coverage) : null,
    longestStillGapMs: usable ? Math.round(usable.longestStillGapMs) : null,
    darkRatio: usable ? r4(usable.darkRatio) : null,
    samples: usable ? usable.samples : null,
    droppedFrames: usable ? usable.droppedFrames : null,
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
      const recomputed = hashString(
        canonicalSolveString(solve.integrity.prevHash, solve, metrics)
      );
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
