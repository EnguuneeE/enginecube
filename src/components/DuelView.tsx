import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { applyMoves, createSolvedCube } from '../engine/cube';
import {
  buildMatchRecord,
  computeDuelStats,
  DIFFICULTIES,
  Difficulty,
  DifficultyId,
  DuelMatchRecord,
  DuelMode,
  DuelRoundRecord,
  DuelWinner,
  effectiveDuelMs,
  isMatchDecided,
  matchScore,
  OpponentSample,
  pickBaselineMs,
  raceProgress,
  sampleOpponentTime,
  WIN_OPTIONS,
  withWinner,
} from '../engine/duel';
import {
  assessSolve,
  CameraMetricsSummary,
  lastSealedHash,
  sealSolve,
} from '../engine/anticheat';
import { generateScramble, getPuzzleMeta, PuzzleId, PUZZLES } from '../engine/scramble';
import { formatSolveTime, formatTime, Penalty, SolveRecord } from '../engine/stats';
import { createCommitment, OnlineMessage, RevealData, scrambleCommitment, verifyCommitment } from '../net/protocol';
import { usePeerConnection } from '../net/peer';
import { readRoomInvite } from '../net/roomInvite';
import { useServerConnection } from '../net/serverPeer';
import { playBeep } from '../utils/audio';
import { randomSalt } from '../utils/hash';
import { AppSettings, Session } from '../utils/storage';
import { CameraPanel } from './CameraPanel';
import { CubeNet } from './CubeNet';
import { OnlineLinkPanel } from './OnlineLinkPanel';
import { ServerLinkPanel } from './ServerLinkPanel';

type TimerPhase =
  | 'idle'
  | 'inspecting'
  | 'holding'
  | 'ready'
  | 'running'
  | 'waitingRound'
  | 'countdown'
  | 'commitWait'
  | 'revealWait'
  | 'roundResult'
  | 'matchEnd';

interface PendingReveal extends RevealData {
  round: number;
}

interface DuelViewProps {
  sessions: Session[];
  activeSession: Session;
  settings: AppSettings;
  duels: DuelMatchRecord[];
  onRecordDuel: (match: DuelMatchRecord) => void;
  onClearDuels: () => void;
  onAddSolve: (solve: SolveRecord) => void;
  onOpenChallenges: () => void;
}

const PENALTIES: Penalty[] = ['OK', '+2', 'DNF'];

const LEGACY_BOT_LEVELS = new Map([
  ['Nova · Club Cuber', 'Level 1'],
  ['Riley · Contender', 'Level 2'],
  ['Alex · Pro', 'Level 3'],
  ['Vince · Champion', 'Level 4'],
]);

function fmtSide(
  ms: number | null,
  penalty: Penalty,
  scramble: string,
  puzzle: PuzzleId,
  precision: 2 | 3
): string {
  if (ms === null || penalty === 'DNF') return 'DNF';
  return formatSolveTime(
    { id: 'duel', timeMs: ms, penalty, scramble, puzzle, timestamp: 0 },
    precision
  );
}

export function DuelView({
  sessions,
  activeSession,
  settings,
  duels,
  onRecordDuel,
  onClearDuels,
  onAddSolve,
  onOpenChallenges,
}: DuelViewProps) {
  // ---- Setup configuration ----
  const [mode, setMode] = useState<DuelMode>(() => readRoomInvite() ? 'online' : 'ai');
  const [difficultyId, setDifficultyId] = useState<DifficultyId>('contender');
  const [winsNeeded, setWinsNeeded] = useState<number>(2);
  const [puzzle, setPuzzle] = useState<PuzzleId>(activeSession.puzzle);
  const [playerName, setPlayerName] = useState('You');
  const [friendName, setFriendName] = useState('Player 2');
  const [recordToSession, setRecordToSession] = useState(true);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [onlineTransport, setOnlineTransport] = useState<'manual' | 'server'>(() => {
    if (readRoomInvite()) return 'server';
    try {
      return window.localStorage.getItem('enginecube.onlineTransport') === 'manual' ? 'manual' : 'server';
    } catch {
      return 'server';
    }
  });
  const [remotePeerName, setRemotePeerName] = useState('');
  const [guestReady, setGuestReady] = useState(false);
  const [countdownSec, setCountdownSec] = useState(0);
  const [onlineNote, setOnlineNote] = useState<string | null>(null);

  // ---- Match state ----
  const [screen, setScreen] = useState<'setup' | 'match'>('setup');
  const [phase, setPhase] = useState<TimerPhase>('idle');
  const [scramble, setScramble] = useState<string>(() => generateScramble(activeSession.puzzle));
  const [rounds, setRounds] = useState<DuelRoundRecord[]>([]);
  const [matchId, setMatchId] = useState<string | null>(null);
  const [matchStartedAt, setMatchStartedAt] = useState(0);
  const [finalRecord, setFinalRecord] = useState<DuelMatchRecord | null>(null);
  const [turn, setTurn] = useState<'player' | 'opponent'>('player');
  const [lockedPlayer, setLockedPlayer] = useState<{
    ms: number;
    penalty: Penalty;
    metrics: CameraMetricsSummary | null;
  } | null>(null);
  const [passScreen, setPassScreen] = useState(false);
  const [opponentSample, setOpponentSample] = useState<OpponentSample | null>(null);
  const [opponentFinished, setOpponentFinished] = useState(false);
  const [copied, setCopied] = useState(false);

  // ---- Timer state ----
  const [elapsedMs, setElapsedMs] = useState(0);
  const [inspectSec, setInspectSec] = useState(15);
  const [inspectPenalty, setInspectPenalty] = useState<Penalty>('OK');

  const startTimeRef = useRef(0);
  const inspectStartRef = useRef(0);
  const rafRef = useRef(0);
  const holdTimerRef = useRef(0);
  const phaseRef = useRef<TimerPhase>('idle');
  const inspectPenaltyRef = useRef<Penalty>('OK');
  const warned8Ref = useRef(false);
  const warned12Ref = useRef(false);
  const opponentFinishedRef = useRef(false);
  const opponentSampleRef = useRef<OpponentSample | null>(null);
  const recordedRoundsRef = useRef<Set<string>>(new Set());
  const cameraMetricsRef = useRef<CameraMetricsSummary | null>(null);
  const peerSendRef = useRef<(msg: OnlineMessage) => boolean>(() => false);
  const peerRoleRef = useRef<'host' | 'guest' | null>(null);
  const pendingRevealRef = useRef<PendingReveal | null>(null);
  const opponentCommitRef = useRef<{ round: number; hash: string } | null>(null);
  const opponentRevealRef = useRef<{ round: number; reveal: RevealData } | null>(null);
  const scrambleDeckRef = useRef<{ scrambles: string[]; salts: string[] } | null>(null);
  const scrambleHashesRef = useRef<string[]>([]);
  const guestReadyRef = useRef(false);
  const countdownEndsRef = useRef(0);
  const suppressDisconnectRef = useRef(false);

  phaseRef.current = phase;
  inspectPenaltyRef.current = inspectPenalty;
  opponentSampleRef.current = opponentSample;

  const puzzleMeta = getPuzzleMeta(puzzle);
  const difficulty: Difficulty =
    DIFFICULTIES.find((d) => d.id === difficultyId) ?? DIFFICULTIES[1];

  const baseline = useMemo(() => {
    let best: SolveRecord[] = [];
    let bestCount = 0;
    for (const s of sessions) {
      const own = s.solves.filter((x) => x.puzzle === puzzle);
      if (own.length > bestCount) {
        bestCount = own.length;
        best = own;
      }
    }
    return pickBaselineMs(best, puzzle);
  }, [sessions, puzzle]);

  const playerSideName = playerName.trim() || 'You';
  const opponentSideName =
    mode === 'ai'
      ? difficulty.label
      : mode === 'online'
        ? remotePeerName || 'Opponent'
        : friendName.trim() || 'Player 2';
  const currentSolverName =
    mode === 'local' && turn === 'opponent' ? opponentSideName : playerSideName;

  const score = useMemo(() => matchScore(rounds), [rounds]);
  const onlineRoundLimit = mode === 'online' ? scrambleHashesRef.current.length || Infinity : Infinity;
  const decided = isMatchDecided(rounds, winsNeeded, onlineRoundLimit);
  const lastRound = rounds[rounds.length - 1] ?? null;
  const displayRound =
    phase === 'roundResult' || phase === 'matchEnd' ? rounds.length : rounds.length + 1;
  const isRunning = phase === 'running';

  const previewCube = useMemo(() => {
    if (!settings.showNetPreview || !puzzleMeta.cubePreviewSize || !scramble) return null;
    return applyMoves(createSolvedCube(puzzleMeta.cubePreviewSize, 'wca'), scramble);
  }, [scramble, puzzleMeta.cubePreviewSize, settings.showNetPreview]);

  const statsAll = useMemo(() => computeDuelStats(duels), [duels]);
  const statsAi = useMemo(() => computeDuelStats(duels.filter((d) => d.mode === 'ai')), [duels]);
  const statsLocal = useMemo(
    () => computeDuelStats(duels.filter((d) => d.mode === 'local')),
    [duels]
  );
  const statsOnline = useMemo(
    () => computeDuelStats(duels.filter((d) => d.mode === 'online')),
    [duels]
  );

  const stopRaf = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
  }, []);

  const clearHoldTimer = useCallback(() => {
    if (holdTimerRef.current) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = 0;
    }
  }, []);

  const resetAttempt = useCallback(() => {
    stopRaf();
    clearHoldTimer();
    inspectStartRef.current = 0;
    warned8Ref.current = false;
    warned12Ref.current = false;
    opponentFinishedRef.current = false;
    setOpponentFinished(false);
    setInspectPenalty('OK');
    setInspectSec(15);
    setElapsedMs(0);
    setPhase('idle');
  }, [clearHoldTimer, stopRaf]);

  const prepareRound = useCallback(
    (nextPuzzle: PuzzleId) => {
      const sc = generateScramble(nextPuzzle);
      setScramble(sc);
      if (mode === 'ai') {
        setOpponentSample(sampleOpponentTime(baseline.ms, difficulty));
      } else {
        setOpponentSample(null);
      }
      setTurn('player');
      setLockedPlayer(null);
      setPassScreen(false);
      resetAttempt();
    },
    [mode, baseline.ms, difficulty, resetAttempt]
  );

  const startMatch = useCallback(() => {
    if (mode === 'online') return; // online matches are started via the link panel
    setMatchId(`duel-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
    setMatchStartedAt(Date.now());
    setRounds([]);
    setFinalRecord(null);
    recordedRoundsRef.current = new Set();
    setScreen('match');
    prepareRound(puzzle);
  }, [mode, prepareRound, puzzle]);

  const completeRound = useCallback(
    (
      player: { ms: number | null; penalty: Penalty; metrics?: CameraMetricsSummary | null },
      opponent: { ms: number | null; penalty: Penalty; metrics?: CameraMetricsSummary | null },
      note?: string
    ) => {
      const rec: DuelRoundRecord = withWinner({
        round: rounds.length + 1,
        scramble,
        playerMs: player.ms,
        playerPenalty: player.penalty,
        opponentMs: opponent.ms,
        opponentPenalty: opponent.penalty,
        winner: 'draw',
        playerMetrics: player.metrics ?? null,
        opponentMetrics: opponent.metrics ?? null,
        note,
      });
      setRounds((prev) => [...prev, rec]);
      setPhase('roundResult');
      if (rec.winner === 'player') {
        playBeep(880, 110, 0.08);
        window.setTimeout(() => playBeep(1175, 160, 0.08), 130);
      } else if (rec.winner === 'opponent') {
        playBeep(220, 180, 0.08);
      } else {
        playBeep(520, 120, 0.07);
      }
    },
    [rounds.length, scramble]
  );

  const finishAttempt = useCallback(() => {
    const finalMs = Math.max(10, Math.round(performance.now() - startTimeRef.current));
    stopRaf();
    setElapsedMs(finalMs);
    const penalty: Penalty = settings.inspection ? inspectPenaltyRef.current : 'OK';
    inspectStartRef.current = 0;
    setInspectPenalty('OK');
    const metrics = cameraOpen ? cameraMetricsRef.current : null;

    if (mode === 'online') {
      void finishOnlineAttempt(finalMs, penalty, metrics);
      return;
    }
    if (mode === 'local' && turn === 'player') {
      setLockedPlayer({ ms: finalMs, penalty, metrics });
      setPassScreen(true);
      setPhase('idle');
      playBeep(660, 100, 0.07);
      return;
    }
    if (mode === 'local') {
      completeRound(
        lockedPlayer ?? { ms: null, penalty: 'DNF', metrics: null },
        { ms: finalMs, penalty, metrics }
      );
      return;
    }
    completeRound(
      { ms: finalMs, penalty, metrics },
      {
        ms: opponentSampleRef.current?.timeMs ?? null,
        penalty: opponentSampleRef.current?.penalty ?? 'DNF',
      }
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cameraOpen, completeRound, lockedPlayer, mode, settings.inspection, stopRaf, turn]);

  const handleCameraAutoStop = useCallback(() => {
    if (phaseRef.current === 'running') finishAttempt();
  }, [finishAttempt]);

  const runLoop = useCallback(() => {
    const p = phaseRef.current;
    if (p === 'running') {
      const elapsed = performance.now() - startTimeRef.current;
      setElapsedMs(elapsed);
      const opp = opponentSampleRef.current;
      if (
        opp &&
        opp.timeMs !== null &&
        elapsed >= opp.timeMs &&
        !opponentFinishedRef.current
      ) {
        opponentFinishedRef.current = true;
        setOpponentFinished(true);
        playBeep(980, 150, 0.09);
      }
      rafRef.current = requestAnimationFrame(runLoop);
    } else if (p === 'inspecting' || p === 'holding' || p === 'ready') {
      const diffSec = (performance.now() - inspectStartRef.current) / 1000;
      if (inspectStartRef.current > 0) {
        const rem = 15 - diffSec;
        if (settings.inspectionSound) {
          if (diffSec >= 8 && !warned8Ref.current) {
            warned8Ref.current = true;
            playBeep(660, 90, 0.07);
          }
          if (diffSec >= 12 && !warned12Ref.current) {
            warned12Ref.current = true;
            playBeep(880, 140, 0.09);
          }
        }
        if (diffSec >= 17) {
          setInspectPenalty('DNF');
          setInspectSec(-1);
        } else if (diffSec >= 15) {
          setInspectPenalty('+2');
          setInspectSec(0);
        } else {
          setInspectPenalty('OK');
          setInspectSec(Math.ceil(rem));
        }
      }
      rafRef.current = requestAnimationFrame(runLoop);
    }
  }, [settings.inspectionSound]);

  const beginHold = useCallback(() => {
    const p = phaseRef.current;
    if (p === 'running') {
      finishAttempt();
      return;
    }
    if (p !== 'idle' && p !== 'inspecting') return;

    if (settings.inspection && p === 'idle') {
      inspectStartRef.current = performance.now();
      warned8Ref.current = false;
      warned12Ref.current = false;
      setInspectPenalty('OK');
      setInspectSec(15);
      setPhase('inspecting');
      stopRaf();
      rafRef.current = requestAnimationFrame(runLoop);
      return;
    }

    clearHoldTimer();
    if (settings.holdDelayMs === 0) {
      setPhase('ready');
    } else {
      setPhase('holding');
      holdTimerRef.current = window.setTimeout(() => {
        if (phaseRef.current === 'holding') setPhase('ready');
      }, settings.holdDelayMs);
    }
  }, [clearHoldTimer, finishAttempt, runLoop, settings.holdDelayMs, settings.inspection, stopRaf]);

  const releaseHold = useCallback(() => {
    const p = phaseRef.current;
    clearHoldTimer();
    if (p === 'ready') {
      startTimeRef.current = performance.now();
      setElapsedMs(0);
      setPhase('running');
      stopRaf();
      rafRef.current = requestAnimationFrame(runLoop);
      opponentFinishedRef.current = false;
      return;
    }
    if (p === 'holding') {
      if (settings.inspection && inspectStartRef.current > 0) setPhase('inspecting');
      else setPhase('idle');
    }
  }, [clearHoldTimer, runLoop, settings.inspection, stopRaf]);

  // Keyboard handling (spacebar stackmat style, Esc cancels the attempt)
  useEffect(() => {
    const isInputFocused = (t: EventTarget | null) => {
      if (!(t instanceof HTMLElement)) return false;
      return (
        t.tagName === 'INPUT' ||
        t.tagName === 'TEXTAREA' ||
        t.tagName === 'SELECT' ||
        t.isContentEditable
      );
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (screen !== 'match' || passScreen) return;
      if (isInputFocused(e.target)) return;
      const p = phaseRef.current;

      if (p === 'running') {
        if (e.code === 'Space' && !e.repeat) {
          e.preventDefault();
          finishAttempt();
        } else if (e.key === 'Escape') {
          resetAttempt();
        }
        return;
      }
      if (
        p === 'roundResult' ||
        p === 'matchEnd' ||
        p === 'waitingRound' ||
        p === 'countdown' ||
        p === 'commitWait' ||
        p === 'revealWait'
      )
        return;

      if (e.key === 'Escape' && (p === 'inspecting' || p === 'holding' || p === 'ready')) {
        resetAttempt();
        return;
      }
      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        beginHold();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (screen !== 'match' || passScreen) return;
      if (isInputFocused(e.target)) return;
      if (e.code === 'Space') {
        e.preventDefault();
        releaseHold();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [beginHold, finishAttempt, passScreen, releaseHold, resetAttempt, screen]);

  useEffect(() => {
    return () => {
      stopRaf();
      clearHoldTimer();
    };
  }, [clearHoldTimer, stopRaf]);

  // Online round countdown (both devices start from the same scramble reveal)
  useEffect(() => {
    if (phase !== 'countdown') return;
    const tick = () => {
      const remaining = countdownEndsRef.current - Date.now();
      if (remaining <= 0) {
        setCountdownSec(0);
        setPhase('idle');
        playBeep(880, 140, 0.09);
      } else {
        setCountdownSec(Math.ceil(remaining / 1000));
      }
    };
    tick();
    const id = window.setInterval(tick, 150);
    return () => window.clearInterval(id);
  }, [phase]);

  const finalizeMatch = useCallback(
    (currentRounds: DuelRoundRecord[], winner: DuelWinner, forfeited = false) => {
      if (!matchId) return;
      const record = buildMatchRecord({
        id: matchId,
        mode,
        playerName: playerSideName,
        opponentName: opponentSideName,
        puzzle,
        winsNeeded,
        rounds: currentRounds,
        startedAt: matchStartedAt,
        finishedAt: Date.now(),
        winner,
        forfeited,
      });
      setFinalRecord(record);
      onRecordDuel(record);
      setPhase('matchEnd');
      if (winner === 'player') {
        playBeep(880, 120, 0.09);
        window.setTimeout(() => playBeep(1175, 140, 0.09), 150);
        window.setTimeout(() => playBeep(1568, 220, 0.09), 320);
      } else if (winner === 'opponent') {
        playBeep(220, 260, 0.08);
      }
    },
    [matchId, matchStartedAt, mode, onRecordDuel, opponentSideName, playerSideName, puzzle, winsNeeded]
  );

  const advanceRound = useCallback(() => {
    // Record the player's solve into the active session once penalties are final.
    if (lastRound && recordToSession && matchId) {
      const key = `${matchId}:${lastRound.round}`;
      if (!recordedRoundsRef.current.has(key)) {
        recordedRoundsRef.current.add(key);
        if (lastRound.playerMs !== null) {
          const base = {
            timeMs: lastRound.playerMs,
            penalty: lastRound.playerPenalty,
            scramble: lastRound.scramble,
            puzzle,
            timestamp: Date.now(),
          };
          onAddSolve({
            id: `sv-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            ...base,
            integrity: sealSolve(
              base,
              lastSealedHash(activeSession.solves),
              lastRound.playerMetrics ?? null
            ),
          });
        }
      }
    }
    if (decided) {
      const winner = score.playerWins === score.opponentWins ? 'draw' : score.playerWins > score.opponentWins ? 'player' : 'opponent';
      finalizeMatch(rounds, winner);
      return;
    }
    if (mode === 'online') {
      if (peerRoleRef.current === 'host') {
        startOnlineRoundAsHost(rounds.length + 1);
      } else {
        peerSendRef.current({ type: 'ready' });
        resetAttempt();
        setPhase('waitingRound');
      }
      return;
    }
    prepareRound(puzzle);
  }, [
    activeSession.solves,
    decided,
    finalizeMatch,
    lastRound,
    matchId,
    mode,
    onAddSolve,
    prepareRound,
    puzzle,
    recordToSession,
    resetAttempt,
    rounds,
    score.opponentWins,
    score.playerWins,
  ]);

  const adjustPenalty = (side: 'player' | 'opponent', penalty: Penalty) => {
    if (mode === 'online') return; // online penalties are hash-committed at finish
    if (phase !== 'roundResult' || !lastRound) return;
    setRounds((prev) =>
      prev.map((r, idx) => {
        if (idx !== prev.length - 1) return r;
        return withWinner(
          side === 'player' ? { ...r, playerPenalty: penalty } : { ...r, opponentPenalty: penalty }
        );
      })
    );
  };

  // ---- Online (internet) duel helpers ----
  const resetOnlineProtocol = useCallback(() => {
    pendingRevealRef.current = null;
    opponentCommitRef.current = null;
    opponentRevealRef.current = null;
    guestReadyRef.current = false;
    setGuestReady(false);
    countdownEndsRef.current = 0;
  }, []);

  const beginOnlineCountdown = useCallback(
    (scrambleText: string, startInMs: number) => {
      setScramble(scrambleText);
      setTurn('player');
      setLockedPlayer(null);
      setPassScreen(false);
      setOpponentSample(null);
      setOnlineNote(null);
      resetAttempt();
      countdownEndsRef.current = Date.now() + startInMs;
      setCountdownSec(Math.ceil(startInMs / 1000));
      setPhase('countdown');
    },
    [resetAttempt]
  );

  const sendRevealNow = useCallback(() => {
    const own = pendingRevealRef.current;
    if (!own) return;
    peerSendRef.current({
      type: 'reveal',
      round: own.round,
      reveal: { timeMs: own.timeMs, penalty: own.penalty, metrics: own.metrics, salt: own.salt },
    });
    setPhase('revealWait');
  }, []);

  const tryCompleteOnlineRound = useCallback(async () => {
    const own = pendingRevealRef.current;
    const opp = opponentRevealRef.current;
    const commit = opponentCommitRef.current;
    if (!own || !opp || own.round !== opp.round) return;
    let note: string | undefined;
    let oppPenalty = opp.reveal.penalty;
    if (commit && commit.round === opp.round) {
      const ok = await verifyCommitment({ round: opp.round, reveal: opp.reveal }, commit.hash);
      if (!ok) {
        oppPenalty = 'DNF';
        note = 'Opponent commitment mismatch — round awarded to you';
      }
    } else {
      note = 'Opponent revealed without a prior commitment';
    }
    const ownSnap = own;
    const oppSnap = opp;
    pendingRevealRef.current = null;
    opponentCommitRef.current = null;
    opponentRevealRef.current = null;
    completeRound(
      { ms: ownSnap.timeMs, penalty: ownSnap.penalty, metrics: ownSnap.metrics },
      { ms: oppSnap.reveal.timeMs, penalty: oppPenalty, metrics: oppSnap.reveal.metrics },
      note
    );
  }, [completeRound]);

  const finishOnlineAttempt = useCallback(
    async (timeMs: number, penalty: Penalty, metrics: CameraMetricsSummary | null) => {
      const attempt: PendingReveal = {
        round: rounds.length + 1,
        timeMs,
        penalty,
        metrics,
        salt: randomSalt(),
      };
      pendingRevealRef.current = attempt;
      setPhase('commitWait');
      const commitment = await createCommitment(attempt);
      if (pendingRevealRef.current !== attempt) return; // match was reset meanwhile
      peerSendRef.current({ type: 'commit', round: attempt.round, commitment });
      if (opponentCommitRef.current?.round === attempt.round) {
        sendRevealNow();
        void tryCompleteOnlineRound();
      }
    },
    [rounds.length, sendRevealNow, tryCompleteOnlineRound]
  );

  const startOnlineRoundAsHost = useCallback(
    (roundNum: number) => {
      const deck = scrambleDeckRef.current;
      if (!deck) return;
      const sc = deck.scrambles[roundNum - 1];
      const salt = deck.salts[roundNum - 1];
      if (!sc || !salt) return;
      beginOnlineCountdown(sc, 5000);
      peerSendRef.current({ type: 'round', round: roundNum, scramble: sc, salt, startInMs: 5000 });
    },
    [beginOnlineCountdown]
  );

  const startOnlineMatchAsHost = useCallback(async () => {
    const totalRounds = winsNeeded * 2 - 1;
    const scrambles = Array.from({ length: totalRounds }, () => generateScramble(puzzle));
    const salts = Array.from({ length: totalRounds }, () => randomSalt());
    const hashes = await Promise.all(scrambles.map((s, i) => scrambleCommitment(s, salts[i])));
    scrambleDeckRef.current = { scrambles, salts };
    scrambleHashesRef.current = hashes;
    resetOnlineProtocol();
    const id = `duel-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const startedAt = Date.now();
    setMatchId(id);
    setMatchStartedAt(startedAt);
    setRounds([]);
    setFinalRecord(null);
    recordedRoundsRef.current = new Set();
    setScreen('match');
    peerSendRef.current({
      type: 'config',
      matchId: id,
      puzzle,
      winsNeeded,
      hostName: playerSideName,
      scrambleHashes: hashes,
      startedAt,
    });
    startOnlineRoundAsHost(1);
  }, [beginOnlineCountdown, playerSideName, puzzle, resetOnlineProtocol, startOnlineRoundAsHost, winsNeeded]);

  const handlePeerOpen = useCallback(() => {
    suppressDisconnectRef.current = false;
    peerSendRef.current({ type: 'hello', name: playerSideName });
  }, [playerSideName]);

  const handlePeerDisconnect = useCallback(() => {
    if (suppressDisconnectRef.current) {
      suppressDisconnectRef.current = false;
      return;
    }
    if (!matchId || finalRecord || screen !== 'match') return;
    setOnlineNote(`${opponentSideName} disconnected — match awarded to you.`);
    finalizeMatch(rounds, 'player', true);
  }, [finalRecord, finalizeMatch, matchId, opponentSideName, rounds, screen]);

  const handlePeerMessage = useCallback(
    async (msg: OnlineMessage) => {
      switch (msg.type) {
        case 'hello':
          setRemotePeerName(msg.name);
          return;
        case 'config': {
          if (peerRoleRef.current === 'host') return;
          scrambleHashesRef.current = msg.scrambleHashes;
          resetOnlineProtocol();
          setMode('online');
          setPuzzle(msg.puzzle);
          setWinsNeeded(msg.winsNeeded);
          setRemotePeerName(msg.hostName);
          setMatchId(msg.matchId);
          setMatchStartedAt(msg.startedAt);
          setRounds([]);
          setFinalRecord(null);
          recordedRoundsRef.current = new Set();
          setScreen('match');
          resetAttempt();
          setPhase('waitingRound');
          return;
        }
        case 'round': {
          const expected = scrambleHashesRef.current[msg.round - 1];
          if (expected) {
            const actual = await scrambleCommitment(msg.scramble, msg.salt);
            if (actual !== expected) {
              setOnlineNote(
                'Scramble commitment mismatch — the host sent a different scramble than committed. Round refused.'
              );
              return;
            }
          }
          beginOnlineCountdown(msg.scramble, msg.startInMs);
          return;
        }
        case 'ready':
          guestReadyRef.current = true;
          setGuestReady(true);
          return;
        case 'commit':
          opponentCommitRef.current = { round: msg.round, hash: msg.commitment };
          if (pendingRevealRef.current?.round === msg.round) {
            sendRevealNow();
            void tryCompleteOnlineRound();
          }
          return;
        case 'reveal':
          opponentRevealRef.current = { round: msg.round, reveal: msg.reveal };
          void tryCompleteOnlineRound();
          return;
        case 'cheat':
          if (!finalRecord && screen === 'match' && matchId) {
            setOnlineNote(`Server flagged your opponent: ${msg.reason}`);
            finalizeMatch(rounds, 'player', true);
          }
          return;
        case 'bye':
          if (!finalRecord && screen === 'match' && matchId) {
            setOnlineNote(
              msg.reason === 'conceded'
                ? `${opponentSideName} conceded — match awarded to you.`
                : `${opponentSideName} left the match — awarded to you.`
            );
            finalizeMatch(rounds, 'player', true);
          }
          return;
      }
    },
    [
      beginOnlineCountdown,
      finalizeMatch,
      finalRecord,
      matchId,
      opponentSideName,
      resetAttempt,
      resetOnlineProtocol,
      rounds,
      screen,
      sendRevealNow,
      tryCompleteOnlineRound,
    ]
  );

  const peer = usePeerConnection({
    onMessage: (msg) => {
      void handlePeerMessage(msg);
    },
    onOpen: handlePeerOpen,
    onDisconnect: handlePeerDisconnect,
  });
  const serverConn = useServerConnection({
    onMessage: (msg) => {
      void handlePeerMessage(msg);
    },
    onOpen: handlePeerOpen,
    onDisconnect: handlePeerDisconnect,
  });

  // Route duel protocol messages through the selected transport.
  peerSendRef.current = (msg) =>
    onlineTransport === 'server' ? serverConn.send(msg) : peer.send(msg);
  peerRoleRef.current = onlineTransport === 'server' ? serverConn.role : peer.role;
  const onlineRole = onlineTransport === 'server' ? serverConn.role : peer.role;

  const leaveOnline = useCallback(() => {
    suppressDisconnectRef.current = true;
    peer.send({ type: 'bye', reason: 'left' });
    peer.disconnect();
    resetOnlineProtocol();
    setRemotePeerName('');
    setOnlineNote(null);
    if (screen === 'match') {
      resetAttempt();
      setRounds([]);
      setFinalRecord(null);
      setScreen('setup');
    }
  }, [peer, resetAttempt, resetOnlineProtocol, screen]);

  const leaveServer = useCallback(() => {
    suppressDisconnectRef.current = true;
    serverConn.send({ type: 'bye', reason: 'left' });
    serverConn.disconnect();
    resetOnlineProtocol();
    setRemotePeerName('');
    setOnlineNote(null);
    if (screen === 'match') {
      resetAttempt();
      setRounds([]);
      setFinalRecord(null);
      setScreen('setup');
    }
  }, [resetAttempt, resetOnlineProtocol, screen, serverConn]);

  const chooseMode = (next: DuelMode) => {
    if (mode === 'online' && next !== 'online') {
      if (onlineTransport === 'server') leaveServer();
      else leaveOnline();
    }
    setMode(next);
  };

  const chooseTransport = (next: 'manual' | 'server') => {
    if (next === onlineTransport) return;
    if (onlineTransport === 'server') leaveServer();
    else leaveOnline();
    setOnlineTransport(next);
    try {
      localStorage.setItem('enginecube.onlineTransport', next);
    } catch {
      // The current selection still works without browser storage.
    }
  };

  const concedeMatch = () => {
    if (!matchId) return;
    if (mode === 'online') {
      suppressDisconnectRef.current = true;
      if (onlineTransport === 'server') {
        serverConn.send({ type: 'bye', reason: 'conceded' });
        serverConn.disconnect();
      } else {
        peer.send({ type: 'bye', reason: 'conceded' });
        peer.disconnect();
      }
    }
    resetAttempt();
    finalizeMatch(rounds, 'opponent', true);
  };

  const abandonMatch = () => {
    if (!window.confirm('Abandon this duel? It will not be saved to your history.')) return;
    if (mode === 'online') {
      suppressDisconnectRef.current = true;
      if (onlineTransport === 'server') {
        serverConn.send({ type: 'bye', reason: 'left' });
        serverConn.disconnect();
      } else {
        peer.send({ type: 'bye', reason: 'left' });
        peer.disconnect();
      }
      resetOnlineProtocol();
    }
    resetAttempt();
    setRounds([]);
    setFinalRecord(null);
    setScreen('setup');
  };

  const goToSetup = () => {
    resetAttempt();
    setRounds([]);
    setFinalRecord(null);
    setPassScreen(false);
    setOnlineNote(null);
    resetOnlineProtocol();
    setScreen('setup');
  };

  const rematch = () => {
    if (mode === 'online') {
      if (onlineRole === 'host') {
        void startOnlineMatchAsHost();
      } else {
        peerSendRef.current({ type: 'ready' });
        resetOnlineProtocol();
        setRounds([]);
        setFinalRecord(null);
        resetAttempt();
        setPhase('waitingRound');
      }
      return;
    }
    setMatchId(`duel-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
    setMatchStartedAt(Date.now());
    setRounds([]);
    setFinalRecord(null);
    recordedRoundsRef.current = new Set();
    setScreen('match');
    prepareRound(puzzle);
  };

  const copyScramble = () => {
    void navigator.clipboard.writeText(scramble);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1100);
  };

  const displayMainText = () => {
    if (phase === 'inspecting') {
      if (inspectPenalty === 'DNF') return 'DNF';
      if (inspectPenalty === '+2') return '+2';
      return String(Math.max(1, inspectSec));
    }
    if (phase === 'running' && settings.hideTimerWhileRunning) return 'Solving';
    if (phase === 'running') return formatTime(elapsedMs, settings.precision);
    if (phase === 'holding' || phase === 'ready') {
      if (settings.inspection && inspectStartRef.current > 0) {
        if (inspectPenalty === 'DNF') return 'DNF';
        if (inspectPenalty === '+2') return '+2';
        return String(Math.max(1, inspectSec));
      }
      return formatTime(0, settings.precision);
    }
    return formatTime(0, settings.precision);
  };

  const timerClass =
    phase === 'holding'
      ? 'timer-digits amber'
      : phase === 'ready'
        ? 'timer-digits green'
        : phase === 'inspecting'
          ? inspectPenalty === 'DNF'
            ? 'timer-digits red'
            : inspectSec <= 3 || inspectPenalty === '+2'
              ? 'timer-digits amber'
              : 'timer-digits'
          : isRunning && settings.hideTimerWhileRunning
            ? 'timer-digits dimmed'
            : 'timer-digits';

  const opponentProgress = opponentSample
    ? raceProgress(elapsedMs, opponentSample.paceMs)
    : 0;
  const lastMargin =
    lastRound &&
    Number.isFinite(effectiveDuelMs(lastRound.playerMs, lastRound.playerPenalty)) &&
    Number.isFinite(effectiveDuelMs(lastRound.opponentMs, lastRound.opponentPenalty))
      ? Math.abs(
          effectiveDuelMs(lastRound.playerMs, lastRound.playerPenalty) -
            effectiveDuelMs(lastRound.opponentMs, lastRound.opponentPenalty)
        )
      : null;

  const pips = (wins: number) =>
    Array.from({ length: winsNeeded }, (_, i) => (
      <span key={i} className={`win-pip ${i < wins ? 'on' : ''}`} aria-hidden="true" />
    ));

  const penaltyButtons = (side: 'player' | 'opponent', value: Penalty) => (
    <div className="seg-group compact" role="group" aria-label={`${side} penalty`}>
      {PENALTIES.map((pen) => (
        <button
          key={pen}
          className={value === pen ? 'active' : ''}
          onClick={() => adjustPenalty(side, pen)}
        >
          {pen}
        </button>
      ))}
    </div>
  );

  const attestBadge = (
    ms: number | null,
    penalty: Penalty,
    scr: string,
    metrics: CameraMetricsSummary | null
  ) => {
    if (!metrics || metrics.samples === 0) return null;
    const a = assessSolve({ timeMs: ms ?? 0, penalty, scramble: scr, puzzle }, metrics);
    return (
      <span className={`ac-chip ${a.verdict}`}>
        camera {a.verdict} · {Math.round(metrics.coverage * 100)}% motion · still{' '}
        {(metrics.longestStillGapMs / 1000).toFixed(1)}s
      </span>
    );
  };

  return (
    <div className="duel-layout">
      <main className="duel-main">
        {screen === 'setup' ? (
          <section className="duel-card">
            <div className="duel-setup-head">
              <h2>New Duel</h2>
              <span className="pill-tag">
                {puzzleMeta.shortLabel} · First to {winsNeeded}
              </span>
            </div>

            <div className="duel-field">
              <span className="detail-label">Opponent</span>
              <div className="seg-group full">
                <button className={mode === 'ai' ? 'active' : ''} onClick={() => chooseMode('ai')}>
                  Computer
                </button>
                <button className={mode === 'local' ? 'active' : ''} onClick={() => chooseMode('local')}>
                  Friend (same device)
                </button>
                <button className={mode === 'online' ? 'active' : ''} onClick={() => chooseMode('online')}>
                  Online (internet)
                </button>
              </div>
              <p className="muted duel-hint">
                {mode === 'ai'
                  ? 'Race a simulated cuber on the same scramble, live.'
                  : mode === 'online'
                    ? 'Create a room and share its invite link, or join a room with its code.'
                    : 'Pass-and-play: both players solve the same scramble one after another. Times stay hidden until both finish.'}
              </p>
              {mode === 'online' && (
                <div className="row-gap-xs">
                  <button className="btn-sm" onClick={onOpenChallenges}>Challenge by username</button>
                </div>
              )}
            </div>

            <label className="duel-field">
              <span className="detail-label">{mode === 'local' ? 'Player 1 name' : 'Your name'}</span>
              <input
                className="input"
                value={playerName}
                maxLength={18}
                onChange={(e) => setPlayerName(e.target.value)}
                placeholder="You"
              />
            </label>

            {mode === 'ai' ? (
              <div className="duel-field">
                <span className="detail-label">Difficulty</span>
                <div className="diff-grid">
                  {DIFFICULTIES.map((d) => (
                    <button
                      key={d.id}
                      className={`diff-card ${difficultyId === d.id ? 'selected' : ''}`}
                      onClick={() => setDifficultyId(d.id)}
                    >
                      <span className="diff-name">{d.label}</span>
                      <span className="diff-pace mono">
                        ≈ {formatTime(baseline.ms * d.multiplier, settings.precision)} avg
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ) : mode === 'online' ? (
              <>
                <div className="duel-field">
                  <span className="detail-label">Connection method</span>
                  <div className="seg-group full">
                    <button
                      className={onlineTransport === 'server' ? 'active' : ''}
                      onClick={() => chooseTransport('server')}
                    >
                      Server room
                    </button>
                    <button
                      className={onlineTransport === 'manual' ? 'active' : ''}
                      onClick={() => chooseTransport('manual')}
                    >
                      Manual codes (no server)
                    </button>
                  </div>
                </div>
                {onlineTransport === 'server' ? (
                  <ServerLinkPanel
                    conn={serverConn}
                    localName={playerSideName}
                    peerName={remotePeerName}
                    onStartAsHost={() => void startOnlineMatchAsHost()}
                    onLeave={leaveServer}
                  />
                ) : (
                  <OnlineLinkPanel
                    peer={peer}
                    peerName={remotePeerName}
                    onStartAsHost={() => void startOnlineMatchAsHost()}
                    onLeave={leaveOnline}
                  />
                )}
              </>
            ) : (
              <div className="duel-field">
                <span className="detail-label">Player 2 name</span>
                <input
                  className="input"
                  value={friendName}
                  maxLength={18}
                  onChange={(e) => setFriendName(e.target.value)}
                  placeholder="Player 2"
                />
              </div>
            )}

            <div className="duel-form-grid">
              <div className="duel-field">
                <span className="detail-label">Puzzle</span>
                <select
                  className="select-full"
                  value={puzzle}
                  disabled={mode === 'online' && onlineRole === 'guest'}
                  onChange={(e) => setPuzzle(e.target.value as PuzzleId)}
                  aria-label="Puzzle event"
                >
                  <optgroup label="WCA">
                    {PUZZLES.filter((p) => p.category === 'WCA').map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="3×3 & Roux Subsets">
                    {PUZZLES.filter((p) => p.category === '3x3 Subsets').map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </optgroup>
                </select>
              </div>
              <div className="duel-field">
                <span className="detail-label">Format</span>
                <div className="seg-group full">
                  {WIN_OPTIONS.map((n) => (
                    <button
                      key={n}
                      className={winsNeeded === n ? 'active' : ''}
                      disabled={mode === 'online' && onlineRole === 'guest'}
                      onClick={() => setWinsNeeded(n)}
                    >
                      First to {n}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <label className="opt-item">
              <input
                type="checkbox"
                checked={recordToSession}
                onChange={(e) => setRecordToSession(e.target.checked)}
              />
              <span>Record {mode === 'local' ? 'Player 1' : 'my'} solves into “{activeSession.name}”</span>
            </label>

            <label className="opt-item">
              <input
                type="checkbox"
                checked={cameraOpen}
                onChange={(e) => setCameraOpen(e.target.checked)}
              />
              <span>
                Use camera input &amp; anticheat attestation
                {mode === 'online' ? ' (motion stats are hash-committed with your time)' : ''}
              </span>
            </label>

            {mode !== 'online' && (
              <button className="btn-sm primary duel-start-btn" onClick={startMatch}>
                Start Duel
              </button>
            )}

            <div className="duel-rules">
              <span className="detail-label">How it works</span>
              <ul>
                <li>Same scramble for both racers each round. Lower effective time wins the round.</li>
                <li>Hold SPACE (or the pad) to start, press again to stop. {settings.inspection ? '15s inspection is on.' : 'Esc cancels an attempt.'}</li>
                <li>+2 and DNF penalties count. Adjust them after a round, before moving on.</li>
                <li>Draws score no point. First to the target wins the match.</li>
              </ul>
            </div>
          </section>
        ) : (
          <>
            {/* Scoreboard */}
            <section className="scoreboard">
              <div className="score-side">
                <span className="score-name">{playerSideName}</span>
                <span className="score-sub muted">You</span>
                <div className="win-pips">{pips(score.playerWins)}</div>
                {mode === 'local' && turn === 'player' && phase !== 'roundResult' && phase !== 'matchEnd' && (
                  <span className="pill-tag turn-pill">Solving</span>
                )}
              </div>
              <div className="score-center mono">
                <span className="score-nums">
                  {score.playerWins} — {score.opponentWins}
                </span>
                <span className="score-round muted">
                  Round {displayRound} · First to {winsNeeded}
                </span>
              </div>
              <div className="score-side right">
                <span className="score-name">{opponentSideName}</span>
                <span className="score-sub muted">
                  {mode === 'ai' ? puzzleMeta.shortLabel : mode === 'online' ? 'Online' : 'Player 2'}
                </span>
                <div className="win-pips">{pips(score.opponentWins)}</div>
                {mode === 'local' && turn === 'opponent' && phase !== 'roundResult' && phase !== 'matchEnd' && (
                  <span className="pill-tag turn-pill">Solving</span>
                )}
              </div>
            </section>

            {/* Scramble */}
            {!isRunning && !passScreen && (
              <section className="duel-scramble-bar">
                <div className="scramble-bar-head">
                  <span className="pill-tag">{puzzleMeta.shortLabel}</span>
                  <button className="btn-sm" onClick={copyScramble}>
                    {copied ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <div className="duel-scramble-row">
                  <div
                    className={`scramble-text mono ${puzzle === 'megaminx' ? 'multi-line' : ''}`}
                    onClick={copyScramble}
                    title="Click to copy"
                  >
                    {scramble}
                  </div>
                  {previewCube && (
                    <div className="net-preview-card duel-net">
                      <CubeNet cube={previewCube} width={150} />
                    </div>
                  )}
                </div>
              </section>
            )}

            {/* Opponent race panel */}
            {phase !== 'roundResult' && phase !== 'matchEnd' && (
              <section className="race-panel">
                <div className="race-head">
                  <span className="race-name">{opponentSideName}</span>
                  <span className="race-status mono">
                    {mode === 'ai'
                      ? opponentFinished
                        ? 'Finished — stop your timer to lock in'
                        : isRunning
                          ? 'Racing…'
                          : 'Waiting for start'
                      : mode === 'online'
                        ? phase === 'waitingRound'
                          ? 'Waiting for host'
                          : phase === 'countdown'
                            ? 'Starting…'
                            : phase === 'commitWait'
                              ? 'You locked in — waiting opponent'
                              : phase === 'revealWait'
                                ? 'Revealing…'
                                : isRunning
                                  ? 'Racing on their device'
                                  : 'Ready when you are'
                        : passScreen
                          ? 'Up next'
                          : turn === 'opponent'
                            ? 'Solving now'
                            : 'Waiting — same scramble'}
                  </span>
                </div>
                <div
                  className="race-bar-track"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round((mode === 'ai' ? opponentProgress : turn === 'opponent' ? raceProgress(elapsedMs, baseline.ms) : 0) * 100)}
                  aria-label={`${opponentSideName} race progress`}
                >
                  <div
                    className={`race-bar-fill ${opponentFinished ? 'finished' : ''}`}
                    style={{
                      width: `${
                        (mode === 'ai'
                          ? opponentFinished
                            ? 1
                            : opponentProgress
                          : turn === 'opponent' && isRunning
                            ? raceProgress(elapsedMs, baseline.ms)
                            : 0) * 100
                      }%`,
                    }}
                  />
                </div>
              </section>
            )}

            {cameraOpen && (
              <CameraPanel
                running={isRunning}
                onAutoStop={handleCameraAutoStop}
                onMetrics={(m) => {
                  cameraMetricsRef.current = m;
                }}
              />
            )}

            {passScreen ? (
              <section className="duel-panel center-panel">
                <h3>
                  {opponentSideName}, you’re up
                </h3>
                <p className="muted">
                  {playerSideName}’s time is locked in. Solve the same scramble on this device.
                </p>
                <button
                  className="btn-sm primary"
                  onClick={() => {
                    setPassScreen(false);
                    setTurn('opponent');
                    resetAttempt();
                  }}
                >
                  I’m ready — {opponentSideName}
                </button>
              </section>
            ) : phase === 'waitingRound' ||
              phase === 'countdown' ||
              phase === 'commitWait' ||
              phase === 'revealWait' ? (
              <section className="duel-panel center-panel">
                {phase === 'countdown' ? (
                  <>
                    <div className="countdown-digits mono">{countdownSec}</div>
                    <p className="muted">
                      Round {displayRound} — same scramble on both devices. Get ready…
                    </p>
                  </>
                ) : phase === 'waitingRound' ? (
                  <>
                    <h3>Waiting for the host</h3>
                    <p className="muted">
                      {onlineNote ??
                        'The host will reveal the next scramble (committed by hash in advance, so it cannot be swapped).'}
                    </p>
                  </>
                ) : phase === 'commitWait' ? (
                  <>
                    <h3>Time locked in</h3>
                    <p className="mono final-score-sm">
                      {formatTime(elapsedMs, settings.precision)}
                    </p>
                    <p className="muted">
                      Commitment sent — waiting for your opponent to lock in theirs.
                    </p>
                  </>
                ) : (
                  <>
                    <h3>Revealing…</h3>
                    <p className="muted">
                      Both times are hash-committed. Waiting for the opponent’s reveal to verify
                      and score the round.
                    </p>
                  </>
                )}
                {onlineNote && phase !== 'waitingRound' && (
                  <p className="text-red duel-hint">{onlineNote}</p>
                )}
              </section>
            ) : phase === 'roundResult' && lastRound ? (
              <section
                className={`duel-panel result-panel ${
                  lastRound.winner === 'player'
                    ? 'win'
                    : lastRound.winner === 'opponent'
                      ? 'lose'
                      : 'draw'
                }`}
              >
                <h3 className="result-title">
                  {lastRound.winner === 'player'
                    ? `${playerSideName} win${playerSideName === 'You' ? '' : 's'} the round`
                    : lastRound.winner === 'opponent'
                      ? `${opponentSideName} win${opponentSideName === 'You' ? '' : 's'} the round`
                      : 'Draw — no point scored'}
                </h3>
                {lastMargin !== null && lastRound.winner !== 'draw' && (
                  <p className="muted mono result-margin">
                    by {formatTime(lastMargin, settings.precision)}
                  </p>
                )}
                <div className="result-times">
                  <div className={`result-time-card ${lastRound.winner === 'player' ? 'winner' : ''}`}>
                    <span className="detail-label">{playerSideName}</span>
                    <span className="result-time mono">
                      {fmtSide(lastRound.playerMs, lastRound.playerPenalty, scramble, puzzle, settings.precision)}
                    </span>
                    {penaltyButtons('player', lastRound.playerPenalty)}
                    {attestBadge(
                      lastRound.playerMs,
                      lastRound.playerPenalty,
                      lastRound.scramble,
                      lastRound.playerMetrics ?? null
                    )}
                  </div>
                  <div className={`result-time-card ${lastRound.winner === 'opponent' ? 'winner' : ''}`}>
                    <span className="detail-label">{opponentSideName}</span>
                    <span className="result-time mono">
                      {fmtSide(lastRound.opponentMs, lastRound.opponentPenalty, scramble, puzzle, settings.precision)}
                    </span>
                    {mode === 'local'
                      ? penaltyButtons('opponent', lastRound.opponentPenalty)
                      : opponentSample?.penalty === 'DNF' && (
                          <span className="muted duel-hint">DNF’d this scramble</span>
                        )}
                    {mode === 'online' &&
                      attestBadge(
                        lastRound.opponentMs,
                        lastRound.opponentPenalty,
                        lastRound.scramble,
                        lastRound.opponentMetrics ?? null
                      )}
                  </div>
                </div>
                {lastRound.note && (
                  <p className="text-amber mono result-margin">{lastRound.note}</p>
                )}
                <p className="muted duel-hint">
                  {mode === 'online'
                    ? 'Times were hash-committed before anyone revealed — penalties are locked in.'
                    : 'Adjust penalties now — they lock when you continue.'}
                </p>
                <button
                  className="btn-sm primary duel-start-btn"
                  disabled={mode === 'online' && onlineRole === 'host' && !decided && !guestReady}
                  onClick={advanceRound}
                >
                  {decided
                    ? 'Finish match'
                    : mode === 'online'
                      ? onlineRole === 'host'
                        ? guestReady
                          ? `Start round ${rounds.length + 1}`
                          : 'Waiting for opponent…'
                        : 'Ready for next round'
                      : 'Next round'}
                </button>
              </section>
            ) : phase === 'matchEnd' && finalRecord ? (
              <section
                className={`duel-panel result-panel ${finalRecord.winner === 'player' ? 'win' : finalRecord.winner === 'opponent' ? 'lose' : ''}`}
              >
                <h3 className="result-title">
                  {finalRecord.winner === 'draw' ? 'Match tied' : finalRecord.winner === 'player'
                    ? `${playerSideName} win${playerSideName === 'You' ? '' : 's'} the match!`
                    : `${opponentSideName} win${opponentSideName === 'You' ? '' : 's'} the match`}
                </h3>
                <p className="mono final-score">
                  {finalRecord.playerWins} — {finalRecord.opponentWins}
                </p>
                <p className="muted">
                  {finalRecord.forfeited
                    ? 'Match conceded. '
                    : ''}
                  {finalRecord.rounds.length} round{finalRecord.rounds.length === 1 ? '' : 's'} ·{' '}
                  {puzzleMeta.label} ·                   {finalRecord.mode === 'ai'
                    ? 'vs Computer'
                    : finalRecord.mode === 'online'
                      ? 'Online'
                      : 'Local 2P'}
                </p>
                <div className="row-gap-xs center-row">
                  <button className="btn-sm primary" onClick={rematch}>
                    Rematch
                  </button>
                  <button className="btn-sm" onClick={goToSetup}>
                    New duel
                  </button>
                </div>
              </section>
            ) : (
              <div
                className="timer-pad duel-pad"
                onPointerDown={(e) => {
                  if (!e.isPrimary || e.button !== 0) return;
                  if ((e.target as HTMLElement).closest('button, input, select, form')) return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  beginHold();
                }}
                onPointerUp={(e) => {
                  if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
                  releaseHold();
                }}
                onLostPointerCapture={(e) => {
                  if (e.target !== e.currentTarget) return;
                  clearHoldTimer();
                  const phase = phaseRef.current;
                  if (phase === 'holding' || phase === 'ready') {
                    setPhase(settings.inspection && inspectStartRef.current > 0 ? 'inspecting' : 'idle');
                  }
                }}
              >
                <div className="timer-readout-group">
                  <div className={timerClass}>{displayMainText()}</div>
                  <div className="timer-keyhint mono">
                    {mode === 'local' && <>{currentSolverName} · </>}
                    <span className="keyboard-hint">
                      {settings.inspection ? 'SPACE · Inspect / Start' : 'HOLD SPACE · Start'}
                    </span>
                    <span className="touch-hint">
                      {isRunning ? 'Tap to stop' : phase === 'idle' && settings.inspection
                        ? 'Tap to inspect'
                        : 'Hold until green, then release'}
                    </span>
                  </div>
                  {phase === 'inspecting' && (
                    <div className="timer-keyhint mono">
                      {inspectPenalty === 'OK'
                        ? <span className="keyboard-hint">Inspection · Hold SPACE to start</span>
                        : `INSPECTION PENALTY: ${inspectPenalty}`}
                    </div>
                  )}
                  {opponentFinished && (
                    <div className="timer-keyhint mono text-red">
                      {opponentSideName} finished first
                    </div>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </main>

      <aside className="duel-side">
        {screen === 'match' && phase !== 'matchEnd' && (
          <div className="sidebar-section">
            <div className="detail-label-row">
              <span className="detail-label">This match</span>
              <span className="pill-tag">{puzzleMeta.shortLabel}</span>
            </div>
            {rounds.length === 0 ? (
              <p className="muted duel-live-empty">No rounds played yet.</p>
            ) : (
              <div className="duel-rounds mono">
                {rounds.map((r) => (
                  <div key={r.round} className="duel-round-row">
                    <span className="muted">R{r.round}</span>
                    <span className={r.winner === 'player' ? 'accent' : ''}>
                      {fmtSide(r.playerMs, r.playerPenalty, r.scramble, puzzle, settings.precision)}
                    </span>
                    <span className={r.winner === 'opponent' ? 'text-red' : ''}>
                      {fmtSide(r.opponentMs, r.opponentPenalty, r.scramble, puzzle, settings.precision)}
                    </span>
                    <span
                      className={`round-winner ${
                        r.winner === 'player' ? 'w' : r.winner === 'opponent' ? 'l' : 'd'
                      }`}
                    >
                      {r.winner === 'player' ? 'W' : r.winner === 'opponent' ? 'L' : 'D'}
                    </span>
                  </div>
                ))}
              </div>
            )}
            <div className="row-gap-xs mt-sm">
              <button className="btn-sm danger-btn" onClick={concedeMatch}>
                Concede match
              </button>
              <button className="btn-sm" onClick={abandonMatch}>
                Abandon
              </button>
            </div>
          </div>
        )}

        <div className="sidebar-section">
          <span className="detail-label">Lifetime duels</span>
          <table className="stats-table mono duel-stats-table">
            <tbody>
              <tr>
                <td>Matches</td>
                <td>
                  {statsAll.matchWins}W — {statsAll.matchLosses}L{statsAll.matchDraws > 0 && ` — ${statsAll.matchDraws}D`}
                </td>
                <td className="accent">
                  {statsAll.winRate === null
                    ? '—'
                    : `${Math.round(statsAll.winRate * 100)}%`}
                </td>
              </tr>
              <tr>
                <td>Rounds</td>
                <td>
                  {statsAll.roundWins}W — {statsAll.roundLosses}L
                </td>
                <td>{statsAll.roundDraws} draws</td>
              </tr>
              <tr>
                <td>Streak</td>
                <td>
                  {statsAll.currentStreak
                    ? `${statsAll.currentStreak.type}×${statsAll.currentStreak.count}`
                    : '—'}
                </td>
                <td>best W×{statsAll.bestStreak}</td>
              </tr>
              <tr>
                <td>vs Computer</td>
                <td>
                  {statsAi.matchWins}W — {statsAi.matchLosses}L
                </td>
                <td className="muted">{statsAi.matchesPlayed} played</td>
              </tr>
              <tr>
                <td>Local 2P</td>
                <td>
                  {statsLocal.matchWins}W — {statsLocal.matchLosses}L
                </td>
                <td className="muted">{statsLocal.matchesPlayed} played</td>
              </tr>
              <tr>
                <td>Online</td>
                <td>
                  {statsOnline.matchWins}W — {statsOnline.matchLosses}L{statsOnline.matchDraws > 0 && ` — ${statsOnline.matchDraws}D`}
                </td>
                <td className="muted">{statsOnline.matchesPlayed} played</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="sidebar-section duel-history-section">
          <div className="detail-label-row">
            <span className="detail-label">Recent matches</span>
            {duels.length > 0 && (
              <button
                className="btn-link danger"
                onClick={() => {
                  if (window.confirm('Clear all duel history?')) onClearDuels();
                }}
              >
                Clear
              </button>
            )}
          </div>
          {duels.length === 0 ? (
            <p className="muted duel-live-empty">No duels yet — your results will show up here.</p>
          ) : (
            <div className="duel-history">
              {duels.slice(0, 10).map((d) => (
                <div key={d.id} className="duel-history-row">
                  <span className={`history-wl ${d.winner === 'player' ? 'w' : d.winner === 'opponent' ? 'l' : ''}`}>
                    {d.winner === 'draw' ? 'D' : d.winner === 'player' ? 'W' : 'L'}
                  </span>
                  <span className="duel-history-main">
                    <span className="duel-history-opp">
                      {d.playerName} vs {d.mode === 'ai'
                        ? LEGACY_BOT_LEVELS.get(d.opponentName) ?? d.opponentName
                        : d.opponentName}
                      {d.forfeited ? ' (conceded)' : ''}
                    </span>
                    <span className="muted mono duel-history-meta">
                      {getPuzzleMeta(d.puzzle).shortLabel} ·{' '}
                      {d.mode === 'ai' ? 'Computer' : d.mode === 'online' ? 'Online' : 'Local'} ·{' '}
                      {new Date(d.finishedAt).toLocaleDateString()}
                    </span>
                  </span>
                  <span className="mono">
                    {d.playerWins}—{d.opponentWins}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
