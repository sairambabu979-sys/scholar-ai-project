import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "../../apps/web/src/components/markdown.ts";

const render = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }));

describe("Markdown (artifacts and study explanations)", () => {
  it("renders the block and inline forms models write", () => {
    const html = render(
      [
        "# Title",
        "",
        "Some **bold**, *italic*, _also italic_ and `code`.",
        "Second line.",
        "",
        "- one",
        "- two",
        "  - nested",
        "",
        "3. three",
        "",
        "4. four",
        "",
        "> quoted **text**",
        "",
        "---",
        "",
        "```js",
        "if (a < b) run();",
        "```",
        "### Deep",
      ].join("\n"),
    );
    expect(html).toBe(
      [
        "<h4>Title</h4>",
        "<p>Some <strong>bold</strong>, <em>italic</em>, <em>also italic</em> and <code>code</code>.\nSecond line.</p>",
        "<ul><li><p>one</p></li><li><p>two</p><ul><li><p>nested</p></li></ul></li></ul>",
        '<ol start="3"><li><p>three</p></li><li><p>four</p></li></ol>',
        "<blockquote><p>quoted <strong>text</strong></p></blockquote>",
        "<hr/>",
        "<pre><code>if (a &lt; b) run();</code></pre>",
        "<h6>Deep</h6>",
      ].join(""),
    );
  });

  it("keeps HTML as visible text and never loads images or makes links", () => {
    const html = render(
      '<script>alert(1)</script> <img src=x onerror="alert(1)">\n\n' +
        "![chart](https://tracker.example/p.png) see [the page](javascript:steal) now",
    );
    expect(html).not.toMatch(/<(script|img|a|iframe)\b/i);
    expect(html).not.toContain("href=");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain(
      "chart (https://tracker.example/p.png) see the page (javascript:steal) now",
    );
  });

  it("leaves ordinary punctuation alone", () => {
    expect(render("snake_case_name, 2 * 3 * 4 and \\*not italic\\*")).toBe(
      "<p>snake_case_name, 2 * 3 * 4 and *not italic*</p>",
    );
  });

  it("stays fast and bounded on hostile input", () => {
    const hostile = [
      ">".repeat(20_000) + " deep",
      "`".repeat(40_000),
      "*a ".repeat(13_000),
      "_a ".repeat(13_000),
      "[".repeat(40_000),
      "- x\n".repeat(10_000),
      Array.from({ length: 300 }, (_, i) => `${" ".repeat(i * 2)}- level ${i}`).join("\n"),
    ];
    for (const text of hostile) {
      const before = process.cpuUsage();
      expect(() => render(text)).not.toThrow();
      const { user, system } = process.cpuUsage(before);
      // CPU time rather than wall time, so a busy machine cannot fail the check.
      expect((user + system) / 1000).toBeLessThan(2_000);
    }
  });
});
