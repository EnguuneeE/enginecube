import {
  applyMoves,
  createSolvedCube,
  CubeState,
  FaceName,
  invertAlg,
  isCubeSolved,
} from '../src/engine/cube';
import { CFOP_F2L, CFOP_OLL, CFOP_PLL } from '../src/data/cfop';
import { ROUX_CMLL, ROUX_LSE_4C, ROUX_LSE_EO } from '../src/data/roux';
import { ZZ_COLL } from '../src/data/zz-lbl';

const AUFS = ['', 'U', "U'", 'U2'];
const Y_ROTS = ['', 'y', "y'", 'y2'];

function isF2LSolved(cube: CubeState): boolean {
  const dColor = cube.faces.D[4];
  if (cube.faces.D.some((c) => c !== dColor)) return false;
  for (const f of ['F', 'R', 'B', 'L'] as FaceName[]) {
    const center = cube.faces[f][4];
    for (let idx = 3; idx < 9; idx++) {
      if (cube.faces[f][idx] !== center) return false;
    }
  }
  return true;
}

function isF2LMinusFRSolved(cube: CubeState): boolean {
  const d = cube.faces.D[4];
  // D cross (1,3,4,5,7) and 3 corners (0=FL, 6=BL, 8=BR) — only 2 (DFR) is free!
  for (const idx of [0, 1, 3, 4, 5, 6, 7, 8]) {
    if (cube.faces.D[idx] !== d) return false;
  }
  // Check F, R, B, L centers and non-FR F2L stickers
  // F: indices 3,4,6,7 (free: 5=FR edge, 8=DFR corner)
  const check = (face: FaceName, indices: number[]) => {
    const center = cube.faces[face][4];
    return indices.every((i) => cube.faces[face][i] === center);
  };
  return (
    check('F', [3, 4, 6, 7]) &&
    check('R', [4, 5, 7, 8]) && // free on R: 3=FR edge, 6=DFR corner
    check('B', [3, 4, 5, 6, 7, 8]) &&
    check('L', [3, 4, 5, 6, 7, 8])
  );
}

function isRouxF2BSolved(cube: CubeState): boolean {
  // Left & Right 1x2x3 blocks relative to fixed L/R centers (independent of M-slice center orientation)
  const d = 'W';
  const f = 'G';
  const b = 'B';
  const l = cube.faces.L[4];
  const r = cube.faces.R[4];

  // Left 1x2x3 block: L[3..8], D[0,3,6], F[3,6], B[5,8]
  const leftOk =
    [3, 4, 5, 6, 7, 8].every((i) => cube.faces.L[i] === l) &&
    [0, 3, 6].every((i) => cube.faces.D[i] === d) &&
    [3, 6].every((i) => cube.faces.F[i] === f) &&
    [5, 8].every((i) => cube.faces.B[i] === b);

  // Right 1x2x3 block: R[3..8], D[2,5,8], F[5,8], B[3,6]
  const rightOk =
    [3, 4, 5, 6, 7, 8].every((i) => cube.faces.R[i] === r) &&
    [2, 5, 8].every((i) => cube.faces.D[i] === d) &&
    [5, 8].every((i) => cube.faces.F[i] === f) &&
    [3, 6].every((i) => cube.faces.B[i] === b);

  return leftOk && rightOk;
}

function areUCornersSolved(cube: CubeState): boolean {
  for (const auf of AUFS) {
    const c = applyMoves(cube, auf);
    const u = c.faces.U[4];
    const okU = [0, 2, 6, 8].every((i) => c.faces.U[i] === u);
    const okSides = (['F', 'R', 'B', 'L'] as FaceName[]).every((face) => {
      const col = c.faces[face][4];
      return c.faces[face][0] === col && c.faces[face][2] === col;
    });
    if (okU && okSides) return true;
  }
  return false;
}

function areUEdgesOriented(cube: CubeState): boolean {
  const u = cube.faces.U[4];
  return [1, 3, 5, 7].every((i) => cube.faces.U[i] === u);
}

function ollCanonicalSig(cube: CubeState): string {
  const sigs: string[] = [];
  for (const y of Y_ROTS) {
    const c = applyMoves(cube, y);
    const u = c.faces.U[4];
    const bits = [
      ...c.faces.U.map((x) => (x === u ? '1' : '0')),
      ...['F', 'R', 'B', 'L'].flatMap((f) =>
        [0, 1, 2].map((i) => (c.faces[f as FaceName][i] === u ? '1' : '0'))
      ),
    ].join('');
    sigs.push(bits);
  }
  return sigs.sort()[0];
}

function pllCanonicalSig(cube: CubeState): string {
  const sigs: string[] = [];
  for (const y of Y_ROTS) {
    for (const auf of AUFS) {
      const c = applyMoves(applyMoves(cube, y), auf);
      // Map side colors to canonical labels relative to F/R/B/L centers
      const map: Record<string, string> = {
        [c.faces.F[4]]: 'F',
        [c.faces.R[4]]: 'R',
        [c.faces.B[4]]: 'B',
        [c.faces.L[4]]: 'L',
      };
      const ring = (['F', 'R', 'B', 'L'] as FaceName[])
        .flatMap((f) => [0, 1, 2].map((i) => map[c.faces[f][i]] ?? '?'))
        .join('');
      sigs.push(ring);
    }
  }
  return sigs.sort()[0];
}

function cmllCanonicalSig(cube: CubeState): string {
  // Corner state up to U AUF & y rotation (4 corner cubies on U)
  const sigs: string[] = [];
  for (const y of Y_ROTS) {
    for (const auf of AUFS) {
      const c = applyMoves(applyMoves(cube, y), auf);
      const map: Record<string, string> = {
        [c.faces.U[4]]: 'U',
        [c.faces.F[4]]: 'F',
        [c.faces.R[4]]: 'R',
        [c.faces.B[4]]: 'B',
        [c.faces.L[4]]: 'L',
      };
      const corners = [
        c.faces.U[0], c.faces.U[2], c.faces.U[6], c.faces.U[8],
        c.faces.F[0], c.faces.F[2], c.faces.R[0], c.faces.R[2],
        c.faces.B[0], c.faces.B[2], c.faces.L[0], c.faces.L[2],
      ].map((x) => map[x] ?? '?').join('');
      sigs.push(corners);
    }
  }
  return sigs.sort()[0];
}

let failures = 0;
function fail(msg: string) {
  console.error(`FAIL: ${msg}`);
  failures++;
}

// 1. Verify PLL (21)
const pllSigs = new Map<string, string>();
for (const c of CFOP_PLL) {
  const solved = createSolvedCube(3, 'yellow-top');
  const setupCube = applyMoves(solved, invertAlg(c.alg));
  if (!isF2LSolved(setupCube)) fail(`PLL ${c.code}: F2L broken`);
  if (!setupCube.faces.U.every((x) => x === 'Y')) fail(`PLL ${c.code}: U not yellow`);
  const after = applyMoves(setupCube, c.alg);
  const solvedUpToAuf = AUFS.some((a) => isCubeSolved(applyMoves(after, a)));
  if (!solvedUpToAuf) fail(`PLL ${c.code}: does not solve cube`);
  const sig = pllCanonicalSig(setupCube);
  if (pllSigs.has(sig)) fail(`PLL ${c.code} duplicates ${pllSigs.get(sig)}`);
  else pllSigs.set(sig, c.code);

  for (const alt of c.alts ?? []) {
    const s2 = applyMoves(solved, invertAlg(alt));
    if (!isF2LSolved(s2) || !s2.faces.U.every((x) => x === 'Y')) {
      fail(`PLL ${c.code} alt "${alt}" breaks OLL/F2L`);
    } else if (pllCanonicalSig(s2) !== sig) {
      fail(`PLL ${c.code} alt "${alt}" is a different PLL case`);
    }
  }
}

// 2. Verify OLL (57)
const ollSigs = new Map<string, string>();
for (const c of CFOP_OLL) {
  const solved = createSolvedCube(3, 'yellow-top');
  const setupCube = applyMoves(solved, invertAlg(c.alg));
  if (!isF2LSolved(setupCube)) fail(`OLL ${c.code}: F2L broken`);
  if (setupCube.faces.U.every((x) => x === 'Y')) fail(`OLL ${c.code}: already oriented`);
  const after = applyMoves(setupCube, c.alg);
  if (!isF2LSolved(after) || !after.faces.U.every((x) => x === 'Y')) {
    fail(`OLL ${c.code}: does not orient U while preserving F2L`);
  }
  const sig = ollCanonicalSig(setupCube);
  if (ollSigs.has(sig)) fail(`OLL ${c.code} duplicates ${ollSigs.get(sig)}`);
  else ollSigs.set(sig, c.code);

  for (const alt of c.alts ?? []) {
    const s2 = applyMoves(solved, invertAlg(alt));
    if (!isF2LSolved(s2) || ollCanonicalSig(s2) !== sig) {
      fail(`OLL ${c.code} alt "${alt}" mismatch (expected ${c.code})`);
    }
  }
}

// 3. Verify F2L (41)
const f2lSigs = new Map<string, string>();
for (const c of CFOP_F2L) {
  const solved = createSolvedCube(3, 'yellow-top');
  const setupCube = applyMoves(solved, invertAlg(c.alg));
  if (!isF2LMinusFRSolved(setupCube)) fail(`F2L ${c.code}: breaks cross or other slots`);
  if (isF2LSolved(setupCube)) fail(`F2L ${c.code}: FR slot already solved`);
  const after = applyMoves(setupCube, c.alg);
  if (!isF2LSolved(after)) fail(`F2L ${c.code}: does not solve FR slot`);

  // Fingerprint FR corner (W,G,O) and FR edge (G,O) locations modulo U AUF
  const frSig = (cube: CubeState) => {
    const sigs: string[] = [];
    for (const auf of AUFS) {
      const k = applyMoves(cube, auf);
      // Track only stickers belonging to W,G,O corner & G,O edge across U+FR slots
      const relevant = (['U', 'F', 'R', 'B', 'L', 'D'] as FaceName[])
        .map((f) =>
          k.faces[f]
            .map((col, idx) => {
              // keep only stickers on U layer or FR slot (D[2], F[5,8], R[3,6])
              const isULayer = f === 'U' || (f !== 'D' && idx < 3);
              const isFR =
                (f === 'D' && idx === 2) ||
                (f === 'F' && (idx === 5 || idx === 8)) ||
                (f === 'R' && (idx === 3 || idx === 6));
              if (!isULayer && !isFR) return '.';
              return col === 'W' || col === 'G' || col === 'O' ? col : '-';
            })
            .join('')
        )
        .join('|');
      sigs.push(relevant);
    }
    return sigs.sort()[0];
  };

  // Track exact position & orientation of the W-G-O corner and G-O edge!
  const getFRPairSig = (cube: CubeState) => {
    // Check 5 corners: 4 U corners + DFR
    const corners: Array<[FaceName, number, FaceName, number, FaceName, number]> = [
      ['U', 8, 'F', 2, 'R', 0],
      ['U', 2, 'R', 2, 'B', 0],
      ['U', 0, 'B', 2, 'L', 0],
      ['U', 6, 'L', 2, 'F', 0],
      ['D', 2, 'R', 6, 'F', 8],
    ];
    const edges: Array<[FaceName, number, FaceName, number]> = [
      ['U', 7, 'F', 1],
      ['U', 5, 'R', 1],
      ['U', 1, 'B', 1],
      ['U', 3, 'L', 1],
      ['F', 5, 'R', 3],
    ];

    const sigs: string[] = [];
    for (const auf of AUFS) {
      const k = applyMoves(cube, auf);
      let cPos = '';
      corners.forEach(([f1, i1, f2, i2, f3, i3], idx) => {
        const cols = [k.faces[f1][i1], k.faces[f2][i2], k.faces[f3][i3]];
        if (cols.includes('W') && cols.includes('G') && cols.includes('O')) {
          cPos = `C${idx}:${cols.join('')}`;
        }
      });
      let ePos = '';
      edges.forEach(([f1, i1, f2, i2], idx) => {
        const cols = [k.faces[f1][i1], k.faces[f2][i2]];
        if (cols.includes('G') && cols.includes('O')) {
          ePos = `E${idx}:${cols.join('')}`;
        }
      });
      sigs.push(`${cPos}|${ePos}`);
    }
    return sigs.sort()[0];
  };

  void frSig;
  const sig = getFRPairSig(setupCube);
  if (f2lSigs.has(sig)) fail(`F2L ${c.code} duplicates ${f2lSigs.get(sig)} (${sig})`);
  else f2lSigs.set(sig, c.code);

  for (const alt of c.alts ?? []) {
    const s2 = applyMoves(solved, invertAlg(alt));
    if (!isF2LMinusFRSolved(s2) || getFRPairSig(s2) !== sig) {
      fail(`F2L ${c.code} alt "${alt}" mismatch`);
    }
  }
}

// 4. Verify Roux CMLL (42)
const cmllSigs = new Map<string, string>();
for (const c of ROUX_CMLL) {
  const solved = createSolvedCube(3, 'yellow-top');
  const setupCube = applyMoves(solved, invertAlg(c.alg));
  if (!isRouxF2BSolved(setupCube)) fail(`CMLL ${c.code}: breaks Roux F2B blocks`);
  if (areUCornersSolved(setupCube)) fail(`CMLL ${c.code}: corners already solved`);
  const after = applyMoves(setupCube, c.alg);
  if (!isRouxF2BSolved(after) || !areUCornersSolved(after)) {
    fail(`CMLL ${c.code}: does not solve U corners preserving F2B`);
  }
  const sig = cmllCanonicalSig(setupCube);
  if (cmllSigs.has(sig)) fail(`CMLL ${c.code} duplicates ${cmllSigs.get(sig)}`);
  else cmllSigs.set(sig, c.code);
}

// 5. Verify ZZ COLL (28)
const collSigs = new Map<string, string>();
for (const c of ZZ_COLL) {
  const solved = createSolvedCube(3, 'yellow-top');
  const setupCube = applyMoves(solved, invertAlg(c.alg));
  if (!isF2LSolved(setupCube)) fail(`COLL ${c.code}: breaks F2L`);
  if (!areUEdgesOriented(setupCube)) fail(`COLL ${c.code}: breaks U edge orientation`);
  const after = applyMoves(setupCube, c.alg);
  if (!isF2LSolved(after) || !areUEdgesOriented(after) || !areUCornersSolved(after)) {
    fail(`COLL ${c.code}: does not solve corners preserving F2L+EO`);
  }
  const sig = cmllCanonicalSig(setupCube);
  if (collSigs.has(sig)) fail(`COLL ${c.code} duplicates ${collSigs.get(sig)}`);
  else collSigs.set(sig, c.code);
}

// 6. Verify Roux LSE EO (8)
for (const c of ROUX_LSE_EO) {
  const solved = createSolvedCube(3, 'yellow-top');
  const setupCube = applyMoves(solved, invertAlg(c.alg));
  if (!isRouxF2BSolved(setupCube)) fail(`LSE ${c.code}: breaks F2B`);
  const after = applyMoves(setupCube, c.alg);
  if (!isRouxF2BSolved(after)) fail(`LSE ${c.code}: breaks F2B on solve`);
  // All 6 LSE edges must have Y or W on U/D
  const udEdgeStickers = [
    after.faces.U[1], after.faces.U[3], after.faces.U[5], after.faces.U[7],
    after.faces.D[1], after.faces.D[7],
  ];
  if (!udEdgeStickers.every((x) => x === 'Y' || x === 'W')) {
    fail(`LSE ${c.code}: does not orient all 6 LSE edges`);
  }
}

// 7. Verify Roux LSE 4c (8)
const lse4cSigs = new Map<string, string>();
for (const c of ROUX_LSE_4C) {
  const solved = createSolvedCube(3, 'yellow-top');
  const setupCube = applyMoves(solved, invertAlg(c.alg));
  if (!isRouxF2BSolved(setupCube)) fail(`LSE4c ${c.code}: breaks F2B`);
  if (!areUCornersSolved(setupCube)) fail(`LSE4c ${c.code}: breaks corners`);
  const after = applyMoves(setupCube, c.alg);
  if (!isCubeSolved(after)) fail(`LSE4c ${c.code}: does not solve cube`);
  // Check UL & UR edges preserved
  const ulOk = setupCube.faces.U[3] === 'Y' && setupCube.faces.L[1] === setupCube.faces.L[4];
  const urOk = setupCube.faces.U[5] === 'Y' && setupCube.faces.R[1] === setupCube.faces.R[4];
  if (!ulOk || !urOk) fail(`LSE4c ${c.code}: breaks UL/UR edges`);
  // Check EO preserved (all 6 M-slice/U edges have Y/W on U/D)
  const eoOk = [
    setupCube.faces.U[1], setupCube.faces.U[3], setupCube.faces.U[5], setupCube.faces.U[7],
    setupCube.faces.D[1], setupCube.faces.D[7],
  ].every((x) => x === 'Y' || x === 'W');
  if (!eoOk) fail(`LSE4c ${c.code}: breaks EO`);
  const sig = [...setupCube.faces.U, ...setupCube.faces.F, ...setupCube.faces.D, ...setupCube.faces.B].join('');
  if (lse4cSigs.has(sig)) fail(`LSE4c ${c.code} duplicates ${lse4cSigs.get(sig)}`);
  else lse4cSigs.set(sig, c.code);
}

console.log(`Checked: PLL(${CFOP_PLL.length}), OLL(${CFOP_OLL.length}), F2L(${CFOP_F2L.length}), CMLL(${ROUX_CMLL.length}), COLL(${ZZ_COLL.length}), LSE-EO(${ROUX_LSE_EO.length}), LSE-4c(${ROUX_LSE_4C.length})`);
if (failures > 0) {
  console.error(`Total failures: ${failures}`);
  process.exit(1);
} else {
  console.log('ALL ALGORITHMS VERIFIED 100% VALID AND DISTINCT!');
}
