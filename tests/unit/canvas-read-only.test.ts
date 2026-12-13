/**
 * Canvas read-only enforcement (plan v2 S06/S07): a personal token can submit work, so Scholar
 * AI must refuse every non-GET or non-allowlisted request before any network I/O.
 */
import { describe, expect, it } from "vitest";
import {
  CANVAS_READ_ENDPOINTS,
  LiveCanvasClient,
  createReadOnlyCanvasFetch,
  staticCanvasToken,
} from "@scholar/integrations";

const origin = "https://canvas.school.example";

function transport() {
  const sent: Array<{ url: string; init: RequestInit }> = [];
  const fetch = createReadOnlyCanvasFetch(async (url, init) => {
    sent.push({ url, init });
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  }, origin);
  return { fetch, sent };
}

describe("GET-only Canvas transport", () => {
  it("refuses every write method before the network", async () => {
    const t = transport();
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "post"]) {
      await expect(t.fetch(`${origin}/api/v1/courses`, { method }), method).rejects.toMatchObject({
        code: "canvas_write_refused",
      });
    }
    await expect(
      t.fetch(`${origin}/api/v1/courses`, { method: "GET", body: "x" }),
    ).rejects.toMatchObject({ code: "canvas_write_refused" });
    expect(t.sent).toHaveLength(0);
  });

  it("refuses endpoints outside the read list, including submission and quiz endpoints", async () => {
    const t = transport();
    for (const path of [
      "/api/v1/courses/1101/assignments/50011/submissions",
      "/api/v1/courses/1101/assignments/50011/submissions/self",
      "/api/v1/courses/1101/quizzes/7004/submissions",
      "/api/v1/conversations",
      "/api/v1/users/self/todo",
      "/api/v1/courses/1101/pages/unit-3-enzymes/revisions",
      "/login/oauth2/token",
      "/courses/1101/assignments/50011",
    ]) {
      await expect(t.fetch(`${origin}${path}`, { method: "GET" }), path).rejects.toMatchObject({
        code: "canvas_endpoint_not_allowed",
      });
    }
    expect(t.sent).toHaveLength(0);
  });

  it("refuses other hosts, plain http, credentials in the URL and side-effect parameters", async () => {
    const t = transport();
    for (const url of [
      "https://evil.example/api/v1/courses",
      "http://canvas.school.example/api/v1/courses",
      "https://user:pass@canvas.school.example/api/v1/courses",
    ]) {
      await expect(t.fetch(url, { method: "GET" }), url).rejects.toMatchObject({
        code: "canvas_foreign_url_refused",
      });
    }
    await expect(
      t.fetch(`${origin}/api/v1/courses?_method=DELETE`, { method: "GET" }),
    ).rejects.toMatchObject({ code: "canvas_parameter_refused" });
    await expect(
      t.fetch(`${origin}/api/v1/courses?access_token=leak`, { method: "GET" }),
    ).rejects.toMatchObject({ code: "canvas_parameter_refused" });
    await expect(
      t.fetch(`${origin}/api/v1/courses/1/assignments?include[]=read_status`, { method: "GET" }),
    ).rejects.toMatchObject({ code: "canvas_read_status_refused" });
    expect(t.sent).toHaveLength(0);
  });

  it("passes allowlisted GETs through with redirects refused", async () => {
    const t = transport();
    for (const path of [
      "/api/v1/users/self",
      "/api/v1/courses?per_page=50",
      "/api/v1/courses/1101/assignments?include[]=submission",
      "/api/v1/courses/1101/pages?include[]=body",
      "/api/v1/calendar_events?type=event&context_codes[]=course_1101",
    ]) {
      await t.fetch(`${origin}${path}`, { method: "GET" });
    }
    expect(t.sent).toHaveLength(5);
    expect(t.sent.every((s) => s.init.method === "GET" && s.init.redirect === "error")).toBe(true);
    expect(CANVAS_READ_ENDPOINTS).toHaveLength(5);
  });
});

describe("live client with the owner's token", () => {
  const json = (body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json", ...headers },
    });

  function live(responses: Response[]) {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const c = new LiveCanvasClient({
      origin,
      fetch: async (url, init) => {
        calls.push({ url, init });
        const r = responses.shift();
        if (!r) throw new Error("no response queued");
        return r;
      },
      tokens: staticCanvasToken("4242~SyntheticCanvasTokenForTests0123456789"),
    });
    return { c, calls };
  }

  it("reads the profile, pages with bodies, and calendar events for up to 10 courses", async () => {
    const { c, calls } = live([json({ id: 4242 }), json([]), json([])]);
    await c.getProfile();
    await c.listPages("1101");
    await c.listCalendarEvents(["1101", "2210"], {
      start: "2026-10-21T00:00:00.000Z",
      end: "2027-05-03T00:00:00.000Z",
    });
    expect(new URL(calls[0]!.url).pathname).toBe("/api/v1/users/self");
    const pages = new URL(calls[1]!.url);
    expect(pages.pathname).toBe("/api/v1/courses/1101/pages");
    expect(pages.searchParams.getAll("include[]")).toEqual(["body"]);
    const events = new URL(calls[2]!.url);
    expect(events.searchParams.get("type")).toBe("event");
    expect(events.searchParams.getAll("context_codes[]")).toEqual(["course_1101", "course_2210"]);
    for (const call of calls) {
      expect(call.url).not.toContain("SyntheticCanvasToken");
      expect(new Headers(call.init.headers).get("authorization")).toBe(
        "Bearer 4242~SyntheticCanvasTokenForTests0123456789",
      );
    }
    await expect(c.listCalendarEvents([], { start: "a", end: "b" })).rejects.toMatchObject({
      code: "canvas_invalid_context_codes",
    });
    await expect(
      c.listCalendarEvents(
        Array.from({ length: 11 }, (_, i) => String(i)),
        {
          start: "a",
          end: "b",
        },
      ),
    ).rejects.toMatchObject({ code: "canvas_invalid_context_codes" });
  });

  it("a rejected personal token is an auth error after one request (no refresh exists)", async () => {
    const { c, calls } = live([new Response("{}", { status: 401 })]);
    await expect(c.listCourses()).rejects.toMatchObject({
      kind: "auth",
      code: "canvas_token_rejected",
    });
    expect(calls).toHaveLength(1);
  });
});
