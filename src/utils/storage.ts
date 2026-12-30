import { DuelMatchRecord } from '../engine/duel';
import { PuzzleId } from '../engine/scramble';
import { SolveRecord } from '../engine/stats';

export type CaseStatus = 'unlearned' | 'learning' | 'learned';

export interface Session {
  id: string;
  name: string;
  puzzle: PuzzleId;
  solves: SolveRecord[];
  createdAt: number;
}

export interface CaseProgress {
  status: CaseStatus;
  customAlg?: string;
  note?: string;
  timesMs: number[];
}

export interface AppSettings {
  theme: 'dark' | 'light';
  inspection: boolean;
  inspectionSound: boolean;
  holdDelayMs: 0 | 300 | 550;
  precision: 2 | 3;
  showNetPreview: boolean;
  hideTimerWhileRunning: boolean;
}

export interface StoredState {
  sessions: Session[];
  activeSessionId: string;
  progress: Record<string, CaseProgress>;
  settings: AppSettings;
  duels: DuelMatchRecord[];
}

const STORAGE_KEY = 'cubelab.v1.state';

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  inspection: false,
  inspectionSound: true,
  holdDelayMs: 300,
  precision: 2,
  showNetPreview: true,
  hideTimerWhileRunning: false,
};

export function createSession(name: string, puzzle: PuzzleId = '3x3'): Session {
  return {
    id: `s-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    puzzle,
    solves: [],
    createdAt: Date.now(),
  };
}

export function loadState(): StoredState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StoredState>;
      const sessions =
        Array.isArray(parsed.sessions) && parsed.sessions.length > 0
          ? parsed.sessions
          : [createSession('3×3 Main', '3x3')];
      const activeSessionId =
        parsed.activeSessionId && sessions.some((s) => s.id === parsed.activeSessionId)
          ? parsed.activeSessionId
          : sessions[0].id;
      return {
        sessions,
        activeSessionId,
        progress: parsed.progress ?? {},
        settings: { ...DEFAULT_SETTINGS, ...(parsed.settings ?? {}) },
        duels: Array.isArray(parsed.duels) ? parsed.duels : [],
      };
    }
  } catch {
    // fallback to clean state
  }

  const initial = createSession('3×3 Main', '3x3');
  return {
    sessions: [initial],
    activeSessionId: initial.id,
    progress: {},
    settings: DEFAULT_SETTINGS,
    duels: [],
  };
}

export function saveState(state: StoredState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // storage quota full or unavailable
  }
}

export function exportSessionsCSV(session: Session): string {
  const header = 'No.,Time(s),Penalty,Scramble,Puzzle,Timestamp';
  const rows = session.solves.map((s, idx) => {
    const secs = (s.timeMs / 1000).toFixed(3);
    const escScramble = `"${s.scramble.replace(/\n/g, ' ').replace(/"/g, '""')}"`;
    return `${idx + 1},${secs},${s.penalty},${escScramble},${s.puzzle},${new Date(s.timestamp).toISOString()}`;
  });
  return [header, ...rows].join('\n');
}
