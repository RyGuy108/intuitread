/**
 * Word doesn't copy its lists as lists: each item is a paragraph that begins with its bullet or
 * number, and says in its style how deep it is. Here they become lists again.
 */
export function listsFromWord(html: string): string {
  if (!/mso-list:\s*l\d/i.test(html)) return html;
  const { body } = new DOMParser().parseFromString(html, "text/html");
  /** The lists that are open, the outermost first. */
  let open: Array<{ level: number; list: HTMLElement }> = [];
  for (const item of [...body.querySelectorAll<HTMLElement>("p, h1, h2, h3, h4, h5, h6")]) {
    const level = Number(/mso-list:\s*l\d+\s+level(\d+)/i.exec(item.getAttribute("style") ?? "")?.[1]);
    const marker = [...item.querySelectorAll("span")].find((span) => /mso-list:\s*ignore/i.test(span.getAttribute("style") ?? ""));
    // A numbered heading is a heading.
    if (!level || !marker || item.tagName !== "P") {
      open = [];
      continue;
    }
    const kind = /^\s*\(?(?:\d+|[a-z]|[ivxlc]+)[.)]/i.test(marker.textContent ?? "") ? "ol" : "ul";
    marker.remove();
    while (open.length && open.at(-1)!.level > level) open.pop();
    if (open.length && open[0].list.nextElementSibling !== item) open = [];
    if (open.at(-1)?.level !== level) {
      const list = body.ownerDocument.createElement(kind);
      const outer = open.at(-1)?.list.lastElementChild;
      if (outer) outer.append(list);
      else item.before(list);
      open.push({ level, list });
    }
    const entry = body.ownerDocument.createElement("li");
    open.at(-1)!.list.append(entry);
    const words = body.ownerDocument.createElement("p");
    words.append(...item.childNodes);
    entry.append(words);
    item.remove();
  }
  return body.innerHTML;
}
