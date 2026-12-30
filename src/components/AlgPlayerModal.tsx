import { useEffect, useMemo, useState } from 'react';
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
import { CubeIso } from './CubeIso';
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
  const [speedMs, setSpeedMs] = useState(520);
  const [viewType, setViewType] = useState<'iso' | 'net'>('iso');
  const [copied, setCopied] = useState(false);
  const [editingCustom, setEditingCustom] = useState(false);
  const [customDraft, setCustomDraft] = useState(progress.customAlg ?? '');
  const [noteDraft, setNoteDraft] = useState(progress.note ?? '');

  useEffect(() => {
    setStep(0);
    setPlaying(false);
  }, [activeAlg]);

  useEffect(() => {
    if (!playing) return;
    if (step >= parsed.length) {
      setPlaying(false);
      return;
    }
    const id = window.setTimeout(() => {
      setStep((s) => Math.min(parsed.length, s + 1));
    }, speedMs);
    return () => window.clearTimeout(id);
  }, [playing, step, parsed.length, speedMs]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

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
          {/* Left: Playback stage */}
          <div className="player-stage">
            <div className="player-top-toggle">
              <CaseDiagram algCase={algCase} size={58} />
              <div className="seg-group compact">
                <button
                  className={viewType === 'iso' ? 'active' : ''}
                  onClick={() => setViewType('iso')}
                >
                  3D
                </button>
                <button
                  className={viewType === 'net' ? 'active' : ''}
                  onClick={() => setViewType('net')}
                >
                  Net
                </button>
              </div>
            </div>

            <div className="player-cube-box">
              {viewType === 'iso' ? (
                <CubeIso cube={states[step] ?? states[0]} size={184} />
              ) : (
                <CubeNet cube={states[step] ?? states[0]} width={220} />
              )}
            </div>

            <div className="player-moves">
              {parsed.map((m, i) => (
                <button
                  key={`${m.raw}-${i}`}
                  className={`move-chip mono ${i === step - 1 ? 'current' : i < step ? 'done' : ''}`}
                  onClick={() => {
                    setPlaying(false);
                    setStep(i + 1);
                  }}
                >
                  {m.raw}
                </button>
              ))}
            </div>

            <div className="player-controls">
              <button className="btn-sm" onClick={() => { setPlaying(false); setStep(0); }} disabled={step === 0}>
                Reset
              </button>
              <button
                className="btn-sm"
                onClick={() => { setPlaying(false); setStep((s) => Math.max(0, s - 1)); }}
                disabled={step === 0}
              >
                Prev
              </button>
              <button
                className="btn-sm primary"
                onClick={() => {
                  if (step >= parsed.length) {
                    setStep(0);
                    setPlaying(true);
                  } else {
                    setPlaying((p) => !p);
                  }
                }}
              >
                {playing ? 'Pause' : step >= parsed.length ? 'Replay' : 'Play'}
              </button>
              <button
                className="btn-sm"
                onClick={() => { setPlaying(false); setStep((s) => Math.min(parsed.length, s + 1)); }}
                disabled={step >= parsed.length}
              >
                Next
              </button>
              <select
                className="select-sm mono"
                value={speedMs}
                onChange={(e) => setSpeedMs(Number(e.target.value))}
                aria-label="Playback speed"
              >
                <option value={800}>0.5×</option>
                <option value={520}>1×</option>
                <option value={280}>2×</option>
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
