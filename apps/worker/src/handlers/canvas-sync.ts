/**
 * Canvas read-only synchronization (SCHOLAR_AI_PLAN.md §3 Canvas, §4.2, milestone M2).
 *
 *  - Courses: complete paginated scan; courses missing from a COMPLETE scan become unavailable.
 *  - Assignments per course: all pages staged, then one transaction upserts assignments and the
 *    student's own submission snapshot. Assignments missing from a complete scan become
 *    `available = false` — never deleted (it may be access loss); links to them survive.
 *  - Descriptions are converted to restricted plain text before storage; `html_url` is kept
 *    only when it is on the approved Canvas origin.
 *  - If `include[]=submission` was not honoured (scoped keys may ignore it), status is recorded
 *    as "unavailable" rather than guessed.
 *  - Course pages (course material) per course: complete scan, restricted plain text, missing
 *    pages become unavailable. A course whose Pages tool is off (404) simply has no pages.
 *  - Calendar events for available courses in a bounded window (for test dates), 10 courses per
 *    request; events in the window that no longer appear become unavailable.
 *  - Every provider call is preceded by a checkpoint (integration active, job not cancelled).
 */
import { recordAudit, type Db } from "@scholar/db";
import { dateOnlyToDbDate, hashCanonical, isValidDateOnly, type Clock } from "@scholar/domain";
import {
  canvasAssignmentPageSchema,
  canvasCalendarEventListSchema,
  canvasCoursePageSchema,
  canvasWikiPageListSchema,
  ProviderError,
  type CanvasAssignment,
  type CanvasCalendarEvent,
  type CanvasCourse,
  type CanvasReadClient,
  type CanvasWikiPage,
} from "@scholar/integrations";
import { htmlToSafeText, type Logger } from "@scholar/security";
import { SyncCancelledError } from "./google-tasks-sync.ts";

const MAX_PAGES = 200;
/** Calendar window for test dates: two weeks back, about six months ahead. */
const CALENDAR_PAST_DAYS = 14;
const CALENDAR_FUTURE_DAYS = 180;

export interface CanvasSyncDeps {
  db: Db;
  clock: Clock;
  logger: Logger;
  clientFor(integration: {
    id: string;
    userId: string;
    mode: "mock" | "live";
    config: unknown;
    baseUrl: string;
  }): Promise<CanvasReadClient>;
  isCancelled?: () => Promise<boolean>;
}

export interface CanvasSyncSummary {
  syncRunId: string;
  status: "succeeded" | "cancelled";
  courses: number;
  assignmentsFetched: number;
  assignmentsUpserted: number;
  assignmentsUnavailable: number;
  coursePages: number;
  calendarItems: number;
  pagesFetched: number;
}

const iso = (v: string | null | undefined): Date | null => {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

function sameOriginHttps(url: string | null | undefined, origin: string): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.origin === origin && u.protocol === "https:" && !u.username && !u.password
      ? u.toString()
      : null;
  } catch {
    return null;
  }
}

export function normalizeCanvasAssignment(a: CanvasAssignment, origin: string) {
  const description = a.description ? htmlToSafeText(a.description, { baseOrigin: origin }) : null;
  const rubric = (a.rubric ?? []).slice(0, 50).map((r) => ({
    description: (r.description ?? "").slice(0, 300),
    points: typeof r.points === "number" ? r.points : null,
  }));
  const base = {
    externalId: a.id,
    title: a.name.slice(0, 1024),
    descriptionText: description?.text || null,
    descriptionLinks: description?.links ?? [],
    htmlUrl: sameOriginHttps(a.html_url, origin),
    dueAt: iso(a.due_at),
    unlockAt: iso(a.unlock_at),
    lockAt: iso(a.lock_at),
    submissionTypes: a.submission_types.slice(0, 20),
    pointsPossible: typeof a.points_possible === "number" ? a.points_possible : null,
    rubric: rubric.length > 0 ? rubric : null,
    isQuiz: Boolean(
      a.is_quiz_assignment ||
      a.is_quiz_lti_assignment ||
      a.quiz_id ||
      a.submission_types.includes("online_quiz"),
    ),
    lockedForUser: Boolean(a.locked_for_user),
  };
  const submission =
    a.submission === undefined || a.submission === null
      ? {
          status: "unavailable",
          submittedAt: null,
          gradedAt: null,
          late: null,
          missing: null,
          excused: null,
          attempt: null,
        }
      : {
          status: (a.submission.workflow_state ?? "unknown").slice(0, 64),
          submittedAt: iso(a.submission.submitted_at),
          gradedAt: iso(a.submission.graded_at),
          late: a.submission.late ?? null,
          missing: a.submission.missing ?? null,
          excused: a.submission.excused ?? null,
          attempt: a.submission.attempt ?? null,
        };
  return { ...base, submission, versionHash: hashCanonical({ ...base, submission }) };
}

export function normalizeCoursePage(p: CanvasWikiPage, origin: string) {
  const safe =
    p.body === undefined || p.body === null ? null : htmlToSafeText(p.body, { baseOrigin: origin });
  const base = {
    externalId: p.page_id,
    slug: p.url.slice(0, 512),
    title: p.title.slice(0, 1024),
    bodyText: safe ? safe.text : null,
    bodyLinks: safe ? safe.links.slice(0, 50) : [],
    htmlUrl: sameOriginHttps(p.html_url, origin),
    providerUpdatedAt: iso(p.updated_at),
  };
  return { ...base, versionHash: hashCanonical(base) };
}

export function normalizeCalendarEvent(e: CanvasCalendarEvent, origin: string) {
  const desc = e.description ? htmlToSafeText(e.description, { baseOrigin: origin }).text : null;
  const allDayDate =
    e.all_day && e.all_day_date && isValidDateOnly(e.all_day_date) ? e.all_day_date : null;
  const base = {
    externalId: e.id,
    title: e.title.slice(0, 1024),
    descriptionText: desc ? desc.slice(0, 5000) : null,
    startAt: iso(e.start_at),
    endAt: iso(e.end_at),
    allDay: Boolean(e.all_day),
    allDayDate,
    htmlUrl: sameOriginHttps(e.html_url, origin),
  };
  return { ...base, versionHash: hashCanonical(base) };
}

export async function runCanvasSync(
  deps: CanvasSyncDeps,
  input: {
    userId: string;
    integrationId: string;
    trigger: "manual" | "scheduled" | "initial";
    jobId?: string;
  },
): Promise<CanvasSyncSummary> {
  const { db, clock } = deps;
  const integration = await db.integration.findFirst({
    where: { id: input.integrationId, userId: input.userId, provider: "canvas" },
    select: { id: true, userId: true, mode: true, status: true, config: true, baseUrl: true },
  });
  if (!integration || !integration.baseUrl)
    throw new ProviderError("not_found", "integration_not_found");
  if (integration.status !== "active") throw new SyncCancelledError("integration_inactive");
  const origin = integration.baseUrl;

  const startedAt = clock.now();
  await db.integration.update({
    where: { id: integration.id },
    data: { lastAttemptAt: startedAt },
  });
  const run = await db.syncRun.create({
    data: {
      userId: input.userId,
      integrationId: integration.id,
      jobId: input.jobId,
      trigger: input.trigger,
      startedAt,
    },
    select: { id: true },
  });
  const c = {
    courses: 0,
    assignmentsFetched: 0,
    assignmentsUpserted: 0,
    assignmentsUnavailable: 0,
    coursePages: 0,
    calendarItems: 0,
    pagesFetched: 0,
  };

  const checkpoint = async () => {
    const cur = await db.integration.findUnique({
      where: { id: integration.id },
      select: { status: true },
    });
    if (cur?.status !== "active") throw new SyncCancelledError("integration_inactive");
    if (deps.isCancelled && (await deps.isCancelled()))
      throw new SyncCancelledError("job_cancelled");
  };

  try {
    const client = await deps.clientFor({ ...integration, baseUrl: origin });

    // ---- courses (complete scan) ----
    const courses: CanvasCourse[] = [];
    let next: string | undefined;
    let pages = 0;
    do {
      await checkpoint();
      const page = await client.listCourses(next);
      c.pagesFetched++;
      courses.push(...canvasCoursePageSchema.parse(page.items));
      next = page.next;
      if (++pages > MAX_PAGES) throw new ProviderError("fatal", "too_many_pages");
    } while (next);
    c.courses = courses.length;
    const now = clock.now();
    const courseIds = new Map<string, string>();
    await db.$transaction(async (tx) => {
      for (const course of courses) {
        const row = await tx.course.upsert({
          where: {
            integrationId_externalId: { integrationId: integration.id, externalId: course.id },
          },
          create: {
            userId: input.userId,
            integrationId: integration.id,
            externalId: course.id,
            name: course.name.slice(0, 1024),
            courseCode: course.course_code?.slice(0, 256) ?? null,
            workflowState: course.workflow_state ?? null,
            lastSeenAt: now,
          },
          update: {
            name: course.name.slice(0, 1024),
            courseCode: course.course_code?.slice(0, 256) ?? null,
            workflowState: course.workflow_state ?? null,
            available: true,
            lastSeenAt: now,
          },
          select: { id: true },
        });
        courseIds.set(course.id, row.id);
      }
      await tx.course.updateMany({
        where: {
          userId: input.userId,
          integrationId: integration.id,
          externalId: { notIn: courses.map((x) => x.id) },
        },
        data: { available: false },
      });
      await tx.assignment.updateMany({
        where: {
          userId: input.userId,
          integrationId: integration.id,
          course: { available: false },
        },
        data: { available: false },
      });
    });

    // ---- assignments per course (staged, then one commit per course) ----
    for (const course of courses) {
      const courseId = courseIds.get(course.id)!;
      const staged: CanvasAssignment[] = [];
      let token: string | undefined;
      let coursePages = 0;
      let lostAccess = false;
      do {
        await checkpoint();
        let page;
        try {
          page = await client.listAssignments(course.id, token);
        } catch (e) {
          if (e instanceof ProviderError && e.kind === "not_found") {
            lostAccess = true; // course vanished or access was removed mid-sync
            break;
          }
          throw e;
        }
        c.pagesFetched++;
        staged.push(...canvasAssignmentPageSchema.parse(page.items));
        token = page.next;
        if (++coursePages > MAX_PAGES) throw new ProviderError("fatal", "too_many_pages");
      } while (token);

      if (lostAccess) {
        await db.$transaction([
          db.course.update({ where: { id: courseId }, data: { available: false } }),
          db.assignment.updateMany({
            where: { userId: input.userId, courseId },
            data: { available: false },
          }),
        ]);
        continue;
      }
      c.assignmentsFetched += staged.length;
      const normalized = staged.map((a) => normalizeCanvasAssignment(a, origin));
      const syncedAt = clock.now();
      const result = await db.$transaction(
        async (tx) => {
          const existing = await tx.assignment.findMany({
            where: {
              integrationId: integration.id,
              externalId: { in: normalized.map((n) => n.externalId) },
            },
            select: {
              id: true,
              externalId: true,
              versionHash: true,
              available: true,
              courseId: true,
            },
          });
          const byExt = new Map(existing.map((e) => [e.externalId, e]));
          let upserted = 0;
          for (const n of normalized) {
            const { submission, ...fields } = n;
            const data = {
              ...fields,
              courseId,
              available: true,
              syncedAt,
              rubric: fields.rubric ?? undefined,
            };
            const prev = byExt.get(n.externalId);
            let assignmentId: string;
            if (!prev) {
              const created = await tx.assignment.create({
                data: { ...data, userId: input.userId, integrationId: integration.id },
                select: { id: true },
              });
              assignmentId = created.id;
              upserted++;
            } else if (
              prev.versionHash !== n.versionHash ||
              !prev.available ||
              prev.courseId !== courseId
            ) {
              await tx.assignment.update({ where: { id: prev.id }, data });
              assignmentId = prev.id;
              upserted++;
            } else {
              await tx.assignment.update({ where: { id: prev.id }, data: { syncedAt } });
              assignmentId = prev.id;
            }
            await tx.submissionSnapshot.upsert({
              where: { assignmentId },
              create: { userId: input.userId, assignmentId, ...submission, syncedAt },
              update: { ...submission, syncedAt },
            });
          }
          // Complete scan: anything not returned is unavailable, never deleted.
          const gone = await tx.assignment.updateMany({
            where: {
              userId: input.userId,
              courseId,
              available: true,
              externalId: { notIn: normalized.map((n) => n.externalId) },
            },
            data: { available: false },
          });
          return { upserted, unavailable: gone.count };
        },
        { timeout: 60_000 },
      );
      c.assignmentsUpserted += result.upserted;
      c.assignmentsUnavailable += result.unavailable;

      // ---- course pages (course material): complete scan per course ----
      const stagedPages: CanvasWikiPage[] = [];
      let pageToken: string | undefined;
      let pageCount = 0;
      let pagesOff = false;
      do {
        await checkpoint();
        let page;
        try {
          page = await client.listPages(course.id, pageToken);
        } catch (e) {
          // The course's Pages tool is turned off (or hidden from students): no pages.
          if (e instanceof ProviderError && e.kind === "not_found") {
            pagesOff = true;
            break;
          }
          throw e;
        }
        c.pagesFetched++;
        stagedPages.push(...canvasWikiPageListSchema.parse(page.items));
        pageToken = page.next;
        if (++pageCount > MAX_PAGES) throw new ProviderError("fatal", "too_many_pages");
      } while (pageToken);
      const visible = pagesOff
        ? []
        : stagedPages.filter((p) => p.published !== false && p.locked_for_user !== true);
      const normalizedPages = visible.map((p) => normalizeCoursePage(p, origin));
      const pagesSyncedAt = clock.now();
      await db.$transaction(
        async (tx) => {
          for (const n of normalizedPages) {
            await tx.coursePage.upsert({
              where: {
                integrationId_externalId: {
                  integrationId: integration.id,
                  externalId: n.externalId,
                },
              },
              create: {
                ...n,
                userId: input.userId,
                integrationId: integration.id,
                courseId,
                syncedAt: pagesSyncedAt,
              },
              update: { ...n, courseId, available: true, syncedAt: pagesSyncedAt },
            });
          }
          await tx.coursePage.updateMany({
            where: {
              userId: input.userId,
              courseId,
              available: true,
              externalId: { notIn: normalizedPages.map((n) => n.externalId) },
            },
            data: { available: false },
          });
        },
        { timeout: 60_000 },
      );
      c.coursePages += normalizedPages.length;
    }

    // ---- calendar events for available courses (test dates), bounded window ----
    const now2 = clock.now();
    const windowStart = new Date(now2.getTime() - CALENDAR_PAST_DAYS * 86_400_000);
    const windowEnd = new Date(now2.getTime() + CALENDAR_FUTURE_DAYS * 86_400_000);
    const available = [...courseIds.keys()];
    const stagedEvents: CanvasCalendarEvent[] = [];
    for (let i = 0; i < available.length; i += 10) {
      const batch = available.slice(i, i + 10);
      let eventToken: string | undefined;
      let eventPages = 0;
      do {
        await checkpoint();
        const page = await client.listCalendarEvents(
          batch,
          { start: windowStart.toISOString(), end: windowEnd.toISOString() },
          eventToken,
        );
        c.pagesFetched++;
        stagedEvents.push(...canvasCalendarEventListSchema.parse(page.items));
        eventToken = page.next;
        if (++eventPages > MAX_PAGES) throw new ProviderError("fatal", "too_many_pages");
      } while (eventToken);
    }
    const events = stagedEvents
      .filter((e) => e.workflow_state !== "deleted")
      .map((e) => {
        const courseExternal = /^course_(\d{1,20})$/.exec(e.context_code ?? "")?.[1];
        const courseId = courseExternal ? courseIds.get(courseExternal) : undefined;
        return courseId ? { courseId, ...normalizeCalendarEvent(e, origin) } : null;
      })
      .filter((e): e is NonNullable<typeof e> => e !== null);
    const eventsSyncedAt = clock.now();
    await db.$transaction(
      async (tx) => {
        for (const e of events) {
          const { allDayDate, ...rest } = e;
          const data = {
            ...rest,
            allDayDate: allDayDate ? dateOnlyToDbDate(allDayDate) : null,
            available: true,
            syncedAt: eventsSyncedAt,
          };
          await tx.calendarItem.upsert({
            where: {
              integrationId_externalId: { integrationId: integration.id, externalId: e.externalId },
            },
            create: { ...data, userId: input.userId, integrationId: integration.id },
            update: data,
          });
        }
        // Complete scan of the window: events in it that no longer appear are unavailable.
        await tx.calendarItem.updateMany({
          where: {
            userId: input.userId,
            integrationId: integration.id,
            available: true,
            startAt: { gte: windowStart, lte: windowEnd },
            externalId: { notIn: events.map((e) => e.externalId) },
          },
          data: { available: false },
        });
      },
      { timeout: 60_000 },
    );
    c.calendarItems = events.length;

    const finishedAt = clock.now();
    await db.$transaction([
      db.syncRun.update({
        where: { id: run.id },
        data: {
          status: "succeeded",
          finishedAt,
          pagesFetched: c.pagesFetched,
          listsSeen: c.courses,
          tasksFetched: c.assignmentsFetched,
          tasksUpserted: c.assignmentsUpserted,
          tasksDeleted: c.assignmentsUnavailable,
        },
      }),
      db.integration.update({
        where: { id: integration.id },
        data: { lastSuccessAt: finishedAt, lastErrorCode: null, lastErrorAt: null },
      }),
    ]);
    deps.logger.info("canvas.sync.succeeded", {
      integrationId: integration.id,
      syncRunId: run.id,
      ...c,
    });
    return { syncRunId: run.id, status: "succeeded", ...c };
  } catch (error) {
    const finishedAt = clock.now();
    if (error instanceof SyncCancelledError) {
      await db.syncRun.update({
        where: { id: run.id },
        data: { status: "cancelled", finishedAt, safeErrorCode: error.reason },
      });
      return { syncRunId: run.id, status: "cancelled", ...c };
    }
    const code =
      error instanceof ProviderError
        ? error.code
        : (error as { name?: string })?.name === "ZodError"
          ? "invalid_provider_response"
          : "internal_error";
    await db.syncRun.update({
      where: { id: run.id },
      data: { status: "failed", finishedAt, safeErrorCode: code },
    });
    const authFailure = error instanceof ProviderError && error.kind === "auth";
    await db.integration.update({
      where: { id: integration.id },
      data: {
        lastErrorCode: code,
        lastErrorAt: finishedAt,
        ...(authFailure ? { status: "needs_reconnect" } : {}),
      },
    });
    if (authFailure) {
      await recordAudit(db, {
        userId: input.userId,
        actor: "worker",
        action: "integration.needs_reconnect",
        targetType: "integration",
        targetId: integration.id,
        metadata: { code },
      });
    }
    deps.logger.warn("canvas.sync.failed", {
      integrationId: integration.id,
      code,
      errorName: (error as { name?: string })?.name,
    });
    throw error instanceof ProviderError ? error : new ProviderError("fatal", code);
  }
}
