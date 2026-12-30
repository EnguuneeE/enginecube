import { useMemo } from 'react';
import {
  applyMoves,
  ColorCode,
  computeLLPermArrows,
  createSolvedCube,
  invertAlg,
  STICKER_COLORS,
} from '../engine/cube';
import { AlgCase } from '../data/types';
import { CubeIso } from './CubeIso';

interface CaseDiagramProps {
  algCase: AlgCase;
  size?: number;
  className?: string;
  showArrows?: boolean;
}

const CELL = 26;
const GAP = 3;
const BAR = 8;
const GRID_START = 16;

function cellCenter(idx: number): [number, number] {
  const row = Math.floor(idx / 3);
  const col = idx % 3;
  return [
    GRID_START + col * (CELL + GAP) + CELL / 2,
    GRID_START + row * (CELL + GAP) + CELL / 2,
  ];
}

export function CaseDiagram({ algCase, size = 104, className, showArrows = true }: CaseDiagramProps) {
  const cube = useMemo(() => {
    const setup = algCase.setup ?? invertAlg(algCase.alg);
    return applyMoves(createSolvedCube(3, 'yellow-top'), setup);
  }, [algCase.alg, algCase.setup]);

  const mode = algCase.diagram;

  // F2L and LBL step 1-4 use isometric 3D cube with non-relevant stickers dimmed
  if (mode === 'f2l' || mode === 'lbl') {
    const maskFn = (face: 'U' | 'F' | 'R', idx: number, color: ColorCode): ColorCode => {
      if (mode === 'lbl') return color;
      // Keep U yellow stickers? Better: highlight W, G, O stickers belonging to FR pair & solved D/cross/slots
      // Bottom 2 rows (F[3,4,6,7], R[4,5,7,8]) are already solved; dim unrelated U stickers except target pair colors
      const isFRSlot =
        (face === 'F' && (idx === 5 || idx === 8)) ||
        (face === 'R' && (idx === 3 || idx === 6));
      const isSolvedF2L =
        (face === 'F' && idx >= 3 && !isFRSlot) ||
        (face === 'R' && idx >= 3 && !isFRSlot);
      if (isSolvedF2L) return color;
      if (color === 'W' || color === 'G' || color === 'O') return color;
      return 'X';
    };

    return <CubeIso cube={cube} size={size} maskFn={maskFn} className={className} />;
  }

  // Top-down U-layer diagram for OLL, PLL, CMLL/COLL, LSE EO, LSE 4c
  const colorForU = (idx: number): string => {
    const raw = cube.faces.U[idx];
    if (mode === 'oll') {
      return raw === 'Y' ? STICKER_COLORS.Y : '#2c323d';
    }
    if (mode === 'cmll') {
      const isCorner = idx === 0 || idx === 2 || idx === 6 || idx === 8;
      if (isCorner) return raw === 'Y' ? STICKER_COLORS.Y : '#2c323d';
      // Non-corner stickers dimmed subtly so corners stand out cleanly for Roux/COLL recognition
      return idx === 4 ? '#363d49' : '#232831';
    }
    if (mode === 'eo') {
      const isEdge = idx === 1 || idx === 3 || idx === 5 || idx === 7;
      if (isEdge) {
        return raw === 'Y' || raw === 'W' ? STICKER_COLORS.Y : '#ef4444';
      }
      return idx === 4 ? (raw === 'Y' || raw === 'W' ? STICKER_COLORS.Y : '#3c4350') : '#232831';
    }
    // pll and lse (4c) show actual sticker colors
    return STICKER_COLORS[raw];
  };

  const colorForSide = (face: 'B' | 'R' | 'F' | 'L', idx: number): string => {
    const raw = cube.faces[face][idx];
    if (mode === 'oll') {
      return raw === 'Y' ? STICKER_COLORS.Y : '#232831';
    }
    if (mode === 'cmll') {
      const isCornerSide = idx === 0 || idx === 2;
      return isCornerSide ? STICKER_COLORS[raw] : '#232831';
    }
    if (mode === 'eo') {
      if (idx === 1 && (face === 'F' || face === 'B')) {
        return raw === 'Y' || raw === 'W' ? STICKER_COLORS.Y : '#ef4444';
      }
      return '#232831';
    }
    return STICKER_COLORS[raw];
  };

  const arrows = useMemo(() => {
    if (!showArrows) return [];
    if (mode === 'pll' || mode === 'lse') {
      return computeLLPermArrows(cube);
    }
    return [];
  }, [cube, mode, showArrows]);

  const idPrefix = algCase.id.replace(/[^a-zA-Z0-9_-]/g, '');

  return (
    <svg
      viewBox="0 0 116 116"
      width={size}
      height={size}
      className={className}
      role="img"
      aria-label={`${algCase.code} diagram`}
    >
      <defs>
        <marker
          id={`arr-c-${idPrefix}`}
          viewBox="0 0 10 10"
          refX="7"
          refY="5"
          markerWidth="4.5"
          markerHeight="4.5"
          orient="auto-start-reverse"
        >
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#11151b" />
        </marker>
        <marker
          id={`arr-e-${idPrefix}`}
          viewBox="0 0 10 10"
          refX="7"
          refY="5"
          markerWidth="4.5"
          markerHeight="4.5"
          orient="auto-start-reverse"
        >
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#2563eb" />
        </marker>
      </defs>

      {/* Top base */}
      <rect x={GRID_START - 3} y={GRID_START - 3} width={CELL * 3 + GAP * 2 + 6} height={CELL * 3 + GAP * 2 + 6} rx={5} fill="#0b0e12" />

      {/* B side bars (indices 2, 1, 0 left to right) */}
      {[2, 1, 0].map((sIdx, col) => (
        <rect
          key={`B-${sIdx}`}
          x={GRID_START + col * (CELL + GAP)}
          y={5}
          width={CELL}
          height={BAR}
          rx={2}
          fill={colorForSide('B', sIdx)}
        />
      ))}

      {/* F side bars (indices 0, 1, 2 left to right) */}
      {[0, 1, 2].map((sIdx, col) => (
        <rect
          key={`F-${sIdx}`}
          x={GRID_START + col * (CELL + GAP)}
          y={103}
          width={CELL}
          height={BAR}
          rx={2}
          fill={colorForSide('F', sIdx)}
        />
      ))}

      {/* L side bars (indices 0, 1, 2 top to bottom) */}
      {[0, 1, 2].map((sIdx, row) => (
        <rect
          key={`L-${sIdx}`}
          x={5}
          y={GRID_START + row * (CELL + GAP)}
          width={BAR}
          height={CELL}
          rx={2}
          fill={colorForSide('L', sIdx)}
        />
      ))}

      {/* R side bars (indices 2, 1, 0 top to bottom) */}
      {[2, 1, 0].map((sIdx, row) => (
        <rect
          key={`R-${sIdx}`}
          x={103}
          y={GRID_START + row * (CELL + GAP)}
          width={BAR}
          height={CELL}
          rx={2}
          fill={colorForSide('R', sIdx)}
        />
      ))}

      {/* U 3x3 stickers */}
      {cube.faces.U.map((_, idx) => {
        const row = Math.floor(idx / 3);
        const col = idx % 3;
        return (
          <rect
            key={`U-${idx}`}
            x={GRID_START + col * (CELL + GAP)}
            y={GRID_START + row * (CELL + GAP)}
            width={CELL}
            height={CELL}
            rx={3}
            fill={colorForU(idx)}
          />
        );
      })}

      {/* PLL / LSE permutation arrows */}
      {arrows.map((a, i) => {
        const [x1, y1] = cellCenter(a.from);
        const [x2, y2] = cellCenter(a.to);
        const dx = x2 - x1;
        const dy = y2 - y1;
        const len = Math.hypot(dx, dy) || 1;
        const pad = 7;
        const sx = x1 + (dx / len) * pad;
        const sy = y1 + (dy / len) * pad;
        const ex = x2 - (dx / len) * pad;
        const ey = y2 - (dy / len) * pad;
        const stroke = a.kind === 'corner' ? '#11151b' : '#2563eb';
        return (
          <line
            key={`${a.kind}-${i}`}
            x1={sx}
            y1={sy}
            x2={ex}
            y2={ey}
            stroke={stroke}
            strokeWidth={2.5}
            strokeLinecap="round"
            markerEnd={`url(#arr-${a.kind === 'corner' ? 'c' : 'e'}-${idPrefix})`}
            opacity={0.88}
          />
        );
      })}
    </svg>
  );
}
