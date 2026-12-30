import { ColorCode, CubeState, FaceName, STICKER_COLORS } from '../engine/cube';

interface CubeNetProps {
  cube: CubeState;
  width?: number;
  className?: string;
}

const FACE_POSITIONS: Array<{ face: FaceName; col: number; row: number }> = [
  { face: 'U', col: 1, row: 0 },
  { face: 'L', col: 0, row: 1 },
  { face: 'F', col: 1, row: 1 },
  { face: 'R', col: 2, row: 1 },
  { face: 'B', col: 3, row: 1 },
  { face: 'D', col: 1, row: 2 },
];

export function CubeNet({ cube, width = 260, className }: CubeNetProps) {
  const n = cube.size;
  const gap = n >= 4 ? 1.2 : 1.8;
  const faceGap = 5;
  const faceSize = 48;
  const cell = (faceSize - gap * (n - 1)) / n;
  const totalW = faceSize * 4 + faceGap * 3 + 4;
  const totalH = faceSize * 3 + faceGap * 2 + 4;
  const height = Math.round((width * totalH) / totalW);

  return (
    <svg
      viewBox={`0 0 ${totalW} ${totalH}`}
      width={width}
      height={height}
      className={className}
      role="img"
      aria-label={`${n}x${n} cube net preview`}
    >
      {FACE_POSITIONS.map(({ face, col, row }) => {
        const fx = 2 + col * (faceSize + faceGap);
        const fy = 2 + row * (faceSize + faceGap);
        const stickers = cube.faces[face];
        return (
          <g key={face}>
            <rect
              x={fx - 1.5}
              y={fy - 1.5}
              width={faceSize + 3}
              height={faceSize + 3}
              rx={3}
              fill="#0b0d11"
            />
            {stickers.map((code: ColorCode, idx: number) => {
              const r = Math.floor(idx / n);
              const c = idx % n;
              return (
                <rect
                  key={idx}
                  x={fx + c * (cell + gap)}
                  y={fy + r * (cell + gap)}
                  width={cell}
                  height={cell}
                  rx={n >= 4 ? 1.2 : 2}
                  fill={STICKER_COLORS[code]}
                />
              );
            })}
          </g>
        );
      })}
    </svg>
  );
}
