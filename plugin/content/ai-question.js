/* ResearchGrid paper questions. AGPL-3.0-or-later. */
(function (root) {
  "use strict";

  class Manager {
    constructor({ document, getConfig, getSource, ask, openSettings, openOriginal, openCitation }) {
      this.getConfig = getConfig;
      this.getSource = getSource;
      this.ask = ask;
      this.openCitation = openCitation;
      this.threads = new Map();
      this.mode = "indexed";
      this.el = Object.fromEntries([
        "Pane", "Title", "Source", "Mode", "Original", "Provider", "Excerpt", "Text",
        "Log", "Form", "Status", "Error", "Input", "Send", "Stop", "Reset", "Close", "Settings", "Refresh", "Scope",
      ].map(name => [name, document.getElementById("paperQuestion" + name)]));
      const { Close, Stop, Reset, Form, Input, Mode, Settings, Refresh, Original } = this.el;
      Close.addEventListener("click", () => this.close());
      Stop.addEventListener("click", () => {
        if (this.operation?.kind !== "ask") return;
        this.abort();
        this.status("已停止。");
        this.renderLog();
        this.sync();
      });
      Reset.addEventListener("click", () => {
        if (!this.thread || this.operation) return;
        this.thread.turns = [];
        this.status("");
        this.error("");
        this.renderLog();
        this.sync();
        Input.focus();
      });
      Form.addEventListener("submit", event => { event.preventDefault(); void this.send(); });
      Input.addEventListener("input", () => {
        if (this.thread) this.thread.question = Input.value;
        this.sync();
      });
      Input.addEventListener("keydown", event => {
        if (!event.isComposing && event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          void this.send();
        }
      });
      Mode.addEventListener("change", () => {
        this.mode = Mode.value;
        void this.prepare();
      });
      Refresh.addEventListener("click", () => void this.prepare());
      Settings.addEventListener("click", () => this.run(openSettings));
      Original.addEventListener("click", () => this.run(() => openOriginal(this.row)));
    }
    async run(action, current = () => true) {
      try { await action(); }
      catch (error) { if (this.isOpen() && current()) this.error(error.message || "操作失败，请重试。"); }
    }
    isOpen() { return !this.el.Pane.hidden; }
    open(row, trigger) {
      const key = JSON.stringify([row.projectID, row.libraryID, row.key]);
      this.trigger = trigger;
      if (this.isOpen() && this.rowKey === key) {
        this.el.Input.focus();
        return;
      }
      if (this.rowKey !== key) {
        this.mode = "indexed";
        this.el.Scope.open = false;
      }
      this.rowKey = key;
      this.row = row;
      this.el.Mode.value = this.mode;
      this.el.Title.textContent = row.title;
      this.el.Original.textContent = row.attachmentID ? "打开原文" : "定位文献";
      this.el.Pane.hidden = false;
      this.el.Close.focus();
      return this.prepare();
    }
    close() {
      this.abort();
      this.el.Pane.hidden = true;
      if (this.trigger?.isConnected) this.trigger.focus();
    }
    abort() {
      const operation = this.operation;
      this.operation = null;
      operation?.controller.abort();
    }
    start(kind) {
      const operation = { kind, controller: new AbortController() };
      this.operation = operation;
      return operation;
    }
    status(message) { this.el.Status.textContent = message; }
    error(message) {
      this.el.Error.textContent = message;
      this.el.Error.hidden = !message;
    }
    sync() {
      const asking = this.operation?.kind === "ask";
      this.el.Mode.disabled = asking;
      this.el.Refresh.disabled = asking;
      this.el.Input.disabled = !this.thread || !this.config?.baseURL || !this.config?.model;
      this.el.Input.readOnly = asking;
      this.el.Send.disabled = !!this.operation || this.el.Input.disabled || !this.el.Input.value.trim();
      this.el.Stop.hidden = !asking;
      this.el.Reset.disabled = !!this.operation || !this.thread?.turns.length;
    }
    citationPages(source) {
      if (!Number.isSafeInteger(source?.attachment?.id) || source.attachment.id <= 0) return [];
      return (Array.isArray(source.pages) ? source.pages : []).filter(entry =>
        Number.isSafeInteger(entry?.page) && entry.page > 0 && typeof entry.text === "string" && entry.text.trim());
    }
    renderLog(pendingQuestion) {
      const log = this.el.Log;
      const row = this.row, source = this.source;
      const pages = this.citationPages(source);
      const message = (role, label, value) => {
        const document = log.ownerDocument;
        const article = document.createElement("article");
        article.className = "question-message " + role;
        const heading = document.createElement("h3"), body = document.createElement("p");
        heading.textContent = label;
        if (role === "assistant" && pages.length && typeof this.openCitation === "function") {
          for (const part of root.RGAI.parseQuestionCitations(value, pages)) {
            if (part.type === "page") {
              const button = document.createElement("button");
              button.type = "button";
              button.className = "question-citation";
              button.textContent = `PDF 第 ${part.page} 页`;
              button.title = `打开本地 PDF 的第 ${part.page} 页（文件页序）`;
              button.addEventListener("click", () => this.run(() => this.openCitation(row, source, part.page),
                () => this.row === row && this.source === source));
              body.append(button);
            } else body.append(document.createTextNode(part.text || ""));
          }
        } else body.textContent = value;
        article.append(heading, body);
        return article;
      };
      log.replaceChildren();
      for (const turn of this.thread?.turns || []) {
        log.append(message("user", "你", turn.question), message("assistant", "AI", turn.answer));
      }
      if (pendingQuestion) log.append(message("user", "你", pendingQuestion));
      log.scrollTop = log.scrollHeight;
    }
    async prepare() {
      this.abort();
      const operation = this.start("source");
      this.thread = this.source = this.config = null;
      this.el.Source.textContent = "正在准备本地论文文本…";
      this.el.Provider.textContent = "";
      this.el.Excerpt.hidden = true;
      this.el.Excerpt.open = false;
      this.el.Text.textContent = "";
      this.el.Input.value = "";
      this.status("");
      this.error("");
      this.renderLog();
      this.sync();
      const showFocus = this.el.Pane.ownerDocument.activeElement === this.el.Close;
      try {
        this.config = this.getConfig();
        const { baseURL, model, maxChars } = this.config;
        this.el.Provider.textContent = baseURL && model ? `发送到 ${baseURL} · ${model}` : "请先填写 API 地址和模型。";
        if (!baseURL || !model) this.el.Scope.open = true;
        const source = await this.getSource(this.row, {
          mode: this.mode, maxChars, pageReferences: true, signal: operation.controller.signal,
        });
        if (this.operation !== operation) return;
        this.source = source;
        const pageHint = this.mode === "indexed" ? (this.citationPages(source).length
          ? "回答中的页码可跳转到本地 PDF（文件页序）" : "当前文本无可靠分页，暂不提供页码跳转") : "";
        this.el.Source.textContent = [source.label, `${source.chars ?? source.text.length} 字符`,
          source.truncated ? "已截断" : "", source.warning, pageHint].filter(Boolean).join(" · ");
        this.el.Text.textContent = source.text;
        this.el.Excerpt.hidden = false;
        const key = JSON.stringify([this.rowKey, this.mode, baseURL, model]);
        const mappedPages = (Array.isArray(source.pages) ? source.pages : []).filter(entry =>
          Number.isSafeInteger(entry?.page) && entry.page > 0 && typeof entry.text === "string" && entry.text.trim());
        const evidence = JSON.stringify([mappedPages.length ? mappedPages.map(entry => [entry.page, entry.text]) : source.text,
          source.attachment ? [source.attachment.id, source.attachment.key,
            source.attachment.libraryID, source.attachment.modified] : null]);
        let thread = this.threads.get(key);
        if (!thread || thread.evidence !== evidence) {
          thread = { evidence, question: thread?.question || "", turns: [] };
          this.threads.set(key, thread);
        }
        this.thread = thread;
        this.el.Input.value = thread.question;
        this.renderLog();
      } catch (error) {
        if (this.operation !== operation) return;
        this.el.Source.textContent = "";
        this.error(error.message || "无法读取论文文本。");
        if (!this.config) this.el.Scope.open = true;
      } finally {
        if (this.operation === operation) {
          this.operation = null;
          this.sync();
          if (showFocus && this.el.Pane.ownerDocument.activeElement === this.el.Close && !this.el.Input.disabled) this.el.Input.focus();
        }
      }
    }
    async send() {
      if (this.el.Send.disabled || !this.isOpen()) return;
      const question = this.el.Input.value.trim();
      const thread = this.thread;
      const operation = this.start("ask");
      this.error("");
      this.status("正在等待回答…");
      this.sync();
      this.renderLog(question);
      try {
        const answer = await this.ask({
          config: this.config, paper: this.source.paper || this.row, source: this.source,
          question, history: thread.turns, signal: operation.controller.signal,
        });
        if (this.operation !== operation) return;
        thread.turns.push({ question, answer });
        thread.question = this.el.Input.value = "";
        this.status("");
      } catch (error) {
        if (this.operation !== operation) return;
        this.error(error.message || "提问失败，请重试。");
        this.status("");
      } finally {
        if (this.operation === operation) {
          this.operation = null;
          this.renderLog();
          this.sync();
        }
      }
    }
  }

  root.RGAIQuestion = { Manager };
})(globalThis);
