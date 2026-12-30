import { effectiveTimeMs, formatTime, SolveRecord } from '../engine/stats';

interface TrendChartProps {
  solves: SolveRecord[];
  precision?: 2 | 3;
}

export function TrendChart({ solves, precision = 2 }: TrendChartProps) {
  const recent = solves.slice(-50);
  const valid = recent.map((s) => effectiveTimeMs(s)).filter((v) => Number.isFinite(v));

  if (valid.length < 2) {
    return (
      <div className="trend-empty">
        <span>Need 2+ solves</span>
      </div>
    );
  }

  const w = 244;
  const h = 76;
  const padX = 6;
  const padY = 10;

  const minVal = Math.min(...valid);
  const maxVal = Math.max(...valid);
  const span = Math.max(maxVal - minVal, 100);

  const toX = (i: number) =>
    recent.length === 1 ? w / 2 : padX + (i / (recent.length - 1)) * (w - padX * 2);
  const toY = (v: number) => h - padY - ((v - minVal) / span) * (h - padY * 2);

  // Raw solve polyline (skip DNFs cleanly by splitting segments)
  const rawPoints: string[] = [];
  const dots: Array<{ x: number; y: number; key: string; penalty: string }> = [];
  recent.forEach((s, i) => {
    const val = effectiveTimeMs(s);
    if (!Number.isFinite(val)) return;
    const x = toX(i);
    const y = toY(val);
    rawPoints.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    dots.push({ x, y, key: s.id, penalty: s.penalty });
  });

  // Rolling ao5 overlay line
  const ao5Points: string[] = [];
  const offset = solves.length - recent.length;
  for (let i = 0; i < recent.length; i++) {
    const globalEnd = offset + i + 1;
    if (globalEnd < 5) continue;
    const win = solves.slice(globalEnd - 5, globalEnd).map(effectiveTimeMs).sort((a, b) => a - b);
    const kept = win.slice(1, 4);
    if (kept.some((v) => !Number.isFinite(v))) continue;
    const avg = (kept[0] + kept[1] + kept[2]) / 3;
    ao5Points.push(`${toX(i).toFixed(1)},${toY(avg).toFixed(1)}`);
  }

  return (
    <div className="trend-wrap">
      <div className="trend-axis">
        <span className="mono">{formatTime(maxVal, precision)}</span>
        <span className="mono">{formatTime(minVal, precision)}</span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} className="trend-svg" aria-label="Solve time trend">
        <line x1={padX} y1={padY} x2={w - padX} y2={padY} stroke="var(--border)" strokeDasharray="2 3" />
        <line x1={padX} y1={h - padY} x2={w - padX} y2={h - padY} stroke="var(--border)" strokeDasharray="2 3" />
        {rawPoints.length >= 2 && (
          <polyline
            fill="none"
            stroke="var(--text-muted)"
            strokeWidth="1.3"
            opacity="0.7"
            points={rawPoints.join(' ')}
          />
        )}
        {ao5Points.length >= 2 && (
          <polyline
            fill="none"
            stroke="var(--accent)"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            points={ao5Points.join(' ')}
          />
        )}
        {dots.map((d) => (
          <circle
            key={d.key}
            cx={d.x}
            cy={d.y}
            r={d.penalty === '+2' ? 2.6 : 1.8}
            fill={d.penalty === '+2' ? 'var(--amber)' : 'var(--text)'}
          />
        ))}
      </svg>
    </div>
  );
}
