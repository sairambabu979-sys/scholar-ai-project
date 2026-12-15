import { createElement as h, Fragment, type ReactNode } from "react";

/**
 * Renders untrusted Markdown (model output and the student's own edits) as React elements:
 * headings, paragraphs, nested lists, block quotes, code, rules, bold, italic and links.
 * All text goes through React, which escapes it, so HTML in the input stays visible text.
 * Images are never loaded and links are not clickable: both show their text and address.
 */
export function Markdown({ text }: { text: string }): ReactNode {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n");
  return h(Fragment, null, ...blocks(lines, 0));
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}(#{1,6}) +(.+?)(?: +#+)? *$/;
const RULE = /^ {0,3}([-*_])(?: *\1){2,} *$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const ITEM = /^( *)([-*+]|\d{1,9}[.)]) +(.*)$/;
// Deeper quotes or lists are shown as plain text, so hostile input cannot exhaust the stack.
const MAX_DEPTH = 8;

const startsBlock = (line: string) =>
  FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || ITEM.test(line);
const indentOf = (line: string) => line.length - line.trimStart().length;

function blocks(lines: string[], depth: number): ReactNode[] {
  if (depth > MAX_DEPTH) return [h("p", null, lines.join("\n").trim())];
  const out: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const fence = FENCE.exec(line);
    const heading = HEADING.exec(line);
    if (!line.trim()) {
      i++;
    } else if (fence) {
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i]!.trimStart().startsWith(fence[1]!); i++) {
        code.push(lines[i]!);
      }
      i++; // the closing fence (an unclosed block runs to the end)
      out.push(h("pre", null, h("code", null, code.join("\n"))));
    } else if (heading) {
      out.push(h(`h${Math.min(heading[1]!.length + 3, 6)}`, null, ...inline(heading[2]!)));
      i++;
    } else if (RULE.test(line)) {
      out.push(h("hr", null));
      i++;
    } else if (QUOTE.test(line)) {
      const quoted: string[] = [];
      for (; i < lines.length && QUOTE.test(lines[i]!); i++) {
        quoted.push(QUOTE.exec(lines[i]!)![1]!);
      }
      out.push(h("blockquote", null, ...blocks(quoted, depth + 1)));
    } else if (ITEM.test(line)) {
      i = list(lines, i, depth, out);
    } else {
      const para: string[] = [];
      for (; i < lines.length && lines[i]!.trim() && !startsBlock(lines[i]!); i++) {
        para.push(lines[i]!.trim());
      }
      out.push(h("p", null, ...inline(para.join("\n"))));
    }
  }
  return out;
}

/** Parses one list starting at `start`, pushes it to `out` and returns the next line index. */
function list(lines: string[], start: number, depth: number, out: ReactNode[]): number {
  const first = ITEM.exec(lines[start]!)!;
  const indent = first[1]!.length;
  const ordered = /\d/.test(first[2]!);
  const sibling = (line: string | undefined) => {
    const m = line === undefined ? null : ITEM.exec(line);
    return m && m[1]!.length === indent && /\d/.test(m[2]!) === ordered ? m : null;
  };
  const items: ReactNode[] = [];
  let i = start;
  for (let m = sibling(lines[i]); m; m = sibling(lines[i])) {
    const body = [m[3]!];
    for (i++; i < lines.length; i++) {
      const next = lines[i]!;
      if (!next.trim()) {
        let j = i;
        while (j < lines.length && !lines[j]!.trim()) j++;
        if (j < lines.length && indentOf(lines[j]!) > indent) {
          body.push(...lines.slice(i, j)); // blank lines inside the item
          i = j - 1;
          continue;
        }
        if (sibling(lines[j])) i = j; // blank lines between items keep one list
        break;
      }
      if (indentOf(next) <= indent && startsBlock(next)) break;
      body.push(next); // nested content, or the item's text wrapped onto the next line
    }
    items.push(h("li", null, ...blocks(dedent(body), depth + 1)));
  }
  const from = ordered ? Number.parseInt(first[2]!, 10) : 1;
  out.push(h(ordered ? "ol" : "ul", from === 1 ? null : { start: from }, ...items));
  return i;
}

function dedent([first, ...rest]: string[]): string[] {
  const cut = Math.min(...rest.filter((l) => l.trim()).map(indentOf));
  return [first!, ...rest.map((l) => l.slice(Math.min(cut, indentOf(l))))];
}

// One alternative per inline form, tried left to right; the bounded repeats keep matching
// linear on long or hostile lines. Each part carries the `u` flag so it is checked in the
// mode the combined expression runs in.
const INLINE = new RegExp(
  [
    /\\([!-/:-@[-`{-~])/u.source, // 1: backslash escape
    /(?<ticks>`{1,3})([^`\n](?:[^\n]{0,1000}?[^`\n])?)\k<ticks>(?!`)/u.source, // 2-3: code span
    /\*\*(?=\S)([^\n]{0,500}?\S)\*\*/u.source, // 4: bold
    /\*(?=[^\s*])([^\n]{0,500}?[^\s*])\*/u.source, // 5: italic
    /(?<![\p{L}\p{N}_])_(?=[^\s_])([^\n]{0,500}?[^\s_])_(?![\p{L}\p{N}_])/u.source, // 6: italic
    /!?\[([^\]\n]{1,500})\]\( *<?([^\s)>]{1,2000})>?(?: +"[^"\n]*")? *\)/u.source, // 7-8: link, image
  ].join("|"),
  "gu",
);

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const [, escaped, , code, bold, star, underscore, label, url] = m;
    if (escaped !== undefined) out.push(escaped);
    else if (code !== undefined) out.push(h("code", null, code));
    else if (bold !== undefined) out.push(h("strong", null, ...inline(bold)));
    else if (star !== undefined || underscore !== undefined) {
      out.push(h("em", null, ...inline((star ?? underscore)!)));
    } else out.push(...inline(label!), ` (${url})`);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
