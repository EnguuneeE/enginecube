import { ColorCode, CubeState, STICKER_COLORS } from '../engine/cube';

interface CubeIsoProps {
  cube: CubeState;
  size?: number;
  maskFn?: (face: 'U' | 'F' | 'R', index: number, color: ColorCode) => ColorCode;
  className?: string;
}

// Isometric 3D projection of U, F, and R faces using clean SVG polygons
export function CubeIso({ cube, size = 148, maskFn, className }: CubeIsoProps) {
  const n = cube.size;
  const scale = 34;
  const cx = 100;
  const cy = 96;

  // Basis vectors for isometric projection:
  // +x goes right-up (R face normal), +z goes left-up (no, towards viewer-left), +y goes straight up
  const cos = Math.cos(Math.PI / 6);
  const sin = Math.sin(Math.PI / 6);

  // Project point (x, y, z) in [-1, 1]^3:
  // Viewer looks from (+x, +y, +z): F (+z) is front-left, R (+x) is front-right, U (+y) is top.
  const project = (x: number, y: number, z: number): [number, number] => {
    const px = cx + (x - z) * cos * scale;
    const py = cy + ((x + z) * sin - y * 1.0) * scale;
    return [px, py];
  };

  const polyStr = (pts: [number, number][]) => pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');

  const pad = 0.08 / (n / 3); // sticker inset fraction

  const quads: Array<{ key: string; points: string; fill: string }> = [];

  // U face: y = 1. col 0..n-1 goes x: -1 -> 1; row 0..n-1 goes z: -1 -> 1
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const idx = r * n + c;
      const x0 = -1 + (2 * (c + pad)) / n;
      const x1 = -1 + (2 * (c + 1 - pad)) / n;
      const z0 = -1 + (2 * (r + pad)) / n;
      const z1 = -1 + (2 * (r + 1 - pad)) / n;
      const raw = cube.faces.U[idx];
      const col = maskFn ? maskFn('U', idx, raw) : raw;
      quads.push({
        key: `U-${idx}`,
        points: polyStr([project(x0, 1, z0), project(x1, 1, z0), project(x1, 1, z1), project(x0, 1, z1)]),
        fill: STICKER_COLORS[col],
      });
    }
  }

  // F face: z = 1. col goes x: -1 -> 1; row goes y: 1 -> -1
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const idx = r * n + c;
      const x0 = -1 + (2 * (c + pad)) / n;
      const x1 = -1 + (2 * (c + 1 - pad)) / n;
      const y0 = 1 - (2 * (r + pad)) / n;
      const y1 = 1 - (2 * (r + 1 - pad)) / n;
      const raw = cube.faces.F[idx];
      const col = maskFn ? maskFn('F', idx, raw) : raw;
      quads.push({
        key: `F-${idx}`,
        points: polyStr([project(x0, y0, 1), project(x1, y0, 1), project(x1, y1, 1), project(x0, y1, 1)]),
        fill: STICKER_COLORS[col],
      });
    }
  }

  // R face: x = 1. col goes z: 1 -> -1; row goes y: 1 -> -1
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const idx = r * n + c;
      const z0 = 1 - (2 * (c + pad)) / n;
      const z1 = 1 - (2 * (c + 1 - pad)) / n;
      const y0 = 1 - (2 * (r + pad)) / n;
      const y1 = 1 - (2 * (r + 1 - pad)) / n;
      const raw = cube.faces.R[idx];
      const col = maskFn ? maskFn('R', idx, raw) : raw;
      quads.push({
        key: `R-${idx}`,
        points: polyStr([project(1, y0, z0), project(1, y0, z1), project(1, y1, z1), project(1, y1, z0)]),
        fill: STICKER_COLORS[col],
      });
    }
  }

  // Outer body shell for crisp dark borders
  const shellU = polyStr([project(-1, 1, -1), project(1, 1, -1), project(1, 1, 1), project(-1, 1, 1)]);
  const shellF = polyStr([project(-1, 1, 1), project(1, 1, 1), project(1, -1, 1), project(-1, -1, 1)]);
  const shellR = polyStr([project(1, 1, 1), project(1, 1, -1), project(1, -1, -1), project(1, -1, 1)]);

  return (
    <svg
      viewBox="30 22 140 144"
      width={size}
      height={size}
      className={className}
      role="img"
      aria-label={`${n}x${n} isometric cube preview`}
    >
      <polygon points={shellU} fill="#0e1116" stroke="#0e1116" strokeWidth="5" strokeLinejoin="round" />
      <polygon points={shellF} fill="#0e1116" stroke="#0e1116" strokeWidth="5" strokeLinejoin="round" />
      <polygon points={shellR} fill="#0e1116" stroke="#0e1116" strokeWidth="5" strokeLinejoin="round" />
      {quads.map((q) => (
        <polygon key={q.key} points={q.points} fill={q.fill} stroke="#0e1116" strokeWidth="1.2" strokeLinejoin="round" />
      ))}
    </svg>
  );
}
