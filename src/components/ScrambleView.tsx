import { useMemo, useState } from 'react';
import { applyMoves, countMetrics, createSolvedCube } from '../engine/cube';
import { generateScramble, getPuzzleMeta, PuzzleId, PUZZLES } from '../engine/scramble';
import { CubeIso } from './CubeIso';
import { CubeNet } from './CubeNet';

interface ScrambleViewProps {
  onSendToTimer: (puzzle: PuzzleId, scramble: string) => void;
}

export function ScrambleView({ onSendToTimer }: ScrambleViewProps) {
  const [puzzle, setPuzzle] = useState<PuzzleId>('3x3');
  const [count, setCount] = useState(5);
  const [customLen, setCustomLen] = useState<string>('');
  const [numbered, setNumbered] = useState(true);
  const [copiedAll, setCopiedAll] = useState(false);

  const meta = getPuzzleMeta(puzzle);

  const [batch, setBatch] = useState<string[]>(() =>
    Array.from({ length: 5 }, () => generateScramble('3x3'))
  );
  const [selectedIdx, setSelectedIdx] = useState(0);

  const generateBatch = (nextPuzzle = puzzle, nextCount = count, lenStr = customLen) => {
    const parsedLen = lenStr.trim() ? Math.max(1, Math.min(120, parseInt(lenStr, 10) || 0)) : undefined;
    const list = Array.from({ length: nextCount }, () => generateScramble(nextPuzzle, parsedLen));
    setBatch(list);
    setSelectedIdx(0);
  };

  const selectedScramble = batch[selectedIdx] ?? batch[0] ?? '';

  const previewCube = useMemo(() => {
    if (!meta.cubePreviewSize || !selectedScramble) return null;
    return applyMoves(createSolvedCube(meta.cubePreviewSize, 'wca'), selectedScramble);
  }, [meta.cubePreviewSize, selectedScramble]);

  const metrics = useMemo(() => {
    if (!meta.cubePreviewSize || !selectedScramble) return null;
    return countMetrics(selectedScramble);
  }, [meta.cubePreviewSize, selectedScramble]);

  const formatForExport = () =>
    batch
      .map((s, i) => (numbered ? `${i + 1}. ${s.replace(/\n/g, ' / ')}` : s.replace(/\n/g, ' / ')))
      .join('\n');

  const copyAll = () => {
    void navigator.clipboard.writeText(formatForExport());
    setCopiedAll(true);
    window.setTimeout(() => setCopiedAll(false), 1200);
  };

  const downloadTxt = () => {
    const blob = new Blob([formatForExport() + '\n'], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `scrambles-${puzzle}-${batch.length}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="scramble-gen-layout">
      <div className="scramble-gen-main">
        <div className="gen-controls">
          <select
            className="select-sm"
            value={puzzle}
            onChange={(e) => {
              const p = e.target.value as PuzzleId;
              setPuzzle(p);
              setCustomLen('');
              generateBatch(p, count, '');
            }}
            aria-label="Puzzle"
          >
            <optgroup label="WCA">
              {PUZZLES.filter((p) => p.category === 'WCA').map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </optgroup>
            <optgroup label="3×3 & Roux Subsets">
              {PUZZLES.filter((p) => p.category === '3x3 Subsets').map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </optgroup>
          </select>

          <select
            className="select-sm mono"
            value={count}
            onChange={(e) => {
              const n = Number(e.target.value);
              setCount(n);
              generateBatch(puzzle, n, customLen);
            }}
            aria-label="Batch count"
          >
            {[1, 5, 12, 25, 50].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>

          {meta.supportsCustomLength && (
            <input
              className="input mono len-input"
              type="number"
              min={1}
              max={120}
              placeholder={`${meta.defaultLength} mv`}
              value={customLen}
              onChange={(e) => setCustomLen(e.target.value)}
              aria-label="Move length"
            />
          )}

          <label className="opt-item">
            <input
              type="checkbox"
              checked={numbered}
              onChange={(e) => setNumbered(e.target.checked)}
            />
            <span>Numbered</span>
          </label>

          <div className="row-gap-xs push-right">
            <button className="btn-sm primary" onClick={() => generateBatch()}>
              Generate
            </button>
            <button className="btn-sm" onClick={copyAll}>
              {copiedAll ? 'Copied' : 'Copy All'}
            </button>
            <button className="btn-sm" onClick={downloadTxt}>
              .txt
            </button>
          </div>
        </div>

        <div className="gen-list">
          {batch.map((sc, i) => (
            <div
              key={`${i}-${sc.slice(0, 12)}`}
              className={`gen-row ${selectedIdx === i ? 'selected' : ''}`}
              onClick={() => setSelectedIdx(i)}
            >
              {numbered && <span className="gen-idx mono muted">{i + 1}</span>}
              <code className={`gen-code mono ${puzzle === 'megaminx' ? 'multi-line' : ''}`}>
                {sc}
              </code>
              <div className="gen-row-actions" onClick={(e) => e.stopPropagation()}>
                <button
                  className="micro-btn"
                  onClick={() => void navigator.clipboard.writeText(sc)}
                  title="Copy"
                >
                  Copy
                </button>
                <button
                  className="micro-btn"
                  onClick={() => onSendToTimer(puzzle, sc)}
                  title="Send to Timer"
                >
                  Time
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      <aside className="scramble-gen-side">
        <div className="sidebar-section">
          <div className="detail-label-row">
            <span className="detail-label">Preview #{selectedIdx + 1}</span>
            <span className="pill-tag">{meta.shortLabel}</span>
          </div>

          {previewCube ? (
            <div className="preview-stack">
              <div className="preview-box">
                <CubeNet cube={previewCube} width={236} />
              </div>
              <div className="preview-box">
                <CubeIso cube={previewCube} size={154} />
              </div>
              {metrics && (
                <div className="metrics-strip mono">
                  <span>HTM {metrics.htm}</span>
                  <span>QTM {metrics.qtm}</span>
                  <span>STM {metrics.stm}</span>
                </div>
              )}
            </div>
          ) : (
            <div className="preview-na muted">Text notation only ({meta.label})</div>
          )}

          <div className="mt-sm">
            <button
              className="btn-sm primary full-w"
              onClick={() => onSendToTimer(puzzle, selectedScramble)}
            >
              Send to Timer
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
}
