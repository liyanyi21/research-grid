const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parseHTML } = require("linkedom");
const ReaderExcerpts = require("../plugin/content/reader-excerpts.js");
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture(save, onSaved = () => {}) {
  const { document: doc, Event } = parseHTML("<html><body></body></html>").window;
  const listeners = new Map(), errors = [];
  const Z = {
    Reader: {
      registerEventListener(event, handler, id) {
        assert.equal(id, "test@example");
        listeners.set(event, handler);
      },
      unregisterEventListener(event, handler) {
        assert.equal(handler, listeners.get(event));
        listeners.delete(event);
      },
    },
    Items: { get: () => ({ attachmentContentType: "application/pdf" }) },
    logError: error => errors.push(error),
  };
  const stop = ReaderExcerpts.register(Z, "test@example", save, onSaved);
  const reader = { type: "pdf", itemID: 17 };
  return { doc, reader, stop, errors, listeners,
    popup(params) {
      listeners.get("renderTextSelectionPopup")({ doc, reader, params, append: node => doc.body.append(node) });
      return doc.body.lastElementChild;
    },
    click(button) { button.dispatchEvent(new Event("click")); },
  };
}
const selected = () => ({ text: " 一段原文。", pageLabel: "iv", position: {
  pageIndex: 3, rects: [[10, 12, 80, 19]], nextPageRects: [[2, 3, 20, 8]],
} });

test("selection popup reads text only on click and captures the event's PDF and native multi-page coordinates", async () => {
  let calls = [], notifications = [], finish;
  const f = fixture((id, data) => {
    calls.push([id, data]);
    return new Promise(resolve => { finish = resolve; });
  }, data => notifications.push(data));
  const source = selected();
  let reads = 0;
  const button = f.popup({ get annotation() { reads++; return source; } });
  assert.equal(button.textContent, "加入研矩摘录");
  assert.equal(reads, 0);
  f.reader.itemID = 33;
  f.click(button);
  f.click(button);
  assert.equal(reads, 1);
  assert.deepEqual(calls, [[17, { ...selected(), pageIndex: 3 }]]);
  source.position.rects[0][0] = 90;
  source.position.nextPageRects[0][1] = 23;
  assert.deepEqual(calls[0][1].position, selected().position);
  const saved = { row: { id: 9, libraryID: 1, key: "PAPER" }, excerpts: [{ text: "一段原文。" }], added: true };
  finish(saved);
  await tick();
  assert.equal(button.textContent, "已加入研矩");
  assert.deepEqual(notifications, [saved]);
  f.stop();
  assert.equal(f.doc.body.children.length, 0);
  assert.equal(f.listeners.size, 0);
});

test("missing position rejects the click; a store failure can be retried and existing selections are acknowledged", async () => {
  let writes = 0;
  const f = fixture(async () => {
    if (++writes === 1) throw new Error("此文献当前不可写");
    return { added: false };
  });
  const annotation = selected();
  annotation.position.pageIndex = -1;
  const button = f.popup({ annotation });
  f.click(button);
  assert.equal(writes, 0);
  assert.match(button.textContent, /定位/);
  annotation.position.pageIndex = 3;
  f.click(button);
  await tick();
  assert.match(button.textContent, /不可写/);
  assert.equal(button.disabled, false);
  f.click(button);
  await tick();
  assert.equal(button.textContent, "研矩已收录");
  assert.equal(writes, 2);
});

test("closing the popup while writing still refreshes the matrix, while disabling the plugin removes the listener", async () => {
  let finish, notifications = 0;
  const f = fixture(() => new Promise(resolve => { finish = resolve; }), () => { notifications++; });
  const button = f.popup({ annotation: selected() });
  f.click(button);
  button.remove();
  finish({ added: true });
  await tick();
  assert.equal(notifications, 1);
  const next = f.popup({ annotation: selected() });
  f.click(next);
  f.stop();
  finish({ added: true });
  await tick();
  assert.equal(notifications, 1);
  assert.equal(f.listeners.size, 0);
});

test("other reader types or transient PDFs without item IDs don't offer an unusable save action", () => {
  const f = fixture(() => assert.fail("must never write"));
  f.reader.type = "epub";
  assert.equal(f.popup({}), null);
  f.reader.type = "pdf";
  f.reader.itemID = null;
  assert.equal(f.popup({}), null);
});
