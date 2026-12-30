import type { SolveIntegrity } from './anticheat';

export type Penalty = 'OK' | '+2' | 'DNF';

export interface SolveRecord {
  id: string;
  timeMs: number; // raw elapsed ms
  penalty: Penalty;
  scramble: string;
  puzzle: string;
  timestamp: number;
  note?: string;
  integrity?: SolveIntegrity;
}

export function effectiveTimeMs(solve: SolveRecord): number {
  if (solve.penalty === 'DNF') return Infinity;
  return solve.timeMs + (solve.penalty === '+2' ? 2000 : 0);
}

export function formatTime(ms: number | null, precision: 2 | 3 = 2): string {
  if (ms === null || Number.isNaN(ms)) return '—';
  if (!Number.isFinite(ms)) return 'DNF';
  const clamped = Math.max(0, ms);
  const totalSeconds = clamped / 1000;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds - minutes * 60;
  const fixed = seconds.toFixed(precision);

  if (minutes > 0) {
    const padded = seconds < 10 ? `0${fixed}` : fixed;
    return `${minutes}:${padded}`;
  }
  return fixed;
}

export function formatSolveTime(solve: SolveRecord, precision: 2 | 3 = 2): string {
  if (solve.penalty === 'DNF') return 'DNF';
  const base = formatTime(effectiveTimeMs(solve), precision);
  return solve.penalty === '+2' ? `${base}+` : base;
}

// WCA Average of N: trims ceil(5% * N) best and worst (at least 1 each for N >= 5)
export function computeWcaAverage(solves: SolveRecord[], n: number): number | null {
  if (solves.length < n) return null;
  const slice = solves.slice(solves.length - n);
  const values = slice.map(effectiveTimeMs).sort((a, b) => a - b);

  if (n < 5) {
    // Mean of N (e.g. mo3)
    if (values.some((v) => !Number.isFinite(v))) return Infinity;
    const sum = values.reduce((acc, v) => acc + v, 0);
    return sum / n;
  }

  const trim = Math.max(1, Math.ceil(n * 0.05));
  const kept = values.slice(trim, n - trim);
  if (kept.some((v) => !Number.isFinite(v))) return Infinity;
  const sum = kept.reduce((acc, v) => acc + v, 0);
  return sum / kept.length;
}

export function computeBestAverage(solves: SolveRecord[], n: number): number | null {
  if (solves.length < n) return null;
  let best: number | null = null;
  for (let end = n; end <= solves.length; end++) {
    const windowSlice = solves.slice(end - n, end);
    const avg = computeWcaAverage(windowSlice, n);
    if (avg === null) continue;
    if (best === null || avg < best) {
      best = avg;
    }
  }
  return best;
}

export interface SessionStats {
  count: number;
  validCount: number;
  current: number | null;
  best: number | null;
  worst: number | null;
  mean: number | null;
  mo3: number | null;
  bestMo3: number | null;
  ao5: number | null;
  bestAo5: number | null;
  ao12: number | null;
  bestAo12: number | null;
  ao50: number | null;
  bestAo50: number | null;
  ao100: number | null;
  bestAo100: number | null;
}

export function computeSessionStats(solves: SolveRecord[]): SessionStats {
  const count = solves.length;
  const validValues = solves.map(effectiveTimeMs).filter((v) => Number.isFinite(v));
  const validCount = validValues.length;

  const current = count > 0 ? effectiveTimeMs(solves[count - 1]) : null;
  const best = validCount > 0 ? Math.min(...validValues) : null;
  const worst = validCount > 0 ? Math.max(...validValues) : null;
  const mean =
    validCount > 0 ? validValues.reduce((acc, v) => acc + v, 0) / validCount : null;

  return {
    count,
    validCount,
    current,
    best,
    worst,
    mean,
    mo3: computeWcaAverage(solves, 3),
    bestMo3: computeBestAverage(solves, 3),
    ao5: computeWcaAverage(solves, 5),
    bestAo5: computeBestAverage(solves, 5),
    ao12: computeWcaAverage(solves, 12),
    bestAo12: computeBestAverage(solves, 12),
    ao50: computeWcaAverage(solves, 50),
    bestAo50: computeBestAverage(solves, 50),
    ao100: computeWcaAverage(solves, 100),
    bestAo100: computeBestAverage(solves, 100),
  };
}

export function parseManualTimeInput(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  // Support "m:ss.cc" or "ss.cc" or raw digits like "1234" -> 12.34s
  if (trimmed.includes(':')) {
    const parts = trimmed.split(':');
    if (parts.length !== 2) return null;
    const mins = parseInt(parts[0], 10);
    const secs = parseFloat(parts[1]);
    if (Number.isNaN(mins) || Number.isNaN(secs) || mins < 0 || secs < 0) return null;
    return Math.round((mins * 60 + secs) * 1000);
  }

  if (trimmed.includes('.')) {
    const secs = parseFloat(trimmed);
    if (Number.isNaN(secs) || secs <= 0) return null;
    return Math.round(secs * 1000);
  }

  // Raw centiseconds digits (standard csTimer convention: 1245 -> 12.45s, 85 -> 0.85s)
  if (/^\d+$/.test(trimmed)) {
    const cs = parseInt(trimmed, 10);
    if (cs <= 0) return null;
    return cs * 10;
  }

  return null;
}
