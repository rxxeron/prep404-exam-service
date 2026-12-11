import assert from 'assert';
import { AnswerTimingSchema, IntegritySignalsSchema, scoreIntegrity } from '../src/services/exam_integrity.service';

console.log('Running exam_integrity.test.ts...');
const s = (o: object) => IntegritySignalsSchema.parse(o);

// Clean attempt
assert.deepStrictEqual(scoreIntegrity(s({}), 1800), { score: 100, flagged: false, reasons: [] });

// One short exit (a notification) is forgiven
const one = scoreIntegrity(s({ awayCount: 1, awayTotalMs: 4000, longestAwayMs: 4000 }), 1800);
assert.strictEqual(one.score, 100);
assert.strictEqual(one.flagged, false);

// Repeated long exits get flagged
const bad = scoreIntegrity(s({ awayCount: 6, awayTotalMs: 300_000, longestAwayMs: 120_000, multiWindow: true }), 1800);
assert.ok(bad.flagged, 'many long exits must be flagged');
assert.ok(bad.reasons.includes('split_screen_or_floating_window'));
assert.ok(bad.score >= 0 && bad.score < 60);

// Score never goes below 0
assert.strictEqual(scoreIntegrity(s({ awayCount: 999, awayTotalMs: 9_000_000, longestAwayMs: 9_000_000, multiWindow: true, screenCaptureBlocked: 50 }), 60).score, 0);

// Unknown fields rejected (no smuggling of other-app data)
assert.throws(() => IntegritySignalsSchema.parse({ foregroundApp: 'com.whatsapp' }));

// Timing validation
assert.ok(AnswerTimingSchema.safeParse({ '00000000-0000-0000-0000-000000000001': { ms: 4200, changes: 1 } }).success);
assert.ok(!AnswerTimingSchema.safeParse({ 'not-a-uuid': { ms: 1 } }).success);

console.log('exam_integrity.test.ts passed');

// Bad telemetry must never block a submission: route schemas use .catch(undefined)
import { z } from 'zod';
const Route = z.object({ answers: z.record(z.string()), integrity: IntegritySignalsSchema.optional().catch(undefined), answerTiming: AnswerTimingSchema.optional().catch(undefined) });
const r = Route.safeParse({ answers: {}, integrity: { awayCount: -5 }, answerTiming: { 'offline-q1': { ms: 10 } } });
assert.ok(r.success && r.data.integrity === undefined && r.data.answerTiming === undefined);
console.log('bad telemetry is dropped, not rejected');
