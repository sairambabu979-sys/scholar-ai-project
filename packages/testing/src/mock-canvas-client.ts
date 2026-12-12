/**
 * MOCK Canvas client (mock mode + tests): serves synthetic fixtures with pagination and
 * failure injection. Never contacts Canvas. Read-only by construction.
 */
import { ProviderError } from "@scholar/integrations";
import type { CanvasReadClient, Page } from "@scholar/integrations";
import type { MockCanvasDataset } from "./canvas-fixtures.ts";

export class MockCanvasClient implements CanvasReadClient {
  readonly mode = "mock" as const;
  readonly calls: Array<{ op: string; course?: string; page: number }> = [];
  private failures: Array<{
    op: "courses" | "assignments" | "pages" | "calendar";
    course?: string;
    page: number;
    error: ProviderError;
  }> = [];

  constructor(
    private readonly data: MockCanvasDataset,
    private readonly pageSize = 2,
  ) {}

  injectFailure(f: {
    op: "courses" | "assignments" | "pages" | "calendar";
    course?: string;
    page: number;
    error: ProviderError;
  }) {
    this.failures.push(f);
  }

  removeAssignment(course: string, assignmentId: number) {
    this.data.assignments[course] = (this.data.assignments[course] ?? []).filter(
      (a) => a.id !== assignmentId,
    );
  }

  private page<T>(
    op: "courses" | "assignments" | "pages" | "calendar",
    items: T[],
    next: string | undefined,
    course?: string,
  ): Page<T> {
    const page = next ? Number(/^mock:(\d+)$/.exec(next)?.[1] ?? NaN) : 0;
    if (!Number.isInteger(page)) throw new ProviderError("fatal", "invalid_page_token");
    this.calls.push({ op, course, page });
    const f = this.failures.find(
      (x) => x.op === op && x.page === page && (x.course === undefined || x.course === course),
    );
    if (f) throw f.error;
    const start = page * this.pageSize;
    const slice = items.slice(start, start + this.pageSize).map((x) => structuredClone(x));
    return {
      items: slice,
      next: start + this.pageSize < items.length ? `mock:${page + 1}` : undefined,
    };
  }

  async listCourses(next?: string): Promise<Page<unknown>> {
    return this.page("courses", this.data.courses, next);
  }

  async listAssignments(course: string, next?: string): Promise<Page<unknown>> {
    const list = this.data.assignments[course];
    if (!list) throw new ProviderError("not_found", "canvas_not_found");
    return this.page("assignments", list, next, course);
  }

  async getProfile(): Promise<unknown> {
    this.calls.push({ op: "profile", page: 0 });
    return structuredClone(this.data.profile);
  }

  async listPages(course: string, next?: string): Promise<Page<unknown>> {
    if (!this.data.assignments[course]) throw new ProviderError("not_found", "canvas_not_found");
    return this.page("pages", this.data.pages[course] ?? [], next, course);
  }

  async listCalendarEvents(
    courses: string[],
    window: { start: string; end: string },
    next?: string,
  ): Promise<Page<unknown>> {
    const codes = new Set(courses.map((c) => `course_${c}`));
    const start = new Date(window.start).getTime();
    const end = new Date(window.end).getTime();
    const items = this.data.calendarEvents.filter((e) => {
      const t = new Date(String(e.start_at)).getTime();
      return codes.has(String(e.context_code)) && t >= start && t <= end;
    });
    return this.page("calendar", items, next);
  }
}
