const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseHTML } = require('linkedom');
const { Manager, normalize, normalizeDefault, MIN_HEIGHT, MAX_HEIGHT, AUTO_CAP } = require('../plugin/content/row-heights.js');
const settle = () => new Promise(resolve => setImmediate(resolve));
const copy = value => JSON.parse(JSON.stringify(value));
function fixture() {
  const { window, document } = parseHTML('<!doctype html><html><body></body></html>');
  const writes = [], notices = [], settledBusy = [];
  let save = () => undefined, allowed = true;
  const manager = new Manager({ document, notify: text => notices.push(text), canResize: () => allowed,
    onSettled: () => settledBusy.push(manager.busy) });
  const makeTable = () => {
    const table = document.createElement('table');
    table.className = 'matrix-table';
    table.innerHTML = '<tbody><tr><td class="identity"><button class="paper-title">甲文献</button></td><td data-row="A::1" data-field="findings"><div class="cell-text">这是甲文献的分析。</div><button class="expand-cell">展开编辑</button></td><td data-row="A::1" data-metadata="year"><div class="metadata-text">2026</div></td></tr><tr><td class="identity"><button class="paper-title">乙文献</button></td><td data-row="A::2" data-field="findings"><div class="cell-text">乙文献。</div></td><td data-row="A::2" data-metadata="year"><div class="metadata-text">2025</div></td></tr></tbody>';
    document.body.append(table);
    return table;
  };
  const descriptors = table => [...table.querySelectorAll('tr')].map((element, index) => ({ key: `1:ITEM${index + 1}`,
    contextKey: `A::${index + 1}`, label: index ? '乙文献' : '甲文献', element }));
  const attach = (table, projectID = 'project-A', heights = {}, defaultHeight = null, rows = descriptors(table)) => manager.attach(table,
    { projectID, heights, defaultHeight, rows, onChange: (next, context) => { writes.push({ next: copy(next), context: copy(context) }); return save(next, context); } });
  const dispatch = (node, type, properties = {}) => {
    const event = new window.Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, properties); node.dispatchEvent(event); return event;
  };
  const handle = (table, index = 0) => table.querySelectorAll('[data-row-resize]')[index];
  const row = (table, index = 0) => table.querySelectorAll('tr')[index];
  const height = (table, index = 0) => row(table, index).style.getPropertyValue('--rg-row-height');
  const drag = async (table, index, start, end) => {
    dispatch(handle(table, index), 'pointerdown', { button: 0, pointerId: 2, clientY: start });
    dispatch(document, 'pointermove', { pointerId: 2, clientY: end });
    dispatch(document, 'pointerup', { pointerId: 2, clientY: end }); await settle();
  };
  return { manager, document, window, writes, notices, settledBusy, makeTable, descriptors, attach, dispatch, handle, row, height, drag,
    save: value => { save = value; }, allowed: value => { allowed = value; } };
}

test('row heights normalize finite stable identities and reject malformed preferences', () => {
  for (const value of [null, undefined, [], 42, false, 'bad']) assert.deepEqual(normalize(value), {});
  assert.deepEqual(normalize({ '1:ITEM1': 401.6, '2:ITEM2': 2, '3:ITEM3': 4000, '1:HIDDEN': 277,
    'bad key:ITEM4': 200, id: 240, '1:': 240, '1:ITEM5': Infinity, '1:ITEM6': '300' }),
  { '1:ITEM1': 402, '2:ITEM2': MIN_HEIGHT, '3:ITEM3': MAX_HEIGHT, '1:HIDDEN': 277 });
  assert.equal(normalizeDefault(null), null); assert.equal(normalizeDefault('250'), null);
  assert.equal(normalizeDefault(NaN), null); assert.equal(normalizeDefault(50), 120); assert.equal(normalizeDefault(10000), 900);
  assert.equal(AUTO_CAP, 230);
});

test('attach adds row-edge controls and wrappers while retaining existing text and button nodes', () => {
  const f = fixture(), table = f.makeTable();
  const text = table.querySelector('.cell-text'), title = table.querySelector('.paper-title');
  assert.equal(f.attach(table), true);
  assert.equal(table.querySelector('.cell-text'), text); assert.equal(table.querySelector('.paper-title'), title);
  assert.equal(table.querySelectorAll('.rg-row-content').length, 6);
  assert.equal(table.querySelectorAll('[data-row-resize]').length, 2);
  assert.equal(f.row(table).classList.contains('rg-height-row'), true);
  assert.equal(f.row(table).classList.contains('rg-fixed-row'), false);
  assert.equal(f.height(table), '');
  const handle = f.handle(table);
  assert.equal(handle.getAttribute('role'), 'separator'); assert.equal(handle.getAttribute('aria-orientation'), 'horizontal');
  assert.equal(handle.getAttribute('tabindex'), '0'); assert.equal(handle.getAttribute('aria-valuetext'), '自动行高');
  assert.equal(handle.getAttribute('aria-label'), '调整文献行高：甲文献');
  assert.equal(table.querySelector('td.identity > .rg-row-content').dataset.field, 'identity');
  assert.equal(text.parentElement.dataset.row, 'A::1'); assert.equal(text.parentElement.dataset.field, 'findings');
  assert.equal(table.querySelector('.metadata-text').parentElement.dataset.field, 'metadata:year');
  assert.equal(f.writes.length, 0);
});

test('per-paper height overrides project default and clearing it inherits that project default', async () => {
  const f = fixture(), table = f.makeTable();
  f.attach(table, 'project-A', { '1:ITEM1': 390, '1:HIDDEN': 488 }, 180);
  assert.equal(f.height(table), '390px'); assert.equal(f.height(table, 1), '180px');
  f.dispatch(f.handle(table), 'dblclick'); await settle();
  assert.equal(f.height(table), '180px'); assert.equal(f.row(table).classList.contains('rg-fixed-row'), true);
  assert.deepEqual(f.writes[0], { next: { '1:HIDDEN': 488 },
    context: { projectID: 'project-A', rowKey: '1:ITEM1', height: 180, reset: true } });
});

test('drag previews height without saving and persists only that paper on release', async () => {
  const f = fixture(), table = f.makeTable(); f.attach(table, 'project-A', { '1:HIDDEN': 388 }, 200);
  const text = table.querySelector('.cell-text'), wrapper = text.parentElement; wrapper.scrollTop = 57;
  f.dispatch(f.handle(table), 'pointerdown', { button: 0, pointerId: 5, clientY: 200 });
  assert.equal(f.manager.busy, true);
  f.dispatch(f.document, 'pointermove', { pointerId: 5, clientY: 278 });
  assert.equal(f.height(table), '278px'); assert.equal(f.height(table, 1), '200px'); assert.equal(f.writes.length, 0);
  f.dispatch(f.document, 'pointerup', { pointerId: 5, clientY: 290 }); await settle();
  assert.equal(f.manager.busy, false); assert.equal(f.height(table), '290px');
  assert.deepEqual(f.writes[0], { next: { '1:HIDDEN': 388, '1:ITEM1': 290 },
    context: { projectID: 'project-A', rowKey: '1:ITEM1', height: 290, reset: false } });
  assert.equal(table.querySelector('.cell-text'), text); assert.equal(text.parentElement, wrapper); assert.equal(wrapper.scrollTop, 57);
  assert.deepEqual(f.settledBusy, [false]);
});

test('automatic rows start dragging from their actual rendered height and clamp within bounds', async () => {
  const f = fixture(), table = f.makeTable(); f.attach(table);
  f.row(table).getBoundingClientRect = () => ({ height: 150 });
  await f.drag(table, 0, 300, 340); assert.equal(f.height(table), '190px');
  await f.drag(table, 0, 340, -1000); assert.equal(f.height(table), '120px');
  await f.drag(table, 0, 0, 3000); assert.equal(f.height(table), '900px');
});

test('keyboard adjusts by ten or forty pixels and Home restores automatic sizing without dropping hidden paper heights', async () => {
  const f = fixture(), table = f.makeTable(); f.attach(table, 'project-A', { '1:ITEM1': 250, '1:HIDDEN': 455 });
  f.dispatch(f.handle(table), 'keydown', { key: 'ArrowUp' }); await settle(); assert.equal(f.height(table), '240px');
  f.dispatch(f.handle(table), 'keydown', { key: 'ArrowDown', shiftKey: true }); await settle(); assert.equal(f.height(table), '280px');
  f.dispatch(f.handle(table), 'keydown', { key: 'Home' }); await settle();
  assert.equal(f.row(table).classList.contains('rg-fixed-row'), false); assert.equal(f.height(table), '');
  assert.deepEqual(f.writes[2].next, { '1:HIDDEN': 455 }); assert.equal(f.writes[2].context.height, null);
});

test('same paper in two projects saves independently and order changes retain stable-key height', async () => {
  const f = fixture(), a = f.makeTable(), b = f.makeTable();
  f.attach(a, 'project-A', { '1:ITEM1': 240 }); f.attach(b, 'project-B', { '1:ITEM1': 480 });
  await f.drag(b, 0, 100, 140);
  assert.equal(f.height(a), '240px'); assert.equal(f.height(b), '520px'); assert.equal(f.writes[0].context.projectID, 'project-B');
  const rows = f.descriptors(a).reverse(); f.attach(a, 'project-A', { '1:ITEM1': 240, '1:ITEM2': 170 }, null, rows);
  assert.equal(f.height(a), '240px'); assert.equal(f.height(a, 1), '170px');
});

test('pointer cancellation, Escape, capture loss and window blur restore saved height and release busy guard', () => {
  const f = fixture(), table = f.makeTable(); f.attach(table, 'project-A', {}, 210);
  for (const mode of ['pointercancel', 'Escape', 'lostpointercapture', 'blur']) {
    f.dispatch(f.handle(table), 'pointerdown', { button: 0, pointerId: 6, clientY: 100 });
    f.dispatch(f.document, 'pointermove', { pointerId: 6, clientY: 160 }); assert.equal(f.height(table), '270px');
    if (mode === 'Escape') f.dispatch(f.document, 'keydown', { key: mode });
    else if (mode === 'lostpointercapture') f.dispatch(f.handle(table), mode);
    else if (mode === 'blur') f.dispatch(f.window, mode);
    else f.dispatch(f.document, mode, { pointerId: 6 });
    assert.equal(f.height(table), '210px'); assert.equal(f.manager.busy, false);
  }
  assert.equal(f.writes.length, 0); assert.deepEqual(f.settledBusy, [false, false, false, false]);
});

test('unrelated pointers, right click and no-change gestures do not persist a paper override', async () => {
  const f = fixture(), table = f.makeTable(); f.attach(table);
  f.dispatch(f.handle(table), 'pointerdown', { button: 2, pointerId: 1, clientY: 100 }); assert.equal(f.manager.busy, false);
  f.dispatch(f.handle(table), 'pointerdown', { button: 0, pointerId: 1, clientY: 100 });
  f.dispatch(f.document, 'pointermove', { pointerId: 9, clientY: 200 }); assert.equal(f.height(table), '');
  f.dispatch(f.document, 'pointerup', { pointerId: 9, clientY: 200 }); assert.equal(f.manager.busy, true);
  f.dispatch(f.document, 'pointermove', { pointerId: 1, clientY: 250 }); assert.equal(f.height(table), '380px');
  f.dispatch(f.document, 'pointerup', { pointerId: 1, clientY: 100 }); await settle();
  assert.equal(f.height(table), ''); assert.equal(f.writes.length, 0); assert.deepEqual(f.settledBusy, [false]);
});

test('a resize permission guard prevents operations and reverting permission mid-drag restores inherited height', async () => {
  const f = fixture(), table = f.makeTable(); f.attach(table, 'project-A', {}, 210); f.allowed(false);
  f.dispatch(f.handle(table), 'pointerdown', { button: 0, pointerId: 1, clientY: 100 }); assert.equal(f.manager.busy, false);
  f.dispatch(f.handle(table), 'keydown', { key: 'ArrowDown' }); await settle(); assert.equal(f.writes.length, 0);
  f.allowed(true);
  f.dispatch(f.handle(table), 'pointerdown', { button: 0, pointerId: 1, clientY: 100 });
  f.dispatch(f.document, 'pointermove', { pointerId: 1, clientY: 200 }); assert.equal(f.height(table), '310px');
  f.allowed(false); f.dispatch(f.document, 'pointerup', { pointerId: 1, clientY: 200 }); await settle();
  assert.equal(f.height(table), '210px'); assert.equal(f.manager.busy, false); assert.equal(f.writes.length, 0);
});

test('failed pending persistence restores the previous layout and blocks duplicate height commands', async () => {
  const f = fixture(), table = f.makeTable(); f.attach(table, 'project-A', { '1:ITEM1': 250 });
  let reject; f.save(() => new Promise((_, fail) => { reject = fail; }));
  f.dispatch(f.handle(table), 'keydown', { key: 'ArrowDown' });
  assert.equal(f.manager.busy, true); assert.equal(f.height(table), '260px');
  f.dispatch(f.handle(table, 1), 'keydown', { key: 'ArrowDown' }); assert.equal(f.writes.length, 1);
  assert.equal(f.handle(table).getAttribute('aria-disabled'), 'true');
  reject(new Error('无法保存行高')); await settle();
  assert.equal(f.height(table), '250px'); assert.equal(f.manager.busy, false);
  assert.deepEqual(f.notices, ['无法保存行高']); assert.deepEqual(f.settledBusy, [false]);
});

test('a callback declining an inherited-height reset leaves the saved override and sibling intact', async () => {
  const f = fixture(), table = f.makeTable(); f.attach(table, 'project-A', { '1:ITEM1': 370, '1:ITEM2': 480, '1:HIDDEN': 444 }, 190);
  f.save(() => false);
  f.dispatch(f.handle(table), 'keydown', { key: 'Home' }); await settle();
  assert.equal(f.height(table), '370px'); assert.equal(f.height(table, 1), '480px');
  assert.equal(f.manager.busy, false);
  assert.deepEqual(f.notices, ['行高未保存，请重试。']);
  assert.deepEqual(f.settledBusy, [false]);
});

test('editing inside the scroll wrapper and reattaching retains the textarea and content scroll position', () => {
  const f = fixture(), table = f.makeTable(); f.attach(table, 'project-A', { '1:ITEM1': 150 });
  const cell = f.row(table).querySelector('td[data-field]'), textarea = f.document.createElement('textarea');
  const wrapper = cell.querySelector('.rg-row-content'); wrapper.replaceChildren(textarea); wrapper.scrollTop = 120;
  textarea.value = '未保存的草稿';
  assert.equal(wrapper.firstChild, textarea); assert.equal(textarea.value, '未保存的草稿');
  f.attach(table, 'project-A', { '1:ITEM1': 190 });
  assert.equal(cell.querySelector('.rg-row-content'), wrapper); assert.equal(wrapper.scrollTop, 120);
  assert.equal(wrapper.firstChild, textarea); assert.equal(table.querySelectorAll('[data-row-resize]').length, 2);
});

test('disposing is reusable, cancels active drags and cannot let stale pending failures overwrite a replacement table', async () => {
  const f = fixture(), table = f.makeTable(); f.attach(table, 'project-A', { '1:ITEM1': 250 });
  f.dispatch(f.handle(table), 'pointerdown', { button: 0, pointerId: 1, clientY: 100 });
  f.dispatch(f.document, 'pointermove', { pointerId: 1, clientY: 180 });
  f.manager.dispose(); assert.equal(f.manager.busy, false); assert.equal(table.querySelectorAll('[data-row-resize]').length, 0);
  f.dispatch(f.document, 'pointerup', { pointerId: 1, clientY: 180 }); await settle(); assert.equal(f.writes.length, 0);
  f.attach(table, 'project-A', { '1:ITEM1': 250 });
  let reject; f.save(() => new Promise((_, fail) => { reject = fail; }));
  f.dispatch(f.handle(table), 'keydown', { key: 'ArrowDown' });
  f.attach(table, 'project-B', { '1:ITEM1': 450 });
  reject(new Error('旧项目保存失败')); await settle(); assert.equal(f.height(table), '450px');
});

test('invalid or duplicate row descriptors cannot create a partially controlled table', () => {
  const f = fixture(), table = f.makeTable(), rows = f.descriptors(table);
  assert.equal(f.manager.attach(table, { projectID: 'A', rows: [rows[0], rows[0]] }), false);
  assert.equal(table.querySelectorAll('[data-row-resize]').length, 0);
  assert.equal(f.manager.attach(table, { projectID: 'A', rows: [{ ...rows[0], key: 'bad' }] }), false);
  const other = f.makeTable(); assert.equal(f.manager.attach(table, { projectID: 'A', rows: [{ ...rows[0], element: f.row(other) }] }), false);
});
