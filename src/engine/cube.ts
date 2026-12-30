export type FaceName = 'U' | 'R' | 'F' | 'D' | 'L' | 'B';
export type ColorCode = 'W' | 'Y' | 'G' | 'B' | 'R' | 'O' | 'X';

export const FACES: readonly FaceName[] = ['U', 'R', 'F', 'D', 'L', 'B'] as const;

export const STICKER_COLORS: Record<ColorCode, string> = {
  W: '#f4f6f8',
  Y: '#f6d32d',
  G: '#2ec27e',
  B: '#3584e4',
  R: '#e01b24',
  O: '#ff7800',
  X: '#2b303a',
};

export interface CubeState {
  size: number;
  faces: Record<FaceName, ColorCode[]>;
}

export type CubeOrientation = 'wca' | 'yellow-top';

export function createSolvedCube(size = 3, orientation: CubeOrientation = 'wca'): CubeState {
  // WCA orientation: U=White, F=Green, R=Red, B=Blue, L=Orange, D=Yellow
  // Yellow-top (z2 from WCA): U=Yellow, F=Green, R=Orange, B=Blue, L=Red, D=White
  const scheme: Record<FaceName, ColorCode> =
    orientation === 'wca'
      ? { U: 'W', R: 'R', F: 'G', D: 'Y', L: 'O', B: 'B' }
      : { U: 'Y', R: 'O', F: 'G', D: 'W', L: 'R', B: 'B' };

  const count = size * size;
  return {
    size,
    faces: {
      U: Array(count).fill(scheme.U),
      R: Array(count).fill(scheme.R),
      F: Array(count).fill(scheme.F),
      D: Array(count).fill(scheme.D),
      L: Array(count).fill(scheme.L),
      B: Array(count).fill(scheme.B),
    },
  };
}

export function cloneCube(cube: CubeState): CubeState {
  return {
    size: cube.size,
    faces: {
      U: [...cube.faces.U],
      R: [...cube.faces.R],
      F: [...cube.faces.F],
      D: [...cube.faces.D],
      L: [...cube.faces.L],
      B: [...cube.faces.B],
    },
  };
}

export type Vec3 = [number, number, number];
export type Axis = 'x' | 'y' | 'z';

export interface FaceBasis {
  normal: Vec3;
  ec: Vec3; // increasing col (left -> right)
  er: Vec3; // increasing row (top -> bottom)
}

export const FACE_BASIS: Record<FaceName, FaceBasis> = {
  U: { normal: [0, 1, 0], ec: [1, 0, 0], er: [0, 0, 1] },
  D: { normal: [0, -1, 0], ec: [1, 0, 0], er: [0, 0, -1] },
  F: { normal: [0, 0, 1], ec: [1, 0, 0], er: [0, -1, 0] },
  B: { normal: [0, 0, -1], ec: [-1, 0, 0], er: [0, -1, 0] },
  R: { normal: [1, 0, 0], ec: [0, 0, -1], er: [0, -1, 0] },
  L: { normal: [-1, 0, 0], ec: [0, 0, 1], er: [0, -1, 0] },
};

function normalToFace(n: Vec3): FaceName {
  if (n[1] === 1) return 'U';
  if (n[1] === -1) return 'D';
  if (n[2] === 1) return 'F';
  if (n[2] === -1) return 'B';
  if (n[0] === 1) return 'R';
  return 'L';
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

// Rotate 90 deg clockwise looking from +axis toward origin (dir = +1), or CCW (dir = -1)
function rotateVec(v: Vec3, axis: Axis, dir: 1 | -1): Vec3 {
  const [x, y, z] = v;
  if (axis === 'x') {
    return dir === 1 ? [x, z, -y] : [x, -z, y];
  }
  if (axis === 'y') {
    return dir === 1 ? [-z, y, x] : [z, y, -x];
  }
  return dir === 1 ? [y, -x, z] : [-y, x, z];
}

// Layer index from +axis side: layer 0 is the outermost +axis face, layer size-1 is the -axis face
function applyLayerRotation(
  cube: CubeState,
  axis: Axis,
  dir: 1 | -1,
  layerPredicate: (layerFromPlus: number, size: number) => boolean
): CubeState {
  const n = cube.size;
  const maxCoord = n - 1;
  const next = cloneCube(cube);
  const axisIdx = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;

  for (const face of FACES) {
    const basis = FACE_BASIS[face];
    const stickers = cube.faces[face];

    for (let row = 0; row < n; row++) {
      const r = 2 * row - maxCoord;
      for (let col = 0; col < n; col++) {
        const c = 2 * col - maxCoord;
        const pos: Vec3 = [
          basis.normal[0] * maxCoord + basis.ec[0] * c + basis.er[0] * r,
          basis.normal[1] * maxCoord + basis.ec[1] * c + basis.er[1] * r,
          basis.normal[2] * maxCoord + basis.ec[2] * c + basis.er[2] * r,
        ];

        // layerFromPlus: 0 at +maxCoord, n-1 at -maxCoord
        const layerFromPlus = (maxCoord - pos[axisIdx]) / 2;
        if (!layerPredicate(layerFromPlus, n)) continue;

        const newPos = rotateVec(pos, axis, dir);
        const newNormal = rotateVec(basis.normal, axis, dir);
        const destFace = normalToFace(newNormal);
        const destBasis = FACE_BASIS[destFace];

        const destC = dot(newPos, destBasis.ec);
        const destR = dot(newPos, destBasis.er);
        const destCol = (destC + maxCoord) / 2;
        const destRow = (destR + maxCoord) / 2;

        next.faces[destFace][destRow * n + destCol] = stickers[row * n + col];
      }
    }
  }

  return next;
}

export interface ParsedMove {
  raw: string;
  base: string; // e.g., R, U, Rw, r, M, x, 3Rw
  width: number; // number of layers for wide/outer moves
  face: 'U' | 'D' | 'R' | 'L' | 'F' | 'B' | 'M' | 'E' | 'S' | 'x' | 'y' | 'z';
  turns: 1 | 2 | 3; // 1 = CW, 2 = 180, 3 = CCW (')
}

const MOVE_REGEX = /^(\d*)([UDLRFB])(w?)(['2]?)'?$/i;
const SPECIAL_REGEX = /^([MESxyz])(['2]?)'?$/;

export function parseMoves(alg: string): ParsedMove[] {
  const cleaned = alg
    .replace(/[()[\],]/g, ' ')
    .replace(/[’`]/g, "'")
    .trim();
  if (!cleaned) return [];

  const tokens = cleaned.split(/\s+/);
  const result: ParsedMove[] = [];

  for (const token of tokens) {
    if (!token) continue;

    // Check special slice / rotation moves first (case-sensitive: M, E, S, x, y, z)
    const specMatch = token.match(SPECIAL_REGEX);
    if (specMatch) {
      const symbol = specMatch[1] as 'M' | 'E' | 'S' | 'x' | 'y' | 'z';
      const mod = token.slice(1);
      const turns: 1 | 2 | 3 = mod.includes('2') ? 2 : mod.includes("'") ? 3 : 1;
      result.push({
        raw: token,
        base: symbol,
        width: 1,
        face: symbol,
        turns,
      });
      continue;
    }

    const match = token.match(MOVE_REGEX);
    if (match) {
      const prefixStr = match[1];
      const letter = match[2];
      const hasW = match[3] === 'w' || match[3] === 'W';
      const mod = token.slice((prefixStr + letter + match[3]).length);
      const isLowerWide = letter === letter.toLowerCase();
      const upperFace = letter.toUpperCase() as 'U' | 'D' | 'R' | 'L' | 'F' | 'B';

      let width = 1;
      if (prefixStr) {
        width = Math.max(1, parseInt(prefixStr, 10));
      } else if (hasW || isLowerWide) {
        width = 2;
      }

      const turns: 1 | 2 | 3 = mod.includes('2') ? 2 : mod.includes("'") ? 3 : 1;
      result.push({
        raw: token,
        base: `${prefixStr}${letter}${match[3]}`,
        width,
        face: upperFace,
        turns,
      });
    }
  }

  return result;
}

export interface MoveTransform {
  axis: Axis;
  dir: 1 | -1;
  quarterTurns: 1 | 2;
  predicate: (layerFromPlus: number, size: number) => boolean;
}

export function getMoveTransform(move: ParsedMove): MoveTransform {
  let axis: Axis;
  let baseDir: 1 | -1;
  let predicate: (layerFromPlus: number, size: number) => boolean;

  switch (move.face) {
    case 'R':
      axis = 'x';
      baseDir = 1;
      predicate = (l) => l < move.width;
      break;
    case 'L':
      axis = 'x';
      baseDir = -1;
      predicate = (l, s) => l >= s - move.width;
      break;
    case 'U':
      axis = 'y';
      baseDir = 1;
      predicate = (l) => l < move.width;
      break;
    case 'D':
      axis = 'y';
      baseDir = -1;
      predicate = (l, s) => l >= s - move.width;
      break;
    case 'F':
      axis = 'z';
      baseDir = 1;
      predicate = (l) => l < move.width;
      break;
    case 'B':
      axis = 'z';
      baseDir = -1;
      predicate = (l, s) => l >= s - move.width;
      break;
    case 'M':
      axis = 'x';
      baseDir = -1; // follows L
      predicate = (l, s) => l > 0 && l < s - 1;
      break;
    case 'E':
      axis = 'y';
      baseDir = -1; // follows D
      predicate = (l, s) => l > 0 && l < s - 1;
      break;
    case 'S':
      axis = 'z';
      baseDir = 1; // follows F
      predicate = (l, s) => l > 0 && l < s - 1;
      break;
    case 'x':
      axis = 'x';
      baseDir = 1; // follows R
      predicate = () => true;
      break;
    case 'y':
      axis = 'y';
      baseDir = 1; // follows U
      predicate = () => true;
      break;
    case 'z':
      axis = 'z';
      baseDir = 1; // follows F
      predicate = () => true;
      break;
  }

  return {
    axis,
    dir: move.turns === 3 ? ((baseDir * -1) as 1 | -1) : baseDir,
    quarterTurns: move.turns === 2 ? 2 : 1,
    predicate,
  };
}

export function applyMove(cube: CubeState, move: ParsedMove): CubeState {
  const { axis, dir, quarterTurns, predicate } = getMoveTransform(move);
  let current = cube;
  for (let i = 0; i < quarterTurns; i++) {
    current = applyLayerRotation(current, axis, dir, predicate);
  }
  return current;
}

export function applyMoves(cube: CubeState, alg: string): CubeState {
  const moves = parseMoves(alg);
  let state = cube;
  for (const m of moves) {
    state = applyMove(state, m);
  }
  return state;
}

export function formatMove(base: string, turns: 1 | 2 | 3): string {
  if (turns === 1) return base;
  if (turns === 2) return `${base}2`;
  return `${base}'`;
}

export function invertAlg(alg: string): string {
  const moves = parseMoves(alg);
  return moves
    .reverse()
    .map((m) => {
      const invTurns: 1 | 2 | 3 = m.turns === 1 ? 3 : m.turns === 3 ? 1 : 2;
      return formatMove(m.base, invTurns);
    })
    .join(' ');
}

export function simplifyMoves(alg: string): string {
  const moves = parseMoves(alg);
  const stack: ParsedMove[] = [];

  for (const m of moves) {
    const prev = stack[stack.length - 1];
    if (prev && prev.base === m.base) {
      const combined = (prev.turns + m.turns) % 4;
      stack.pop();
      if (combined !== 0) {
        stack.push({
          ...prev,
          turns: combined as 1 | 2 | 3,
          raw: formatMove(prev.base, combined as 1 | 2 | 3),
        });
      }
    } else {
      stack.push(m);
    }
  }

  return stack.map((m) => formatMove(m.base, m.turns)).join(' ');
}

export interface MoveMetrics {
  htm: number; // Half Turn Metric (outer + wide = 1, slice = 2, rotation = 0)
  qtm: number; // Quarter Turn Metric
  stm: number; // Slice Turn Metric (outer + wide + slice = 1, rotation = 0)
}

export function countMetrics(alg: string): MoveMetrics {
  const moves = parseMoves(alg);
  let htm = 0;
  let qtm = 0;
  let stm = 0;

  for (const m of moves) {
    if (m.face === 'x' || m.face === 'y' || m.face === 'z') continue;
    const isSlice = m.face === 'M' || m.face === 'E' || m.face === 'S';
    const isDouble = m.turns === 2;
    stm += 1;
    htm += isSlice ? 2 : 1;
    qtm += (isSlice ? 2 : 1) * (isDouble ? 2 : 1);
  }

  return { htm, qtm, stm };
}

export function isCubeSolved(cube: CubeState): boolean {
  for (const face of FACES) {
    const stickers = cube.faces[face];
    const first = stickers[0];
    for (let i = 1; i < stickers.length; i++) {
      if (stickers[i] !== first) return false;
    }
  }
  return true;
}

// Compute PLL/LL piece cycles on the U layer (returns pairs of [fromIdx, toIdx] on U face 0..8)
// Compares current cube U-layer stickers against solved orientation (matching center colors of F/R/B/L)
export interface PermArrow {
  from: number; // 0..8 U-face index
  to: number;   // 0..8 U-face index
  kind: 'corner' | 'edge';
}

const CORNER_SLOTS: Array<{ uIdx: number; s1: [FaceName, number]; s2: [FaceName, number] }> = [
  { uIdx: 0, s1: ['L', 0], s2: ['B', 2] }, // ULB
  { uIdx: 2, s1: ['B', 0], s2: ['R', 2] }, // UBR
  { uIdx: 8, s1: ['R', 0], s2: ['F', 2] }, // URF
  { uIdx: 6, s1: ['F', 0], s2: ['L', 2] }, // UFL
];

const EDGE_SLOTS: Array<{ uIdx: number; side: [FaceName, number] }> = [
  { uIdx: 1, side: ['B', 1] }, // UB
  { uIdx: 5, side: ['R', 1] }, // UR
  { uIdx: 7, side: ['F', 1] }, // UF
  { uIdx: 3, side: ['L', 1] }, // UL
];

export function computeLLPermArrows(cube: CubeState): PermArrow[] {
  if (cube.size !== 3) return [];
  const centerColor = (f: FaceName) => cube.faces[f][4];
  const arrows: PermArrow[] = [];

  // Target corner color pairs (sorted set of the two non-U center colors)
  const targetCornerKey = (slot: (typeof CORNER_SLOTS)[number]) =>
    [centerColor(slot.s1[0]), centerColor(slot.s2[0])].sort().join('');

  const targetKeys = CORNER_SLOTS.map(targetCornerKey);

  // For each corner slot, find where its piece belongs
  const cornerDest = new Map<number, number>();
  for (let i = 0; i < CORNER_SLOTS.length; i++) {
    const slot = CORNER_SLOTS[i];
    const c1 = cube.faces[slot.s1[0]][slot.s1[1]];
    const c2 = cube.faces[slot.s2[0]][slot.s2[1]];
    const u = cube.faces.U[slot.uIdx];
    const uColor = centerColor('U');
    const nonU = [u, c1, c2].filter((c) => c !== uColor).sort().join('');
    const destIdx = targetKeys.indexOf(nonU);
    if (destIdx !== -1 && destIdx !== i) {
      cornerDest.set(CORNER_SLOTS[i].uIdx, CORNER_SLOTS[destIdx].uIdx);
    }
  }

  for (const [from, to] of cornerDest.entries()) {
    arrows.push({ from, to, kind: 'corner' });
  }

  // Edges
  const targetEdgeColors = EDGE_SLOTS.map((slot) => centerColor(slot.side[0]));
  for (let i = 0; i < EDGE_SLOTS.length; i++) {
    const slot = EDGE_SLOTS[i];
    const sideC = cube.faces[slot.side[0]][slot.side[1]];
    const uC = cube.faces.U[slot.uIdx];
    const uColor = centerColor('U');
    const nonU = sideC === uColor ? uC : sideC;
    const destIdx = targetEdgeColors.indexOf(nonU);
    if (destIdx !== -1 && destIdx !== i) {
      arrows.push({ from: EDGE_SLOTS[i].uIdx, to: EDGE_SLOTS[destIdx].uIdx, kind: 'edge' });
    }
  }

  return arrows;
}
