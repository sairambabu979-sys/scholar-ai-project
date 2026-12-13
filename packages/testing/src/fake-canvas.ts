/**
 * FAKE Canvas HTTP API for tests, authenticated with a personal access token and exposed as an
 * injectable `fetch`. Never contacts Canvas. It records every call (method, URL, authorization)
 * so tests can prove nothing but GET ever reaches it. Switches simulate hostile or restricted
 * servers: foreign pagination links, redirects, ignored includes, throttling, rejected tokens.
 */
import type { MockCanvasDataset } from "./canvas-fixtures.ts";

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

export class FakeCanvas {
  readonly calls: Array<{
    url: string;
    method: string;
    authorization: string | null;
    redirect?: RequestInit["redirect"];
  }> = [];

  foreignNextLink = false;
  redirectApi = false;
  ignoreSubmissionInclude = false;
  ignorePageBodies = false;
  throttleOnce = false;
  /** Simulate an expired or deleted token. */
  rejectToken = false;
  pageSize = 2;

  constructor(
    private readonly opts: {
      origin: string;
      /** The only token this fake accepts. */
      token: string;
      data: MockCanvasDataset;
    },
  ) {}

  readonly fetch = async (input: string, init: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const headers = new Headers(init.headers);
    const method = (init.method ?? "GET").toUpperCase();
    this.calls.push({
      url: url.toString(),
      method,
      authorization: headers.get("authorization"),
      redirect: init.redirect,
    });
    if (url.origin !== this.opts.origin) throw new Error(`FakeCanvas: unexpected host ${url.host}`);
    if (method !== "GET") return json(405, { errors: [{ message: "method not allowed in fake" }] });

    const token = headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
    if (this.rejectToken || token !== this.opts.token)
      return json(401, { errors: [{ message: "Invalid access token." }] });
    if (this.redirectApi)
      return new Response(null, { status: 302, headers: { location: "https://evil.example/x" } });
    if (this.throttleOnce) {
      this.throttleOnce = false;
      return new Response("403 Forbidden (Rate Limit Exceeded)", { status: 403 });
    }

    const page = Number(url.searchParams.get("page") ?? "1");
    const paginate = (items: unknown[]) => {
      const start = (page - 1) * this.pageSize;
      const slice = items.slice(start, start + this.pageSize);
      const headersOut: Record<string, string> = {};
      if (start + this.pageSize < items.length) {
        const next = new URL(url.toString());
        next.searchParams.set("page", String(page + 1));
        const target = this.foreignNextLink
          ? `https://evil.example${next.pathname}${next.search}`
          : next.toString();
        headersOut.link = `<${target}>; rel="next", <${url.toString()}>; rel="current"`;
      }
      return json(200, slice, headersOut);
    };
    const notFound = () =>
      json(404, { errors: [{ message: "The specified resource does not exist." }] });

    if (url.pathname === "/api/v1/users/self") return json(200, this.opts.data.profile);
    if (url.pathname === "/api/v1/courses") return paginate(this.opts.data.courses);
    let m = /^\/api\/v1\/courses\/(\d+)\/assignments$/.exec(url.pathname);
    if (m) {
      const list = this.opts.data.assignments[m[1]!];
      if (!list) return notFound();
      const includeSubmission =
        url.searchParams.getAll("include[]").includes("submission") &&
        !this.ignoreSubmissionInclude;
      return paginate(list.map((a) => (includeSubmission ? a : { ...a, submission: undefined })));
    }
    m = /^\/api\/v1\/courses\/(\d+)\/pages$/.exec(url.pathname);
    if (m) {
      if (!this.opts.data.assignments[m[1]!]) return notFound();
      const includeBody =
        url.searchParams.getAll("include[]").includes("body") && !this.ignorePageBodies;
      const list = this.opts.data.pages[m[1]!] ?? [];
      return paginate(list.map((p) => (includeBody ? p : { ...p, body: undefined })));
    }
    if (url.pathname === "/api/v1/calendar_events") {
      const codes = new Set(url.searchParams.getAll("context_codes[]"));
      const start = new Date(url.searchParams.get("start_date") ?? 0).getTime();
      const end = new Date(url.searchParams.get("end_date") ?? 0).getTime();
      return paginate(
        this.opts.data.calendarEvents.filter((e) => {
          const t = new Date(String(e.start_at)).getTime();
          return codes.has(String(e.context_code)) && t >= start && t <= end;
        }),
      );
    }
    return notFound();
  };
}
