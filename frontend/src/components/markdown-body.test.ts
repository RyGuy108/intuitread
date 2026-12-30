import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MarkdownBody } from "./markdown-body";

const html = (text: string) => renderToStaticMarkup(createElement(MarkdownBody, { text }));

describe("pictures in an answer or a note", () => {
  it("are links, so that nothing is loaded from another website", () => {
    const drawn = html("See ![the figure](https://evil.example/a.png?d=secret) here.");
    expect(drawn).not.toContain("<img");
    expect(drawn).toContain('<a href="https://evil.example/a.png?d=secret" target="_blank" rel="noreferrer">the figure</a>');
    expect(html("![a][b]\n\n[b]: https://evil.example/b.png")).not.toContain("<img");
  });

  it("have no address that runs a script", () => {
    expect(html("![x](javascript:alert(1))")).not.toContain("javascript:");
    expect(html("[x](javascript:alert(1)) <img src=x onerror=alert(1)>")).not.toMatch(/javascript:|<img/);
  });

  it("leave equations as they were", () => {
    expect(html("so $x^2$ grows")).toContain('class="katex"');
  });
});
