import {
  assessSolve,
  assessSolves,
  CameraMetricsSummary,
  canonicalSolveString,
  dominantQuadrantDirection,
  estimateMoveCount,
  hashString,
  lastSealedHash,
  sealSolve,
  sha256Sync,
  SolveIntegrity,
} from '../src/engine/anticheat';
import { SolveRecord } from '../src/engine/stats';
import { createCommitment, scrambleCommitment, verifyCommitment } from '../src/net/protocol';
import { randomSalt, sha256Hex } from '../src/utils/hash';

let failures = 0;
function fail(msg: string) {
  console.error(`FAIL: ${msg}`);
  failures++;
}
function check(cond: boolean, msg: string) {
  if (!cond) fail(msg);
}

const SCRAMBLE = "R U' R2 F U R U2 R' F' U R2 D' B U R' F2 U' R U2 F";
const goodMetrics: CameraMetricsSummary = {
  coverage: 0.95,
  longestStillGapMs: 600,
  samples: 200,
  durationMs: 12000,
  darkRatio: 0,
  droppedFrames: 1,
  frameHash: 'ab12cd34ef56',
  lumaStd: 18.5,
  staticRatio: 0.05,
  livenessPassed: true,
};

function mkSolve(timeMs: number, metrics: CameraMetricsSummary | null, prevHash: string, id: string): SolveRecord {
  const base = {
    timeMs,
    penalty: 'OK' as const,
    scramble: SCRAMBLE,
    puzzle: '3x3',
    timestamp: 1700000000000,
  };
  return { id, ...base, integrity: sealSolve(base, prevHash, metrics) };
}

async function main() {
  // 1. Hash helper determinism
  check(hashString('abc') === hashString('abc'), 'hashString deterministic');
  check(hashString('abc') !== hashString('abd'), 'hashString distinguishes inputs');
  const sha = await sha256Hex('enginecube');
  check(/^[0-9a-f]{64}$/.test(sha), `sha256Hex shape (${sha.slice(0, 20)}…)`);
  check((await sha256Hex('enginecube')) === sha, 'sha256Hex deterministic');
  check(randomSalt().length === 32, 'randomSalt length');

  // 2. Move counting
  check(estimateMoveCount(SCRAMBLE) >= 18, `move count for scramble (${estimateMoveCount(SCRAMBLE)})`);
  check(estimateMoveCount('R U R\'') === 3, 'short scramble move count');

  // 3. Clean camera-attested solve is trusted and chain verifies
  {
    const s1 = mkSolve(12000, goodMetrics, 'GENESIS', 'a1');
    const s2 = mkSolve(11500, goodMetrics, s1.integrity!.hash, 'a2');
    check(lastSealedHash([s1, s2]) === s2.integrity!.hash, 'lastSealedHash picks newest seal');
    const map = assessSolves([s1, s2]);
    check(map.get('a1')?.chainOk === true, 'clean chain link 1');
    check(map.get('a2')?.chainOk === true, 'clean chain link 2');
    check(map.get('a1')?.verdict === 'trusted', `clean solve trusted (got ${map.get('a1')?.verdict})`);
  }

  // 4. Tampering with the recorded time breaks the chain and flags the solve
  {
    const s1 = mkSolve(12000, goodMetrics, 'GENESIS', 'b1');
    const tampered: SolveRecord = { ...s1, timeMs: 4000 };
    const map = assessSolves([tampered]);
    check(map.get('b1')?.chainOk === false, 'tampered time breaks chain');
    check(map.get('b1')?.verdict === 'flagged', 'tampered solve flagged');
  }

  // 5. Penalty edits after sealing do NOT break the chain (legitimate UI flow)
  {
    const s1 = mkSolve(12000, goodMetrics, 'GENESIS', 'c1');
    const penalized: SolveRecord = { ...s1, penalty: '+2' };
    const map = assessSolves([penalized]);
    check(map.get('c1')?.chainOk === true, 'penalty adjustment keeps chain intact');
  }

  // 6. Impossible pace is flagged regardless of camera
  {
    const a = assessSolve(
      { timeMs: 700, penalty: 'OK', scramble: SCRAMBLE, puzzle: '3x3' },
      goodMetrics
    );
    check(a.verdict === 'flagged', `impossible pace flagged (got ${a.verdict}/${a.riskScore})`);
    check(a.reasons.some((r) => /physically plausible/i.test(r)), 'impossible pace reason present');
  }

  // 7. Camera red flags
  {
    const lowCoverage = assessSolve(
      { timeMs: 12000, penalty: 'OK', scramble: SCRAMBLE, puzzle: '3x3' },
      { ...goodMetrics, coverage: 0.2 }
    );
    check(lowCoverage.verdict === 'flagged', 'low motion coverage flagged');

    const dark = assessSolve(
      { timeMs: 12000, penalty: 'OK', scramble: SCRAMBLE, puzzle: '3x3' },
      { ...goodMetrics, darkRatio: 0.95, coverage: 0.1 }
    );
    check(dark.verdict === 'flagged', 'covered/dark camera flagged');
    check(dark.reasons.some((r) => /covered or dark/i.test(r)), 'dark camera reason present');

    const longStill = assessSolve(
      { timeMs: 15000, penalty: 'OK', scramble: SCRAMBLE, puzzle: '3x3' },
      { ...goodMetrics, longestStillGapMs: 6000 }
    );
    check(longStill.riskScore >= 25, 'long mid-solve stillness scores risk');

    const noCamera = assessSolve(
      { timeMs: 12000, penalty: 'OK', scramble: SCRAMBLE, puzzle: '3x3' },
      null
    );
    check(noCamera.verdict === 'review', `no-camera solve needs review (got ${noCamera.verdict})`);
  }

  // 8. Metronome pattern across consecutive solves
  {
    const times = [10000, 10040, 9960, 10020, 10060];
    let prev = 'GENESIS';
    const solves: SolveRecord[] = [];
    times.forEach((t, i) => {
      const s = mkSolve(t, goodMetrics, prev, `m${i}`);
      prev = s.integrity!.hash;
      solves.push(s);
    });
    const map = assessSolves(solves);
    const last = map.get('m4');
    check(
      last?.reasons.some((r) => /metronome|identical/i.test(r)),
      `metronome reason on last solve (${last?.reasons.join('; ')})`
    );
  }

  // 9. Online commit-reveal: honest reveal verifies, altered claims do not
  {
    const salt = randomSalt();
    const commitment = await createCommitment({
      round: 1,
      timeMs: 11000,
      penalty: 'OK',
      metrics: goodMetrics,
      salt,
    });
    const honest = await verifyCommitment(
      { round: 1, reveal: { timeMs: 11000, penalty: 'OK', metrics: goodMetrics, salt } },
      commitment
    );
    check(honest, 'honest reveal verifies against commitment');

    const faster = await verifyCommitment(
      { round: 1, reveal: { timeMs: 8000, penalty: 'OK', metrics: goodMetrics, salt } },
      commitment
    );
    check(!faster, 'altered time fails commitment');

    const fakeMetrics = await verifyCommitment(
      {
        round: 1,
        reveal: { timeMs: 11000, penalty: 'OK', metrics: { ...goodMetrics, coverage: 0.99 }, salt },
      },
      commitment
    );
    check(!fakeMetrics, 'altered attestation fails commitment');

    const wrongSalt = await verifyCommitment(
      { round: 1, reveal: { timeMs: 11000, penalty: 'OK', metrics: goodMetrics, salt: randomSalt() } },
      commitment
    );
    check(!wrongSalt, 'wrong salt fails commitment');
  }

  // 10. Host scramble commitments bind the revealed scramble
  {
    const salt = randomSalt();
    const hash = await scrambleCommitment(SCRAMBLE, salt);
    check((await scrambleCommitment(SCRAMBLE, salt)) === hash, 'scramble commitment stable');
    const swapped = await scrambleCommitment("R U R' U R U2 R' U", salt);
    check(swapped !== hash, 'swapped scramble produces different commitment');
  }

  // 11. Synchronous SHA-256 matches known vectors and WebCrypto
  {
    check(
      sha256Sync('') === 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      'sha256Sync empty-string vector'
    );
    check(
      sha256Sync('abc') ===
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      'sha256Sync "abc" vector'
    );
    const long = 'GENESIS|12345|OK|some scramble text that exceeds sixty-four bytes in length|cam=1|cov=0.95';
    check(sha256Sync(long) === (await sha256Hex(long)), 'sha256Sync matches WebCrypto (multi-block)');
    const unicode = "R U R' ← → ↑ ↓ éè";
    check(sha256Sync(unicode) === (await sha256Hex(unicode)), 'sha256Sync matches WebCrypto (unicode)');
  }

  // 12. v2 seals are SHA-256; legacy v1 seals still verify
  {
    const s2 = mkSolve(12000, goodMetrics, 'GENESIS', 'v2a');
    check(s2.integrity?.v === 2, 'new seals are v2');
    check(/^[0-9a-f]{64}$/.test(s2.integrity?.hash ?? ''), 'v2 hash is 64-char hex');

    const base = {
      timeMs: 13000,
      penalty: 'OK' as const,
      scramble: SCRAMBLE,
      puzzle: '3x3',
      timestamp: 1700000000000,
    };
    const legacyMetrics: CameraMetricsSummary = {
      coverage: 0.9,
      longestStillGapMs: 500,
      samples: 150,
      durationMs: 13000,
      darkRatio: 0,
      droppedFrames: 2,
    };
    const v1: SolveIntegrity = {
      v: 1,
      hash: hashString(canonicalSolveString('GENESIS', base, legacyMetrics)),
      prevHash: 'GENESIS',
      camera: true,
      coverage: 0.9,
      longestStillGapMs: 500,
      darkRatio: 0,
      samples: 150,
      droppedFrames: 2,
    };
    const legacySolve: SolveRecord = { id: 'legacy1', ...base, integrity: v1 };
    const map = assessSolves([legacySolve]);
    check(map.get('legacy1')?.chainOk === true, 'legacy v1 seal still verifies');
  }

  // 13. Tampering with the stored frame fingerprint breaks the v2 chain
  {
    const s = mkSolve(12000, goodMetrics, 'GENESIS', 'f1');
    const tampered: SolveRecord = {
      ...s,
      integrity: { ...s.integrity!, frameHash: 'deadbeefdeadbeef' },
    };
    const map = assessSolves([tampered]);
    check(map.get('f1')?.chainOk === false, 'frameHash tamper breaks chain');
    check(map.get('f1')?.verdict === 'flagged', 'frameHash tamper flagged');
  }

  // 14. Liveness / static-scene / flat-brightness scoring
  {
    const noLiveness = assessSolve(
      { timeMs: 12000, penalty: 'OK', scramble: SCRAMBLE, puzzle: '3x3' },
      { ...goodMetrics, livenessPassed: false }
    );
    check(noLiveness.verdict === 'review', 'missing liveness -> review');
    check(noLiveness.reasons.some((r) => /liveness/i.test(r)), 'liveness reason present');

    const withLiveness = assessSolve(
      { timeMs: 12000, penalty: 'OK', scramble: SCRAMBLE, puzzle: '3x3' },
      goodMetrics
    );
    check(withLiveness.verdict === 'trusted', 'passed liveness stays trusted');

    const staticScene = assessSolve(
      { timeMs: 12000, penalty: 'OK', scramble: SCRAMBLE, puzzle: '3x3' },
      { ...goodMetrics, staticRatio: 0.97 }
    );
    check(staticScene.riskScore >= 35, 'static frames despite motion -> risk');

    const flatScene = assessSolve(
      { timeMs: 12000, penalty: 'OK', scramble: SCRAMBLE, puzzle: '3x3' },
      { ...goodMetrics, lumaStd: 0.4 }
    );
    check(flatScene.riskScore >= 20, 'flat brightness -> risk');
  }

  // 15. Personal-median anomaly and repeated identical times
  {
    let prev = 'GENESIS';
    const history: SolveRecord[] = [];
    for (let i = 0; i < 10; i++) {
      const s = mkSolve(12000 + i * 211, goodMetrics, prev, `h${i}`);
      prev = s.integrity!.hash;
      history.push(s);
    }
    const jump = mkSolve(6000, goodMetrics, prev, 'jump1');
    const map = assessSolves([...history, jump]);
    const jumpAssessment = map.get('jump1');
    check(jumpAssessment?.verdict === 'flagged', `sudden jump flagged (${jumpAssessment?.verdict})`);
    check(
      jumpAssessment?.reasons.some((r) => /recent solves|median|sudden jump/i.test(r)),
      'sudden-jump reason present'
    );

    let prev2 = 'GENESIS';
    const reps: SolveRecord[] = [];
    for (let i = 0; i < 4; i++) {
      const s = mkSolve(11000, goodMetrics, prev2, `r${i}`);
      prev2 = s.integrity!.hash;
      reps.push(s);
    }
    const repMap = assessSolves(reps);
    check(
      repMap.get('r3')?.reasons.some((r) => /Exact same time/i.test(r)),
      'repeated identical time reason present'
    );
  }

  // 16. Quadrant direction detection for the liveness challenge
  {
    check(dominantQuadrantDirection({ tl: 90, tr: 5, bl: 80, br: 5 }) === 'left', 'left dominant');
    check(dominantQuadrantDirection({ tl: 5, tr: 95, bl: 5, br: 85 }) === 'right', 'right dominant');
    check(dominantQuadrantDirection({ tl: 90, tr: 95, bl: 5, br: 5 }) === 'up', 'up dominant');
    check(dominantQuadrantDirection({ tl: 5, tr: 5, bl: 90, br: 95 }) === 'down', 'down dominant');
    check(dominantQuadrantDirection({ tl: 25, tr: 25, bl: 25, br: 25 }) === null, 'balanced -> null');
    check(dominantQuadrantDirection({ tl: 0, tr: 0, bl: 0, br: 0 }) === null, 'zero energy -> null');
  }

  if (failures > 0) {
    console.error(`Total failures: ${failures}`);
    process.exit(1);
  } else {
    console.log('ALL ANTICHEAT CHECKS PASSED');
  }
}

void main();
