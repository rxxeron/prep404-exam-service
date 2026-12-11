import { Pool } from 'pg';
import { z } from 'zod';

/**
 * Exam integrity + answer timing.
 *
 * The app counts how often the learner left the exam screen (app switch, notification shade,
 * home button, split-screen) and how long each answer took. It never reports which other app
 * was opened — only that the exam lost focus.
 */
export const IntegritySignalsSchema = z
  .object({
    platform: z.enum(['android', 'ios', 'web']).optional(),
    awayCount: z.number().int().min(0).max(10_000).default(0),
    awayTotalMs: z.number().int().min(0).max(86_400_000).default(0),
    longestAwayMs: z.number().int().min(0).max(86_400_000).default(0),
    multiWindow: z.boolean().default(false),
    screenCaptureBlocked: z.number().int().min(0).max(10_000).default(0),
  })
  .strict();

export const AnswerTimingSchema = z
  .record(
    z.string().uuid(),
    z.object({
      ms: z.number().int().min(0).max(86_400_000),
      changes: z.number().int().min(0).max(1000).default(0),
    }),
  )
  .refine((v) => Object.keys(v).length <= 500, 'Too many answer timings');

export type IntegritySignals = z.infer<typeof IntegritySignalsSchema>;
export type AnswerTiming = z.infer<typeof AnswerTimingSchema>;

export interface IntegrityVerdict {
  score: number; // 100 = clean, 0 = almost certainly not a fair attempt
  flagged: boolean;
  reasons: string[];
}

const FLAG_THRESHOLD = 60;

/**
 * Pure scoring so it is easy to test and tune. Deductions are capped per signal so a single
 * noisy signal (e.g. a phone call) cannot sink an attempt on its own.
 */
export function scoreIntegrity(signals: IntegritySignals, durationSeconds: number): IntegrityVerdict {
  const reasons: string[] = [];
  let score = 100;
  const durationMs = Math.max(60_000, durationSeconds * 1000);

  if (signals.awayCount > 0) {
    // First exit is free (notifications, calls happen).
    const extra = Math.max(0, signals.awayCount - 1);
    const d = Math.min(30, extra * 6);
    if (d > 0) reasons.push(`left_exam_${signals.awayCount}_times`);
    score -= d;
  }

  const awayShare = signals.awayTotalMs / durationMs;
  if (awayShare > 0.02) {
    score -= Math.min(30, Math.round(awayShare * 150));
    reasons.push(`away_${Math.round(awayShare * 100)}pct_of_exam`);
  }

  if (signals.longestAwayMs > 30_000) {
    score -= Math.min(20, Math.round((signals.longestAwayMs - 30_000) / 6_000));
    reasons.push(`away_${Math.round(signals.longestAwayMs / 1000)}s_at_once`);
  }

  if (signals.multiWindow) {
    score -= 15;
    reasons.push('split_screen_or_floating_window');
  }

  if (signals.screenCaptureBlocked > 0) {
    score -= Math.min(15, signals.screenCaptureBlocked * 5);
    reasons.push('screen_capture_attempt');
  }

  score = Math.max(0, Math.min(100, score));
  return { score, flagged: score < FLAG_THRESHOLD, reasons };
}

/** Best-effort: never fails a submission. */
export async function recordAttemptSignals(
  db: Pool,
  args: {
    submissionId: string;
    userId: string;
    examId: string;
    durationSeconds: number;
    signals?: IntegritySignals;
    timing?: AnswerTiming;
  },
): Promise<IntegrityVerdict | null> {
  let verdict: IntegrityVerdict | null = null;

  if (args.signals) {
    verdict = scoreIntegrity(args.signals, args.durationSeconds);
    const s = args.signals;
    await db.query(
      `INSERT INTO public.exam_attempt_signals
         (submission_id, user_id, exam_id, platform, away_count, away_total_ms, longest_away_ms,
          multi_window, screen_capture_blocked, integrity_score, flagged, reasons)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, $8, $9, $10, $11, $12::text[])
       ON CONFLICT (submission_id) DO NOTHING`,
      [
        args.submissionId,
        args.userId,
        args.examId,
        s.platform ?? null,
        s.awayCount,
        s.awayTotalMs,
        s.longestAwayMs,
        s.multiWindow,
        s.screenCaptureBlocked,
        verdict.score,
        verdict.flagged,
        verdict.reasons,
      ],
    );
  }

  if (args.timing && Object.keys(args.timing).length > 0) {
    await db.query(
      `UPDATE public.exam_submission_answers a
          SET time_spent_ms = t.ms, answer_changes = t.changes
         FROM jsonb_to_recordset($2::jsonb) AS t(question_id uuid, ms int, changes int)
        WHERE a.submission_id = $1::uuid AND a.question_id = t.question_id`,
      [
        args.submissionId,
        JSON.stringify(
          Object.entries(args.timing).map(([questionId, v]) => ({ question_id: questionId, ms: v.ms, changes: v.changes })),
        ),
      ],
    );
  }

  return verdict;
}
