import type { CameraMetricsSummary } from './anticheat';
import { PuzzleId } from './scramble';
import {
  computeWcaAverage,
  effectiveTimeMs,
  Penalty,
  SolveRecord,
} from './stats';

export type DuelMode = 'ai' | 'local' | 'online';
export type DuelWinner = 'player' | 'opponent' | 'draw';
export type DifficultyId = 'club' | 'contender' | 'pro' | 'champion';

export interface DuelRoundRecord {
  round: number;
  scramble: string;
  playerMs: number | null;
  playerPenalty: Penalty;
  opponentMs: number | null;
  opponentPenalty: Penalty;
  winner: DuelWinner;
  /** Camera motion attestation for this side's solve, when a camera was used. */
  playerMetrics?: CameraMetricsSummary | null;
  opponentMetrics?: CameraMetricsSummary | null;
  /** Protocol notes (e.g. online commitment mismatch). */
  note?: string;
}

export interface DuelMatchRecord {
  id: string;
  mode: DuelMode;
  playerName: string;
  opponentName: string;
  puzzle: PuzzleId;
  formatWinsNeeded: number;
  playerWins: number;
  opponentWins: number;
  winner: Exclude<DuelWinner, 'draw'>;
  rounds: DuelRoundRecord[];
  startedAt: number;
  finishedAt: number;
  forfeited?: boolean;
}

export interface Difficulty {
  id: DifficultyId;
  label: string;
  persona: string;
  title: string;
  /** Opponent average target as a multiple of the baseline (your pace). */
  multiplier: number;
  /** Standard deviation of the per-solve factor, as a fraction of the mean. */
  variance: number;
  dnfChance: number;
  blurb: string;
}

export const DIFFICULTIES: Difficulty[] = [
  {
    id: 'club',
    label: 'Club',
    persona: 'Nova',
    title: 'Club Cuber',
    multiplier: 1.35,
    variance: 0.16,
    dnfChance: 0.04,
    blurb: 'Warm-up pace — about 35% slower than your average.',
  },
  {
    id: 'contender',
    label: 'Contender',
    persona: 'Riley',
    title: 'Contender',
    multiplier: 1.1,
    variance: 0.13,
    dnfChance: 0.03,
    blurb: 'A fair fight — slightly slower than your average.',
  },
  {
    id: 'pro',
    label: 'Pro',
    persona: 'Alex',
    title: 'Pro',
    multiplier: 0.88,
    variance: 0.11,
    dnfChance: 0.02,
    blurb: 'Tournament pace — needs a solve well under your average.',
  },
  {
    id: 'champion',
    label: 'Champion',
    persona: 'Vince',
    title: 'Champion',
    multiplier: 0.72,
    variance: 0.09,
    dnfChance: 0.01,
    blurb: 'Finals pace — only your very best solves take this.',
  },
];

export const WIN_OPTIONS = [1, 2, 3, 5] as const;

/** Fallback average pace (ms) per puzzle when the player has no solves to profile. */
export const DEFAULT_BASELINE_MS: Partial<Record<PuzzleId, number>> = {
  '3x3': 15000,
  '2x2': 4000,
  '4x4': 45000,
  '5x5': 80000,
  '3x3-oh': 18000,
  '3x3-bld': 90000,
  pyraminx: 5000,
  skewb: 6000,
  megaminx: 90000,
  sq1: 15000,
  clock: 12000,
};

const FALLBACK_BASELINE_MS = 15000;

export type BaselineSource = 'ao5' | 'mean' | 'best' | 'default';

export interface BaselineEstimate {
  ms: number;
  source: BaselineSource;
}

/**
 * Estimates the pace the AI should be scaled from, using solves recorded for
 * one puzzle: current ao5 first, then mean of valid solves, then best single,
 * then a per-puzzle default.
 */
export function pickBaselineMs(solves: SolveRecord[], puzzle: PuzzleId): BaselineEstimate {
  const own = solves.filter((s) => s.puzzle === puzzle);
  const ao5 = computeWcaAverage(own, 5);
  if (ao5 !== null && Number.isFinite(ao5)) return { ms: ao5, source: 'ao5' };

  const valid = own.map(effectiveTimeMs).filter((v) => Number.isFinite(v));
  if (valid.length > 0) {
    if (valid.length >= 2) {
      return { ms: valid.reduce((a, b) => a + b, 0) / valid.length, source: 'mean' };
    }
    return { ms: valid[0], source: 'best' };
  }

  return { ms: DEFAULT_BASELINE_MS[puzzle] ?? FALLBACK_BASELINE_MS, source: 'default' };
}

export interface OpponentSample {
  /** Raw solve time, or null when the sampled solve is a DNF. */
  timeMs: number | null;
  penalty: Penalty;
  /** Pace used only to animate the race progress bar when the solve is a DNF. */
  paceMs: number;
}

function gaussian(rng: () => number): number {
  // Box-Muller transform; rng must return values in (0, 1).
  const u1 = Math.max(rng(), 1e-9);
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

export function sampleOpponentTime(
  baselineMs: number,
  difficulty: Difficulty,
  rng: () => number = Math.random
): OpponentSample {
  const target = Math.max(300, baselineMs * difficulty.multiplier);
  if (rng() < difficulty.dnfChance) {
    return { timeMs: null, penalty: 'DNF', paceMs: target * 2 };
  }
  let factor = 1 + gaussian(rng) * difficulty.variance;
  factor = Math.min(1.9, Math.max(0.5, factor));
  const timeMs = Math.max(250, Math.round(target * factor));
  return { timeMs, penalty: 'OK', paceMs: timeMs };
}

export function effectiveDuelMs(timeMs: number | null, penalty: Penalty): number {
  if (timeMs === null || penalty === 'DNF') return Infinity;
  return timeMs + (penalty === '+2' ? 2000 : 0);
}

export function decideWinner(
  playerMs: number | null,
  playerPenalty: Penalty,
  opponentMs: number | null,
  opponentPenalty: Penalty
): DuelWinner {
  const p = effectiveDuelMs(playerMs, playerPenalty);
  const o = effectiveDuelMs(opponentMs, opponentPenalty);
  if (p === o) return 'draw';
  return p < o ? 'player' : 'opponent';
}

export function withWinner(round: DuelRoundRecord): DuelRoundRecord {
  return {
    ...round,
    winner: decideWinner(round.playerMs, round.playerPenalty, round.opponentMs, round.opponentPenalty),
  };
}

export interface MatchScore {
  playerWins: number;
  opponentWins: number;
  draws: number;
}

export function matchScore(rounds: DuelRoundRecord[]): MatchScore {
  const score: MatchScore = { playerWins: 0, opponentWins: 0, draws: 0 };
  for (const r of rounds) {
    if (r.winner === 'player') score.playerWins++;
    else if (r.winner === 'opponent') score.opponentWins++;
    else score.draws++;
  }
  return score;
}

export function isMatchDecided(rounds: DuelRoundRecord[], winsNeeded: number): boolean {
  const s = matchScore(rounds);
  return s.playerWins >= winsNeeded || s.opponentWins >= winsNeeded;
}

/** 0..1 race progress for a target time (clamped). */
export function raceProgress(elapsedMs: number, targetMs: number): number {
  if (!Number.isFinite(targetMs) || targetMs <= 0) return 0;
  return Math.min(1, Math.max(0, elapsedMs / targetMs));
}

export function buildMatchRecord(input: {
  id: string;
  mode: DuelMode;
  playerName: string;
  opponentName: string;
  puzzle: PuzzleId;
  winsNeeded: number;
  rounds: DuelRoundRecord[];
  startedAt: number;
  finishedAt: number;
  winner: Exclude<DuelWinner, 'draw'>;
  forfeited?: boolean;
}): DuelMatchRecord {
  const score = matchScore(input.rounds);
  return {
    id: input.id,
    mode: input.mode,
    playerName: input.playerName,
    opponentName: input.opponentName,
    puzzle: input.puzzle,
    formatWinsNeeded: input.winsNeeded,
    playerWins: score.playerWins,
    opponentWins: score.opponentWins,
    winner: input.winner,
    rounds: input.rounds,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    forfeited: input.forfeited || undefined,
  };
}

export interface DuelStats {
  matchesPlayed: number;
  matchWins: number;
  matchLosses: number;
  roundsPlayed: number;
  roundWins: number;
  roundLosses: number;
  roundDraws: number;
  winRate: number | null;
  currentStreak: { type: 'W' | 'L'; count: number } | null;
  bestStreak: number;
}

export function computeDuelStats(matches: DuelMatchRecord[]): DuelStats {
  const stats: DuelStats = {
    matchesPlayed: matches.length,
    matchWins: 0,
    matchLosses: 0,
    roundsPlayed: 0,
    roundWins: 0,
    roundLosses: 0,
    roundDraws: 0,
    winRate: null,
    currentStreak: null,
    bestStreak: 0,
  };

  for (const m of matches) {
    if (m.winner === 'player') stats.matchWins++;
    else stats.matchLosses++;
    for (const r of m.rounds) {
      stats.roundsPlayed++;
      if (r.winner === 'player') stats.roundWins++;
      else if (r.winner === 'opponent') stats.roundLosses++;
      else stats.roundDraws++;
    }
  }
  stats.winRate = matches.length > 0 ? stats.matchWins / matches.length : null;

  const chronological = [...matches].sort((a, b) => a.finishedAt - b.finishedAt);
  let run = 0;
  let runType: 'W' | 'L' | null = null;
  for (const m of chronological) {
    const t = m.winner === 'player' ? 'W' : 'L';
    if (t === runType) run++;
    else {
      runType = t;
      run = 1;
    }
    if (runType === 'W') stats.bestStreak = Math.max(stats.bestStreak, run);
  }
  if (chronological.length > 0 && runType) {
    stats.currentStreak = { type: runType, count: run };
  }
  return stats;
}
