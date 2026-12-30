import React, { useMemo, useRef, useState } from 'react';
import {
  Axis,
  ColorCode,
  CubeState,
  FACE_BASIS,
  FaceName,
  FACES,
  getMoveTransform,
  ParsedMove,
  STICKER_COLORS,
  Vec3,
} from '../engine/cube';

export interface ActiveTurn {
  move: ParsedMove;
  progress: number; // 0..1 already eased or raw (we apply ease inside)
  reverse?: boolean; // when animating Prev
}

interface CubeIsoProps {
  cube: CubeState;
  size?: number;
  maskFn?: (face: FaceName, index: number, color: ColorCode) => ColorCode;
  activeTurn?: ActiveTurn | null;
  interactive?: boolean; // enables drag-to-orbit camera
  className?: string;
}

const DEFAULT_YAW = Math.PI / 4; // looks from (+x, +y, +z) so F (+z) is front-left, R (+x) is front-right
const DEFAULT_PITCH = 0.56;

function easeInOutCubic(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function rotateAroundAxis(v: Vec3, axis: Axis, angle: number): Vec3 {
  const [x, y, z] = v;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  if (axis === 'x') return [x, y * c + z * s, -y * s + z * c];
  if (axis === 'y') return [x * c - z * s, y, x * s + z * c];
  return [x * c + y * s, -x * s + y * c, z];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function shadeHex(hex: string, factor: number): string {
  const h = hex.replace('#', '');
  if (h.length !== 6) return hex;
  const r = Math.min(255, Math.max(0, Math.round(parseInt(h.slice(0, 2), 16) * factor)));
  const g = Math.min(255, Math.max(0, Math.round(parseInt(h.slice(2, 4), 16) * factor)));
  const b = Math.min(255, Math.max(0, Math.round(parseInt(h.slice(4, 6), 16) * factor)));
  return `rgb(${r},${g},${b})`;
}

// Camera transform: yaw around world Y, then pitch around camera X.
// In camera space: +X = right, +Y = up, +Z = toward viewer.
function toCamera(v: Vec3, cosY: number, sinY: number, cosP: number, sinP: number): Vec3 {
  const [x, y, z] = v;
  // Rotate world around Y by -yaw so (+sinY, 0, +cosY) maps to +Z
  const rx = x * cosY - z * sinY;
  const rz = x * sinY + z * cosY;
  // Tilt camera down by pitch (world +Y tilts toward +Z viewer)
  const cy = y * cosP - rz * sinP;
  const cz = y * sinP + rz * cosP;
  return [rx, cy, cz];
}

const CUBIE_FACES: Array<{
  normal: Vec3;
  corners: Vec3[]; // unit cube half-size offsets
  axisFace: FaceName;
}> = [
  {
    axisFace: 'U',
    normal: [0, 1, 0],
    corners: [
      [-1, 1, -1],
      [1, 1, -1],
      [1, 1, 1],
      [-1, 1, 1],
    ],
  },
  {
    axisFace: 'D',
    normal: [0, -1, 0],
    corners: [
      [-1, -1, 1],
      [1, -1, 1],
      [1, -1, -1],
      [-1, -1, -1],
    ],
  },
  {
    axisFace: 'F',
    normal: [0, 0, 1],
    corners: [
      [-1, 1, 1],
      [1, 1, 1],
      [1, -1, 1],
      [-1, -1, 1],
    ],
  },
  {
    axisFace: 'B',
    normal: [0, 0, -1],
    corners: [
      [1, 1, -1],
      [-1, 1, -1],
      [-1, -1, -1],
      [1, -1, -1],
    ],
  },
  {
    axisFace: 'R',
    normal: [1, 0, 0],
    corners: [
      [1, 1, 1],
      [1, 1, -1],
      [1, -1, -1],
      [1, -1, 1],
    ],
  },
  {
    axisFace: 'L',
    normal: [-1, 0, 0],
    corners: [
      [-1, 1, -1],
      [-1, 1, 1],
      [-1, -1, 1],
      [-1, -1, -1],
    ],
  },
];

interface Quad {
  key: string;
  points: string;
  fill: string;
  stroke: string;
  strokeWidth: number;
  depth: number;
}

export function CubeIso({
  cube,
  size = 148,
  maskFn,
  activeTurn = null,
  interactive = false,
  className,
}: CubeIsoProps) {
  const [yaw, setYaw] = useState(DEFAULT_YAW);
  const [pitch, setPitch] = useState(DEFAULT_PITCH);
  const dragRef = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null);

  const n = cube.size;

  // Build sticker lookup once per cube state
  const stickerMap = useMemo(() => {
    const map = new Map<string, ColorCode>();
    const maxCoord = n - 1;
    for (const face of FACES) {
      const basis = FACE_BASIS[face];
      const stickers = cube.faces[face];
      for (let row = 0; row < n; row++) {
        const r = 2 * row - maxCoord;
        for (let col = 0; col < n; col++) {
          const c = 2 * col - maxCoord;
          const px = basis.normal[0] * maxCoord + basis.ec[0] * c + basis.er[0] * r;
          const py = basis.normal[1] * maxCoord + basis.ec[1] * c + basis.er[1] * r;
          const pz = basis.normal[2] * maxCoord + basis.ec[2] * c + basis.er[2] * r;
          const ix = (px + maxCoord) / 2;
          const iy = (py + maxCoord) / 2;
          const iz = (pz + maxCoord) / 2;
          const idx = row * n + col;
          const raw = stickers[idx];
          const colCode = maskFn ? maskFn(face, idx, raw) : raw;
          map.set(`${face}:${ix},${iy},${iz}`, colCode);
        }
      }
    }
    return map;
  }, [cube, maskFn, n]);

  const turnTransform = useMemo(() => {
    if (!activeTurn) return null;
    const tf = getMoveTransform(activeTurn.move);
    const eased = easeInOutCubic(activeTurn.progress);
    const sign = activeTurn.reverse ? -tf.dir : tf.dir;
    const angle = sign * eased * tf.quarterTurns * (Math.PI / 2);
    return { ...tf, angle };
  }, [activeTurn]);

  const quads = useMemo(() => {
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const cosP = Math.cos(pitch);
    const sinP = Math.sin(pitch);

    const cx = 100;
    const cy = 100;
    const scale = 42;
    const cameraDist = 6.2; // gentle perspective for lifelike 3D feel

    const halfCubie = 1 / n;
    const stickerInset = 0.84;
    const plasticGap = 0.96;
    const lightDir: Vec3 = [0.42, 0.78, 0.46]; // soft overhead light

    const projectCam = (cv: Vec3): [number, number] => {
      const persp = cameraDist / (cameraDist - cv[2] * 0.65);
      return [cx + cv[0] * scale * persp, cy - cv[1] * scale * persp];
    };

    const result: Quad[] = [];

    for (let ix = 0; ix < n; ix++) {
      const ox = -1 + (2 * ix + 1) * halfCubie;
      for (let iy = 0; iy < n; iy++) {
        const oy = -1 + (2 * iy + 1) * halfCubie;
        for (let iz = 0; iz < n; iz++) {
          const isOuter =
            ix === 0 || ix === n - 1 || iy === 0 || iy === n - 1 || iz === 0 || iz === n - 1;
          if (!isOuter) continue;

          const oz = -1 + (2 * iz + 1) * halfCubie;

          const isRotating =
            turnTransform !== null &&
            turnTransform.predicate(
              turnTransform.axis === 'x'
                ? n - 1 - ix
                : turnTransform.axis === 'y'
                ? n - 1 - iy
                : n - 1 - iz,
              n
            );

          for (const cf of CUBIE_FACES) {
            const stickerColor = stickerMap.get(`${cf.axisFace}:${ix},${iy},${iz}`);
            // When idle, skip internal faces completely for ultra-fast rendering
            if (!stickerColor && !isRotating && turnTransform === null) continue;

            // Only draw internal dark plastic faces adjacent to the cut plane during a turn
            if (!stickerColor && turnTransform !== null) {
              const adjIx = ix + cf.normal[0];
              const adjIy = iy + cf.normal[1];
              const adjIz = iz + cf.normal[2];
              const adjInBounds =
                adjIx >= 0 && adjIx < n && adjIy >= 0 && adjIy < n && adjIz >= 0 && adjIz < n;
              if (adjInBounds) {
                const adjRot = turnTransform.predicate(
                  turnTransform.axis === 'x'
                    ? n - 1 - adjIx
                    : turnTransform.axis === 'y'
                    ? n - 1 - adjIy
                    : n - 1 - adjIz,
                  n
                );
                if (adjRot === isRotating) continue;
              } else {
                continue;
              }
            }

            let worldNormal = cf.normal;
            if (isRotating && turnTransform) {
              worldNormal = rotateAroundAxis(worldNormal, turnTransform.axis, turnTransform.angle);
            }

            const camNormal = toCamera(worldNormal, cosY, sinY, cosP, sinP);
            if (camNormal[2] <= -0.04) continue; // back-face cull

            const buildPts = (inset: number, lift: number): [Vec3[], number] => {
              const pts: Vec3[] = [];
              let zSum = 0;
              for (const corner of cf.corners) {
                // Keep component along normal at 1 (plus tiny lift for sticker), shrink the other 2 axes
                const vx =
                  ox +
                  (cf.normal[0] !== 0
                    ? cf.normal[0] * (halfCubie * plasticGap + lift)
                    : corner[0] * halfCubie * inset);
                const vy =
                  oy +
                  (cf.normal[1] !== 0
                    ? cf.normal[1] * (halfCubie * plasticGap + lift)
                    : corner[1] * halfCubie * inset);
                const vz =
                  oz +
                  (cf.normal[2] !== 0
                    ? cf.normal[2] * (halfCubie * plasticGap + lift)
                    : corner[2] * halfCubie * inset);

                let wv: Vec3 = [vx, vy, vz];
                if (isRotating && turnTransform) {
                  wv = rotateAroundAxis(wv, turnTransform.axis, turnTransform.angle);
                }
                const cv = toCamera(wv, cosY, sinY, cosP, sinP);
                pts.push(cv);
                zSum += cv[2];
              }
              return [pts, zSum / 4];
            };

            const [plasticPts, plasticDepth] = buildPts(plasticGap, 0);
            const plasticStr = plasticPts
              .map((p) => {
                const [sx, sy] = projectCam(p);
                return `${sx.toFixed(1)},${sy.toFixed(1)}`;
              })
              .join(' ');

            result.push({
              key: `p-${ix}-${iy}-${iz}-${cf.axisFace}`,
              points: plasticStr,
              fill: '#0e1116',
              stroke: '#0e1116',
              strokeWidth: 1.4,
              depth: plasticDepth,
            });

            if (stickerColor) {
              const [stPts, stDepth] = buildPts(stickerInset, 0.008);
              const stStr = stPts
                .map((p) => {
                  const [sx, sy] = projectCam(p);
                  return `${sx.toFixed(1)},${sy.toFixed(1)}`;
                })
                .join(' ');
              const diffuse = Math.max(0, dot(camNormal, lightDir));
              const shade = 0.86 + diffuse * 0.16;
              result.push({
                key: `s-${ix}-${iy}-${iz}-${cf.axisFace}`,
                points: stStr,
                fill: shadeHex(STICKER_COLORS[stickerColor], shade),
                stroke: '#0e1116',
                strokeWidth: 0.6,
                depth: stDepth + 0.002,
              });
            }
          }
        }
      }
    }

    result.sort((a, b) => a.depth - b.depth);
    return result;
  }, [yaw, pitch, n, stickerMap, turnTransform]);

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!interactive) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { x: e.clientX, y: e.clientY, yaw, pitch };
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!interactive || !dragRef.current) return;
    const dx = e.clientX - dragRef.current.x;
    const dy = e.clientY - dragRef.current.y;
    setYaw(dragRef.current.yaw + dx * 0.012);
    setPitch(Math.max(-1.2, Math.min(1.2, dragRef.current.pitch + dy * 0.01)));
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  const handleDoubleClick = () => {
    if (!interactive) return;
    setYaw(DEFAULT_YAW);
    setPitch(DEFAULT_PITCH);
  };

  return (
    <svg
      viewBox="22 22 156 156"
      width={size}
      height={size}
      className={className}
      style={interactive ? { cursor: 'grab', touchAction: 'none', userSelect: 'none' } : undefined}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onDoubleClick={handleDoubleClick}
      role="img"
      aria-label={`${n}x${n} 3D cube view`}
    >
      {quads.map((q) => (
        <polygon
          key={q.key}
          points={q.points}
          fill={q.fill}
          stroke={q.stroke}
          strokeWidth={q.strokeWidth}
          strokeLinejoin="round"
        />
      ))}
    </svg>
  );
}
