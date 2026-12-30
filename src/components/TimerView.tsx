import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { applyMoves, createSolvedCube } from '../engine/cube';
import { generateScramble, getPuzzleMeta, PuzzleId, PUZZLES } from '../engine/scramble';
import {
  computeSessionStats,
  computeWcaAverage,
  formatSolveTime,
  formatTime,
  parseManualTimeInput,
  Penalty,
  SolveRecord,
} from '../engine/stats';
import {
  assessSolves,
  CameraMetricsSummary,
  lastSealedHash,
  sealSolve,
} from '../engine/anticheat';
import { playBeep } from '../utils/audio';
import { AppSettings, Session } from '../utils/storage';
import { CameraPanel } from './CameraPanel';
import { CubeNet } from './CubeNet';
import { TrendChart } from './TrendChart';

type TimerPhase = 'idle' | 'inspecting' | 'holding' | 'ready' | 'running' | 'stopped_wait';

interface TimerViewProps {
  sessions: Session[];
  activeSession: Session;
  settings: AppSettings;
  focusMode: boolean;
  externalScramble: { puzzle: PuzzleId; scramble: string; nonce: number } | null;
  onConsumeExternalScramble: () => void;
  onSelectSession: (id: string) => void;
  onCreateSession: (name: string, puzzle: PuzzleId) => void;
  onRenameSession: (id: string, name: string) => void;
  onDeleteSession: (id: string) => void;
  onClearSession: (id: string) => void;
  onChangePuzzle: (puzzle: PuzzleId) => void;
  onAddSolve: (solve: SolveRecord) => void;
  onUpdatePenalty: (solveId: string, penalty: Penalty) => void;
  onDeleteSolve: (solveId: string) => void;
  onUpdateSolveNote: (solveId: string, note: string) => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onExportCSV: () => void;
  onExportJSON: () => void;
  onImportJSON: (file: File) => void;
  onTypingChange?: (typing: boolean) => void;
}

export function TimerView({
  sessions,
  activeSession,
  settings,
  focusMode,
  externalScramble,
  onConsumeExternalScramble,
  onSelectSession,
  onCreateSession,
  onRenameSession,
  onDeleteSession,
  onClearSession,
  onChangePuzzle,
  onAddSolve,
  onUpdatePenalty,
  onDeleteSolve,
  onUpdateSolveNote,
  onUpdateSettings,
  onExportCSV,
  onExportJSON,
  onImportJSON,
}: TimerViewProps) {
  const puzzle = activeSession.puzzle;
  const puzzleMeta = getPuzzleMeta(puzzle);
  const solves = activeSession.solves;

  const [history, setHistory] = useState<string[]>(() => [generateScramble(puzzle)]);
  const [historyIdx, setHistoryIdx] = useState(0);
  const currentScramble = history[historyIdx] ?? '';

  const [phase, setPhase] = useState<TimerPhase>('idle');
  const [elapsedMs, setElapsedMs] = useState(0);
  const [inspectSec, setInspectSec] = useState(15);
  const [inspectPenalty, setInspectPenalty] = useState<Penalty>('OK');
  const [manualMode, setManualMode] = useState(false);
  const [manualInput, setManualInput] = useState('');
  const [copiedScramble, setCopiedScramble] = useState(false);
  const [selectedSolveId, setSelectedSolveId] = useState<string | null>(null);
  const [newSessionOpen, setNewSessionOpen] = useState(false);
  const [newSessionName, setNewSessionName] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const startTimeRef = useRef(0);
  const inspectStartRef = useRef(0);
  const rafRef = useRef(0);
  const holdTimerRef = useRef(0);
  const phaseRef = useRef<TimerPhase>('idle');
  const inspectPenaltyRef = useRef<Penalty>('OK');
  const warned8Ref = useRef(false);
  const warned12Ref = useRef(false);
  const prevPuzzleRef = useRef<PuzzleId>(puzzle);
  const cameraMetricsRef = useRef<CameraMetricsSummary | null>(null);

  phaseRef.current = phase;
  inspectPenaltyRef.current = inspectPenalty;

  const nextScramble = useCallback(
    (targetPuzzle?: PuzzleId) => {
      const p = targetPuzzle ?? puzzle;
      const next = generateScramble(p);
      setHistory((prev) => {
        const sliced = prev.slice(0, historyIdx + 1);
        return [...sliced, next].slice(-50);
      });
      setHistoryIdx((idx) => Math.min(idx + 1, 49));
    },
    [puzzle, historyIdx]
  );

  // Reset scramble when active puzzle changes
  useEffect(() => {
    if (prevPuzzleRef.current !== puzzle) {
      prevPuzzleRef.current = puzzle;
      setHistory([generateScramble(puzzle)]);
      setHistoryIdx(0);
    }
  }, [puzzle]);

  // Accept scramble sent from Scramble Generator or Method Trainer
  useEffect(() => {
    if (!externalScramble) return;
    if (externalScramble.puzzle !== puzzle) {
      onChangePuzzle(externalScramble.puzzle);
      prevPuzzleRef.current = externalScramble.puzzle;
    }
    setHistory((prev) => [...prev, externalScramble.scramble].slice(-50));
    setHistoryIdx((prev) => Math.min(prev + 1, 49));
    onConsumeExternalScramble();
  }, [externalScramble, onChangePuzzle, onConsumeExternalScramble, puzzle]);

  const stopRaf = () => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
  };

  const clearHoldTimer = () => {
    if (holdTimerRef.current) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = 0;
    }
  };

  const runLoop = useCallback(() => {
    const p = phaseRef.current;
    if (p === 'running') {
      setElapsedMs(performance.now() - startTimeRef.current);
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

  const finishSolve = useCallback(() => {
    const finalMs = Math.max(10, Math.round(performance.now() - startTimeRef.current));
    stopRaf();
    setElapsedMs(finalMs);
    setPhase('stopped_wait');
    const penalty: Penalty = settings.inspection ? inspectPenaltyRef.current : 'OK';
    const base = {
      timeMs: finalMs,
      penalty,
      scramble: currentScramble,
      puzzle,
      timestamp: Date.now(),
    };
    onAddSolve({
      id: `sv-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      ...base,
      integrity: sealSolve(base, lastSealedHash(solves), cameraOpen ? cameraMetricsRef.current : null),
    });
    inspectStartRef.current = 0;
    setInspectPenalty('OK');
    nextScramble();
  }, [cameraOpen, currentScramble, nextScramble, onAddSolve, puzzle, settings.inspection, solves]);

  const handleCameraAutoStop = useCallback(() => {
    if (phaseRef.current === 'running') finishSolve();
  }, [finishSolve]);

  const beginHold = useCallback(() => {
    const p = phaseRef.current;
    if (p === 'running') {
      finishSolve();
      return;
    }
    if (p === 'stopped_wait') return;

    // Start inspection first if enabled and currently idle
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

    // Begin hold-to-ready
    clearHoldTimer();
    if (settings.holdDelayMs === 0) {
      setPhase('ready');
    } else {
      setPhase('holding');
      holdTimerRef.current = window.setTimeout(() => {
        if (phaseRef.current === 'holding') {
          setPhase('ready');
        }
      }, settings.holdDelayMs);
    }
  }, [finishSolve, runLoop, settings.holdDelayMs, settings.inspection]);

  const releaseHold = useCallback(() => {
    const p = phaseRef.current;
    clearHoldTimer();
    if (p === 'stopped_wait') {
      setPhase('idle');
      return;
    }
    if (p === 'ready') {
      startTimeRef.current = performance.now();
      setElapsedMs(0);
      setPhase('running');
      stopRaf();
      rafRef.current = requestAnimationFrame(runLoop);
      return;
    }
    if (p === 'holding') {
      if (settings.inspection && inspectStartRef.current > 0) {
        setPhase('inspecting');
      } else {
        setPhase('idle');
      }
    }
  }, [runLoop, settings.inspection]);

  // Keyboard shortcuts & stackmat spacebar handling
  useEffect(() => {
    const isInputFocused = (t: EventTarget | null) => {
      if (!(t instanceof HTMLElement)) return false;
      return t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (selectedSolveId || newSessionOpen || renaming) {
        if (e.key === 'Escape') {
          setSelectedSolveId(null);
          setNewSessionOpen(false);
          setRenaming(false);
        }
        return;
      }

      if (phaseRef.current === 'running') {
        if (!e.repeat) {
          e.preventDefault();
          finishSolve();
        }
        return;
      }

      if (e.key === 'Escape' && (phaseRef.current === 'inspecting' || phaseRef.current === 'holding' || phaseRef.current === 'ready')) {
        stopRaf();
        clearHoldTimer();
        inspectStartRef.current = 0;
        setInspectPenalty('OK');
        setPhase('idle');
        return;
      }

      if (isInputFocused(e.target)) return;

      // Shortcuts (when idle)
      if (phaseRef.current === 'idle' || phaseRef.current === 'inspecting') {
        const last = solves[solves.length - 1];
        if (e.altKey && e.key === '2' && last) {
          e.preventDefault();
          onUpdatePenalty(last.id, last.penalty === '+2' ? 'OK' : '+2');
          return;
        }
        if (e.altKey && (e.key === 'd' || e.key === 'D') && last) {
          e.preventDefault();
          onUpdatePenalty(last.id, last.penalty === 'DNF' ? 'OK' : 'DNF');
          return;
        }
        if (e.altKey && (e.key === 'n' || e.key === 'N')) {
          e.preventDefault();
          nextScramble();
          return;
        }
        if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z') && last) {
          e.preventDefault();
          onDeleteSolve(last.id);
          return;
        }
      }

      if (e.code === 'Space' && !manualMode) {
        e.preventDefault();
        if (e.repeat) return;
        beginHold();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (isInputFocused(e.target)) return;
      if (e.code === 'Space' && !manualMode) {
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
  }, [
    beginHold,
    finishSolve,
    manualMode,
    newSessionOpen,
    nextScramble,
    onDeleteSolve,
    onUpdatePenalty,
    releaseHold,
    renaming,
    selectedSolveId,
    solves,
  ]);

  useEffect(() => {
    return () => {
      stopRaf();
      clearHoldTimer();
    };
  }, []);

  const stats = useMemo(() => computeSessionStats(solves), [solves]);
  const ac = useMemo(() => {
    const map = assessSolves(solves);
    let trusted = 0;
    let review = 0;
    let flagged = 0;
    let unsealed = 0;
    let brokenLinks = 0;
    for (const s of solves) {
      if (!s.integrity) {
        unsealed++;
        continue;
      }
      const a = map.get(s.id);
      if (!a) continue;
      if (!a.chainOk) brokenLinks++;
      if (a.verdict === 'trusted') trusted++;
      else if (a.verdict === 'review') review++;
      else flagged++;
    }
    return { map, trusted, review, flagged, unsealed, brokenLinks };
  }, [solves]);
  const verdictOf = (s: SolveRecord) =>
    !s.integrity ? ('unsealed' as const) : (ac.map.get(s.id)?.verdict ?? 'review');
  const lastSolve = solves[solves.length - 1] ?? null;

  const previewCube = useMemo(() => {
    if (!puzzleMeta.cubePreviewSize || !currentScramble) return null;
    return applyMoves(createSolvedCube(puzzleMeta.cubePreviewSize, 'wca'), currentScramble);
  }, [currentScramble, puzzleMeta.cubePreviewSize]);

  const selectedSolve = solves.find((s) => s.id === selectedSolveId) ?? null;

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
    if (lastSolve) return formatSolveTime(lastSolve, settings.precision);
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
      : phase === 'running' && settings.hideTimerWhileRunning
      ? 'timer-digits dimmed'
      : lastSolve?.penalty === 'DNF' && phase === 'idle'
      ? 'timer-digits red'
      : lastSolve?.penalty === '+2' && phase === 'idle'
      ? 'timer-digits amber'
      : 'timer-digits';

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const ms = parseManualTimeInput(manualInput.replace(',', '.'));
    if (ms === null) return;
    const base = {
      timeMs: ms,
      penalty: 'OK' as Penalty,
      scramble: currentScramble,
      puzzle,
      timestamp: Date.now(),
    };
    onAddSolve({
      id: `sv-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      ...base,
      // Manual entries are sealed without camera attestation (verdict: review).
      integrity: sealSolve(base, lastSealedHash(solves), null),
    });
    setManualInput('');
    nextScramble();
  };

  const copyScramble = () => {
    void navigator.clipboard.writeText(currentScramble);
    setCopiedScramble(true);
    window.setTimeout(() => setCopiedScramble(false), 1100);
  };

  const isRunning = phase === 'running';
  const showSidebar = !focusMode && !isRunning;

  return (
    <div className={`timer-layout ${showSidebar ? '' : 'focus'}`}>
      {/* Left Sidebar: Sessions, Stats, Trend, History */}
      {showSidebar && (
        <aside className="timer-sidebar">
          <div className="sidebar-section">
            <div className="session-bar">
              <select
                className="select-full"
                value={activeSession.id}
                onChange={(e) => onSelectSession(e.target.value)}
                aria-label="Session"
              >
                {sessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.solves.length})
                  </option>
                ))}
              </select>
              <button
                className="btn-icon-sm"
                title="New session"
                onClick={() => {
                  setNewSessionName('');
                  setNewSessionOpen((v) => !v);
                }}
              >
                +
              </button>
            </div>

            {newSessionOpen && (
              <form
                className="inline-editor mt-xs"
                onSubmit={(e) => {
                  e.preventDefault();
                  const label = newSessionName.trim() || `${puzzleMeta.shortLabel} Session`;
                  onCreateSession(label, puzzle);
                  setNewSessionOpen(false);
                }}
              >
                <input
                  className="input"
                  placeholder="Session name"
                  value={newSessionName}
                  onChange={(e) => setNewSessionName(e.target.value)}
                  autoFocus
                />
                <button className="btn-sm primary" type="submit">
                  Add
                </button>
              </form>
            )}

            {renaming && (
              <form
                className="inline-editor mt-xs"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (renameDraft.trim()) onRenameSession(activeSession.id, renameDraft.trim());
                  setRenaming(false);
                }}
              >
                <input
                  className="input"
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  autoFocus
                />
                <button className="btn-sm primary" type="submit">
                  Save
                </button>
              </form>
            )}

            <div className="session-actions">
              <button
                className="btn-link"
                onClick={() => {
                  setRenameDraft(activeSession.name);
                  setRenaming((v) => !v);
                }}
              >
                Rename
              </button>
              <button className="btn-link" onClick={onExportCSV}>
                CSV
              </button>
              <button className="btn-link" onClick={onExportJSON}>
                Export
              </button>
              <button className="btn-link" onClick={() => fileInputRef.current?.click()}>
                Import
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) onImportJSON(file);
                  e.target.value = '';
                }}
              />
              {solves.length > 0 && (
                <button
                  className="btn-link danger"
                  onClick={() => {
                    if (window.confirm(`Clear all ${solves.length} solves in "${activeSession.name}"?`)) {
                      onClearSession(activeSession.id);
                    }
                  }}
                >
                  Clear
                </button>
              )}
              {sessions.length > 1 && (
                <button
                  className="btn-link danger"
                  onClick={() => {
                    if (window.confirm(`Delete session "${activeSession.name}"?`)) {
                      onDeleteSession(activeSession.id);
                    }
                  }}
                >
                  Delete
                </button>
              )}
            </div>
          </div>

          <div className="sidebar-section">
            <table className="stats-table mono">
              <thead>
                <tr>
                  <th>Metric</th>
                  <th>Curr</th>
                  <th>Best</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Time</td>
                  <td>{formatTime(stats.current, settings.precision)}</td>
                  <td className="accent">{formatTime(stats.best, settings.precision)}</td>
                </tr>
                <tr>
                  <td>mo3</td>
                  <td>{formatTime(stats.mo3, settings.precision)}</td>
                  <td>{formatTime(stats.bestMo3, settings.precision)}</td>
                </tr>
                <tr>
                  <td>ao5</td>
                  <td>{formatTime(stats.ao5, settings.precision)}</td>
                  <td>{formatTime(stats.bestAo5, settings.precision)}</td>
                </tr>
                <tr>
                  <td>ao12</td>
                  <td>{formatTime(stats.ao12, settings.precision)}</td>
                  <td>{formatTime(stats.bestAo12, settings.precision)}</td>
                </tr>
                <tr>
                  <td>ao50</td>
                  <td>{formatTime(stats.ao50, settings.precision)}</td>
                  <td>{formatTime(stats.bestAo50, settings.precision)}</td>
                </tr>
                <tr>
                  <td>ao100</td>
                  <td>{formatTime(stats.ao100, settings.precision)}</td>
                  <td>{formatTime(stats.bestAo100, settings.precision)}</td>
                </tr>
              </tbody>
            </table>
            <div className="stats-foot mono">
              <span>n = {stats.validCount}/{stats.count}</span>
              <span>mean {formatTime(stats.mean, settings.precision)}</span>
            </div>
          </div>

          {solves.length > 0 && (
            <div className="sidebar-section">
              <div className="detail-label-row">
                <span className="detail-label">Anticheat</span>
                <span className="pill-tag mono">
                  {ac.brokenLinks === 0 ? 'chain intact' : `${ac.brokenLinks} broken link${ac.brokenLinks === 1 ? '' : 's'}`}
                </span>
              </div>
              <div className="ac-chips mono">
                <span className="ac-chip trusted">{ac.trusted} trusted</span>
                <span className="ac-chip review">{ac.review} review</span>
                <span className="ac-chip flagged">{ac.flagged} flagged</span>
                {ac.unsealed > 0 && <span className="ac-chip">{ac.unsealed} unsealed</span>}
              </div>
              <p className="muted duel-hint mt-xs">
                {ac.flagged > 0
                  ? 'Flagged solves are marked with a red dot in history — tap one for details.'
                  : cameraOpen
                    ? 'Camera attestation on: new solves are scored against motion coverage and pace.'
                    : 'Open the camera panel to attest solves with motion data.'}
              </p>
            </div>
          )}

          <div className="sidebar-section">
            <TrendChart solves={solves} precision={settings.precision} />
          </div>

          <div className="sidebar-history">
            <div className="history-head">
              <span>#</span>
              <span>Time</span>
              <span>ao5</span>
              <span></span>
            </div>
            <div className="history-scroll">
              {solves.length === 0 ? (
                <div className="history-empty">No solves</div>
              ) : (
                [...solves].reverse().map((s, revIdx) => {
                  const idx = solves.length - 1 - revIdx;
                  const rowAo5 = idx >= 4 ? computeWcaAverage(solves.slice(0, idx + 1), 5) : null;
                  return (
                    <div
                      key={s.id}
                      className="history-row mono"
                      onClick={() => setSelectedSolveId(s.id)}
                    >
                      <span className="muted" title={`Anticheat: ${verdictOf(s)}`}>
                        <span className={`ac-dot ${verdictOf(s)}`} /> {idx + 1}
                      </span>
                      <span
                        className={
                          s.penalty === 'DNF'
                            ? 'text-red'
                            : s.penalty === '+2'
                            ? 'text-amber'
                            : ''
                        }
                      >
                        {formatSolveTime(s, settings.precision)}
                      </span>
                      <span className="muted">{formatTime(rowAo5, settings.precision)}</span>
                      <span
                        className="row-actions"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          className={`micro-btn ${s.penalty === '+2' ? 'amber' : ''}`}
                          onClick={() => onUpdatePenalty(s.id, s.penalty === '+2' ? 'OK' : '+2')}
                          title="+2"
                        >
                          +2
                        </button>
                        <button
                          className={`micro-btn ${s.penalty === 'DNF' ? 'red' : ''}`}
                          onClick={() => onUpdatePenalty(s.id, s.penalty === 'DNF' ? 'OK' : 'DNF')}
                          title="DNF"
                        >
                          D
                        </button>
                        <button
                          className="micro-btn"
                          onClick={() => onDeleteSolve(s.id)}
                          title="Delete"
                        >
                          ×
                        </button>
                      </span>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </aside>
      )}

      {/* Main Stage */}
      <main className="timer-stage">
        {/* Top scramble control bar */}
        {!isRunning && (
          <div className="scramble-bar">
            <div className="scramble-controls-row">
              <select
                className="select-sm"
                value={puzzle}
                onChange={(e) => onChangePuzzle(e.target.value as PuzzleId)}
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

              <div className="row-gap-xs">
                <button
                  className="btn-sm"
                  onClick={() => setHistoryIdx((i) => Math.max(0, i - 1))}
                  disabled={historyIdx === 0}
                >
                  Prev
                </button>
                <button className="btn-sm" onClick={() => nextScramble()}>
                  Next
                </button>
                <button className="btn-sm" onClick={copyScramble}>
                  {copiedScramble ? 'Copied' : 'Copy'}
                </button>
                <button
                  className={`btn-sm ${manualMode ? 'active-btn' : ''}`}
                  onClick={() => setManualMode((v) => !v)}
                >
                  Type
                </button>
                <button
                  className={`btn-sm ${settingsOpen ? 'active-btn' : ''}`}
                  onClick={() => setSettingsOpen((v) => !v)}
                >
                  Options
                </button>
                <button
                  className={`btn-sm ${cameraOpen ? 'active-btn' : ''}`}
                  onClick={() => setCameraOpen((v) => !v)}
                  title="Camera input + anticheat attestation"
                >
                  Camera
                </button>
              </div>
            </div>

            {settingsOpen && (
              <div className="timer-options-popover">
                <label className="opt-item">
                  <input
                    type="checkbox"
                    checked={settings.inspection}
                    onChange={(e) => onUpdateSettings({ inspection: e.target.checked })}
                  />
                  <span>WCA 15s inspection</span>
                </label>
                <label className="opt-item">
                  <input
                    type="checkbox"
                    checked={settings.inspectionSound}
                    onChange={(e) => onUpdateSettings({ inspectionSound: e.target.checked })}
                  />
                  <span>8s / 12s tone</span>
                </label>
                <label className="opt-item">
                  <input
                    type="checkbox"
                    checked={settings.hideTimerWhileRunning}
                    onChange={(e) => onUpdateSettings({ hideTimerWhileRunning: e.target.checked })}
                  />
                  <span>Hide while running</span>
                </label>
                <label className="opt-item">
                  <input
                    type="checkbox"
                    checked={settings.showNetPreview}
                    onChange={(e) => onUpdateSettings({ showNetPreview: e.target.checked })}
                  />
                  <span>Cube net preview</span>
                </label>
                <div className="opt-item">
                  <span>Precision</span>
                  <select
                    className="select-sm mono"
                    value={settings.precision}
                    onChange={(e) => onUpdateSettings({ precision: Number(e.target.value) as 2 | 3 })}
                  >
                    <option value={2}>0.00</option>
                    <option value={3}>0.000</option>
                  </select>
                </div>
                <div className="opt-item">
                  <span>Hold delay</span>
                  <select
                    className="select-sm mono"
                    value={settings.holdDelayMs}
                    onChange={(e) =>
                      onUpdateSettings({ holdDelayMs: Number(e.target.value) as 0 | 300 | 550 })
                    }
                  >
                    <option value={0}>0 ms</option>
                    <option value={300}>300 ms</option>
                    <option value={550}>550 ms</option>
                  </select>
                </div>
              </div>
            )}

            <div
              className={`scramble-text mono ${puzzle === 'megaminx' ? 'multi-line' : ''}`}
              onClick={copyScramble}
              title="Click to copy"
            >
              {currentScramble}
            </div>
          </div>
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

        {/* Center Timer Pad */}
        <div
          className={manualMode ? 'timer-pad manual-pad' : 'timer-pad'}
          onPointerDown={(e) => {
            if (manualMode) return;
            if (!e.isPrimary || e.button !== 0) return;
            if ((e.target as HTMLElement).closest('button, input, select, form')) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            beginHold();
          }}
          onPointerUp={(e) => {
            if (manualMode) return;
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
            if (phase === 'stopped_wait') setPhase('idle');
          }}
        >
          {manualMode ? (
            <form className="manual-form" onSubmit={handleManualSubmit}>
              <input
                className="manual-input mono"
                aria-label="Solve time"
                inputMode="decimal"
                placeholder="12.34 or 1234"
                value={manualInput}
                onChange={(e) => setManualInput(e.target.value)}
                autoFocus
              />
              <button className="btn-sm primary" type="submit">
                Record
              </button>
            </form>
          ) : (
            <div className="timer-readout-group">
              <div className={timerClass}>{displayMainText()}</div>
              {phase === 'idle' && (
                <div className="timer-keyhint mono">
                  <span className="keyboard-hint">
                    {settings.inspection ? 'SPACE · Inspect / Start' : 'HOLD SPACE · Start'}
                  </span>
                  <span className="touch-hint">
                    {settings.inspection ? 'Tap to inspect' : 'Hold until green, then release'}
                  </span>
                </div>
              )}
              {phase === 'running' && <div className="timer-keyhint touch-hint mono">Tap to stop</div>}
              {phase === 'inspecting' && (
                <div className="timer-keyhint mono">
                  {inspectPenalty === 'OK' ? <>
                      <span className="keyboard-hint">Inspection · Hold SPACE to start</span>
                      <span className="touch-hint">Inspection · Hold until green, then release</span>
                    </> : `INSPECTION PENALTY: ${inspectPenalty}`}
                </div>
              )}
            </div>
          )}

          {/* Post-solve quick penalty bar */}
          {!isRunning && phase === 'idle' && lastSolve && (
            <div className="penalty-bar">
              <button
                className={`btn-pen ${lastSolve.penalty === 'OK' ? 'active-ok' : ''}`}
                onClick={() => onUpdatePenalty(lastSolve.id, 'OK')}
              >
                OK
              </button>
              <button
                className={`btn-pen ${lastSolve.penalty === '+2' ? 'active-amber' : ''}`}
                onClick={() => onUpdatePenalty(lastSolve.id, lastSolve.penalty === '+2' ? 'OK' : '+2')}
              >
                +2
              </button>
              <button
                className={`btn-pen ${lastSolve.penalty === 'DNF' ? 'active-red' : ''}`}
                onClick={() => onUpdatePenalty(lastSolve.id, lastSolve.penalty === 'DNF' ? 'OK' : 'DNF')}
              >
                DNF
              </button>
              <button
                className="btn-pen"
                onClick={() => onDeleteSolve(lastSolve.id)}
              >
                Delete
              </button>
            </div>
          )}

        </div>

        {!isRunning && (
          <div className="stage-bottom-strip">
            <div className="inline-ao mono">
              <span>ao5 <strong>{formatTime(stats.ao5, settings.precision)}</strong></span>
              <span>ao12 <strong>{formatTime(stats.ao12, settings.precision)}</strong></span>
              <span>best <strong>{formatTime(stats.best, settings.precision)}</strong></span>
            </div>
            {settings.showNetPreview && previewCube && (
              <div className="net-preview-card">
                <CubeNet cube={previewCube} width={196} />
              </div>
            )}
          </div>
        )}
      </main>

      {/* Solve detail modal */}
      {selectedSolve && (
        <div className="modal-backdrop" onClick={() => setSelectedSolveId(null)}>
          <div className="modal-panel compact-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <div className="modal-title-group">
                <h2 className="mono">{formatSolveTime(selectedSolve, settings.precision)}</h2>
                <span className="pill-tag">{getPuzzleMeta(selectedSolve.puzzle as PuzzleId).shortLabel}</span>
              </div>
              <button className="btn-icon" onClick={() => setSelectedSolveId(null)}>
                ×
              </button>
            </div>

            <div className="detail-section">
              <span className="detail-label">Scramble</span>
              <code className="setup-box mono">{selectedSolve.scramble}</code>
            </div>

            {getPuzzleMeta(selectedSolve.puzzle as PuzzleId).cubePreviewSize && (
              <div className="modal-net-center">
                <CubeNet
                  cube={applyMoves(
                    createSolvedCube(getPuzzleMeta(selectedSolve.puzzle as PuzzleId).cubePreviewSize!, 'wca'),
                    selectedSolve.scramble
                  )}
                  width={232}
                />
              </div>
            )}

            <div className="detail-section">
              <span className="detail-label">Penalty</span>
              <div className="seg-group full">
                {(['OK', '+2', 'DNF'] as Penalty[]).map((pen) => (
                  <button
                    key={pen}
                    className={selectedSolve.penalty === pen ? 'active' : ''}
                    onClick={() => onUpdatePenalty(selectedSolve.id, pen)}
                  >
                    {pen}
                  </button>
                ))}
              </div>
            </div>

            <div className="detail-section">
              <div className="detail-label-row">
                <span className="detail-label">Anticheat</span>
                {selectedSolve.integrity ? (
                  <span className={`ac-chip ${verdictOf(selectedSolve)}`}>
                    {verdictOf(selectedSolve)} · risk {ac.map.get(selectedSolve.id)?.riskScore ?? 0}
                  </span>
                ) : (
                  <span className="ac-chip">unsealed</span>
                )}
              </div>
              {selectedSolve.integrity ? (
                <>
                  {selectedSolve.integrity.camera &&
                    selectedSolve.integrity.coverage !== null && (
                      <div className="ac-metrics-grid mono">
                        <div>
                          <span className="stat-k">Coverage</span>
                          <span className="stat-v">
                            {Math.round((selectedSolve.integrity.coverage ?? 0) * 100)}%
                          </span>
                        </div>
                        <div>
                          <span className="stat-k">Longest still</span>
                          <span className="stat-v">
                            {((selectedSolve.integrity.longestStillGapMs ?? 0) / 1000).toFixed(1)}s
                          </span>
                        </div>
                        <div>
                          <span className="stat-k">Samples</span>
                          <span className="stat-v">{selectedSolve.integrity.samples ?? 0}</span>
                        </div>
                        <div>
                          <span className="stat-k">Liveness</span>
                          <span className="stat-v">
                            {selectedSolve.integrity.livenessPassed
                              ? 'passed'
                              : selectedSolve.integrity.livenessPassed === false
                                ? 'missing'
                                : '—'}
                          </span>
                        </div>
                        <div>
                          <span className="stat-k">Dark</span>
                          <span className="stat-v">
                            {Math.round((selectedSolve.integrity.darkRatio ?? 0) * 100)}%
                          </span>
                        </div>
                      </div>
                    )}
                  <ul className="ac-detail-list">
                    {(ac.map.get(selectedSolve.id)?.reasons ?? []).map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                    <li>
                      {ac.map.get(selectedSolve.id)?.chainOk
                        ? 'Hash chain intact'
                        : 'Hash chain broken — see flags above'}
                    </li>
                  </ul>
                  <span className="muted mono" style={{ fontSize: 10.5 }}>
                    seal {selectedSolve.integrity.hash.slice(0, 12)}… ←{' '}
                    {selectedSolve.integrity.prevHash.slice(0, 12)}…
                  </span>
                </>
              ) : (
                <p className="muted" style={{ margin: 0, fontSize: 12 }}>
                  Recorded before anticheat sealing was enabled.
                </p>
              )}
            </div>

            <div className="detail-section">
              <span className="detail-label">Note</span>
              <input
                className="input"
                placeholder="Optional note"
                defaultValue={selectedSolve.note ?? ''}
                onBlur={(e) => onUpdateSolveNote(selectedSolve.id, e.target.value)}
              />
            </div>

            <div className="modal-foot-row">
              <span className="muted mono">{new Date(selectedSolve.timestamp).toLocaleString()}</span>
              <button
                className="btn-sm danger-btn"
                onClick={() => {
                  onDeleteSolve(selectedSolve.id);
                  setSelectedSolveId(null);
                }}
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
