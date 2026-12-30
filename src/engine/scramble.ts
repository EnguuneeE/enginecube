import { invertAlg, simplifyMoves } from './cube';
import { CFOP_F2L, CFOP_OLL, CFOP_PLL } from '../data/cfop';
import { ROUX_CMLL } from '../data/roux';

export type PuzzleId =
  | '3x3'
  | '2x2'
  | '4x4'
  | '5x5'
  | '3x3-oh'
  | '3x3-bld'
  | '3x3-2gen'
  | '3x3-3gen'
  | '3x3-rru'
  | '3x3-mu'
  | '3x3-cmll'
  | '3x3-ll'
  | '3x3-lsll'
  | '3x3-oll'
  | '3x3-pll'
  | 'pyraminx'
  | 'skewb'
  | 'megaminx'
  | 'sq1'
  | 'clock';

export interface PuzzleMeta {
  id: PuzzleId;
  label: string;
  shortLabel: string;
  category: 'WCA' | '3x3 Subsets';
  defaultLength: number;
  cubePreviewSize?: number; // 2, 3, 4, or 5 if NxN preview is supported
  supportsCustomLength: boolean;
}

export const PUZZLES: PuzzleMeta[] = [
  { id: '3x3', label: '3×3×3', shortLabel: '3×3', category: 'WCA', defaultLength: 20, cubePreviewSize: 3, supportsCustomLength: true },
  { id: '2x2', label: '2×2×2', shortLabel: '2×2', category: 'WCA', defaultLength: 11, cubePreviewSize: 2, supportsCustomLength: true },
  { id: '4x4', label: '4×4×4', shortLabel: '4×4', category: 'WCA', defaultLength: 46, cubePreviewSize: 4, supportsCustomLength: true },
  { id: '5x5', label: '5×5×5', shortLabel: '5×5', category: 'WCA', defaultLength: 60, cubePreviewSize: 5, supportsCustomLength: true },
  { id: '3x3-oh', label: '3×3 OH', shortLabel: 'OH', category: 'WCA', defaultLength: 20, cubePreviewSize: 3, supportsCustomLength: true },
  { id: '3x3-bld', label: '3×3 BLD', shortLabel: '3BLD', category: 'WCA', defaultLength: 20, cubePreviewSize: 3, supportsCustomLength: true },
  { id: 'pyraminx', label: 'Pyraminx', shortLabel: 'Pyra', category: 'WCA', defaultLength: 10, supportsCustomLength: true },
  { id: 'skewb', label: 'Skewb', shortLabel: 'Skewb', category: 'WCA', defaultLength: 11, supportsCustomLength: true },
  { id: 'megaminx', label: 'Megaminx', shortLabel: 'Mega', category: 'WCA', defaultLength: 70, supportsCustomLength: false },
  { id: 'sq1', label: 'Square-1', shortLabel: 'SQ-1', category: 'WCA', defaultLength: 13, supportsCustomLength: true },
  { id: 'clock', label: 'Clock', shortLabel: 'Clock', category: 'WCA', defaultLength: 14, supportsCustomLength: false },

  // 3x3 Training Subsets
  { id: '3x3-2gen', label: '2-Gen <R, U>', shortLabel: 'RU', category: '3x3 Subsets', defaultLength: 25, cubePreviewSize: 3, supportsCustomLength: true },
  { id: '3x3-3gen', label: '3-Gen <R, U, F>', shortLabel: 'RUF', category: '3x3 Subsets', defaultLength: 25, cubePreviewSize: 3, supportsCustomLength: true },
  { id: '3x3-rru', label: 'Roux SB <R, r, U>', shortLabel: 'SB', category: '3x3 Subsets', defaultLength: 25, cubePreviewSize: 3, supportsCustomLength: true },
  { id: '3x3-mu', label: 'Roux LSE <M, U>', shortLabel: 'LSE', category: '3x3 Subsets', defaultLength: 25, cubePreviewSize: 3, supportsCustomLength: true },
  { id: '3x3-cmll', label: 'Roux CMLL', shortLabel: 'CMLL', category: '3x3 Subsets', defaultLength: 0, cubePreviewSize: 3, supportsCustomLength: false },
  { id: '3x3-ll', label: 'Last Layer (LL)', shortLabel: 'LL', category: '3x3 Subsets', defaultLength: 0, cubePreviewSize: 3, supportsCustomLength: false },
  { id: '3x3-lsll', label: 'Last Slot + LL', shortLabel: 'LSLL', category: '3x3 Subsets', defaultLength: 0, cubePreviewSize: 3, supportsCustomLength: false },
  { id: '3x3-oll', label: 'OLL Subset', shortLabel: 'OLL', category: '3x3 Subsets', defaultLength: 0, cubePreviewSize: 3, supportsCustomLength: false },
  { id: '3x3-pll', label: 'PLL Subset', shortLabel: 'PLL', category: '3x3 Subsets', defaultLength: 0, cubePreviewSize: 3, supportsCustomLength: false },
];

export function getPuzzleMeta(id: PuzzleId): PuzzleMeta {
  return PUZZLES.find((p) => p.id === id) ?? PUZZLES[0];
}

function randInt(max: number): number {
  return Math.floor(Math.random() * max);
}

function pick<T>(arr: readonly T[]): T {
  return arr[randInt(arr.length)];
}

const MODS = ['', "'", '2'] as const;
const AUF_OPTIONS = ['', 'U', "U'", 'U2'] as const;

interface MoveSpec {
  symbol: string;
  axis: number; // 0=x(R/L), 1=y(U/D), 2=z(F/B)
}

function generateAxisMoveSequence(specs: MoveSpec[], length: number): string {
  const result: string[] = [];
  let prevAxis = -1;
  let usedOnAxis = new Set<string>();

  for (let i = 0; i < length; i++) {
    const candidates = specs.filter((s) => {
      if (s.axis !== prevAxis) return true;
      return !usedOnAxis.has(s.symbol);
    });
    const chosen = pick(candidates);
    const mod = pick(MODS);
    result.push(`${chosen.symbol}${mod}`);

    if (chosen.axis !== prevAxis) {
      prevAxis = chosen.axis;
      usedOnAxis = new Set([chosen.symbol]);
    } else {
      usedOnAxis.add(chosen.symbol);
    }
  }

  return result.join(' ');
}

const MOVES_3X3: MoveSpec[] = [
  { symbol: 'R', axis: 0 },
  { symbol: 'L', axis: 0 },
  { symbol: 'U', axis: 1 },
  { symbol: 'D', axis: 1 },
  { symbol: 'F', axis: 2 },
  { symbol: 'B', axis: 2 },
];

const MOVES_2X2: MoveSpec[] = [
  { symbol: 'R', axis: 0 },
  { symbol: 'U', axis: 1 },
  { symbol: 'F', axis: 2 },
];

const MOVES_4X4: MoveSpec[] = [
  { symbol: 'R', axis: 0 },
  { symbol: 'L', axis: 0 },
  { symbol: 'Rw', axis: 0 },
  { symbol: 'U', axis: 1 },
  { symbol: 'D', axis: 1 },
  { symbol: 'Uw', axis: 1 },
  { symbol: 'F', axis: 2 },
  { symbol: 'B', axis: 2 },
  { symbol: 'Fw', axis: 2 },
];

const MOVES_5X5: MoveSpec[] = [
  { symbol: 'R', axis: 0 },
  { symbol: 'L', axis: 0 },
  { symbol: 'Rw', axis: 0 },
  { symbol: 'Lw', axis: 0 },
  { symbol: 'U', axis: 1 },
  { symbol: 'D', axis: 1 },
  { symbol: 'Uw', axis: 1 },
  { symbol: 'Dw', axis: 1 },
  { symbol: 'F', axis: 2 },
  { symbol: 'B', axis: 2 },
  { symbol: 'Fw', axis: 2 },
  { symbol: 'Bw', axis: 2 },
];

function generateSimpleNonRepeating(faces: readonly string[], mods: readonly string[], length: number): string {
  const out: string[] = [];
  let prev = '';
  for (let i = 0; i < length; i++) {
    const candidates = faces.filter((f) => f !== prev);
    const face = pick(candidates);
    out.push(`${face}${pick(mods)}`);
    prev = face;
  }
  return out.join(' ');
}

function generatePyraminx(length: number): string {
  const body = generateSimpleNonRepeating(['U', 'L', 'R', 'B'], ['', "'"], length);
  const tips: string[] = [];
  for (const t of ['u', 'l', 'r', 'b']) {
    const r = randInt(3);
    if (r === 1) tips.push(t);
    else if (r === 2) tips.push(`${t}'`);
  }
  return tips.length > 0 ? `${body} ${tips.join(' ')}` : body;
}

function generateMegaminx(): string {
  const lines: string[] = [];
  for (let row = 0; row < 7; row++) {
    const tokens: string[] = [];
    for (let i = 0; i < 10; i++) {
      const axis = i % 2 === 0 ? 'R' : 'D';
      tokens.push(`${axis}${randInt(2) === 0 ? '++' : '--'}`);
    }
    tokens.push(randInt(2) === 0 ? 'U' : "U'");
    lines.push(tokens.join(' '));
  }
  return lines.join('\n');
}

// Physically valid Square-1 scramble generator (maintains sliceability on 12-unit layers)
function generateSquare1(length: number): string {
  // Each layer is 12 slots: 1 = boundary/start of piece, 0 = second half of a 2-unit corner.
  // Solved cube shape: corner(2), edge(1), corner(2), edge(1), ...
  let top = [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1];
  let bot = [1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0];

  const rotateLayer = (arr: number[], k: number) => {
    const shift = ((k % 12) + 12) % 12;
    return [...arr.slice(12 - shift), ...arr.slice(0, 12 - shift)];
  };

  const canSlice = (arr: number[]) => arr[0] === 1 && arr[6] === 1;

  const moves: string[] = [];

  for (let step = 0; step < length; step++) {
    const validTops: number[] = [];
    const validBots: number[] = [];
    for (let d = -5; d <= 6; d++) {
      if (canSlice(rotateLayer(top, d))) validTops.push(d);
      if (canSlice(rotateLayer(bot, d))) validBots.push(d);
    }

    let t = 0;
    let b = 0;
    for (let attempt = 0; attempt < 25; attempt++) {
      t = pick(validTops);
      b = pick(validBots);
      if (t !== 0 || b !== 0) break;
    }

    top = rotateLayer(top, t);
    bot = rotateLayer(bot, b);
    moves.push(`(${t},${b})`);

    // Apply slice: swap right halves (indices 6..11) reversed
    const topRight = top.slice(6).reverse();
    const botRight = bot.slice(6).reverse();
    top = [...top.slice(0, 6), ...botRight];
    bot = [...bot.slice(0, 6), ...topRight];
  }

  return `${moves.join(' / ')} /`;
}

function generateClock(): string {
  const dial = () => {
    const v = randInt(12) - 5; // -5..6
    return v >= 0 ? `${v}+` : `${Math.abs(v)}-`;
  };
  const frontPins = ['UR', 'DR', 'DL', 'UL', 'U', 'R', 'D', 'L', 'ALL'];
  const backPins = ['U', 'R', 'D', 'L', 'ALL'];
  const front = frontPins.map((p) => `${p}${dial()}`).join(' ');
  const back = backPins.map((p) => `${p}${dial()}`).join(' ');
  const finalPins = ['UR', 'DR', 'DL', 'UL'].filter(() => randInt(2) === 1);
  return `${front} y2 ${back}${finalPins.length ? ' ' + finalPins.join(' ') : ''}`;
}

export function generateScramble(puzzle: PuzzleId, customLength?: number): string {
  const meta = getPuzzleMeta(puzzle);
  const len = customLength && customLength > 0 ? customLength : meta.defaultLength;

  switch (puzzle) {
    case '3x3':
    case '3x3-oh':
      return generateAxisMoveSequence(MOVES_3X3, len);
    case '3x3-bld': {
      const base = generateAxisMoveSequence(MOVES_3X3, len);
      const wide1 = pick(['', 'Rw', "Rw'", 'Rw2', 'Fw', "Fw'"]);
      const wide2 = pick(['', 'Uw', "Uw'", 'Uw2']);
      return [base, wide1, wide2].filter(Boolean).join(' ');
    }
    case '2x2':
      return generateAxisMoveSequence(MOVES_2X2, len);
    case '4x4':
      return generateAxisMoveSequence(MOVES_4X4, len);
    case '5x5':
      return generateAxisMoveSequence(MOVES_5X5, len);
    case '3x3-2gen':
      return generateSimpleNonRepeating(['R', 'U'], MODS, len);
    case '3x3-3gen':
      return generateSimpleNonRepeating(['R', 'U', 'F'], MODS, len);
    case '3x3-rru':
      return generateAxisMoveSequence(
        [
          { symbol: 'R', axis: 0 },
          { symbol: 'r', axis: 0 },
          { symbol: 'U', axis: 1 },
        ],
        len
      );
    case '3x3-mu':
      return generateSimpleNonRepeating(['M', 'U'], MODS, len);
    case '3x3-cmll': {
      const cmll = pick(ROUX_CMLL);
      const lseScramble = pick(['', 'M', "M'", 'M2', 'M U M2', "M' U2 M"]);
      return simplifyMoves(`${lseScramble} ${pick(AUF_OPTIONS)} ${invertAlg(cmll.alg)} ${pick(AUF_OPTIONS)}`.trim());
    }
    case '3x3-oll': {
      const oll = pick(CFOP_OLL);
      return simplifyMoves(`${pick(AUF_OPTIONS)} ${invertAlg(oll.alg)} ${pick(AUF_OPTIONS)}`);
    }
    case '3x3-pll': {
      const pll = pick(CFOP_PLL);
      return simplifyMoves(`${pick(AUF_OPTIONS)} ${invertAlg(pll.alg)} ${pick(AUF_OPTIONS)}`);
    }
    case '3x3-ll': {
      const oll = pick(CFOP_OLL);
      const pll = pick(CFOP_PLL);
      return simplifyMoves(
        `${pick(AUF_OPTIONS)} ${invertAlg(pll.alg)} ${pick(AUF_OPTIONS)} ${invertAlg(oll.alg)} ${pick(AUF_OPTIONS)}`
      );
    }
    case '3x3-lsll': {
      const f2l = pick(CFOP_F2L);
      const oll = pick(CFOP_OLL);
      const pll = pick(CFOP_PLL);
      return simplifyMoves(
        `${invertAlg(pll.alg)} ${pick(AUF_OPTIONS)} ${invertAlg(oll.alg)} ${pick(AUF_OPTIONS)} ${invertAlg(f2l.alg)} ${pick(AUF_OPTIONS)}`
      );
    }
    case 'pyraminx':
      return generatePyraminx(len);
    case 'skewb':
      return generateSimpleNonRepeating(['U', 'L', 'R', 'B'], ['', "'"], len);
    case 'megaminx':
      return generateMegaminx();
    case 'sq1':
      return generateSquare1(len);
    case 'clock':
      return generateClock();
  }
}

export function generateCaseSetup(
  alg: string,
  options: { randomPreAuf?: boolean; randomPostAuf?: boolean } = {}
): string {
  const pre = options.randomPreAuf ? pick(AUF_OPTIONS) : '';
  const post = options.randomPostAuf ? pick(AUF_OPTIONS) : '';
  return simplifyMoves(`${post} ${invertAlg(alg)} ${pre}`.trim());
}
