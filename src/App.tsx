import { useCallback, useEffect, useRef, useState } from 'react';
import { DuelMatchRecord } from './engine/duel';
import { PuzzleId } from './engine/scramble';
import { Penalty, SolveRecord } from './engine/stats';
import { DuelView } from './components/DuelView';
import { LiveStatsView } from './components/LiveStatsView';
import { RankedDuel } from './components/RankedDuel';
import { MethodTrainerView } from './components/MethodTrainerView';
import { ScrambleView } from './components/ScrambleView';
import { TimerView } from './components/TimerView';
import { readChallengeInvite, readRoomInvite } from './net/roomInvite';
import { usePresence } from './net/presence';
import {
  AppSettings,
  CaseStatus,
  createSession,
  exportSessionsCSV,
  loadState,
  saveState,
  StoredState,
} from './utils/storage';

type Tab = 'timer' | 'methods' | 'scrambles' | 'duel' | 'ranked' | 'stats';
const WELCOME_KEY = 'enginecube.welcomeSeen';
const GUIDE_STEPS: { tab: Tab; tabLabel: string; title: string; description: string }[] = [
  {
    tab: 'timer',
    tabLabel: 'Timer',
    title: 'Time a solve',
    description: 'Choose a puzzle and apply the scramble. Hold Space or press the timer pad until the numbers turn green, then release. Press any key or tap the pad to stop. Your time appears in History.',
  },
  {
    tab: 'methods',
    tabLabel: 'Methods',
    title: 'Practice an algorithm',
    description: 'Open Methods and choose a method and case. Select Drill, then use Start timer and Stop timer to record an attempt. Use Reveal to check the algorithm and Next case to keep practicing.',
  },
  {
    tab: 'scrambles',
    tabLabel: 'Scrambles',
    title: 'Generate scrambles',
    description: 'Open Scrambles, pick a puzzle and count, then select Generate. Use Time beside a scramble to send it to the timer.',
  },
  {
    tab: 'duel',
    tabLabel: 'Duels',
    title: 'Race in Duels',
    description: 'Pick a computer opponent or select Online to race a friend. You can share a casual room link or use Challenge by username to send a friendly invitation to someone signed in on the Ranked tab.',
  },
  {
    tab: 'ranked',
    tabLabel: 'Ranked',
    title: 'Play your first ranked match',
    description: 'Sign in on the Ranked tab and select Find ranked match. You start at 100 Elo, and matchmaking looks for someone within 50 Elo. Pass the camera check and race on the same 3×3 scramble. Select Play unranked to find an opponent without a camera or an Elo change.',
  },
];

export function App() {
  const hasStats = usePresence();
  const [state, setState] = useState<StoredState>(() => loadState());
  const [tab, setTab] = useState<Tab>(() => {
    if (window.location.hash === '#stats') return 'stats';
    if (readChallengeInvite()) return 'ranked';
    return readRoomInvite() ? 'duel' : 'timer';
  });
  const [focusMode, setFocusMode] = useState(false);
  const welcomeRef = useRef<HTMLDialogElement>(null);
  const [guideStep, setGuideStep] = useState(0);
  const [showWelcome, setShowWelcome] = useState(() => {
    if (readRoomInvite() || readChallengeInvite() || window.location.hash === '#stats') return false;
    try {
      return localStorage.getItem(WELCOME_KEY) !== 'true';
    } catch {
      return true;
    }
  });
  const guide = GUIDE_STEPS[guideStep];
  const [externalScramble, setExternalScramble] = useState<{
    puzzle: PuzzleId;
    scramble: string;
    nonce: number;
  } | null>(null);

  useEffect(() => {
    saveState(state);
  }, [state]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', state.settings.theme);
  }, [state.settings.theme]);

  useEffect(() => {
    const dialog = welcomeRef.current;
    if (showWelcome && dialog && !dialog.open) dialog.showModal();
  }, [showWelcome]);

  const dismissWelcome = () => {
    setShowWelcome(false);
    try {
      localStorage.setItem(WELCOME_KEY, 'true');
    } catch {
      // The welcome stays dismissed for the current visit.
    }
  };

  const activeSession =
    state.sessions.find((s) => s.id === state.activeSessionId) ?? state.sessions[0];

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setState((prev) => ({
      ...prev,
      settings: { ...prev.settings, ...patch },
    }));
  }, []);

  const updateActiveSession = useCallback(
    (updater: (s: StoredState['sessions'][number]) => StoredState['sessions'][number]) => {
      setState((prev) => ({
        ...prev,
        sessions: prev.sessions.map((s) => (s.id === prev.activeSessionId ? updater(s) : s)),
      }));
    },
    []
  );

  const handleSelectSession = (id: string) => {
    setState((prev) => ({ ...prev, activeSessionId: id }));
  };

  const handleCreateSession = (name: string, puzzle: PuzzleId) => {
    const next = createSession(name, puzzle);
    setState((prev) => ({
      ...prev,
      sessions: [...prev.sessions, next],
      activeSessionId: next.id,
    }));
  };

  const handleRenameSession = (id: string, name: string) => {
    setState((prev) => ({
      ...prev,
      sessions: prev.sessions.map((s) => (s.id === id ? { ...s, name } : s)),
    }));
  };

  const handleDeleteSession = (id: string) => {
    setState((prev) => {
      if (prev.sessions.length <= 1) return prev;
      const remaining = prev.sessions.filter((s) => s.id !== id);
      const nextActive = prev.activeSessionId === id ? remaining[0].id : prev.activeSessionId;
      return { ...prev, sessions: remaining, activeSessionId: nextActive };
    });
  };

  const handleClearSession = (id: string) => {
    setState((prev) => ({
      ...prev,
      sessions: prev.sessions.map((s) => (s.id === id ? { ...s, solves: [] } : s)),
    }));
  };

  const handleChangePuzzle = useCallback(
    (puzzle: PuzzleId) => {
      updateActiveSession((s) => ({ ...s, puzzle }));
    },
    [updateActiveSession]
  );

  const handleAddSolve = useCallback(
    (solve: SolveRecord) => {
      updateActiveSession((s) => ({ ...s, solves: [...s.solves, solve] }));
    },
    [updateActiveSession]
  );

  const handleUpdatePenalty = useCallback(
    (solveId: string, penalty: Penalty) => {
      updateActiveSession((s) => ({
        ...s,
        solves: s.solves.map((x) => (x.id === solveId ? { ...x, penalty } : x)),
      }));
    },
    [updateActiveSession]
  );

  const handleDeleteSolve = useCallback(
    (solveId: string) => {
      updateActiveSession((s) => ({
        ...s,
        solves: s.solves.filter((x) => x.id !== solveId),
      }));
    },
    [updateActiveSession]
  );

  const handleUpdateSolveNote = useCallback(
    (solveId: string, note: string) => {
      updateActiveSession((s) => ({
        ...s,
        solves: s.solves.map((x) => (x.id === solveId ? { ...x, note } : x)),
      }));
    },
    [updateActiveSession]
  );

  const handleUpdateCaseStatus = useCallback((caseId: string, status: CaseStatus) => {
    setState((prev) => {
      const cur = prev.progress[caseId] ?? { status: 'unlearned', timesMs: [] };
      return {
        ...prev,
        progress: { ...prev.progress, [caseId]: { ...cur, status } },
      };
    });
  }, []);

  const handleUpdateCustomAlg = useCallback((caseId: string, customAlg: string) => {
    setState((prev) => {
      const cur = prev.progress[caseId] ?? { status: 'unlearned', timesMs: [] };
      return {
        ...prev,
        progress: {
          ...prev.progress,
          [caseId]: { ...cur, customAlg: customAlg.trim() || undefined },
        },
      };
    });
  }, []);

  const handleUpdateCaseNote = useCallback((caseId: string, note: string) => {
    setState((prev) => {
      const cur = prev.progress[caseId] ?? { status: 'unlearned', timesMs: [] };
      return {
        ...prev,
        progress: { ...prev.progress, [caseId]: { ...cur, note } },
      };
    });
  }, []);

  const handleRecordDrillTime = useCallback((caseId: string, ms: number) => {
    setState((prev) => {
      const cur = prev.progress[caseId] ?? { status: 'unlearned', timesMs: [] };
      return {
        ...prev,
        progress: {
          ...prev.progress,
          [caseId]: { ...cur, timesMs: [...cur.timesMs, ms].slice(-100) },
        },
      };
    });
  }, []);

  const handleResetCaseTimes = useCallback((caseId: string) => {
    setState((prev) => {
      const cur = prev.progress[caseId] ?? { status: 'unlearned', timesMs: [] };
      return {
        ...prev,
        progress: { ...prev.progress, [caseId]: { ...cur, timesMs: [] } },
      };
    });
  }, []);

  const handleRecordDuel = useCallback((match: DuelMatchRecord) => {
    setState((prev) => {
      const existing = prev.duels.some((d) => d.id === match.id);
      const duels = existing
        ? prev.duels.map((d) => (d.id === match.id ? match : d))
        : [match, ...prev.duels].slice(0, 200);
      return { ...prev, duels };
    });
  }, []);

  const handleClearDuels = useCallback(() => {
    setState((prev) => ({ ...prev, duels: [] }));
  }, []);

  const handleExportCSV = () => {
    const csv = exportSessionsCSV(activeSession);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeSession.name.replace(/\s+/g, '_')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportJSON = () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `enginecube-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportJSON = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as Partial<StoredState>;
        if (!Array.isArray(parsed.sessions) || parsed.sessions.length === 0) return;
        setState((prev) => ({
          sessions: parsed.sessions!,
          activeSessionId:
            parsed.activeSessionId && parsed.sessions!.some((s) => s.id === parsed.activeSessionId)
              ? parsed.activeSessionId
              : parsed.sessions![0].id,
          progress: parsed.progress ?? prev.progress,
          settings: { ...prev.settings, ...(parsed.settings ?? {}) },
          duels: Array.isArray(parsed.duels) ? parsed.duels : prev.duels,
        }));
      } catch {
        window.alert('Invalid JSON file.');
      }
    };
    reader.readAsText(file);
  };

  const handleSendToTimer = useCallback((puzzle: PuzzleId, scramble: string) => {
    setExternalScramble({ puzzle, scramble, nonce: Date.now() });
    setTab('timer');
  }, []);

  const handleOpenTimerSubset = useCallback(
    (puzzle: PuzzleId) => {
      handleChangePuzzle(puzzle);
      setTab('timer');
    },
    [handleChangePuzzle]
  );

  return (
    <div className="app-shell">
      {showWelcome && (
        <dialog
          ref={welcomeRef}
          className="modal-panel compact-modal welcome-dialog"
          aria-labelledby="welcome-title"
          aria-describedby="welcome-description"
          onClose={dismissWelcome}
          onKeyDown={(e) => e.stopPropagation()}
          onKeyUp={(e) => e.stopPropagation()}
        >
          <h2 id="welcome-title">Welcome to EngineCube</h2>
          <div id="welcome-description" className="welcome-step" aria-live="polite" aria-atomic="true">
            <span className="muted">Step {guideStep + 1} of {GUIDE_STEPS.length}</span>
            <h3>{guide.title}</h3>
            <p className="muted">{guide.description}</p>
          </div>
          <div className="welcome-actions">
            <button className="btn-sm" onClick={() => welcomeRef.current?.close()}>Skip guide</button>
            <button className="btn-sm" onClick={() => {
              setTab(guide.tab);
              welcomeRef.current?.close();
            }}>
              Open {guide.tabLabel}
            </button>
            {guideStep > 0 && (
              <button className="btn-sm" onClick={() => setGuideStep(guideStep - 1)}>Back</button>
            )}
            <button
              className="btn-sm primary"
              onClick={() => {
                if (guideStep === GUIDE_STEPS.length - 1) welcomeRef.current?.close();
                else setGuideStep(guideStep + 1);
              }}
            >
              {guideStep === GUIDE_STEPS.length - 1 ? 'Finish' : 'Next'}
            </button>
          </div>
        </dialog>
      )}
      <header className="topbar">
        <button
          type="button"
          className="brand"
          aria-label="EngineCube quick guide"
          title="Open quick guide"
          onClick={() => {
            setGuideStep(0);
            setShowWelcome(true);
          }}
        >
          <svg className="brand-mark" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            <rect x="2" y="2" width="9" height="9" rx="2" fill="#2ec27e" />
            <rect x="13" y="2" width="9" height="9" rx="2" fill="#f6d32d" />
            <rect x="2" y="13" width="9" height="9" rx="2" fill="#3584e4" />
            <rect x="13" y="13" width="9" height="9" rx="2" fill="#e6edf3" opacity="0.9" />
          </svg>
          <span>EngineCube</span>
        </button>

        <nav className={`main-nav${hasStats ? ' has-stats' : ''}`} aria-label="Primary">
          <button aria-current={tab === 'timer' ? 'page' : undefined} className={tab === 'timer' ? 'active' : ''} onClick={() => setTab('timer')}>
            Timer
          </button>
          <button aria-current={tab === 'methods' ? 'page' : undefined} className={tab === 'methods' ? 'active' : ''} onClick={() => setTab('methods')}>
            Methods
          </button>
          <button
            aria-current={tab === 'scrambles' ? 'page' : undefined}
            className={tab === 'scrambles' ? 'active' : ''}
            onClick={() => setTab('scrambles')}
          >
            Scrambles
          </button>
          <button aria-current={tab === 'duel' ? 'page' : undefined} className={tab === 'duel' ? 'active' : ''} onClick={() => setTab('duel')}>
            Duels
          </button>
          <button aria-current={tab === 'ranked' ? 'page' : undefined} className={tab === 'ranked' ? 'active' : ''} onClick={() => setTab('ranked')}>
            Ranked
          </button>
          {hasStats && (
            <button aria-current={tab === 'stats' ? 'page' : undefined} className={tab === 'stats' ? 'active' : ''} onClick={() => setTab('stats')}>
              Stats
            </button>
          )}
        </nav>

        <div className="topbar-right">
          {tab === 'timer' && (
            <button
              className={`btn-top ${focusMode ? 'active' : ''}`}
              onClick={() => setFocusMode((v) => !v)}
              title="Toggle focus mode"
            >
              Focus
            </button>
          )}
          <button
            className="btn-top"
            onClick={() => updateSettings({ inspection: !state.settings.inspection })}
            title="Toggle WCA 15s inspection"
          >
            {state.settings.inspection ? '15s On' : '15s Off'}
          </button>
          <button
            className="btn-top"
            onClick={() =>
              updateSettings({ theme: state.settings.theme === 'dark' ? 'light' : 'dark' })
            }
            title="Switch theme"
          >
            {state.settings.theme === 'dark' ? 'Light' : 'Dark'}
          </button>
        </div>
      </header>

      <div className="app-content">
        {tab === 'timer' && (
          <TimerView
            sessions={state.sessions}
            activeSession={activeSession}
            settings={state.settings}
            focusMode={focusMode}
            externalScramble={externalScramble}
            onConsumeExternalScramble={() => setExternalScramble(null)}
            onSelectSession={handleSelectSession}
            onCreateSession={handleCreateSession}
            onRenameSession={handleRenameSession}
            onDeleteSession={handleDeleteSession}
            onClearSession={handleClearSession}
            onChangePuzzle={handleChangePuzzle}
            onAddSolve={handleAddSolve}
            onUpdatePenalty={handleUpdatePenalty}
            onDeleteSolve={handleDeleteSolve}
            onUpdateSolveNote={handleUpdateSolveNote}
            onUpdateSettings={updateSettings}
            onExportCSV={handleExportCSV}
            onExportJSON={handleExportJSON}
            onImportJSON={handleImportJSON}
          />
        )}

        {tab === 'methods' && (
          <MethodTrainerView
            progress={state.progress}
            onUpdateStatus={handleUpdateCaseStatus}
            onUpdateCustomAlg={handleUpdateCustomAlg}
            onUpdateNote={handleUpdateCaseNote}
            onRecordDrillTime={handleRecordDrillTime}
            onResetCaseTimes={handleResetCaseTimes}
            onOpenTimerSubset={handleOpenTimerSubset}
          />
        )}

        {tab === 'scrambles' && <ScrambleView onSendToTimer={handleSendToTimer} />}

        {tab === 'ranked' && (
          <main className="duel-main">
            <RankedDuel onOpenDuels={() => setTab('duel')} />
          </main>
        )}

        {tab === 'stats' && <LiveStatsView onOpenRanked={() => setTab('ranked')} />}

        {tab === 'duel' && (
          <DuelView
            sessions={state.sessions}
            activeSession={activeSession}
            settings={state.settings}
            duels={state.duels}
            onRecordDuel={handleRecordDuel}
            onClearDuels={handleClearDuels}
            onAddSolve={handleAddSolve}
            onOpenChallenges={() => setTab('ranked')}
          />
        )}
      </div>
    </div>
  );
}

export default App;
