import {
  buildMatchRecord,
  computeDuelStats,
  decideWinner,
  DIFFICULTIES,
  DuelMatchRecord,
  effectiveDuelMs,
  isMatchDecided,
  matchScore,
  pickBaselineMs,
  raceProgress,
  sampleOpponentTime,
  withWinner,
} from '../src/engine/duel';
import { SolveRecord } from '../src/engine/stats';

let failures = 0;
function fail(msg: string) {
  console.error(`FAIL: ${msg}`);
  failures++;
}
function check(cond: boolean, msg: string) {
  if (!cond) fail(msg);
}

// Deterministic RNG (mulberry32) so sampled times are reproducible.
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function solve(timeMs: number, penalty: SolveRecord['penalty'] = 'OK', puzzle = '3x3'): SolveRecord {
  return {
    id: `s-${timeMs}-${Math.random()}`,
    timeMs,
    penalty,
    scramble: "R U R'",
    puzzle,
    timestamp: 0,
  };
}

// 1. Difficulty ordering: higher levels target lower times.
const mults = DIFFICULTIES.map((d) => d.multiplier);
for (let i = 1; i < mults.length; i++) {
  check(mults[i] < mults[i - 1], `difficulty multipliers must strictly decrease (${mults.join(',')})`);
}
check(DIFFICULTIES.map((d) => d.label).join(',') === 'Level 1,Level 2,Level 3,Level 4', 'bot levels must be numbered in order');

// 2. Sampling: mean tracks baseline * multiplier, times stay in sane bounds, DNFs occur rarely.
{
  const rng = mulberry32(42);
  const club = DIFFICULTIES[0];
  const samples = Array.from({ length: 4000 }, () => sampleOpponentTime(15000, club, rng));
  const finite = samples.filter((s) => s.timeMs !== null);
  const mean = finite.reduce((acc, s) => acc + (s.timeMs as number), 0) / finite.length;
  const expected = 15000 * club.multiplier;
  check(Math.abs(mean - expected) / expected < 0.03, `club mean ${mean.toFixed(0)} vs expected ${expected}`);
  check(finite.every((s) => (s.timeMs as number) >= 250), 'sampled times must be >= 250ms');
  check(finite.every((s) => s.penalty === 'OK'), 'finite samples must have OK penalty');
  const dnfRate = 1 - finite.length / samples.length;
  check(Math.abs(dnfRate - club.dnfChance) < 0.02, `DNF rate ${dnfRate.toFixed(3)} vs ${club.dnfChance}`);
  check(samples.every((s) => s.paceMs > 0), 'paceMs must always be positive');
}

// 3. Baseline estimation: ao5 preferred, then mean, then best, then per-puzzle default.
{
  const many = [12000, 13000, 11000, 14000, 12500].map((t) => solve(t));
  const b = pickBaselineMs(many, '3x3');
  check(b.source === 'ao5', `expected ao5 source, got ${b.source}`);
  // ao5 of [11,12,12.5,13,14] trims best+worst -> mean(12,12.5,13)=12500
  check(Math.abs(b.ms - 12500) < 1, `ao5 baseline ${b.ms} vs 12500`);

  const two = pickBaselineMs([solve(10000), solve(20000)], '3x3');
  check(two.source === 'mean' && two.ms === 15000, `mean baseline ${two.source}/${two.ms}`);

  const one = pickBaselineMs([solve(9000)], '3x3');
  check(one.source === 'best' && one.ms === 9000, `best baseline ${one.source}/${one.ms}`);

  const otherPuzzle = pickBaselineMs([solve(3000, 'OK', '2x2')], '3x3');
  check(otherPuzzle.source === 'default' && otherPuzzle.ms === 15000, 'should fall back to 3x3 default');

  const dnfOnly = pickBaselineMs([solve(9000, 'DNF')], '3x3');
  check(dnfOnly.source === 'default', 'DNF-only solves should fall back to default');
}

// 4. Winner decisions incl. penalties and ties.
check(decideWinner(10000, 'OK', 11000, 'OK') === 'player', 'faster player wins');
check(decideWinner(11000, 'OK', 10000, 'OK') === 'opponent', 'faster opponent wins');
check(decideWinner(8000, '+2', 11000, 'OK') === 'player', '8000+2=10000 < 11000 still player');
check(decideWinner(10000, '+2', 11000, 'OK') === 'opponent', '10000+2=12000 > 11000 loses');
check(decideWinner(10500, '+2', 11000, 'OK') === 'opponent', '10500+2=12500 loses to 11000');
check(decideWinner(9000, 'DNF', 20000, 'OK') === 'opponent', 'player DNF loses');
check(decideWinner(null, 'DNF', null, 'DNF') === 'draw', 'double DNF is a draw');
check(decideWinner(10000, 'OK', 10000, 'OK') === 'draw', 'exact tie is a draw');
check(effectiveDuelMs(null, 'OK') === Infinity, 'null time is Infinity effective');
check(effectiveDuelMs(5000, '+2') === 7000, '+2 adds 2000ms');

// 5. Round -> match scoring, deciding, and record building.
{
  const rounds = [
    withWinner({ round: 1, scramble: 'A', playerMs: 10000, playerPenalty: 'OK', opponentMs: 12000, opponentPenalty: 'OK', winner: 'draw' }),
    withWinner({ round: 2, scramble: 'B', playerMs: 13000, playerPenalty: 'OK', opponentMs: 12000, opponentPenalty: 'OK', winner: 'draw' }),
    withWinner({ round: 3, scramble: 'C', playerMs: null, playerPenalty: 'DNF', opponentMs: null, opponentPenalty: 'DNF', winner: 'draw' }),
  ];
  const s = matchScore(rounds);
  check(s.playerWins === 1 && s.opponentWins === 1 && s.draws === 1, `score ${JSON.stringify(s)}`);
  check(!isMatchDecided(rounds, 2), '1-1 first-to-2 not decided');
  check(isMatchDecided(rounds, 2, 3), 'online match ends when the last committed scramble is played');
  const r4 = withWinner({ round: 4, scramble: 'D', playerMs: 9000, playerPenalty: 'OK', opponentMs: 12000, opponentPenalty: 'OK', winner: 'draw' });
  const rounds2 = [...rounds, r4];
  check(isMatchDecided(rounds2, 2), '2-1 first-to-2 decided');

  // Penalty correction flips a round winner.
  const flipped = withWinner({ ...rounds2[3], playerPenalty: 'DNF' });
  check(flipped.winner === 'opponent', 'DNF correction flips round winner');

  const match = buildMatchRecord({
    id: 'm1',
    mode: 'ai',
    playerName: 'You',
    opponentName: 'Level 2',
    puzzle: '3x3',
    winsNeeded: 2,
    rounds: rounds2,
    startedAt: 1000,
    finishedAt: 2000,
    winner: 'player',
  });
  check(match.playerWins === 2 && match.opponentWins === 1, 'record carries derived score');
  check(match.rounds.length === 4 && !match.forfeited, 'record rounds/forfeit flag');
}

// 6. Race progress bounds.
check(raceProgress(0, 10000) === 0, 'progress at start');
check(raceProgress(5000, 10000) === 0.5, 'progress halfway');
check(raceProgress(20000, 10000) === 1, 'progress clamped at 1');
check(raceProgress(-5, 10000) === 0, 'progress clamped at 0');
check(raceProgress(5000, Infinity) === 0, 'progress with infinite target');

// 7. Lifetime stats incl. streaks (chronological by finishedAt, not array order).
{
  const mk = (id: string, winner: DuelMatchRecord['winner'], finishedAt: number): DuelMatchRecord => ({
    id,
    mode: 'ai',
    playerName: 'You',
    opponentName: 'Bot',
    puzzle: '3x3',
    formatWinsNeeded: 2,
    playerWins: winner === 'player' ? 2 : 1,
    opponentWins: winner === 'player' ? 1 : 2,
    winner,
    rounds: [
      withWinner({
        round: 1,
        scramble: 'A',
        playerMs: winner === 'player' ? 10000 : 12000,
        playerPenalty: 'OK',
        opponentMs: winner === 'player' ? 12000 : 10000,
        opponentPenalty: 'OK',
        winner: 'draw',
      }),
    ],
    startedAt: finishedAt - 1000,
    finishedAt,
  });
  // Deliberately unordered input: L, W, W, W, L (chronological).
  const stats = computeDuelStats([
    mk('e', 'opponent', 5000),
    mk('a', 'opponent', 1000),
    mk('d', 'player', 4000),
    mk('b', 'player', 2000),
    mk('c', 'player', 3000),
  ]);
  check(stats.matchesPlayed === 5 && stats.matchWins === 3 && stats.matchLosses === 2, 'match W/L');
  check(Math.abs((stats.winRate ?? 0) - 0.6) < 1e-9, 'win rate 0.6');
  check(stats.currentStreak?.type === 'L' && stats.currentStreak?.count === 1, `current streak ${JSON.stringify(stats.currentStreak)}`);
  check(stats.bestStreak === 3, `best streak ${stats.bestStreak}`);
  check(stats.roundWins === 3 && stats.roundLosses === 2, 'round W/L aggregate');
  const withDraw = computeDuelStats([mk('win', 'player', 1000), mk('draw', 'draw', 2000)]);
  check(withDraw.matchDraws === 1 && withDraw.matchLosses === 0 && withDraw.currentStreak === null, 'a drawn match is recorded separately and ends the streak');

  const empty = computeDuelStats([]);
  check(empty.matchesPlayed === 0 && empty.winRate === null && empty.currentStreak === null, 'empty stats');
}

if (failures > 0) {
  console.error(`Total failures: ${failures}`);
  process.exit(1);
} else {
  console.log('ALL DUEL CHECKS PASSED');
}
