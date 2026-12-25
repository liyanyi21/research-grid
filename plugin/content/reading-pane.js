/* Per-paper reading notes and collected quotations in the project matrix. AGPL-3.0-or-later. */
(() => {
  "use strict";

  function clipboardLink(transfer) {
    const plain = transfer?.getData("text/plain") || "";
    const rich = transfer?.getData("text/html") || "";
    // Read the one PDF link from Zotero's formatted copy, without inserting clipboard HTML.
    const urls = new Set();
    for (const format of [plain, rich.replace(/&amp;/g, "&")]) {
      for (const match of format.matchAll(/zotero:\/\/open-pdf\/(?:library|groups\/\d+)\/items\/[A-Z0-9]+\?[^\s"'<>\])]+/gi)) urls.add(match[0]);
    }
    return urls.size === 1 ? [...urls][0] : "";
  }

  class ReadingPane {
    constructor({ h, repo, canWrite, write, writeMarkdown, copy, notify, settled, document, confirm, beforeOpen }) {
      Object.assign(this, { h, repo, canWrite, write, writeMarkdown, copy, notify, settled, document, confirm, beforeOpen });
      this.pane = document.getElementById("paperReadingPane");
      this.drafts = new Map();
      this.pane.addEventListener("keydown", event => {
        if (!this.current || event.isComposing) return;
        if ((event.ctrlKey || event.metaKey) && event.key?.toLowerCase() === "s" && this.current.tab === "body") {
          event.preventDefault(); void this.saveBody();
        } else if (event.key === "Escape") {
          event.preventDefault(); this.close({ restoreFocus: true });
        }
      });
    }
    identity(row) { return JSON.stringify([row.libraryID, row.key]); }
    button(label, action, attrs = {}) {
      return this.h("button", { type: "button", ...attrs, onclick: async event => {
        try { await action(event); } catch (error) { this.notify(error.message || String(error)); }
      } }, label);
    }
    toggle(row) {
      return this.button("文献笔记", event => this.open(row, event.currentTarget), {
        class: "rg-reading-toggle", "data-note-paper": this.identity(row),
        "aria-controls": this.pane.id, "aria-expanded": String(this.current?.key === this.identity(row)),
        title: "打开这篇文献的阅读笔记和原文摘录",
      });
    }
    syncTriggers() {
      for (const button of this.document.querySelectorAll(".rg-reading-toggle")) {
        button.setAttribute("aria-expanded", String(button.dataset.notePaper === this.current?.key));
      }
    }
    isOpen() { return !!this.current; }
    writable(row) { return !!row.editable && !row.excerptError; }
    bodyWritable(row) { return this.writable(row) && !row.readingMarkdownError; }
    hasChanges(view) { return view.text !== view.base || this.dirtyForm(view.form); }
    hasDrafts() { return [...this.drafts.values()].some(view => this.hasChanges(view)); }
    dirtyForm(form) {
      if (!form) return false;
      if (form.mode === "comment") return form.value !== form.original;
      if (form.mode === "pick") return form.keys.size > 0;
      return !!(form.text || form.page);
    }
    async open(row, trigger) {
      if (this.current?.busy || (this.beforeOpen && await this.beforeOpen(row) === false)) return false;
      const key = this.identity(row);
      if (this.current?.key !== key) {
        this.close();
        let view = this.drafts.get(key);
        if (!view) {
          const text = row.readingMarkdown || "";
          view = { key, row, base: text, text, editing: !text && this.bodyWritable(row), tab: "body", form: null,
            start: text.length, end: text.length, busy: false, error: "", scrolls: {} };
          this.drafts.set(key, view);
        }
        this.current = view;
      }
      this.rememberCaret();
      this.trigger = trigger;
      this.adopt(row);
      this.pane.hidden = false;
      this.render(this.current.scrolls[this.current.tab] || 0);
      this.syncTriggers();
      if (this.pane.querySelector("#rg-reading-editor")) this.focusEditor();
      else this.pane.querySelector(".rg-reading-close")?.focus({ preventScroll: true });
      return true;
    }
    close({ restoreFocus = false } = {}) {
      const view = this.current;
      if (!view) return true;
      if (view.busy) return false;
      this.rememberCaret();
      view.scrolls[view.tab] = this.pane.querySelector(".rg-reading-content")?.scrollTop || 0;
      if (!this.hasChanges(view)) this.drafts.delete(view.key);
      else this.notify("草稿已保留在本窗口，重新打开这篇文献可继续编辑。");
      this.current = null;
      this.pane.hidden = true;
      this.pane.replaceChildren();
      this.syncTriggers();
      if (restoreFocus) {
        const trigger = this.trigger?.isConnected ? this.trigger : [...this.document.querySelectorAll(".rg-reading-toggle")]
          .find(button => button.dataset.notePaper === view.key);
        trigger?.focus({ preventScroll: true });
      }
      this.settled();
      return true;
    }
    adopt(row) {
      const view = this.current, saved = row.readingMarkdown || "";
      // Keep the expected original beside a dirty draft for compare-and-save.
      if (!row.readingMarkdownError && (view.text === view.base || view.text === saved)) {
        view.base = view.text = saved;
      }
      view.row = row;
    }
    refreshRows(rows) {
      const view = this.current;
      if (!view) return;
      const peers = rows.filter(row => this.identity(row) === view.key);
      const row = peers.find(row => row.projectID === view.row.projectID) || peers[0];
      if (row) this.refresh(row); else this.close();
    }
    refresh(row, force = false) {
      const view = this.current;
      if (!view || view.key !== this.identity(row)) return;
      this.adopt(row);
      if (force) { this.render(); return; }
      if (view.busy) return;
      const editor = this.pane.querySelector("#rg-reading-editor");
      if (this.bodyWritable(row) && view.tab === "body" && editor) {
        // Keep the native textarea, selection, IME and scroll alive through a matrix reload.
        if (editor.value !== view.text) editor.value = view.text;
        this.syncBody();
        this.syncExcerptCount();
      } else if (this.writable(row) && view.tab === "excerpts" && ["paste", "comment"].includes(view.form?.mode)) {
        this.syncExcerptCount();
      } else {
        this.render();
      }
    }
    rememberCaret(editor = this.pane.querySelector("#rg-reading-editor")) {
      if (!editor || !this.current || !Number.isInteger(editor.selectionStart)) return;
      this.current.start = editor.selectionStart;
      this.current.end = editor.selectionEnd;
    }
    focusEditor() {
      const view = this.current, editor = this.pane.querySelector("#rg-reading-editor");
      if (!view || !editor) return;
      editor.focus({ preventScroll: true });
      editor.setSelectionRange?.(view.start, view.end);
    }
    syncExcerptCount() {
      const view = this.current;
      const tab = this.pane.querySelector("#rg-reading-excerpts-tab");
      if (tab) tab.textContent = `原文摘录（${view.row.excerpts?.length || 0}）`;
      const insert = this.pane.querySelector("#rg-reading-insert");
      if (insert) insert.disabled = !view.row.excerpts?.length;
    }
    changeTab(tab) {
      if (this.current.busy) return;
      this.rememberCaret();
      this.current.scrolls[this.current.tab] = this.pane.querySelector(".rg-reading-content")?.scrollTop || 0;
      this.current.tab = tab;
      this.render(this.current.scrolls[tab] || 0);
    }
    render(scroll = this.pane.querySelector(".rg-reading-content")?.scrollTop || 0) {
      const view = this.current;
      if (!view) return;
      const row = view.row, h = this.h;
      const toolbar = h("div", { class: "rg-reading-titlebar" }, h("h2", {}, "文献笔记"),
        this.button("×", () => this.close({ restoreFocus: true }),
          { class: "icon rg-reading-close", "aria-label": "关闭文献笔记", disabled: view.busy }));
      const tabs = h("div", { class: "rg-reading-tabs", role: "group", "aria-label": "笔记内容" },
        this.button("笔记正文", () => this.changeTab("body"), { "aria-pressed": String(view.tab === "body"), disabled: view.busy }),
        this.button(`原文摘录（${row.excerpts?.length || 0}）`, () => this.changeTab("excerpts"),
          { id: "rg-reading-excerpts-tab", "aria-pressed": String(view.tab === "excerpts"), disabled: view.busy }));
      const body = h("div", { class: "rg-reading-content" });
      if (view.tab === "body") body.append(...this.body(row, view));
      else body.append(...this.content(row, view));
      this.pane.replaceChildren(h("header", { class: "rg-reading-header" }, toolbar, h("p", { class: "rg-reading-paper" }, row.title), tabs), body);
      body.scrollTop = scroll;
      this.syncBody();
    }
    body(row, view) {
      const h = this.h;
      const writable = this.bodyWritable(row), editing = view.editing && writable;
      const editMode = value => {
        this.rememberCaret();
        view.editing = value;
        this.render();
        if (value) this.focusEditor();
      };
      const commands = h("div", { class: "rg-note-actions" },
        writable ? this.button("编辑", () => editMode(true), { "aria-pressed": String(editing) }) : null,
        writable ? this.button("预览", () => editMode(false), { "aria-pressed": String(!editing) }) : null,
        writable ? this.button("保存笔记", () => this.saveBody(), { id: "rg-reading-save", class: "primary",
          title: "保存笔记（⌘ / Ctrl + S）" }) : null,
        writable ? this.button("撤销草稿", () => {
          if (!this.confirm("放弃正文草稿，恢复已保存的正文？")) return;
          view.text = view.base = view.row.readingMarkdown || "";
          view.error = ""; this.render();
        }, { id: "rg-reading-discard", hidden: true }) : null,
        h("small", { id: "rg-reading-status", role: "status" }));
      const nodes = [commands];
      if (row.readingMarkdownError || row.excerptError || view.error) nodes.push(h("p", { class: "error", role: "alert" }, row.readingMarkdownError || row.excerptError || view.error));
      nodes.push(h("div", { id: "rg-reading-conflict", hidden: true },
        h("span", {}, "其他窗口已保存新正文。你的草稿仍在此处。"),
        this.button("查看已保存正文", () => {
          const details = this.pane.querySelector("#rg-reading-other");
          details.hidden = !details.hidden;
        }), this.button("采用已保存正文", () => {
          if (!this.confirm("放弃这份正文草稿，载入其他窗口已保存的版本？")) return;
          view.text = view.base = view.row.readingMarkdown || "";
          view.error = ""; this.render();
        }), h("pre", { id: "rg-reading-other", hidden: true })));
      if (!editing) {
        const preview = h("div", { class: "rg-markdown-preview" });
        if (view.text) preview.append(RGReadingMarkdown.render(this.document, view.text, {
          excerpts: row.excerpts || [], renderExcerpt: (card, { inline }) => inline
            ? this.inlineCitation(row, card) : this.card(row, view, card, true),
        }));
        else preview.append(h("p", { class: "hint" }, writable ? "点击「编辑」写下第一段笔记。" : "尚无笔记正文。"));
        nodes.push(preview);
        return nodes;
      }
      const editor = h("textarea", { id: "rg-reading-editor", "aria-label": "Markdown 笔记正文",
        placeholder: "# 阅读笔记\n\n写下你的想法，或插入原文摘录…",
        oninput: e => { view.text = e.target.value; this.rememberCaret(e.target); this.syncBody(); },
        onselect: e => this.rememberCaret(e.target), onblur: e => this.rememberCaret(e.target) });
      editor.value = view.text;
      const format = h("div", { class: "rg-note-format", role: "group", "aria-label": "Markdown 工具" },
        this.button("标题", () => this.format("## ")), this.button("列表", () => this.format("- ")),
        this.button("加粗", () => this.format("**")), this.button("插入摘录", () => this.changeTab("excerpts"),
          { id: "rg-reading-insert", disabled: !row.excerpts?.length }));
      nodes.push(format, editor);
      return nodes;
    }
    syncBody() {
      const view = this.current, status = this.pane.querySelector("#rg-reading-status");
      if (!status || !view) return;
      const saved = view.row.readingMarkdown || "", dirty = view.text !== view.base;
      const conflict = dirty && view.base !== saved;
      status.textContent = view.busy ? "正在保存…" : dirty ? "未保存" : view.base ? "已保存" : "";
      const save = this.pane.querySelector("#rg-reading-save");
      if (save) save.disabled = !dirty || view.busy;
      const discard = this.pane.querySelector("#rg-reading-discard");
      if (discard) discard.hidden = !dirty || conflict;
      const notice = this.pane.querySelector("#rg-reading-conflict");
      notice.hidden = !conflict;
      if (conflict && notice.querySelector("pre").textContent !== saved) notice.querySelector("pre").textContent = saved;
    }
    format(token) {
      const view = this.current, editor = this.pane.querySelector("#rg-reading-editor");
      if (!editor || view.busy) return;
      this.rememberCaret(editor);
      let start = view.start, end = view.end;
      const text = view.text;
      let replacement;
      if (token === "**") {
        replacement = token + text.slice(start, end) + token;
        view.start = start + 2; view.end = end + 2;
      } else {
        start = start > 0 ? text.lastIndexOf("\n", start - 1) + 1 : 0;
        replacement = token + text.slice(start, end).replace(/\n(?!$)/g, "\n" + token);
        const added = replacement.length - (end - start);
        view.start = start + token.length; view.end = end + added;
        if (editor.selectionStart === editor.selectionEnd) view.start = view.end;
      }
      view.text = text.slice(0, start) + replacement + text.slice(end);
      editor.value = view.text;
      this.focusEditor(); this.syncBody();
    }
    insert(row, view, card) {
      if (view.busy || !this.bodyWritable(row)) return;
      const token = RGReadingMarkdown.marker(card.id);
      const start = Math.min(view.start, view.text.length), end = Math.min(view.end, view.text.length);
      view.text = view.text.slice(0, start) + token + view.text.slice(end);
      view.start = view.end = start + token.length;
      view.scrolls.excerpts = this.pane.querySelector(".rg-reading-content")?.scrollTop || 0;
      view.tab = "body"; view.editing = true;
      this.render(0); this.focusEditor();
    }
    async saveBody() {
      const view = this.current;
      if (!view || view.busy || !this.bodyWritable(view.row) || view.text === view.base || !this.canWrite()) return;
      let expected = view.base;
      const saved = view.row.readingMarkdown || "";
      if (saved !== expected) {
        if (!this.confirm("其他窗口已更新正文。确认用当前草稿替换已保存的正文？")) return;
        expected = saved;
      }
      const text = view.text;
      view.error = ""; view.busy = true;
      this.lockControls(); this.syncBody();
      try {
        const value = await this.writeMarkdown(view.row, text, expected);
        view.base = view.text = value;
        view.row.readingMarkdown = value;
        this.notify("已保存文献笔记");
      } catch (error) {
        view.error = error.message || String(error);
      } finally {
        view.busy = false;
        this.render();
        if (view.editing) this.focusEditor();
        this.settled();
      }
    }
    lockControls() {
      for (const control of this.pane.querySelectorAll("button, textarea, input, select")) control.disabled = true;
    }
    edit(row, view, form) {
      view.form = form;
      this.render();
      if (form) this.pane.querySelector(".rg-excerpt-form textarea, .rg-excerpt-form input:not(:disabled)")?.focus({ preventScroll: true });
      else this.settled();
    }
    async commit(row, view, save, message) {
      if (view.busy || !this.canWrite() || !this.writable(view.row)) return;
      view.busy = true;
      view.error = "";
      this.lockControls();
      try {
        await this.write(row, save);
        view.form = null;
        this.notify(message);
      } catch (error) {
        view.error = error.message || String(error);
      } finally {
        view.busy = false;
        this.render(); this.settled();
      }
    }
    content(row, view) {
      const h = this.h, cards = row.excerpts || [];
      const writable = this.writable(row);
      const begin = form => { view.error = ""; this.edit(row, view, form); };
      const actions = h("div", { class: "rg-excerpt-head" },
        writable && !view.form ? this.button("从本篇高亮选择", () => begin({ mode: "pick", keys: new Set() })) : null,
        writable && !view.form ? this.button("粘贴原句", () => begin({ mode: "paste", text: "", page: "", url: "", attachmentKey: row.attachmentKey || "" })) : null);
      const nodes = [actions];
      if (row.excerptError || view.error) nodes.push(h("p", { class: "error", role: "alert" }, row.excerptError || view.error));
      if (view.form?.mode === "pick" && writable) nodes.push(this.picker(row, view));
      if (view.form?.mode === "paste" && writable) nodes.push(this.paste(row, view));
      if (!cards.length && !view.form && !row.excerptError) nodes.push(h("p", { class: "hint" },
        "尚无摘录。在 PDF 中选中原句，点「加入研矩摘录」，或从本篇已有高亮中选择。"));
      for (const card of cards) nodes.push(this.card(row, view, card));
      if (view.form?.mode === "comment" && !cards.some(card => card.id === view.form.id)) {
        nodes.push(h("p", { class: "error" }, "这条摘录已被移除，你仍可复制批注草稿。"), this.comment(row, view, true));
      }
      return nodes;
    }
    location(row, card) {
      const file = row.excerptPDFs?.length > 1 && row.excerptPDFs.find(pdf => pdf.key === card.attachmentKey);
      const page = card.pageLabel || (Number.isInteger(card.pageIndex) ? String(card.pageIndex + 1) : "");
      return [file?.title, page ? `第 ${page} 页` : ""].filter(Boolean).join(" · ");
    }
    inlineCitation(row, card) {
      const location = this.location(row, card);
      return card.attachmentKey ? this.button(`“${card.text}”${location ? " · " + location : ""}`, () => this.repo.openExcerpt(row, card),
        { class: "rg-inline-citation", title: "跳回原文" }) : this.h("q", {}, card.text);
    }
    card(row, view, card, embedded = false) {
      const h = this.h, writable = this.writable(row) && !view.form && !embedded;
      const where = this.location(row, card);
      const editing = !embedded && view.form?.mode === "comment" && view.form.id === card.id && this.writable(row);
      const buttons = h("div", { class: "rg-excerpt-actions" },
        writable && this.bodyWritable(row) ? this.button("插入正文", () => this.insert(row, view, card)) : null,
        this.button("复制原句", async () => { await this.copy(card.text); this.notify("已复制原句"); }),
        card.attachmentKey ? this.button(where || card.annotationKey ? "跳回原文" : "打开附件", () => this.repo.openExcerpt(row, card)) : null,
        writable ? this.button(card.comment ? "编辑批注" : "写批注", () => {
          view.error = ""; this.edit(row, view, { mode: "comment", id: card.id, value: card.comment || "", original: card.comment || "" });
        }) : null,
        writable ? this.button("移除", () => {
          if (this.confirm("从这篇文献的共享摘录中移除这条原句和研矩批注？")) {
            return this.commit(row, view, () => this.repo.removeExcerpt(row, card), "已移除摘录");
          }
        }) : null);
      return h("article", { class: "rg-excerpt-card" }, where ? h("small", {}, where) : null,
        h("blockquote", {}, card.text), editing ? this.comment(row, view) :
          card.comment ? h("p", { class: "rg-excerpt-comment" }, h("strong", {}, "我的批注　"), card.comment) : null, buttons);
    }
    cancel(row, view) {
      return this.button("取消", () => { if (!view.busy) { view.error = ""; this.edit(row, view, null); } });
    }
    comment(row, view, removed = false) {
      const form = view.form;
      const input = this.h("textarea", { rows: 3, "aria-label": "我的摘录批注", oninput: e => { form.value = e.target.value; } });
      input.value = form.value;
      return this.h("div", { class: "rg-excerpt-form" }, input, this.h("div", { class: "rg-excerpt-actions" },
        this.button("保存批注", () => this.commit(row, view,
          () => this.repo.updateExcerptComment(row, form.id, form.value, form.original), "已保存摘录批注"), { disabled: removed, class: "primary" }), this.cancel(row, view)));
    }
    picker(row, view) {
      const h = this.h, form = view.form;
      const saved = new Set((row.excerpts || []).filter(card => card.annotationKey).map(card => card.annotationKey));
      const list = (row.annotations || []).filter(a => a.isPDF !== false && a.text?.trim() && ["highlight", "underline"].includes(a.type));
      const submit = this.button("收录所选", () => {
        const chosen = list.filter(a => form.keys.has(a.key) && !saved.has(a.key));
        if (chosen.length) return this.commit(row, view, () => this.repo.addAnnotationExcerpts(row, chosen), `已收录 ${chosen.length} 条原文`);
      }, { class: "primary", disabled: !list.some(a => form.keys.has(a.key) && !saved.has(a.key)) });
      const choices = list.map(a => {
        const exists = saved.has(a.key);
        const box = h("input", { type: "checkbox", disabled: exists, onchange: e => {
          if (e.target.checked) form.keys.add(a.key); else form.keys.delete(a.key);
          submit.disabled = !list.some(item => form.keys.has(item.key) && !saved.has(item.key));
        } });
        box.checked = exists || form.keys.has(a.key);
        const file = row.excerptPDFs?.length > 1 && row.excerptPDFs.find(pdf => pdf.key === a.attachmentKey);
        return h("label", {}, box, h("span", {}, h("small", {}, [file?.title, a.page ? `第 ${a.page} 页` : "", exists ? "已收录" : ""].filter(Boolean).join(" · ")), a.text));
      });
      return h("div", { class: "rg-excerpt-form" }, list.length ? h("div", { class: "rg-excerpt-options" }, choices)
        : h("p", { class: "hint" }, "本篇尚无可收录的文字高亮或下划线。"),
        h("div", { class: "rg-excerpt-actions" }, submit, this.cancel(row, view)));
    }
    paste(row, view) {
      const h = this.h, form = view.form;
      const submit = this.button("收录原句", () => {
        if (!form.text.trim()) return;
        if (form.page && (!/^\d+$/.test(form.page) || Number(form.page) < 1)) {
          view.error = "请填写从 1 开始的 PDF 页序。"; this.refresh(row, true); return;
        }
        return this.commit(row, view, () => this.repo.addManualExcerpt(row, {
          text: form.text, url: form.url, attachmentKey: form.attachmentKey, page: form.page ? Number(form.page) : undefined,
        }), "已收录原句");
      }, { class: "primary", disabled: !form.text.trim() });
      const files = row.excerptPDFs || [];
      const selector = h("select", { "aria-label": "所属 PDF", onchange: e => { form.attachmentKey = e.target.value; } },
        files.map(file => h("option", { value: file.key }, file.title)));
      selector.value = form.attachmentKey;
      const origin = h("small", { hidden: !form.url }, "已识别 Zotero 链接，将使用链接中的原文位置。");
      const page = h("input", { type: "number", min: 1, step: 1, "aria-label": "PDF 页序", oninput: e => { form.page = e.target.value; } });
      page.value = form.page;
      const syncOrigin = () => { origin.hidden = !form.url; selector.disabled = page.disabled = !!form.url; };
      syncOrigin();
      const input = h("textarea", { rows: 3, "aria-label": "粘贴原句", placeholder: "粘贴论文原文…",
        onpaste: e => { form.pastedLink = clipboardLink(e.clipboardData); },
        oninput: e => {
          form.text = e.target.value;
          form.url = form.pastedLink || clipboardLink({ getData: type => type === "text/plain" ? form.text : "" });
          delete form.pastedLink;
          syncOrigin();
          submit.disabled = !form.text.trim();
        } });
      input.value = form.text;
      return h("div", { class: "rg-excerpt-form" }, input, origin, h("div", { class: "rg-excerpt-actions" },
        files.length > 1 ? h("label", {}, "所属 PDF ", selector) : null,
        row.pdfURL && row.attachmentKey ? h("label", {}, "PDF 页序（选填） ", page) : null, submit, this.cancel(row, view)));
    }
  }
  globalThis.RGReadingPane = ReadingPane;
})();
