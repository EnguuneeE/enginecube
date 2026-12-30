import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  applyMove,
  applyMoves,
  countMetrics,
  createSolvedCube,
  invertAlg,
  parseMoves,
} from '../engine/cube';
import { formatTime } from '../engine/stats';
import { AlgCase } from '../data/types';
import { CaseProgress, CaseStatus } from '../utils/storage';
import { CaseDiagram } from './CaseDiagram';
import { ActiveTurn, CubeIso } from './CubeIso';
import { CubeNet } from './CubeNet';

interface AlgPlayerModalProps {
  algCase: AlgCase;
  progress: CaseProgress;
  onClose: () => void;
  onUpdateStatus: (caseId: string, status: CaseStatus) => void;
  onUpdateCustomAlg: (caseId: string, customAlg: string) => void;
  onUpdateNote: (caseId: string, note: string) => void;
  onResetTimes: (caseId: string) => void;
  onDrillSingle: (caseId: string) => void;
}

export function AlgPlayerModal({
  algCase,
  progress,
  onClose,
  onUpdateStatus,
  onUpdateCustomAlg,
  onUpdateNote,
  onResetTimes,
  onDrillSingle,
}: AlgPlayerModalProps) {
  const allAlgs = useMemo(() => {
    const list: Array<{ label: string; alg: string }> = [];
    if (progress.customAlg && progress.customAlg.trim()) {
      list.push({ label: 'Custom', alg: progress.customAlg.trim() });
    }
    list.push({ label: 'Primary', alg: algCase.alg });
    (algCase.alts ?? []).forEach((a, i) => list.push({ label: `Alt ${i + 1}`, alg: a }));
    return list;
  }, [algCase.alg, algCase.alts, progress.customAlg]);

  const [selectedAlgIdx, setSelectedAlgIdx] = useState(0);
  const activeAlg = allAlgs[selectedAlgIdx]?.alg ?? algCase.alg;
  const parsed = useMemo(() => parseMoves(activeAlg), [activeAlg]);
  const metrics = useMemo(() => countMetrics(activeAlg), [activeAlg]);

  const states = useMemo(() => {
    const setup = algCase.setup ?? invertAlg(activeAlg);
    const start = applyMoves(createSolvedCube(3, 'yellow-top'), setup);
    const seq = [start];
    let cur = start;
    for (const m of parsed) {
      cur = applyMove(cur, m);
      seq.push(cur);
    }
    return seq;
  }, [activeAlg, algCase.setup, parsed]);

  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(false);
  const [speedMs, setSpeedMs] = useState(440);
  const [viewType, setViewType] = useState<'iso' | 'net'>('iso');
  const [copied, setCopied] = useState(false);
  const [editingCustom, setEditingCustom] = useState(false);
  const [customDraft, setCustomDraft] = useState(progress.customAlg ?? '');
  const [noteDraft, setNoteDraft] = useState(progress.note ?? '');

  // Live 3D turn animation state
  const [activeTurn, setActiveTurn] = useState<ActiveTurn | null>(null);
  const [renderStep, setRenderStep] = useState(0);

  const rafRef = useRef(0);
  const pauseTimerRef = useRef(0);
  const stepRef = useRef(0);
  const playingRef = useRef(false);
  const loopRef = useRef(false);
  const speedRef = useRef(speedMs);

  stepRef.current = step;
  playingRef.current = playing;
  loopRef.current = loop;
  speedRef.current = speedMs;

  const cancelAnim = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    if (pauseTimerRef.current) {
      window.clearTimeout(pauseTimerRef.current);
      pauseTimerRef.current = 0;
    }
  }, []);

  const animateMove = useCallback(
    (fromStep: number, moveIndex: number, reverse: boolean, onDone: () => void) => {
      const move = parsed[moveIndex];
      if (!move) {
        onDone();
        return;
      }
      cancelAnim();
      const duration = move.turns === 2 ? speedRef.current * 1.32 : speedRef.current;
      const start = performance.now();
      setRenderStep(fromStep);
      setActiveTurn({ move, progress: 0, reverse });

      const tick = (now: number) => {
        const raw = Math.min(1, (now - start) / duration);
        if (raw < 1) {
          setActiveTurn({ move, progress: raw, reverse });
          rafRef.current = requestAnimationFrame(tick);
        } else {
          const nextStep = reverse ? moveIndex : moveIndex + 1;
          setActiveTurn(null);
          setRenderStep(nextStep);
          setStep(nextStep);
          stepRef.current = nextStep;
          onDone();
        }
      };

      rafRef.current = requestAnimationFrame(tick);
    },
    [cancelAnim, parsed]
  );

  // Drive continuous playback when playing === true
  const startPlayback = useCallback(
    (startFrom: number) => {
      if (parsed.length === 0) return;
      let idx = startFrom;
      if (idx >= parsed.length) {
        idx = 0;
        setStep(0);
        setRenderStep(0);
        stepRef.current = 0;
      }
      setPlaying(true);
      playingRef.current = true;

      const playNext = () => {
        if (!playingRef.current) return;
        const cur = stepRef.current;
        if (cur >= parsed.length) {
          if (loopRef.current) {
            pauseTimerRef.current = window.setTimeout(() => {
              if (!playingRef.current) return;
              setActiveTurn(null);
              setRenderStep(0);
              setStep(0);
              stepRef.current = 0;
              pauseTimerRef.current = window.setTimeout(playNext, 160);
            }, 420);
          } else {
            setPlaying(false);
            playingRef.current = false;
          }
          return;
        }
        animateMove(cur, cur, false, () => {
          if (!playingRef.current) return;
          const gap = Math.max(45, Math.round(speedRef.current * 0.14));
          pauseTimerRef.current = window.setTimeout(playNext, gap);
        });
      };

      playNext();
    },
    [animateMove, parsed.length]
  );

  const stopPlayback = useCallback(() => {
    setPlaying(false);
    playingRef.current = false;
    cancelAnim();
    setActiveTurn(null);
    setRenderStep(stepRef.current);
  }, [cancelAnim]);

  useEffect(() => {
    cancelAnim();
    setPlaying(false);
    playingRef.current = false;
    setActiveTurn(null);
    setStep(0);
    setRenderStep(0);
    stepRef.current = 0;
  }, [activeAlg, cancelAnim]);

  useEffect(() => {
    return () => cancelAnim();
  }, [cancelAnim]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleStepNext = () => {
    if (playing) stopPlayback();
    if (step >= parsed.length) return;
    if (viewType === 'iso') {
      animateMove(step, step, false, () => {});
    } else {
      const next = step + 1;
      setStep(next);
      setRenderStep(next);
    }
  };

  const handleStepPrev = () => {
    if (playing) stopPlayback();
    if (step <= 0) return;
    if (viewType === 'iso') {
      animateMove(step, step - 1, true, () => {});
    } else {
      const next = step - 1;
      setStep(next);
      setRenderStep(next);
    }
  };

  const handleJump = (targetStep: number) => {
    stopPlayback();
    if (viewType === 'iso' && targetStep === step + 1) {
      animateMove(step, step, false, () => {});
      return;
    }
    if (viewType === 'iso' && targetStep === step - 1) {
      animateMove(step, step - 1, true, () => {});
      return;
    }
    setActiveTurn(null);
    setStep(targetStep);
    setRenderStep(targetStep);
    stepRef.current = targetStep;
  };

  const best = progress.timesMs.length > 0 ? Math.min(...progress.timesMs) : null;
  const mean =
    progress.timesMs.length > 0
      ? progress.timesMs.reduce((a, b) => a + b, 0) / progress.timesMs.length
      : null;

  const copyAlg = () => {
    void navigator.clipboard.writeText(activeAlg);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };

  const highlightedMoveIdx = activeTurn
    ? activeTurn.reverse
      ? step - 1
      : renderStep
    : step - 1;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={algCase.code}>
        <div className="modal-head">
          <div className="modal-title-group">
            <span className="pill-tag">{algCase.group}</span>
            <h2>{algCase.code}</h2>
            <span className="muted">{algCase.name}</span>
          </div>
          <button className="btn-icon" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <div className="modal-body-grid">
          {/* Left: Animated Playback Stage */}
          <div className="player-stage">
            <div className="player-top-toggle">
              <CaseDiagram algCase={algCase} size={58} />
              <div className="row-gap-xs">
                <div className="seg-group compact">
                  <button
                    className={viewType === 'iso' ? 'active' : ''}
                    onClick={() => setViewType('iso')}
                  >
                    3D
                  </button>
                  <button
                    className={viewType === 'net' ? 'active' : ''}
                    onClick={() => {
                      setActiveTurn(null);
                      setViewType('net');
                    }}
                  >
                    Net
                  </button>
                </div>
              </div>
            </div>

            <div className="player-cube-box">
              {viewType === 'iso' ? (
                <CubeIso
                  cube={states[renderStep] ?? states[0]}
                  size={200}
                  activeTurn={activeTurn}
                  interactive
                />
              ) : (
                <CubeNet cube={states[step] ?? states[0]} width={224} />
              )}
              {viewType === 'iso' && (
                <span className="orbit-hint mono">Drag to orbit · Dbl-click reset</span>
              )}
            </div>

            <div className="player-moves">
              {parsed.map((m, i) => (
                <button
                  key={`${m.raw}-${i}`}
                  className={`move-chip mono ${i === highlightedMoveIdx ? 'current' : i < step ? 'done' : ''}`}
                  onClick={() => handleJump(i + 1)}
                >
                  {m.raw}
                </button>
              ))}
            </div>

            <div className="player-controls">
              <button
                className="btn-sm"
                onClick={() => handleJump(0)}
                disabled={step === 0 && !activeTurn && !playing}
              >
                Reset
              </button>
              <button
                className="btn-sm"
                onClick={handleStepPrev}
                disabled={step === 0 && !playing}
              >
                Prev
              </button>
              <button
                className="btn-sm primary"
                onClick={() => {
                  if (playing) {
                    stopPlayback();
                  } else {
                    startPlayback(step >= parsed.length ? 0 : step);
                  }
                }}
              >
                {playing ? 'Pause' : step >= parsed.length ? 'Replay' : 'Play'}
              </button>
              <button
                className="btn-sm"
                onClick={handleStepNext}
                disabled={step >= parsed.length && !playing}
              >
                Next
              </button>
              <button
                className={`btn-sm ${loop ? 'active-btn' : ''}`}
                onClick={() => setLoop((v) => !v)}
                title="Loop animation"
              >
                Loop
              </button>
              <select
                className="select-sm mono"
                value={speedMs}
                onChange={(e) => setSpeedMs(Number(e.target.value))}
                aria-label="Animation speed"
              >
                <option value={720}>0.5×</option>
                <option value={440}>1×</option>
                <option value={220}>2×</option>
              </select>
            </div>
          </div>

          {/* Right: Alg details & progress */}
          <div className="modal-details">
            <div className="detail-section">
              <div className="detail-label-row">
                <span className="detail-label">Status</span>
                <button className="btn-sm" onClick={() => onDrillSingle(algCase.id)}>
                  Drill Case
                </button>
              </div>
              <div className="seg-group full">
                {(['unlearned', 'learning', 'learned'] as CaseStatus[]).map((st) => (
                  <button
                    key={st}
                    className={`${progress.status === st ? 'active' : ''} status-${st}`}
                    onClick={() => onUpdateStatus(algCase.id, st)}
                  >
                    {st === 'unlearned' ? 'Unlearned' : st === 'learning' ? 'Learning' : 'Learned'}
                  </button>
                ))}
              </div>
            </div>

            <div className="detail-section">
              <div className="detail-label-row">
                <span className="detail-label">Algorithms</span>
                <div className="row-gap-xs">
                  <button className="btn-sm" onClick={copyAlg}>
                    {copied ? 'Copied' : 'Copy'}
                  </button>
                  <button className="btn-sm" onClick={() => setEditingCustom((v) => !v)}>
                    {editingCustom ? 'Cancel' : 'Custom Alg'}
                  </button>
                </div>
              </div>

              <div className="alg-variant-list">
                {allAlgs.map((item, idx) => (
                  <button
                    key={`${item.label}-${idx}`}
                    className={`alg-variant ${selectedAlgIdx === idx ? 'selected' : ''}`}
                    onClick={() => setSelectedAlgIdx(idx)}
                  >
                    <span className="variant-label">{item.label}</span>
                    <code className="mono">{item.alg}</code>
                  </button>
                ))}
              </div>

              {editingCustom && (
                <div className="inline-editor">
                  <input
                    className="input mono"
                    placeholder="e.g. R U R' U' R' F R F'"
                    value={customDraft}
                    onChange={(e) => setCustomDraft(e.target.value)}
                  />
                  <button
                    className="btn-sm primary"
                    onClick={() => {
                      onUpdateCustomAlg(algCase.id, customDraft);
                      setEditingCustom(false);
                      setSelectedAlgIdx(0);
                    }}
                  >
                    Save
                  </button>
                </div>
              )}

              <div className="metrics-strip mono">
                <span>HTM {metrics.htm}</span>
                <span>QTM {metrics.qtm}</span>
                <span>STM {metrics.stm}</span>
              </div>
            </div>

            <div className="detail-section">
              <div className="detail-label-row">
                <span className="detail-label">Setup</span>
              </div>
              <code className="setup-box mono">{algCase.setup ?? invertAlg(activeAlg)}</code>
            </div>

            <div className="detail-section">
              <div className="detail-label-row">
                <span className="detail-label">Drill Stats</span>
                {progress.timesMs.length > 0 && (
                  <button className="btn-link" onClick={() => onResetTimes(algCase.id)}>
                    Clear
                  </button>
                )}
              </div>
              <div className="mini-stats-grid">
                <div>
                  <span className="stat-k">Attempts</span>
                  <span className="stat-v mono">{progress.timesMs.length}</span>
                </div>
                <div>
                  <span className="stat-k">Best</span>
                  <span className="stat-v mono">{formatTime(best, 2)}</span>
                </div>
                <div>
                  <span className="stat-k">Mean</span>
                  <span className="stat-v mono">{formatTime(mean, 2)}</span>
                </div>
              </div>
            </div>

            <div className="detail-section">
              <span className="detail-label">Notes</span>
              <div className="inline-editor">
                <input
                  className="input"
                  placeholder="Recognition cue or fingertrick note"
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  onBlur={() => onUpdateNote(algCase.id, noteDraft)}
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
