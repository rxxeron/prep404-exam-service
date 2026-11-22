import { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { Pool } from 'pg';
import { RedisService } from '../redis/redis.service';
import { sendInternalError } from '../services/http_errors';
import { getExamCacheVersion } from '../services/exam_cache.service';

export type ExamFeedRouteOptions = { db: Pool; redis: RedisService };

export interface ExamFeedRow {
  id: string;
  title: string;
  track: string;
  examType: string;
  durationMinutes: number;
  totalMarks: number;
  negativeMark: number;
  startsAt: string | Date | null;
  endsAt: string | Date | null;
  scheduleRuleId: string | null;
  status: 'live' | 'upcoming';
  universityCode: string | null;
  universityName: string | null;
  universityLogo: string | null;
  categorySlug: string;
  categoryName: string;
  placement: string;
  categorySort: number;
  isRanked: boolean;
  maxAttempts: number;
  totalQuestions: number;
}

export interface ExamFeedSection {
  placement: string;
  categorySlug: string;
  categoryName: string;
  isRanked: boolean;
  maxAttempts: number;
  exams: Array<{
    id: string;
    slug: string;
    title: string;
    track: string;
    examType: string;
    durationMinutes: number;
    totalMarks: number;
    negativeMark: number;
    startsAt: string | Date | null;
    endsAt: string | Date | null;
    scheduleRuleId: string | null;
    status: 'live' | 'upcoming';
    universityCode: string | null;
    universityName: string | null;
    universityLogo: string | null;
    totalQuestions: number;
  }>;
}

/** Group ordered SQL feed rows into category sections while preserving SQL order. */
export function groupFeedRows(rows: ExamFeedRow[]): ExamFeedSection[] {
  const sections: ExamFeedSection[] = [];
  const byCategory = new Map<string, ExamFeedSection>();

  for (const row of rows) {
    const key = `${row.placement}::${row.categorySlug}`;
    let section = byCategory.get(key);
    if (!section) {
      section = {
        placement: row.placement,
        categorySlug: row.categorySlug,
        categoryName: row.categoryName,
        isRanked: Boolean(row.isRanked),
        maxAttempts: Number(row.maxAttempts ?? 1),
        exams: [],
      };
      byCategory.set(key, section);
      sections.push(section);
    }

    section.exams.push({
      id: row.id,
      slug: row.id,
      title: row.title,
      track: row.track,
      examType: row.examType,
      durationMinutes: Number(row.durationMinutes || 0),
      totalMarks: Number(row.totalMarks || 0),
      negativeMark: Number(row.negativeMark ?? 0.25),
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      scheduleRuleId: row.scheduleRuleId,
      status: row.status,
      universityCode: row.universityCode,
      universityName: row.universityName,
      universityLogo: row.universityLogo,
      totalQuestions: Number(row.totalQuestions || 0),
    });
  }

  return sections;
}

/** Dynamic live & upcoming exam feed grouped by category/placement. */
export const examFeedRoutes: FastifyPluginAsync<ExamFeedRouteOptions> = async (
  app: FastifyInstance,
  opts: ExamFeedRouteOptions,
) => {
  const { db, redis } = opts;

  app.get<{
    Querystring: { university?: string; upcomingHours?: string };
  }>('/api/v1/exam/feed', async (req: FastifyRequest<{ Querystring: { university?: string; upcomingHours?: string } }>, reply: FastifyReply) => {
    const uni = (req.query.university || 'all').trim().toLowerCase();
    if (!/^[a-z0-9_-]{1,32}$/.test(uni)) {
      return reply.status(400).send({ error: 'Invalid university code.' });
    }

    const parsedHours = Number.parseInt(req.query.upcomingHours ?? '48', 10);
    const hours = Number.isFinite(parsedHours) ? Math.min(168, Math.max(0, parsedHours)) : 48;

    const version = await getExamCacheVersion(redis);
    const cacheKey = `exam:feed:v${version}:${uni}:${hours}`;
    const cached = await redis.getSessionKey(cacheKey);
    if (cached) {
      try {
        return reply.send(JSON.parse(cached));
      } catch (_) { /* rebuild below */ }
    }

    if (!db) return reply.status(503).send({ error: 'Database service unavailable' });

    try {
      const params: unknown[] = [hours];
      let uniFilter = '';
      if (uni !== 'all') {
        params.push(uni);
        uniFilter = 'AND (e.target_university_id IS NULL OR LOWER(u.code) = $2 OR LOWER(u.slug) = $2)';
      }

      const sql = `
        SELECT e.id, e.title, e.track, e.exam_type AS "examType",
          ROUND(e.duration_seconds/60)::int AS "durationMinutes", e.total_marks AS "totalMarks",
          COALESCE(e.negative_mark_per_question,0.25) AS "negativeMark",
          e.starts_at AS "startsAt", e.ends_at AS "endsAt", e.schedule_rule_id AS "scheduleRuleId",
          CASE WHEN e.starts_at IS NOT NULL AND e.starts_at > now() THEN 'upcoming' ELSE 'live' END AS status,
          u.code AS "universityCode", u.short_name AS "universityName", u.logo_url AS "universityLogo",
          COALESCE(c.slug, e.exam_type) AS "categorySlug",
          COALESCE(c.name, initcap(replace(e.exam_type,'_',' '))) AS "categoryName",
          COALESCE(c.placement,'catalog') AS placement, COALESCE(c.sort_order,100) AS "categorySort",
          COALESCE(c.is_ranked,true) AS "isRanked", COALESCE(c.max_attempts,1) AS "maxAttempts",
          (SELECT COUNT(*) FROM exam_questions eq WHERE eq.exam_id=e.id)::int AS "totalQuestions"
        FROM exams e
        LEFT JOIN universities u ON u.id = e.target_university_id
        LEFT JOIN exam_categories c ON c.slug = e.exam_type
        WHERE e.is_active = true AND COALESCE(e.is_draft,false) = false
          AND (e.ends_at IS NULL OR e.ends_at > now())
          AND (e.starts_at IS NULL OR e.starts_at <= now() + make_interval(hours => $1::int))
          AND COALESCE(c.is_active,true) = true AND COALESCE(c.placement,'catalog') <> 'hidden'
          ${uniFilter}
        ORDER BY "categorySort", status, e.ends_at ASC NULLS LAST, e.created_at DESC
        LIMIT 200
      `;

      const res = await db.query<ExamFeedRow>(sql, params);
      const rows = res.rows;
      let liveCount = 0;
      let upcomingCount = 0;
      for (const row of rows) {
        if (row.status === 'upcoming') upcomingCount += 1;
        else liveCount += 1;
      }

      const payload = {
        success: true,
        generatedAt: new Date().toISOString(),
        university: uni,
        liveCount,
        upcomingCount,
        sections: groupFeedRows(rows),
      };

      await redis.setSessionKey(cacheKey, JSON.stringify(payload), 60);
      return reply.send(payload);
    } catch (err) {
      return sendInternalError(reply, err);
    }
  });
};
