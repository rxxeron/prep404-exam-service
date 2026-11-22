import assert from 'assert';
import { groupFeedRows, ExamFeedRow } from '../src/routes/exam_feed.routes';

console.log('Running exam_feed.test.ts...');

// 1. Empty input returns empty sections
assert.deepStrictEqual(groupFeedRows([]), [], 'Empty feed rows must return empty sections');

// 2. Groups by category while preserving SQL order across sections and exams
const baseRow = (overrides: Partial<ExamFeedRow>): ExamFeedRow => ({
  id: '00000000-0000-0000-0000-000000000001',
  title: 'Sample Exam',
  track: 'private_uni',
  examType: 'daily_live',
  durationMinutes: 30,
  totalMarks: 50,
  negativeMark: 0.25,
  startsAt: '2026-11-23T04:00:00Z',
  endsAt: '2026-11-23T16:00:00Z',
  scheduleRuleId: null,
  status: 'live',
  universityCode: 'BRACU',
  universityName: 'BRACU',
  universityLogo: null,
  categorySlug: 'daily_live',
  categoryName: 'Daily Live Test',
  placement: 'arena',
  categorySort: 10,
  isRanked: true,
  maxAttempts: 1,
  totalQuestions: 20,
  ...overrides,
});

const rows: ExamFeedRow[] = [
  baseRow({ id: 'e1', title: 'Morning Slot', categorySlug: 'daily_live', categoryName: 'Daily Live Test', placement: 'arena', categorySort: 10 }),
  baseRow({ id: 'e2', title: 'Evening Slot', categorySlug: 'daily_live', categoryName: 'Daily Live Test', placement: 'arena', categorySort: 10, status: 'upcoming' }),
  baseRow({ id: 'e3', title: 'NSU Mega Mock', examType: 'model_test', categorySlug: 'model_test', categoryName: 'Model Test', placement: 'catalog', categorySort: 20, universityCode: 'NSU', universityName: 'NSU' }),
  baseRow({ id: 'e4', title: 'BRACU Past 2024', examType: 'uni_exam', categorySlug: 'uni_exam', categoryName: 'Past Papers', placement: 'catalog', categorySort: 30, isRanked: false, maxAttempts: 0 }),
];

const sections = groupFeedRows(rows);
assert.strictEqual(sections.length, 3, 'Should produce 3 distinct sections');
assert.deepStrictEqual(
  sections.map((s) => s.categorySlug),
  ['daily_live', 'model_test', 'uni_exam'],
  'Section order must match SQL order',
);
assert.strictEqual(sections[0].placement, 'arena');
assert.deepStrictEqual(
  sections[0].exams.map((e) => e.id),
  ['e1', 'e2'],
  'Exams inside a section must retain SQL order',
);
assert.strictEqual(sections[0].exams[0].slug, 'e1');
assert.strictEqual(sections[2].isRanked, false);
assert.strictEqual(sections[2].maxAttempts, 0);

console.log('✓ PASS: exam_feed.test.ts');
