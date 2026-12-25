/* ResearchGrid text highlights. AGPL-3.0-or-later. */
(function (root) {
  "use strict";
  const Core = () => root.PLMCore || (typeof require === "function" ? require("./core.js") : null);
  const LABELS = Object.freeze({ yellow: "黄色高亮", green: "绿色高亮", blue: "蓝色高亮", pink: "粉色高亮" });
  const copy = value => JSON.parse(JSON.stringify(value));
  const fieldSignature = fields => JSON.stringify((fields || []).filter(f => !f.archived).map(f => [f.id, f.label, f.requirement || ""]));
  function normalize(text, ranges) { return Core().normalizeHighlights(text, ranges || []); }
  function element(document, tag, attributes = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attributes)) {
      if (value == null || value === false) continue;
      if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else if (key === "disabled") node.disabled = value;
      else node.setAttribute(key, value === true ? "" : String(value));
    }
    for (const child of children.flat()) if (child != null) node.append(typeof child === "string" ? document.createTextNode(child) : child);
    return node;
  }
  function render(document, text, ranges = []) {
    text = String(text ?? "");
    const fragment = document.createDocumentFragment();
    let offset = 0;
    for (const range of normalize(text, ranges)) {
      if (range.start > offset) fragment.append(document.createTextNode(text.slice(offset, range.start)));
      fragment.append(element(document, "span", { class: "rg-text-highlight", "data-rg-highlight": range.color,
        style: `background-color:${Core().HIGHLIGHT_COLORS[range.color]};color:#172321` }, text.slice(range.start, range.end)));
      offset = range.end;
    }
    if (offset < text.length) fragment.append(document.createTextNode(text.slice(offset)));
    return fragment;
  }
  function colorButtons(document, run, className = "") {
    const buttons = [];
    for (const color of Object.keys(LABELS)) buttons.push(element(document, "button", {
      type: "button", class: `rg-highlight-color ${className}`.trim(), "data-highlight-color": color,
      title: LABELS[color], "aria-label": LABELS[color],
      style: `--rg-highlight-color:${Core().HIGHLIGHT_COLORS[color]}`,
      onmousedown: event => event.preventDefault(), onclick: event => { event.preventDefault(); event.stopPropagation(); run(color); },
    }, element(document, "span", { "aria-hidden": "true" }, "A")));
    buttons.push(element(document, "button", { type: "button", class: className, "data-highlight-remove": "",
      title: "移除所选文字的高亮", "aria-label": "移除所选文字的高亮", onmousedown: event => event.preventDefault(),
      onclick: event => { event.preventDefault(); event.stopPropagation(); run(null); } }, "清除"));
    return buttons;
  }
  function cellFor(node) {
    const parent = node?.nodeType === 1 ? node : node?.parentElement;
    return parent?.closest?.(".cell-text[data-row][data-field]") || null;
  }
  function readSelection(selection) {
    if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
    const range = selection.getRangeAt(0);
    const startCell = cellFor(range.startContainer), endCell = cellFor(range.endContainer);
    if (!startCell || startCell !== endCell || range.collapsed) return null;
    const prefix = range.cloneRange();
    prefix.selectNodeContents(startCell);
    prefix.setEnd(range.startContainer, range.startOffset);
    const start = prefix.toString().length;
    prefix.setEnd(range.endContainer, range.endOffset);
    const end = prefix.toString().length;
    if (end <= start || end > startCell.textContent.length) return null;
    return { element: startCell, start, end, range };
  }
  function usableRect(rect) {
    if (!rect || ![rect.left, rect.top, rect.right, rect.bottom].every(Number.isFinite)) return null;
    return rect.right > rect.left && rect.bottom > rect.top ? rect : null;
  }
  function visibleRects(document, element, range) {
    const view = document.defaultView;
    const width = document.documentElement.clientWidth || view?.innerWidth || 800;
    const height = document.documentElement.clientHeight || view?.innerHeight || 600;
    const bounds = { left: 0, top: 0, right: width, bottom: height };
    const clips = overflow => /^(auto|scroll|hidden|clip|overlay)$/.test(overflow);
    for (let parent = element; parent && parent !== document.documentElement; parent = parent.parentElement) {
      const style = view?.getComputedStyle?.(parent);
      const rect = usableRect(parent.getBoundingClientRect?.());
      if (!style || !rect) continue;
      if (clips(style.overflowX)) {
        const left = rect.left + (parent.clientLeft || 0);
        bounds.left = Math.max(bounds.left, left);
        bounds.right = Math.min(bounds.right, parent.clientWidth ? left + parent.clientWidth : rect.right);
      }
      if (clips(style.overflowY)) {
        const top = rect.top + (parent.clientTop || 0);
        bounds.top = Math.max(bounds.top, top);
        bounds.bottom = Math.min(bounds.bottom, parent.clientHeight ? top + parent.clientHeight : rect.bottom);
      }
    }
    let rects = Array.from(range?.getClientRects?.() || [], usableRect).filter(Boolean);
    if (!rects.length) {
      const fallback = usableRect(range?.getBoundingClientRect?.()) || usableRect(element.getBoundingClientRect?.());
      if (fallback) rects = [fallback];
    }
    if (!rects.length) return { width, height, rects: null };
    return { width, height, rects: rects.map(rect => usableRect({
      left: Math.max(rect.left, bounds.left), top: Math.max(rect.top, bounds.top),
      right: Math.min(rect.right, bounds.right), bottom: Math.min(rect.bottom, bounds.bottom),
    })).filter(Boolean) };
  }
  class Manager {
    constructor(options) {
      this.options = options; this.document = options.document;
      this.busy = false; this.snapshot = null; this.disposed = false; this.selecting = false;
      this.root = element(this.document, "div", { id: "rg-highlight-selection-toolbar", class: "rg-highlight-selection-toolbar", role: "region", "aria-label": "选中文字高亮" });
      this.root.hidden = true;
      this.status = element(this.document, "span", { class: "rg-highlight-toolbar-hint", role: "status", "aria-live": "polite" });
      this.root.append(...colorButtons(this.document, color => this.apply(color)),
        element(this.document, "button", { type: "button", class: "rg-highlight-dismiss", "aria-label": "关闭文字高亮工具栏",
          onmousedown: event => event.preventDefault(), onclick: () => this.clear() }, "×"), this.status);
      this.document.body.append(this.root);
      this.onSelection = event => {
        if (event.type === "mouseup") this.selecting = false;
        if (event?.target?.closest?.("#rg-highlight-selection-toolbar")) return;
        if (this.selecting || event.key === "Escape") return;
        this.captureSelection();
      };
      for (const type of ["mouseup", "keyup", "selectionchange"]) this.document.addEventListener(type, this.onSelection);
      this.onMouseDown = event => {
        if (!this.busy && event.button === 0 && cellFor(event.target)) {
          this.selecting = true;
          this.root.hidden = true;
        }
      };
      this.onKeyDown = event => {
        if (event.key === "Escape" && this.isOpen() && !this.busy) this.clear();
      };
      this.onViewport = () => {
        if (!this.snapshot || this.selecting || this.positionFrame != null) return;
        const view = this.document.defaultView;
        if (!view?.requestAnimationFrame) { this.position(); return; }
        this.positionFrame = view.requestAnimationFrame(() => {
          this.positionFrame = null;
          this.position();
        });
      };
      this.onBlur = () => { this.selecting = false; };
      this.document.addEventListener("mousedown", this.onMouseDown);
      this.document.addEventListener("keydown", this.onKeyDown);
      this.document.addEventListener("scroll", this.onViewport, true);
      this.document.defaultView?.addEventListener("resize", this.onViewport);
      this.document.defaultView?.addEventListener("blur", this.onBlur);
    }
    isOpen() { return !this.root.hidden; }
    captureSelection(selection = this.options.getSelection?.() || this.document.defaultView?.getSelection?.()) {
      if (this.busy || this.disposed) return false;
      let captured;
      try { captured = readSelection(selection); } catch (_) { captured = null; }
      if (!captured) { this.clear(); return false; }
      return this.capture(captured);
    }
    rowID(row) { return String(this.options.getRowID ? this.options.getRowID(row) : row.id); }
    projectForRow(row) { return this.options.getProjectForRow ? this.options.getProjectForRow(row) : this.options.getProject(); }
    capture({ element: selectedElement, start, end, range } = {}) {
      if (this.busy || this.disposed) return false;
      const fieldID = selectedElement?.getAttribute?.("data-field");
      const rowID = selectedElement?.getAttribute?.("data-row");
      const matchingRows = this.options.getRows().filter(row => this.rowID(row) === rowID);
      const row = matchingRows.length === 1 ? matchingRows[0] : null;
      const project = row && this.projectForRow(row);
      const fields = row ? this.options.getFields(row) : [];
      const field = fields.find(field => field.id === fieldID && !field.archived);
      if (!project || !field || !row?.editable || !selectedElement?.matches?.(".cell-text[data-row][data-field]")
        || !selectedElement.isConnected || selectedElement.closest("dialog,[contenteditable=true],.editing-cell")
        || !Number.isInteger(start) || !Number.isInteger(end) || end <= start) { this.clear(); return false; }
      const text = String(row.values?.[fieldID] || "");
      if (selectedElement.textContent !== text || start < 0 || end > text.length) { this.clear(); return false; }
      let ranges;
      try { ranges = normalize(text, row.highlights?.[fieldID]); } catch (_) { this.clear(); return false; }
      this.snapshot = { project: { ...project }, field: { ...field }, schema: fieldSignature(fields), contextKey: this.rowID(row),
        row: { id: row.id, key: row.key, libraryID: row.libraryID }, text, ranges: copy(ranges), start, end, element: selectedElement, range };
      this.setStatus("点颜色立即高亮并自动保存到文献分析笔记。");
      this.sync(); return true;
    }
    setStatus(message, visible = false) {
      this.status.textContent = message;
      this.status.classList.toggle("rg-highlight-status-visible", visible);
      this.position();
    }
    position() {
      if (!this.snapshot || this.selecting || this.disposed || !this.snapshot.element.isConnected) {
        this.root.hidden = true; return;
      }
      const { element, range } = this.snapshot;
      const { width, height, rects } = visibleRects(this.document, element, range);
      if (rects?.length === 0) { this.root.hidden = true; return; }
      this.root.hidden = false;
      const margin = 8, gap = 6;
      const paletteWidth = this.root.offsetWidth || 180, paletteHeight = this.root.offsetHeight || 36;
      const first = rects?.reduce((top, rect) => {
        if (Math.abs(rect.top - top.top) < 1) return rect.right > top.right ? rect : top;
        return rect.top < top.top ? rect : top;
      }) || { top: margin, right: width - margin, bottom: margin };
      const bottom = rects?.reduce((max, rect) => Math.max(max, rect.bottom), first.bottom) ?? first.bottom;
      const left = Math.max(margin, Math.min(first.right - paletteWidth, width - paletteWidth - margin));
      const above = first.top - paletteHeight - gap;
      const top = Math.max(margin, Math.min(above >= margin ? above : bottom + gap, height - paletteHeight - margin));
      this.root.style.left = `${Math.round(left)}px`;
      this.root.style.top = `${Math.round(top)}px`;
    }
    guard() {
      const snap = this.snapshot;
      if (!snap) throw new Error("当前项目已变化，请重新选择文字。");
      const matchingRows = this.options.getRows().filter(row => this.rowID(row) === snap.contextKey &&
        row.id === snap.row.id && row.key === snap.row.key && row.libraryID === snap.row.libraryID);
      const row = matchingRows.length === 1 ? matchingRows[0] : null;
      if (!row?.editable || !snap.element.isConnected || snap.element.getAttribute("data-row") !== snap.contextKey
        || snap.element.getAttribute("data-field") !== snap.field.id || snap.element.textContent !== snap.text
        || String(row.values?.[snap.field.id] || "") !== snap.text) throw new Error("单元格内容已变化，请重新选择文字。");
      if (this.projectForRow(row)?.id !== snap.project.id) throw new Error("当前项目已变化，请重新选择文字。");
      if (fieldSignature(this.options.getFields(row)) !== snap.schema) throw new Error("项目字段已变化，请重新选择文字。");
      if (JSON.stringify(normalize(snap.text, row.highlights?.[snap.field.id])) !== JSON.stringify(snap.ranges)) {
        throw new Error("单元格高亮已变化，请重新选择文字。");
      }
      return row;
    }
    sync() {
      for (const button of this.root.querySelectorAll("button")) button.disabled = this.busy;
      this.root.setAttribute("aria-busy", String(this.busy));
    }
    async apply(color) {
      if (this.busy || !this.snapshot || this.disposed) return false;
      this.busy = true; this.sync();
      try {
        if (this.options.beforeSave && !await this.options.beforeSave()) return false;
        const row = this.guard(), snap = this.snapshot;
        const highlights = Core().applyHighlight(snap.text, snap.ranges, snap.start, snap.end, color);
        this.setStatus("正在保存高亮…", true);
        await this.options.save(snap.project, row, snap.field.id, snap.text, snap.text,
          { highlights, expectedHighlights: copy(snap.ranges) });
        if (this.disposed) return true;
        this.busy = false; this.clear(true);
        try { this.options.notify?.(color ? "已保存文字高亮" : "已清除所选高亮"); } catch (_) { /* Saved content does not depend on notification rendering. */ }
        return true;
      } catch (error) {
        if (!this.disposed) this.setStatus(error.message || "高亮保存失败，请重试。", true);
        return false;
      } finally { this.busy = false; if (!this.disposed) this.sync(); }
    }
    clear(clearSelection = false) {
      if (this.busy) return false;
      this.snapshot = null; this.root.hidden = true;
      if (clearSelection) (this.options.getSelection?.() || this.document.defaultView?.getSelection?.())?.removeAllRanges?.();
      return true;
    }
    dispose() {
      this.disposed = true;
      for (const type of ["mouseup", "keyup", "selectionchange"]) this.document.removeEventListener(type, this.onSelection);
      this.document.removeEventListener("mousedown", this.onMouseDown);
      this.document.removeEventListener("keydown", this.onKeyDown);
      this.document.removeEventListener("scroll", this.onViewport, true);
      this.document.defaultView?.removeEventListener("resize", this.onViewport);
      this.document.defaultView?.removeEventListener("blur", this.onBlur);
      if (this.positionFrame != null) this.document.defaultView?.cancelAnimationFrame?.(this.positionFrame);
      this.root.remove(); this.snapshot = null;
    }
  }
  const api = { render, readSelection, Manager };
  root.RGHighlights = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis);
