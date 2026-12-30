import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlgCase,
  getMethodSubsets,
  getSubsetCases,
  getSubsetGroups,
  MethodId,
  METHODS,
  SubsetId,
} from '../data/algorithms';
import { applyMoves, countMetrics, createSolvedCube } from '../engine/cube';
import { generateCaseSetup, PuzzleId } from '../engine/scramble';
import { formatTime } from '../engine/stats';
import { CaseProgress, CaseStatus } from '../utils/storage';
import { AlgPlayerModal } from './AlgPlayerModal';
import { CaseDiagram } from './CaseDiagram';
import { CubeIso } from './CubeIso';

interface MethodTrainerViewProps {
  progress: Record<string, CaseProgress>;
  onUpdateStatus: (caseId: string, status: CaseStatus) => void;
  onUpdateCustomAlg: (caseId: string, customAlg: string) => void;
  onUpdateNote: (caseId: string, note: string) => void;
  onRecordDrillTime: (caseId: string, ms: number) => void;
  onResetCaseTimes: (caseId: string) => void;
  onOpenTimerSubset: (puzzle: PuzzleId) => void;
}

interface MethodStepChip {
  label: string;
  subset?: SubsetId;
  timerPuzzle?: PuzzleId;
}

const METHOD_STEPS: Record<MethodId, MethodStepChip[]> = {
  cfop: [
    { label: 'Cross', timerPuzzle: '3x3' },
    { label: 'F2L (41)', subset: 'cfop-f2l' },
    { label: 'OLL (57)', subset: 'cfop-oll' },
    { label: 'PLL (21)', subset: 'cfop-pll' },
  ],
  roux: [
    { label: 'FB (Left 1×2×3)', timerPuzzle: '3x3' },
    { label: 'SB <R,r,U>', timerPuzzle: '3x3-rru' },
    { label: 'CMLL (42)', subset: 'roux-cmll' },
    { label: '4a EO (8)', subset: 'roux-lse-eo' },
    { label: '4b UL/UR <M,U>', timerPuzzle: '3x3-mu' },
    { label: '4c M-Slice (8)', subset: 'roux-lse-4c' },
  ],
  zz: [
    { label: 'EOLine', timerPuzzle: '3x3' },
    { label: 'F2L', timerPuzzle: '3x3-2gen' },
    { label: 'OCLL (7)', subset: 'zz-ocll' },
    { label: 'COLL (28)', subset: 'zz-coll' },
    { label: 'PLL (21)', subset: 'zz-pll' },
  ],
  beginner: [
    { label: 'Core Steps (8)', subset: 'lbl-core' },
    { label: '2L OLL (10)', subset: 'cfop-2look-oll' },
    { label: '2L PLL (6)', subset: 'cfop-2look-pll' },
  ],
};

const EMPTY_PROGRESS: CaseProgress = { status: 'unlearned', timesMs: [] };

const STATUS_CYCLE: Record<CaseStatus, CaseStatus> = {
  unlearned: 'learning',
  learning: 'learned',
  learned: 'unlearned',
};

export function MethodTrainerView({
  progress,
  onUpdateStatus,
  onUpdateCustomAlg,
  onUpdateNote,
  onRecordDrillTime,
  onResetCaseTimes,
  onOpenTimerSubset,
}: MethodTrainerViewProps) {
  const [method, setMethod] = useState<MethodId>('cfop');
  const [subset, setSubset] = useState<SubsetId>('cfop-oll');
  const [mode, setMode] = useState<'library' | 'drill'>('library');
  const [search, setSearch] = useState('');
  const [groupFilter, setGroupFilter] = useState<string>('All');
  const [statusFilter, setStatusFilter] = useState<'all' | CaseStatus>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [inspectCaseId, setInspectCaseId] = useState<string | null>(null);

  // Drill state
  const [drillQueueIds, setDrillQueueIds] = useState<string[]>([]);
  const [drillIdx, setDrillIdx] = useState(0);
  const [drillSetup, setDrillSetup] = useState('');
  const [randomAuf, setRandomAuf] = useState(true);
  const [hideName, setHideName] = useState(true);
  const [hideAlg, setHideAlg] = useState(true);
  const [showAlgNow, setShowAlgNow] = useState(false);
  const [diagramStyle, setDiagramStyle] = useState<'2d' | 'iso'>('2d');
  const [drillTimerState, setDrillTimerState] = useState<'idle' | 'ready' | 'running' | 'wait'>('idle');
  const [drillElapsedMs, setDrillElapsedMs] = useState(0);
  const [sessionDrillLog, setSessionDrillLog] = useState<Array<{ caseId: string; code: string; ms: number }>>([]);

  const drillStartRef = useRef(0);
  const drillRafRef = useRef(0);
  const drillStateRef = useRef(drillTimerState);
  drillStateRef.current = drillTimerState;

  const subsets = useMemo(() => getMethodSubsets(method), [method]);
  const allCases = useMemo(() => getSubsetCases(subset), [subset]);
  const groups = useMemo(() => getSubsetGroups(subset), [subset]);

  const getProg = useCallback(
    (id: string): CaseProgress => progress[id] ?? EMPTY_PROGRESS,
    [progress]
  );

  const handleSelectMethod = (m: MethodId) => {
    setMethod(m);
    const nextSubsets = getMethodSubsets(m);
    if (nextSubsets.length > 0) {
      setSubset(nextSubsets[0].id);
    }
    setGroupFilter('All');
    setSearch('');
    setStatusFilter('all');
    setSelectedIds(new Set());
  };

  const handleSelectSubset = (s: SubsetId) => {
    setSubset(s);
    setGroupFilter('All');
    setSearch('');
    setStatusFilter('all');
    setSelectedIds(new Set());
  };

  const filteredCases = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allCases.filter((c) => {
      if (groupFilter !== 'All' && c.group !== groupFilter) return false;
      const st = getProg(c.id).status;
      if (statusFilter !== 'all' && st !== statusFilter) return false;
      if (q) {
        const hay = `${c.code} ${c.name} ${c.group} ${c.alg}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allCases, getProg, groupFilter, search, statusFilter]);

  const learnedCount = useMemo(
    () => allCases.filter((c) => getProg(c.id).status === 'learned').length,
    [allCases, getProg]
  );
  const learningCount = useMemo(
    () => allCases.filter((c) => getProg(c.id).status === 'learning').length,
    [allCases, getProg]
  );

  const buildSetupFor = useCallback(
    (c: AlgCase) => {
      const alg = getProg(c.id).customAlg?.trim() || c.alg;
      const allowAuf = randomAuf && c.preAuf !== false;
      return generateCaseSetup(alg, { randomPreAuf: allowAuf, randomPostAuf: false });
    },
    [getProg, randomAuf]
  );

  const startDrillWithCases = useCallback(
    (ids: string[]) => {
      const pool = ids.length > 0 ? ids : allCases.map((c) => c.id);
      if (pool.length === 0) return;
      const shuffled = [...pool].sort(() => Math.random() - 0.5);
      setDrillQueueIds(shuffled);
      setDrillIdx(0);
      const first = allCases.find((c) => c.id === shuffled[0]) ?? allCases[0];
      if (first) setDrillSetup(buildSetupFor(first));
      setShowAlgNow(false);
      setDrillElapsedMs(0);
      setDrillTimerState('idle');
      setMode('drill');
    },
    [allCases, buildSetupFor]
  );

  // Sync drill queue when entering drill mode or changing subset while in drill mode
  useEffect(() => {
    if (mode !== 'drill') return;
    const valid = drillQueueIds.filter((id) => allCases.some((c) => c.id === id));
    if (valid.length === 0 && allCases.length > 0) {
      const pool = filteredCases.length > 0 ? filteredCases : allCases;
      const shuffled = pool.map((c) => c.id).sort(() => Math.random() - 0.5);
      setDrillQueueIds(shuffled);
      setDrillIdx(0);
      const first = allCases.find((c) => c.id === shuffled[0]);
      if (first) setDrillSetup(buildSetupFor(first));
      setShowAlgNow(false);
    }
  }, [allCases, buildSetupFor, drillQueueIds, filteredCases, mode]);

  const currentDrillCase = useMemo(() => {
    const id = drillQueueIds[drillIdx];
    return allCases.find((c) => c.id === id) ?? allCases[0] ?? null;
  }, [allCases, drillIdx, drillQueueIds]);

  const advanceDrill = useCallback(() => {
    if (drillQueueIds.length === 0) return;
    let nextI = drillIdx + 1;
    let nextQueue = drillQueueIds;
    if (nextI >= drillQueueIds.length) {
      nextQueue = [...drillQueueIds].sort(() => Math.random() - 0.5);
      setDrillQueueIds(nextQueue);
      nextI = 0;
    }
    setDrillIdx(nextI);
    const nextCase = allCases.find((c) => c.id === nextQueue[nextI]);
    if (nextCase) setDrillSetup(buildSetupFor(nextCase));
    setShowAlgNow(false);
    setDrillElapsedMs(0);
  }, [allCases, buildSetupFor, drillIdx, drillQueueIds]);

  const stopDrillRaf = () => {
    if (drillRafRef.current) {
      cancelAnimationFrame(drillRafRef.current);
      drillRafRef.current = 0;
    }
  };

  const drillLoop = useCallback(() => {
    if (drillStateRef.current === 'running') {
      setDrillElapsedMs(performance.now() - drillStartRef.current);
      drillRafRef.current = requestAnimationFrame(drillLoop);
    }
  }, []);

  const startDrillTimer = useCallback(() => {
    drillStartRef.current = performance.now();
    setDrillElapsedMs(0);
    setDrillTimerState('running');
    stopDrillRaf();
    drillRafRef.current = requestAnimationFrame(drillLoop);
  }, [drillLoop]);

  const stopDrillTimer = useCallback(() => {
    const ms = Math.max(10, Math.round(performance.now() - drillStartRef.current));
    stopDrillRaf();
    setDrillElapsedMs(ms);
    setDrillTimerState('wait');
    if (currentDrillCase) {
      onRecordDrillTime(currentDrillCase.id, ms);
      setSessionDrillLog((prev) => [{ caseId: currentDrillCase.id, code: currentDrillCase.code, ms }, ...prev].slice(0, 30));
    }
  }, [currentDrillCase, onRecordDrillTime]);

  useEffect(() => {
    if (mode !== 'drill' || inspectCaseId) return;
    const isInput = (t: EventTarget | null) =>
      t instanceof HTMLElement && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT');

    const onKeyDown = (e: KeyboardEvent) => {
      if (isInput(e.target)) return;
      if (drillStateRef.current === 'running') {
        if (!e.repeat) {
          e.preventDefault();
          stopDrillTimer();
        }
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        if (e.repeat) return;
        setDrillTimerState('ready');
      } else if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        advanceDrill();
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        setShowAlgNow((v) => !v);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (isInput(e.target)) return;
      if (e.code === 'Space') {
        e.preventDefault();
        if (drillStateRef.current === 'wait') {
          setDrillTimerState('idle');
          return;
        }
        if (drillStateRef.current === 'ready') {
          startDrillTimer();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [advanceDrill, startDrillTimer, inspectCaseId, mode, stopDrillTimer]);

  useEffect(() => () => stopDrillRaf(), []);

  const inspectedCase = inspectCaseId ? allCases.find((c) => c.id === inspectCaseId) ?? null : null;

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const drillIsoCube = useMemo(() => {
    if (!currentDrillCase || !drillSetup) return null;
    return applyMoves(createSolvedCube(3, 'yellow-top'), drillSetup);
  }, [currentDrillCase, drillSetup]);

  const drillCaseProg = currentDrillCase ? getProg(currentDrillCase.id) : EMPTY_PROGRESS;
  const drillCaseBest = drillCaseProg.timesMs.length ? Math.min(...drillCaseProg.timesMs) : null;
  const drillCaseMean = drillCaseProg.timesMs.length
    ? drillCaseProg.timesMs.reduce((a, b) => a + b, 0) / drillCaseProg.timesMs.length
    : null;

  const stepChips = METHOD_STEPS[method];

  return (
    <div className="trainer-layout">
      {/* Method & Subset Header */}
      <div className="trainer-toolbar">
        <div className="toolbar-top-row">
          <div className="method-tabs">
            {METHODS.map((m) => (
              <button
                key={m.id}
                className={`method-tab ${method === m.id ? 'active' : ''}`}
                onClick={() => handleSelectMethod(m.id)}
              >
                {m.label}
              </button>
            ))}
          </div>

          <div className="seg-group">
            <button className={mode === 'library' ? 'active' : ''} onClick={() => setMode('library')}>
              Library
            </button>
            <button
              className={mode === 'drill' ? 'active' : ''}
              onClick={() => {
                if (mode !== 'drill') {
                  const chosen =
                    selectedIds.size > 0
                      ? Array.from(selectedIds)
                      : filteredCases.map((c) => c.id);
                  startDrillWithCases(chosen);
                }
              }}
            >
              Drill{selectedIds.size > 0 ? ` (${selectedIds.size})` : ''}
            </button>
          </div>
        </div>

        {/* Method Step Pipeline (quick navigation, zero prose fluff) */}
        <div className="step-strip">
          {stepChips.map((st, idx) => {
            const isCurrent = st.subset === subset;
            const clickable = Boolean(st.subset || st.timerPuzzle);
            return (
              <div key={st.label} className="step-strip-item">
                <button
                  className={`step-chip ${isCurrent ? 'current' : ''} ${st.timerPuzzle ? 'timer-link' : ''}`}
                  disabled={!clickable}
                  onClick={() => {
                    if (st.subset) {
                      if (method === 'beginner' && (st.subset === 'cfop-2look-oll' || st.subset === 'cfop-2look-pll')) {
                        setMethod('cfop');
                      }
                      handleSelectSubset(st.subset);
                    } else if (st.timerPuzzle) {
                      onOpenTimerSubset(st.timerPuzzle);
                    }
                  }}
                  title={st.timerPuzzle ? 'Open in Timer' : 'Open subset'}
                >
                  {st.label}
                </button>
                {idx < stepChips.length - 1 && <span className="step-arrow">→</span>}
              </div>
            );
          })}
        </div>

        {/* Subset Switcher + Progress */}
        <div className="subset-row">
          <div className="subset-tabs">
            {subsets.map((s) => (
              <button
                key={s.id}
                className={`subset-tab ${subset === s.id ? 'active' : ''}`}
                onClick={() => handleSelectSubset(s.id)}
              >
                {s.label} <span className="count-badge mono">{s.caseCount}</span>
              </button>
            ))}
          </div>

          <div className="progress-inline">
            <div className="progress-bar-track">
              <div
                className="progress-bar-fill learned"
                style={{ width: `${allCases.length ? (learnedCount / allCases.length) * 100 : 0}%` }}
              />
              <div
                className="progress-bar-fill learning"
                style={{ width: `${allCases.length ? (learningCount / allCases.length) * 100 : 0}%` }}
              />
            </div>
            <span className="mono progress-text">
              {learnedCount}/{allCases.length}
            </span>
          </div>
        </div>
      </div>

      {/* Library Mode */}
      {mode === 'library' && (
        <>
          <div className="filter-bar">
            <input
              className="input search-input"
              placeholder="Filter code, name, or alg..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />

            <select
              className="select-sm"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | CaseStatus)}
              aria-label="Filter by status"
            >
              <option value="all">All Status</option>
              <option value="unlearned">Unlearned</option>
              <option value="learning">Learning</option>
              <option value="learned">Learned</option>
            </select>

            <div className="row-gap-xs">
              <button
                className="btn-sm"
                onClick={() => setSelectedIds(new Set(filteredCases.map((c) => c.id)))}
              >
                Select Filtered
              </button>
              {selectedIds.size > 0 && (
                <>
                  <button className="btn-sm" onClick={() => setSelectedIds(new Set())}>
                    Clear
                  </button>
                  <button
                    className="btn-sm primary"
                    onClick={() => startDrillWithCases(Array.from(selectedIds))}
                  >
                    Drill ({selectedIds.size})
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="group-chips">
            <button
              className={`group-chip ${groupFilter === 'All' ? 'active' : ''}`}
              onClick={() => setGroupFilter('All')}
            >
              All
            </button>
            {groups.map((g) => (
              <button
                key={g}
                className={`group-chip ${groupFilter === g ? 'active' : ''}`}
                onClick={() => setGroupFilter(g)}
              >
                {g}
              </button>
            ))}
          </div>

          <div className="case-grid">
            {filteredCases.map((c) => {
              const p = getProg(c.id);
              const algText = p.customAlg?.trim() || c.alg;
              const htm = countMetrics(algText).htm;
              const isSelected = selectedIds.has(c.id);

              return (
                <div
                  key={c.id}
                  className={`case-card ${isSelected ? 'selected' : ''}`}
                  onClick={() => setInspectCaseId(c.id)}
                >
                  <div className="case-card-top">
                    <button
                      className={`check-box ${isSelected ? 'checked' : ''}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleSelect(c.id);
                      }}
                      aria-label={`Select ${c.code}`}
                    >
                      {isSelected ? '✓' : ''}
                    </button>
                    <span className="case-code mono">{c.code}</span>
                    <button
                      className={`status-dot-btn status-${p.status}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onUpdateStatus(c.id, STATUS_CYCLE[p.status]);
                      }}
                      title={`Status: ${p.status} (click to cycle)`}
                    >
                      {p.status === 'learned' ? 'Done' : p.status === 'learning' ? 'Learn' : 'New'}
                    </button>
                  </div>

                  <div className="case-card-diagram">
                    <CaseDiagram algCase={c} size={96} />
                  </div>

                  <div className="case-card-meta">
                    <div className="case-name">{c.name}</div>
                    <code className="case-alg mono">{algText}</code>
                    <div className="case-foot mono">
                      <span>{htm} HTM</span>
                      {p.timesMs.length > 0 && (
                        <span>{formatTime(Math.min(...p.timesMs), 2)} PB</span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {filteredCases.length === 0 && (
            <div className="empty-state">No matching cases</div>
          )}
        </>
      )}

      {/* Drill Mode */}
      {mode === 'drill' && currentDrillCase && (
        <div className="drill-layout">
          <div className="drill-main">
            <div className="drill-options-bar">
              <label className="opt-item">
                <input type="checkbox" checked={randomAuf} onChange={(e) => setRandomAuf(e.target.checked)} />
                <span>Random AUF</span>
              </label>
              <label className="opt-item">
                <input type="checkbox" checked={hideName} onChange={(e) => setHideName(e.target.checked)} />
                <span>Hide Name</span>
              </label>
              <label className="opt-item">
                <input type="checkbox" checked={hideAlg} onChange={(e) => setHideAlg(e.target.checked)} />
                <span>Hide Alg</span>
              </label>
              <div className="seg-group compact">
                <button className={diagramStyle === '2d' ? 'active' : ''} onClick={() => setDiagramStyle('2d')}>
                  2D
                </button>
                <button className={diagramStyle === 'iso' ? 'active' : ''} onClick={() => setDiagramStyle('iso')}>
                  3D
                </button>
              </div>
              <span className="mono muted">
                {drillIdx + 1}/{drillQueueIds.length}
              </span>
            </div>

            <div className="drill-setup mono">{drillSetup}</div>

            <div className="drill-center">
              <div className="drill-visual">
                {diagramStyle === '2d' ? (
                  <CaseDiagram algCase={currentDrillCase} size={136} showArrows={showAlgNow || !hideName} />
                ) : (
                  drillIsoCube && <CubeIso cube={drillIsoCube} size={156} />
                )}
              </div>

              <div className="drill-timer-block">
                <div
                  className={`drill-digits mono ${
                    drillTimerState === 'ready' ? 'green' : ''
                  }`}
                >
                  {formatTime(drillElapsedMs, 2)}
                </div>
                <button
                  className="btn-sm primary"
                  onClick={() => {
                    if (drillTimerState === 'running') stopDrillTimer();
                    else startDrillTimer();
                  }}
                  onKeyDown={(e) => {
                    if (e.code === 'Space') e.stopPropagation();
                  }}
                  onKeyUp={(e) => {
                    if (e.code === 'Space') e.stopPropagation();
                  }}
                >
                  {drillTimerState === 'running' ? 'Stop timer' : 'Start timer'}
                </button>
                <div className="timer-keyhint keyboard-hint mono">SPACE · Start/Stop &nbsp;·&nbsp; R · Reveal &nbsp;·&nbsp; N · Next</div>
              </div>
            </div>

            <div className="drill-reveal-box">
              {(!hideName || showAlgNow) && (
                <div className="drill-case-label">
                  <strong className="mono">{currentDrillCase.code}</strong>
                  <span className="muted">{currentDrillCase.name}</span>
                </div>
              )}
              {(!hideAlg || showAlgNow) && (
                <code className="drill-alg-text mono">
                  {drillCaseProg.customAlg?.trim() || currentDrillCase.alg}
                </code>
              )}
            </div>

            <div className="drill-actions-row">
              <button className="btn-sm" onClick={() => setShowAlgNow((v) => !v)}>
                {showAlgNow ? 'Hide Alg (R)' : 'Reveal Alg (R)'}
              </button>
              <button className="btn-sm primary" onClick={advanceDrill}>
                Next Case (N)
              </button>
              <button className="btn-sm" onClick={() => setInspectCaseId(currentDrillCase.id)}>
                Animate
              </button>
              <div className="seg-group compact">
                {(['unlearned', 'learning', 'learned'] as CaseStatus[]).map((st) => (
                  <button
                    key={st}
                    className={`${drillCaseProg.status === st ? 'active' : ''} status-${st}`}
                    onClick={() => onUpdateStatus(currentDrillCase.id, st)}
                  >
                    {st === 'unlearned' ? 'New' : st === 'learning' ? 'Learn' : 'Done'}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <aside className="drill-side">
            <div className="sidebar-section">
              <span className="detail-label">Current Case</span>
              <div className="mini-stats-grid mt-xs">
                <div>
                  <span className="stat-k">Reps</span>
                  <span className="stat-v mono">{drillCaseProg.timesMs.length}</span>
                </div>
                <div>
                  <span className="stat-k">Best</span>
                  <span className="stat-v mono">{formatTime(drillCaseBest, 2)}</span>
                </div>
                <div>
                  <span className="stat-k">Mean</span>
                  <span className="stat-v mono">{formatTime(drillCaseMean, 2)}</span>
                </div>
              </div>
            </div>

            <div className="sidebar-section flex-1">
              <div className="detail-label-row">
                <span className="detail-label">Recent Reps</span>
                {sessionDrillLog.length > 0 && (
                  <button className="btn-link" onClick={() => setSessionDrillLog([])}>
                    Clear
                  </button>
                )}
              </div>
              <div className="drill-log-list mono">
                {sessionDrillLog.length === 0 ? (
                  <span className="muted">No reps</span>
                ) : (
                  sessionDrillLog.map((item, i) => (
                    <div key={`${item.caseId}-${i}`} className="drill-log-row">
                      <span>{!hideName || item.caseId !== currentDrillCase.id ? item.code : '—'}</span>
                      <span>{formatTime(item.ms, 2)}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </aside>
        </div>
      )}

      {inspectedCase && (
        <AlgPlayerModal
          algCase={inspectedCase}
          progress={getProg(inspectedCase.id)}
          onClose={() => setInspectCaseId(null)}
          onUpdateStatus={onUpdateStatus}
          onUpdateCustomAlg={onUpdateCustomAlg}
          onUpdateNote={onUpdateNote}
          onResetTimes={onResetCaseTimes}
          onDrillSingle={(id) => {
            setInspectCaseId(null);
            startDrillWithCases([id]);
          }}
        />
      )}
    </div>
  );
}
