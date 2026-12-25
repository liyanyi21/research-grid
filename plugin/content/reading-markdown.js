/* Local Markdown preview for ResearchGrid reading notes. AGPL-3.0-or-later. */
(function (root) {
  "use strict";

  const excerptPrefix = "researchgrid:excerpt/";
  function marker(id) {
    if (typeof id !== "string" || !id) throw new Error("摘录缺少标识。");
    const key = encodeURIComponent(id).replace(/[()]/g, ch => ch === "(" ? "%28" : "%29");
    return `[摘录](${excerptPrefix}${key})`;
  }

  function render(doc, markdown, { excerpts = [], renderExcerpt } = {}) {
    const cards = new Map(excerpts.map(card => [card.id, card]));
    function element(tag, text) {
      const node = doc.createElement(tag);
      if (text !== undefined) node.textContent = text;
      return node;
    }
    function excerpt(url, inline) {
      let id;
      try { id = decodeURIComponent(url.slice(excerptPrefix.length)); }
      catch (_) { /* Manually edited Markdown can contain an incomplete escape. */ }
      const card = cards.get(id);
      if (!card) {
        const missing = element("span", "找不到这条摘录");
        missing.className = "rg-note-missing-excerpt";
        return missing;
      }
      if (renderExcerpt) return renderExcerpt(card, { inline });
      const page = card.pageLabel || (Number.isSafeInteger(card.pageIndex) ? String(card.pageIndex + 1) : "");
      return element(inline ? "span" : "blockquote", card.text + (page ? `（第 ${page} 页）` : ""));
    }

    function inline(target, line) {
      // Locate matching code-span delimiters once so large pasted notes with
      // many unmatched backticks can be processed without rescanning each tail.
      const nextTick = new Map(), lastTick = new Map();
      for (const run of line.matchAll(/`+/g)) {
        const previous = lastTick.get(run[0].length);
        if (previous !== undefined) nextTick.set(previous, run.index);
        lastTick.set(run[0].length, run.index);
      }
      const stack = [{ node: target }];
      const current = () => stack[stack.length - 1].node;
      const tokens = /\\([!"#$%&'()*+,./:;<=>?@[\]\\^`_{|}~\-])|!?(?:\[([^\[\]\n]*)\]\(([^()\s<>]+)\))|`+|\*+|_+/g;
      let from = 0, token;
      while ((token = tokens.exec(line))) {
        const raw = token[0];
        if (token.index > from) current().append(line.slice(from, token.index));
        from = tokens.lastIndex;
        if (token[1]) {
          current().append(token[1]);
        } else if (token[3]) {
          // External links and images remain text. Previewing a note performs
          // no network requests or navigation from the privileged Zotero pane.
          current().append(raw[0] !== "!" && token[3].startsWith(excerptPrefix)
            ? excerpt(token[3], true) : raw);
        } else if (raw[0] === "`") {
          const end = nextTick.get(token.index);
          if (end === undefined) current().append(raw);
          else {
            let content = line.slice(from, end);
            if (/^ .+ $/.test(content) && /\S/.test(content)) content = content.slice(1, -1);
            current().append(element("code", content));
            from = tokens.lastIndex = end + raw.length;
          }
        } else {
          const char = raw[0], before = line[token.index - 1] || "", after = line[from] || "";
          if (raw.length > 3 || (char === "_" && /[\p{L}\d]/u.test(before) && /[\p{L}\d]/u.test(after))) {
            current().append(raw); continue;
          }
          let count = raw.length;
          if (before && !/\s/.test(before)) {
            while (stack.length > 1) {
              const top = stack[stack.length - 1];
              if (top.mark[0] !== char || top.mark.length > count) break;
              stack.pop();
              count -= top.mark.length;
              const wrapper = element(top.mark.length === 2 ? "strong" : "em");
              wrapper.append(top.node);
              current().append(wrapper);
            }
          }
          if (count && after && !/\s/.test(after)) {
            while (count > 0) {
              const size = Math.min(2, count);
              stack.push({ mark: char.repeat(size), node: doc.createDocumentFragment() });
              count -= size;
            }
          } else if (count) current().append(char.repeat(count));
        }
      }
      if (from < line.length) current().append(line.slice(from));
      // Unclosed delimiters and their fragments are already in source order.
      for (let i = 1; i < stack.length; i++) target.append(stack[i].mark, stack[i].node);
    }

    function appendLines(parent, lines) {
      lines.forEach((line, index) => {
        if (index) parent.append(element("br"));
        inline(parent, line);
      });
    }
    const heading = /^ {0,3}(#{1,6})(?:\s+(.*)|$)/;
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/;
    const rule = /^ {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/;
    const item = /^( {0,3})([-*+]|\d{1,9}[.)])[ \t]+(.*)$/;
    const quote = /^ {0,3}> ?(.*)$/;
    const reference = /^\s*\[[^\[\]\n]*\]\((researchgrid:excerpt\/[^()\s<>]+)\)\s*$/;
    function blocks(lines, depth = 0) {
      const fragment = doc.createDocumentFragment();
      let i = 0;
      while (i < lines.length) {
        const line = lines[i++];
        if (!line.trim()) continue;
        const start = line.match(fence);
        if (start) {
          const codeLines = [];
          const terminator = new RegExp("^ {0,3}" + start[1][0] + "{" + start[1].length + ",}\\s*$");
          while (i < lines.length && !terminator.test(lines[i])) codeLines.push(lines[i++]);
          if (i < lines.length) i++;
          const pre = element("pre");
          pre.append(element("code", codeLines.join("\n")));
          fragment.append(pre); continue;
        }
        const header = line.match(heading);
        if (header) {
          const node = element("h" + header[1].length);
          inline(node, (header[2] || "").replace(/(?:^|\s+)#+\s*$/, ""));
          fragment.append(node); continue;
        }
        if (rule.test(line)) { fragment.append(element("hr")); continue; }
        const ref = line.match(reference);
        if (ref) { fragment.append(excerpt(ref[1], false)); continue; }
        const quoted = line.match(quote);
        if (quoted) {
          const quotedLines = [quoted[1]];
          while (i < lines.length && quote.test(lines[i])) quotedLines.push(lines[i++].match(quote)[1]);
          const node = element("blockquote");
          if (depth < 12) node.append(blocks(quotedLines, depth + 1));
          else appendLines(node, quotedLines);
          fragment.append(node); continue;
        }
        const first = line.match(item);
        if (first) {
          const ordered = /^\d/.test(first[2]);
          const node = element(ordered ? "ol" : "ul");
          if (ordered && parseInt(first[2], 10) !== 1) node.setAttribute("start", String(parseInt(first[2], 10)));
          let entry = first;
          while (entry) {
            const li = element("li");
            inline(li, entry[3]);
            node.append(li);
            const next = i < lines.length && !rule.test(lines[i]) && lines[i].match(item);
            if (!next || /^\d/.test(next[2]) !== ordered) break;
            entry = next; i++;
          }
          fragment.append(node); continue;
        }
        const body = [line];
        while (i < lines.length && lines[i].trim() &&
          ![heading, fence, rule, quote, item, reference].some(pattern => pattern.test(lines[i]))) body.push(lines[i++]);
        const p = element("p");
        appendLines(p, body); fragment.append(p);
      }
      return fragment;
    }
    return blocks(String(markdown ?? "").replace(/\r\n?/g, "\n").split("\n"));
  }

  const api = { marker, render };
  root.RGReadingMarkdown = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis);
