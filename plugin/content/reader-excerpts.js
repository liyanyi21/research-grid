/* ResearchGrid. AGPL-3.0-or-later. */
// This script is also loaded by Zotero into a plain bootstrap object scope.
var RGReaderExcerpts = (function () {
  "use strict";

  function snapshot(annotation) {
    const text = annotation?.text;
    if (typeof text !== "string" || !text.trim()) throw new Error("请选择 PDF 中的一段文字。");
    const source = annotation.position;
    if (!Number.isSafeInteger(source?.pageIndex) || source.pageIndex < 0) {
      throw new Error("无法定位这段原文，请重新选择。");
    }
    // Copy the reader-owned arrays before the first await; the popup can close while saving.
    const position = { pageIndex: source.pageIndex };
    for (const name of ["rects", "nextPageRects"]) {
      const rects = source[name];
      if (!Array.isArray(rects) || !rects.length) continue;
      const copied = [];
      for (let index = 0; index < rects.length; index++) {
        const rect = rects[index];
        if (!Array.isArray(rect) || rect.length !== 4) break;
        const values = [rect[0], rect[1], rect[2], rect[3]];
        if (!values.every(Number.isFinite)) break;
        copied.push(values);
      }
      if (copied.length === rects.length) position[name] = copied;
    }
    return { text, pageIndex: position.pageIndex, pageLabel: String(annotation.pageLabel || ""), position };
  }

  function register(Z, pluginID, save, onSaved) {
    const eventType = "renderTextSelectionPopup";
    const buttons = new Set();
    let active = true;
    function render({ reader, doc, params, append }) {
      const attachmentID = reader.itemID;
      if (!Number.isSafeInteger(attachmentID) || attachmentID <= 0) return;
      if (reader.type ? reader.type !== "pdf" : Z.Items.get(attachmentID)?.attachmentContentType !== "application/pdf") return;
      const button = doc.createElement("button");
      button.type = "button";
      button.className = "toolbar-button wide-button";
      button.textContent = "加入研矩摘录";
      button.setAttribute("data-tabstop", "1");
      button.setAttribute("aria-live", "polite");
      function setResult(label, disabled) {
        try {
          if (active && button.isConnected) {
            button.textContent = label;
            button.disabled = disabled;
          }
        } catch (_) { /* The reader can be closed while Zotero commits the note. */ }
      }
      button.addEventListener("mousedown", event => event.preventDefault());
      button.addEventListener("click", async event => {
        event.stopPropagation();
        if (!active || button.disabled) return;
        button.disabled = true;
        button.textContent = "正在加入…";
        let result;
        try {
          result = await save(attachmentID, snapshot(params.annotation), doc);
        } catch (error) {
          setResult((error.message || "摘录保存失败") + " · 重试", false);
          return;
        }
        if (!active) return;
        setResult(result.added ? "已加入研矩" : "研矩已收录", true);
        try { await onSaved(result); } catch (error) { Z.logError(error); }
      });
      append(button);
      for (const ref of buttons) if (!ref.deref()) buttons.delete(ref);
      buttons.add(new WeakRef(button));
    }
    Z.Reader.registerEventListener(eventType, render, pluginID);
    return () => {
      active = false;
      Z.Reader.unregisterEventListener(eventType, render);
      for (const ref of buttons) {
        try { ref.deref()?.remove(); } catch (_) { /* Reader document already closed. */ }
      }
      buttons.clear();
    };
  }

  return { register };
})();
if (typeof module !== "undefined" && module.exports) module.exports = RGReaderExcerpts;
