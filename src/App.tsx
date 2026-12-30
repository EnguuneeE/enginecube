import { useCallback, useEffect, useState } from 'react';
import { DuelMatchRecord } from './engine/duel';
import { PuzzleId } from './engine/scramble';
import { Penalty, SolveRecord } from './engine/stats';
import { DuelView } from './components/DuelView';
import { MethodTrainerView } from './components/MethodTrainerView';
import { ScrambleView } from './components/ScrambleView';
import { TimerView } from './components/TimerView';
import {
  AppSettings,
  CaseStatus,
  createSession,
  exportSessionsCSV,
  loadState,
  saveState,
  StoredState,
} from './utils/storage';

type Tab = 'timer' | 'methods' | 'scrambles' | 'duel';

export function App() {
  const [state, setState] = useState<StoredState>(() => loadState());
  const [tab, setTab] = useState<Tab>('timer');
  const [focusMode, setFocusMode] = useState(false);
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
      <header className="topbar">
        <div className="brand">
          <svg className="brand-mark" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            <rect x="2" y="2" width="9" height="9" rx="2" fill="#2ec27e" />
            <rect x="13" y="2" width="9" height="9" rx="2" fill="#f6d32d" />
            <rect x="2" y="13" width="9" height="9" rx="2" fill="#3584e4" />
            <rect x="13" y="13" width="9" height="9" rx="2" fill="#e6edf3" opacity="0.9" />
          </svg>
          <span>EngineCube</span>
        </div>

        <nav className="main-nav" aria-label="Primary">
          <button className={tab === 'timer' ? 'active' : ''} onClick={() => setTab('timer')}>
            Timer
          </button>
          <button className={tab === 'methods' ? 'active' : ''} onClick={() => setTab('methods')}>
            Methods
          </button>
          <button
            className={tab === 'scrambles' ? 'active' : ''}
            onClick={() => setTab('scrambles')}
          >
            Scrambles
          </button>
          <button className={tab === 'duel' ? 'active' : ''} onClick={() => setTab('duel')}>
            Duels
          </button>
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

        {tab === 'duel' && (
          <DuelView
            sessions={state.sessions}
            activeSession={activeSession}
            settings={state.settings}
            duels={state.duels}
            onRecordDuel={handleRecordDuel}
            onClearDuels={handleClearDuels}
            onAddSolve={handleAddSolve}
          />
        )}
      </div>
    </div>
  );
}

export default App;
