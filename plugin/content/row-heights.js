/* ResearchGrid project-scoped literature row heights. AGPL-3.0-or-later. */
(function (root) {
  "use strict";
  const MIN_HEIGHT = 120;
  const MAX_HEIGHT = 900;
  const AUTO_CAP = 230;
  const clamp = value => Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.round(value)));
  const validKey = key => typeof key === "string" && key.length <= 240 && /^[^\s:]+:[^\s:]+$/.test(key);
  function normalize(input) {
    const heights = {};
    if (!input || typeof input !== "object" || Array.isArray(input)) return heights;
    for (const [key, value] of Object.entries(input)) {
      if (validKey(key) && typeof value === "number" && Number.isFinite(value)) heights[key] = clamp(value);
    }
    return heights;
  }
  function normalizeDefault(input) {
    return typeof input === "number" && Number.isFinite(input) ? clamp(input) : null;
  }
  class Manager {
    constructor(options = {}) {
      this.options = options;
      this.document = options.document;
      this.tables = new Map();
      this.gesture = null;
    }
    get busy() { return !!this.gesture || [...this.tables.values()].some(data => data.busy); }
    notify(error) {
      try { this.options.notify?.(error?.message || String(error)); }
      catch (_) { /* A display error cannot change the persisted height. */ }
    }
    settled() {
      try { this.options.onSettled?.(); }
      catch (error) { this.notify(error); }
    }
    canResize() {
      try { return !this.options.canResize || this.options.canResize(); }
      catch (error) { this.notify(error); return false; }
    }
    attach(table, options = {}) {
      this.detach(table);
      if (!table || !this.document || !options.projectID || !Array.isArray(options.rows)) return false;
      const seen = new Set();
      const rows = options.rows.filter(row => {
        if (!row || !validKey(row.key) || seen.has(row.key) || !table.contains(row.element)
          || row.element.localName !== "tr" || !row.element.querySelector("td.identity,td")) return false;
        seen.add(row.key); return true;
      }).map(row => ({ key: row.key, label: String(row.label || "文献"), element: row.element,
        contextKey: String(row.contextKey || row.element.querySelector("td[data-row]")?.dataset.row || row.key) }));
      if (rows.length !== options.rows.length) return false;
      const data = { table, projectID: String(options.projectID), rows, heights: normalize(options.heights),
        defaultHeight: normalizeDefault(options.defaultHeight), onChange: options.onChange, busy: false, cleanups: [] };
      this.tables.set(table, data);
      for (const row of rows) {
        row.element.classList.add("rg-height-row");
        row.element.setAttribute("data-row-height-key", row.key);
        const identity = row.element.querySelector("td.identity,td");
        row.handle = this.document.createElement("span");
        row.handle.className = "rg-row-resizer";
        row.handle.setAttribute("data-row-resize", row.key);
        row.handle.setAttribute("role", "separator");
        row.handle.setAttribute("aria-orientation", "horizontal");
        row.handle.setAttribute("tabindex", "0");
        row.handle.setAttribute("aria-label", `调整文献行高：${row.label}`);
        row.handle.setAttribute("aria-valuemin", String(MIN_HEIGHT));
        row.handle.setAttribute("aria-valuemax", String(MAX_HEIGHT));
        row.handle.setAttribute("title", "拖动调整行高；双击或 Home 恢复项目行高。上下方向键微调，Shift 加快。");
        const listen = (type, action) => {
          row.handle.addEventListener(type, action);
          data.cleanups.push(() => row.handle.removeEventListener(type, action));
        };
        listen("pointerdown", event => this.begin(data, row, event));
        listen("click", event => event.stopPropagation());
        listen("dblclick", event => {
          event.preventDefault(); event.stopPropagation();
          if (!this.gesture) this.change(data, row, null);
        });
        listen("keydown", event => {
          if (!["ArrowUp", "ArrowDown", "Home"].includes(event.key)) return;
          event.preventDefault(); event.stopPropagation();
          if (this.busy) return;
          const next = event.key === "Home" ? null : this.measuredHeight(data, row)
            + (event.key === "ArrowUp" ? -1 : 1) * (event.shiftKey ? 40 : 10);
          this.change(data, row, next);
        });
        this.prepareRow(row);
        identity.append(row.handle);
        this.applyRow(data, row);
      }
      return true;
    }
    prepareRow(row) {
      for (const cell of [...row.element.children].filter(node => node.localName === "td")) {
        let content = [...cell.children].find(node => node.classList.contains("rg-row-content"));
        if (!content) {
          content = this.document.createElement("div");
          content.className = "rg-row-content";
          for (const child of [...cell.childNodes]) if (child !== row.handle) content.append(child);
          cell.prepend(content);
        } else {
          for (const child of [...cell.childNodes]) if (child !== content && child !== row.handle) content.append(child);
        }
        content.dataset.row = row.contextKey;
        content.dataset.field = cell.dataset.field || (cell.dataset.metadata ? `metadata:${cell.dataset.metadata}` : "identity");
      }
    }
    height(data, row) { return data.heights[row.key] ?? data.defaultHeight; }
    measuredHeight(data, row) {
      const explicit = this.height(data, row);
      if (explicit != null) return explicit;
      const measured = row.element.getBoundingClientRect?.().height || row.element.offsetHeight || AUTO_CAP;
      return clamp(measured);
    }
    applyRow(data, row, draft) {
      const height = draft === undefined ? this.height(data, row) : draft;
      row.element.classList.toggle("rg-fixed-row", height != null);
      if (height == null) row.element.style.removeProperty("--rg-row-height");
      else row.element.style.setProperty("--rg-row-height", `${height}px`);
      row.handle.setAttribute("aria-valuenow", String(height ?? this.measuredHeight(data, row)));
      row.handle.setAttribute("aria-valuetext", height == null ? "自动行高" : `${height} 像素`);
    }
    live(data, row) { return this.tables.get(data.table) === data && data.table.contains(row.element); }
    begin(data, row, event) {
      if (this.busy || !this.canResize() || !this.live(data, row)
        || event.button != null && event.button !== 0 || !Number.isFinite(event.clientY)) return;
      event.preventDefault(); event.stopPropagation();
      const gesture = { data, row, pointerID: event.pointerId, startY: event.clientY,
        startHeight: this.measuredHeight(data, row), height: this.measuredHeight(data, row), moved: false, cleanups: [] };
      this.gesture = gesture;
      this.document.documentElement.classList.add("rg-row-resizing");
      row.handle.classList.add("rg-row-resizer-active");
      try { row.handle.focus({ preventScroll: true }); row.handle.setPointerCapture?.(event.pointerId); }
      catch (_) { /* Document listeners support hosts without pointer capture. */ }
      const samePointer = incoming => gesture.pointerID == null || incoming.pointerId == null || gesture.pointerID === incoming.pointerId;
      const listen = (target, type, action) => {
        target.addEventListener(type, action);
        gesture.cleanups.push(() => target.removeEventListener(type, action));
      };
      listen(this.document, "pointermove", incoming => {
        if (this.gesture !== gesture || !samePointer(incoming) || !Number.isFinite(incoming.clientY)) return;
        if (!this.live(data, row)) { this.cancel(); return; }
        const delta = incoming.clientY - gesture.startY;
        if (!gesture.moved && Math.abs(delta) < 2) return;
        incoming.preventDefault();
        gesture.moved = true;
        gesture.height = clamp(gesture.startHeight + delta);
        this.applyRow(data, row, gesture.height);
      });
      listen(this.document, "pointerup", incoming => {
        if (this.gesture !== gesture || !samePointer(incoming)) return;
        incoming.preventDefault(); incoming.stopPropagation();
        if (Number.isFinite(incoming.clientY)) {
          const delta = incoming.clientY - gesture.startY;
          if (Math.abs(delta) >= 2) gesture.moved = true;
          gesture.height = clamp(gesture.startHeight + delta);
        }
        this.endGesture();
        if (gesture.moved && gesture.height !== gesture.startHeight) this.change(data, row, gesture.height);
        else { this.applyRow(data, row); this.settled(); }
      });
      listen(this.document, "pointercancel", incoming => { if (samePointer(incoming)) this.cancel(); });
      listen(row.handle, "lostpointercapture", () => { if (this.gesture === gesture) this.cancel(); });
      listen(this.document, "keydown", incoming => {
        if (incoming.key === "Escape") { incoming.preventDefault(); incoming.stopPropagation(); this.cancel(); }
      });
      if (this.document.defaultView?.addEventListener) listen(this.document.defaultView, "blur", () => this.cancel());
    }
    endGesture() {
      const gesture = this.gesture;
      if (!gesture) return null;
      this.gesture = null;
      for (const cleanup of gesture.cleanups) cleanup();
      gesture.row.handle.classList.remove("rg-row-resizer-active");
      this.document.documentElement.classList.remove("rg-row-resizing");
      try { gesture.row.handle.releasePointerCapture?.(gesture.pointerID); }
      catch (_) { /* It may have been released by the native host. */ }
      return gesture;
    }
    cancel() {
      const gesture = this.endGesture();
      if (gesture && this.live(gesture.data, gesture.row)) this.applyRow(gesture.data, gesture.row);
      if (gesture) this.settled();
    }
    async change(data, row, height) {
      if (this.busy) return false;
      if (!this.canResize() || !this.live(data, row)) {
        if (this.live(data, row)) this.applyRow(data, row);
        this.settled(); return false;
      }
      const previous = { ...data.heights };
      const next = { ...previous };
      if (height == null) delete next[row.key];
      else next[row.key] = clamp(height);
      if (JSON.stringify(previous) === JSON.stringify(next)) { this.applyRow(data, row); this.settled(); return true; }
      if (height != null && previous[row.key] == null && next[row.key] === this.height(data, row)) { this.settled(); return true; }
      data.heights = next;
      data.busy = true;
      this.applyRow(data, row);
      for (const item of data.rows) item.handle.setAttribute("aria-disabled", "true");
      try {
        const result = await data.onChange?.({ ...next }, { projectID: data.projectID, rowKey: row.key,
          height: this.height(data, row), reset: height == null });
        if (result === false) throw new Error("行高未保存，请重试。");
        return true;
      } catch (error) {
        data.heights = previous;
        if (this.live(data, row)) this.applyRow(data, row);
        this.notify(error);
        return false;
      } finally {
        data.busy = false;
        for (const item of data.rows) item.handle.removeAttribute("aria-disabled");
        this.settled();
      }
    }
    detach(table) {
      const data = this.tables.get(table);
      if (!data) return;
      if (this.gesture?.data === data) this.cancel();
      for (const cleanup of data.cleanups) cleanup();
      for (const row of data.rows) row.handle.remove();
      this.tables.delete(table);
    }
    dispose() { for (const table of [...this.tables.keys()]) this.detach(table); }
  }
  const api = { MIN_HEIGHT, MAX_HEIGHT, AUTO_CAP, normalize, normalizeDefault, Manager };
  root.RGRowHeights = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis);
