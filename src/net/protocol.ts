import { CameraMetricsSummary, serializeMetrics } from '../engine/anticheat';
import { PuzzleId } from '../engine/scramble';
import { Penalty } from '../engine/stats';
import { sha256Hex } from '../utils/hash';

/**
 * Online duel protocol messages (sent over the WebRTC data channel) and the
 * commit-reveal scheme that stops either side from changing their time
 * after seeing the opponent's result:
 *   1. Each side sends sha256(round|timeMs|penalty|metrics|salt) — the commit.
 *   2. Only after both commits are in does each side reveal time+penalty+salt,
 *      which the opponent verifies against the commitment.
 * Scrambles are likewise committed up-front by the host (hash of
 * scramble|salt for every possible round), so they cannot be swapped later
 * to favor the host.
 */
export interface RevealData {
  timeMs: number;
  penalty: Penalty;
  metrics: CameraMetricsSummary | null;
  salt: string;
}

export type OnlineMessage =
  | { type: 'hello'; name: string }
  | {
      type: 'config';
      matchId: string;
      puzzle: PuzzleId;
      winsNeeded: number;
      hostName: string;
      scrambleHashes: string[];
      startedAt: number;
    }
  | { type: 'round'; round: number; scramble: string; salt: string; startInMs: number }
  | { type: 'ready' }
  | { type: 'commit'; round: number; commitment: string }
  | { type: 'reveal'; round: number; reveal: RevealData }
  | { type: 'bye'; reason?: string }
  /** Sent by the relay server when it detects a protocol violation by the opponent. */
  | { type: 'cheat'; reason: string };

export function commitmentInput(
  round: number,
  timeMs: number,
  penalty: Penalty,
  metrics: CameraMetricsSummary | null,
  salt: string
): string {
  return ['duel-commit', round, timeMs, penalty, serializeMetrics(metrics), salt].join('|');
}

export async function createCommitment(input: {
  round: number;
  timeMs: number;
  penalty: Penalty;
  metrics: CameraMetricsSummary | null;
  salt: string;
}): Promise<string> {
  return sha256Hex(
    commitmentInput(input.round, input.timeMs, input.penalty, input.metrics, input.salt)
  );
}

export async function verifyCommitment(
  input: { round: number; reveal: RevealData },
  expectedCommitment: string
): Promise<boolean> {
  const actual = await createCommitment({
    round: input.round,
    timeMs: input.reveal.timeMs,
    penalty: input.reveal.penalty,
    metrics: input.reveal.metrics,
    salt: input.reveal.salt,
  });
  return actual === expectedCommitment;
}

export async function scrambleCommitment(scramble: string, salt: string): Promise<string> {
  return sha256Hex(['duel-scramble', scramble, salt].join('|'));
}
