const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseHTML } = require('linkedom');
const F = require('../plugin/content/fields.js');

function fixture(overrides = {}) {
  const { document, window } = parseHTML('<!doctype html><html><body></body></html>');
  const scrolls = [], focuses = [], notifications = [], subprojectSaves = [];
  const create = document.createElement.bind(document);
  document.createElement = tag => {
    const el = create(tag);
    if (tag === 'dialog') {
      el.showModal = () => { el.open = true; el.setAttribute('open', ''); };
      el.close = () => { el.open = false; el.removeAttribute('open'); };
    }
    if (tag === 'select') Object.defineProperty(el, 'value', { writable: true, value: '' });
    el.scrollIntoView = options => scrolls.push({ id: el.id, options });
    el.focus = options => focuses.push({ el, options });
    return el;
  };
  window.confirm = () => true;
  let project = { id: 'project-A', name: '项目 A' };
  let fields = F.defaults();
  let templates = [];
  let saves = 0;
  let rejectSave = false;
  let rejectSubprojects = false;
  let subprojectReads = 0;
  const options = { document, getProject: () => project, getFields: () => fields,
    getTemplates: () => templates, beforeOpen: () => true, notify(message) { notifications.push(message); },
    getSubprojects: () => { subprojectReads++; return [
      { id: 'project-B', name: '子项目 B', path: '项目 A / 子项目 B' },
      { id: 'project-C', name: '子项目 C', path: '项目 A / 子项目 B / 子项目 C' },
    ]; },
    saveFields: async next => { if (rejectSave) throw new Error('模拟保存失败'); fields = structuredClone(next); saves++; },
    saveTemplates: async next => { templates = structuredClone(next); },
    saveToSubprojects: async (next, ids) => {
      if (rejectSubprojects) throw new Error('子文件夹字段冲突，未保存');
      subprojectSaves.push({ fields: structuredClone(next), ids: [...ids] });
      fields = structuredClone(next); saves++;
      return { count: ids.length };
    }, ...overrides };
  const manager = new F.Manager(options);
  return { manager, document, window, fields: () => fields, templates: () => templates, saves: () => saves,
    options, scrolls, focuses, notifications, subprojectSaves, subprojectReads: () => subprojectReads,
    project(value) { project = value; }, reject(value) { rejectSave = value; }, rejectSubprojects(value) { rejectSubprojects = value; } };
}

test('default and built-in templates are independent copies; invalid or reserved labels fail', () => {
  const a = F.defaults(), b = F.defaults();
  a[0].requirement = '只改当前副本';
  assert.notEqual(a[0].requirement, b[0].requirement);
  const builtins = F.builtins();
  assert.deepEqual(builtins.map(t => t.name), ['通用文献分析', '实证研究', '理论与综述']);
  builtins[0].fields[0].label = '改名';
  assert.notEqual(F.builtins()[0].fields[0].label, '改名');
  assert.throws(() => F.normalize([{ id: 'custom_abc', label: '核心结论', visible: true }]), /原有字段名称/);
  assert.throws(() => F.normalize([{ id: 'custom_a', label: 'A', visible: true }, { id: 'custom_a', label: 'B', visible: true }]), /标识重复/);
  assert.throws(() => F.normalize([{ id: 'custom_a', label: 'A', aliases: ['旧名'], visible: true }, { id: 'custom_b', label: '旧名', visible: true }]), /历史名称/);
});

test('applying template reuses IDs by label and archives excluded definitions without mutating the source', () => {
  const existing = [...F.defaults(), { id: 'custom_original', label: '项目独有', requirement: '原要求', visible: true, archived: false }];
  const template = [{ id: 'custom_template', label: '项目独有', requirement: '模板要求', visible: true },
    { id: 'findings', label: '主要发现', requirement: '新要求', visible: true }];
  const applied = F.applyTemplate(existing, template);
  assert.equal(applied[0].id, 'custom_original');
  assert.equal(applied[0].requirement, '模板要求');
  assert.equal(applied.find(f => f.id === 'remarks').archived, true);
  assert.ok(applied.find(f => f.id === 'findings').aliases.includes('核心结论'));
  applied[0].requirement = '局部修改';
  assert.equal(template[0].requirement, '模板要求');
  assert.equal(existing.find(f => f.id === 'remarks').archived, false);
});

test('project fields stay draft until save, rename retains identity and aliases; cancel never writes', async () => {
  const f = fixture();
  await f.manager.open();
  const id = f.manager.draft[0].id;
  f.manager.draft[0].label = '本项目证据';
  f.manager.draft[0].requirement = '关注哪些证据？';
  assert.equal(f.fields()[0].label, '任务与证据类型');
  assert.equal(f.saves(), 0);
  await f.manager.save();
  assert.equal(f.fields()[0].id, id);
  assert.equal(f.fields()[0].label, '本项目证据');
  assert.ok(f.fields()[0].aliases.includes('任务与证据类型'));
  assert.equal(f.manager.dialog.open, false);
  await f.manager.open();
  f.manager.draft[0].label = '不要保存';
  f.window.confirm = () => false;
  assert.equal(f.manager.close(), false);
  assert.equal(f.manager.dialog.open, true);
  f.window.confirm = () => true;
  assert.equal(f.manager.close(), true);
  assert.equal(f.fields()[0].label, '本项目证据');
  assert.equal(f.saves(), 1);
});

function typeBulk(f, text) {
  const input = f.document.querySelector('#rg-bulk-text');
  input.value = text;
  input.dispatchEvent(new f.window.Event('input'));
}

test('bulk input creates ordered visible field drafts with stable IDs and preserves colons in descriptions', async () => {
  const f = fixture();
  await f.manager.open();
  assert.equal(f.document.querySelector('#rg-bulk-panel').hasAttribute('hidden'), true);
  f.document.querySelector('#rg-bulk-toggle').click();
  assert.equal(f.focuses.at(-1).el.id, 'rg-bulk-text');
  typeBulk(f, ' 参与者： 记录人数：男女各几人 ； 地点: 记录地点:城市 ;\r\n 交通工具： ;');
  f.document.querySelector('#rg-bulk-add').click();
  const additions = f.manager.draft.slice(-3);
  assert.deepEqual(additions.map(x => [x.label, x.requirement, x.visible]),
    [['参与者', '记录人数：男女各几人', true], ['地点', '记录地点:城市', true], ['交通工具', '', true]]);
  assert.equal(new Set(additions.map(x => x.id)).size, 3);
  assert.equal(f.manager.bulkText, '');
  assert.equal(f.saves(), 0);
  await f.manager.save();
  assert.deepEqual(f.fields().slice(-3), additions);
});

test('invalid pasted fields retain original input and the entire draft, including archived and historical names', async () => {
  const f = fixture();
  await f.manager.open();
  f.manager.addField();
  const existing = f.manager.draft.at(-1);
  Object.assign(existing, { label: '已归档', archived: true, visible: false, aliases: ['旧别名'] });
  f.manager.draft[0].label = '改过名字的字段';
  f.document.querySelector('#rg-bulk-toggle').click();
  const before = structuredClone(f.manager.draft);
  for (const [text, error] of [
    [' ; ； ', /至少一个字段/], ['研究地点：说明；没写冒号', /第 2 项缺少冒号/],
    ['：说明', /第 1 项缺少字段名称/], ['新指标：1;新指标:2', /新指标.*重复/],
    ['旧别名：说明', /旧别名.*重复/], ['已归档：说明', /已归档.*重复/],
    ['任务与证据类型：曾用名称', /原有字段名称|历史名称/],
    [`${'名'.repeat(81)}:说明`, /80 个字符/], [`数据来源：${'长'.repeat(5001)}`, /5000 个字符/],
  ]) {
    typeBulk(f, text);
    f.document.querySelector('#rg-bulk-add').click();
    assert.deepEqual(f.manager.draft, before);
    assert.equal(f.document.querySelector('#rg-bulk-text').value, text);
    assert.match(f.document.querySelector('#rg-bulk-error').textContent, error);
    assert.equal(f.focuses.at(-1).el.id, 'rg-bulk-text');
    assert.equal(f.saves(), 0);
  }
  typeBulk(f, '数据来源：');
  await f.manager.save();
  assert.equal(f.saves(), 1);
  assert.equal(f.fields().at(-1).label, '数据来源');
});

test('bulk limit accepts exactly the available active fields and includes pending input in normal save paths', async () => {
  const f = fixture();
  await f.manager.open();
  const initial = f.manager.draft.length;
  const capacity = F.MAX_FIELDS - initial;
  const items = Array.from({ length: capacity + 1 }, (_, i) => `自定义 ${i}:文本 ${i}`);
  f.document.querySelector('#rg-bulk-toggle').click();
  typeBulk(f, items.join('\n'));
  await f.manager.save();
  assert.equal(f.saves(), 0);
  assert.equal(f.manager.draft.length, initial);
  assert.match(f.document.querySelector('#rg-bulk-error').textContent, new RegExp(`还可添加 ${capacity} 个`));
  typeBulk(f, items.slice(0, -1).join('\n'));
  f.manager.templateName.value = '批量模板';
  await f.manager.saveTemplate();
  const ids = f.templates()[0].fields.map(field => field.id);
  assert.equal(ids.length, F.MAX_FIELDS);
  assert.equal(f.saves(), 0);
  f.manager.selectedSubprojects.add('project-C');
  await f.manager.saveSubprojects();
  assert.deepEqual(f.subprojectSaves[0].fields.map(field => field.id), ids);
  assert.deepEqual(f.subprojectSaves[0].ids, ['project-C']);
});

test('unsubmitted paste survives panel toggles, rerenders and refused cancel, and is discarded only on confirmed exit', async () => {
  const f = fixture();
  await f.manager.open();
  f.document.querySelector('#rg-bulk-toggle').click();
  typeBulk(f, '指标名称：填写要求');
  f.document.querySelector('#rg-bulk-toggle').click();
  f.document.querySelector('#rg-reorder-fields').click();
  f.window.confirm = () => false;
  assert.equal(f.manager.close(), false);
  f.document.querySelector('#rg-bulk-toggle').click();
  assert.equal(f.document.querySelector('#rg-bulk-text').value, '指标名称：填写要求');
  f.window.confirm = () => true;
  assert.equal(f.manager.close(), true);
  await f.manager.open();
  assert.equal(f.document.querySelector('#rg-bulk-text').value, '');
  assert.equal(f.manager.dirty(), false);
  assert.equal(f.saves(), 0);
});

test('save failure preserves draft and refuses saving into a project changed behind the dialog', async () => {
  const f = fixture();
  await f.manager.open();
  f.manager.draft[0].requirement = '不能丢失';
  f.reject(true);
  await f.manager.save();
  assert.equal(f.manager.dialog.open, true);
  assert.equal(f.manager.draft[0].requirement, '不能丢失');
  assert.ok(f.document.querySelector('#rg-fields-error').textContent.includes('模拟保存失败'));
  assert.equal(f.saves(), 0);
  f.reject(false);
  f.project({ id: 'project-B', name: '项目 B' });
  await f.manager.save();
  assert.ok(f.document.querySelector('#rg-fields-error').textContent.includes('当前项目已经变化'));
  assert.equal(f.saves(), 0);
});

test('saving and applying a reusable template copies requirements without modifying projects', async () => {
  const f = fixture();
  await f.manager.open();
  f.manager.draft[0].requirement = '通用要求';
  f.manager.templateName.value = '我的通用分析';
  await f.manager.saveTemplate();
  assert.equal(f.templates().length, 1);
  assert.equal(f.saves(), 0);
  f.manager.draft[0].requirement = '项目中的局部变化';
  assert.equal(f.templates()[0].fields[0].requirement, '通用要求');
  f.manager.templateSelect.value = `custom:${f.templates()[0].id}`;
  f.manager.loadTemplate();
  assert.equal(f.manager.draft[0].requirement, '通用要求');
  f.manager.draft[0].requirement = '应用后再改';
  assert.equal(f.templates()[0].fields[0].requirement, '通用要求');
  assert.equal(f.fields()[0].requirement, F.defaults()[0].requirement);
  assert.equal(f.saves(), 0);
});

test('loading a template gives visible draft feedback, keeps its selection and preserves the reusable template name', async () => {
  const f = fixture();
  await f.manager.open();
  f.manager.templateSelect.value = 'builtin:empirical';
  f.manager.templateName.value = '准备另存的模板名称';
  f.manager.loadTemplate();
  assert.equal(f.manager.templateSelect.value, 'builtin:empirical');
  assert.equal(f.manager.templateName.value, '准备另存的模板名称');
  assert.ok(f.document.querySelector('#rg-fields-status').textContent.includes('已载入“实证研究”'));
  assert.ok(f.document.querySelector('#rg-fields-status').textContent.includes('草稿'));
  assert.equal(f.document.querySelector('#rg-fields-list input[type="text"]').value, '研究问题与假设');
  assert.equal(f.scrolls.at(-1).id, 'rg-fields-status');
  assert.equal(f.saves(), 0);
  assert.equal(f.subprojectSaves.length, 0);
  f.manager.addField();
  assert.equal(f.manager.templateSelect.value, 'builtin:empirical');
  assert.equal(f.manager.templateName.value, '准备另存的模板名称');
  assert.ok(f.manager.dirty());
});

test('saving a reusable template keeps its selection but never writes project or subfolder fields', async () => {
  const f = fixture();
  await f.manager.open();
  f.manager.draft[0].requirement = '通用而非项目专用';
  f.manager.templateName.value = '通用模板';
  await f.manager.saveTemplate();
  assert.equal(f.manager.templateSelect.value, `custom:${f.templates()[0].id}`);
  assert.equal(f.manager.templateName.value, '');
  assert.ok(f.document.querySelector('#rg-fields-status').textContent.includes('本次仅保存模板'));
  assert.equal(f.saves(), 0);
  assert.equal(f.subprojectSaves.length, 0);
  assert.ok(f.manager.dirty());
  assert.equal(f.manager.dialog.open, true);
});

test('subfolder targets are explicit, show full paths and survive template preview and field changes', async () => {
  const f = fixture();
  await f.manager.open();
  assert.equal(f.subprojectReads(), 1);
  assert.equal(f.manager.selectedSubprojects.size, 0);
  assert.equal(f.document.querySelector('#rg-save-subprojects').disabled, true);
  assert.equal(f.document.querySelector('#rg-subprojects-section').hasAttribute('open'), false);
  assert.ok(f.document.querySelector('#rg-subprojects-section').textContent.includes('项目 A / 子项目 B / 子项目 C'));
  const checkbox = f.document.querySelector('[data-subproject-id="project-C"]');
  checkbox.checked = true;
  checkbox.dispatchEvent(new f.window.Event('change'));
  assert.equal(f.document.querySelector('#rg-save-subprojects').disabled, false);
  assert.equal(f.document.querySelector('#rg-subprojects-section').hasAttribute('open'), true);
  assert.equal(f.document.querySelector('#rg-subproject-select-all').indeterminate, true);
  f.manager.templateSelect.value = 'builtin:empirical';
  f.manager.loadTemplate();
  f.manager.addField();
  assert.equal(f.document.querySelector('[data-subproject-id="project-C"]').checked, true);
  assert.equal(!!f.document.querySelector('[data-subproject-id="project-B"]').checked, false);
  assert.equal(f.subprojectReads(), 1);
  await f.manager.saveSubprojects();
  assert.deepEqual(f.subprojectSaves[0].ids, ['project-C']);
  assert.equal(f.subprojectSaves[0].fields[0].label, '研究问题与假设');
  assert.equal(f.templates().length, 0);
  assert.equal(f.manager.dialog.open, false);
  assert.ok(f.notifications.at(-1).includes('1 个子文件夹'));
});

test('select all is optional and normal project save never applies to checked subfolders', async () => {
  const f = fixture();
  await f.manager.open();
  const all = f.document.querySelector('#rg-subproject-select-all');
  all.checked = true;
  all.dispatchEvent(new f.window.Event('change'));
  assert.equal(f.manager.selectedSubprojects.size, 2);
  assert.equal(f.document.querySelector('#rg-subproject-select-all').checked, true);
  f.manager.draft[0].requirement = '仅保存在父项目';
  await f.manager.save();
  assert.equal(f.saves(), 1);
  assert.equal(f.subprojectSaves.length, 0);
  assert.equal(f.fields()[0].requirement, '仅保存在父项目');
});

test('failed subfolder save retains dirty draft, chosen targets and visible error for retry', async () => {
  const f = fixture();
  await f.manager.open();
  f.manager.selectedSubprojects.add('project-B');
  f.manager.draft[0].requirement = '必须保留的父项目要求';
  f.manager.render();
  f.rejectSubprojects(true);
  await f.manager.saveSubprojects();
  assert.ok(f.manager.dirty());
  assert.equal(f.manager.draft[0].requirement, '必须保留的父项目要求');
  assert.equal(f.document.querySelector('[data-subproject-id="project-B"]').checked, true);
  assert.equal(f.document.querySelector('#rg-save-subprojects').disabled, false);
  assert.ok(f.document.querySelector('#rg-fields-error').textContent.includes('未保存'));
  assert.equal(f.scrolls.at(-1).id, 'rg-fields-error');
  assert.equal(f.saves(), 0);
  assert.equal(f.subprojectSaves.length, 0);
  assert.equal(f.manager.busy, false);
  assert.equal(f.manager.dialog.open, true);
  f.rejectSubprojects(false);
  await f.manager.saveSubprojects();
  assert.equal(f.subprojectSaves.length, 1);
  assert.equal(f.manager.dialog.open, false);
});

test('compact field ordering preserves identity, properties, archives, selection and scroll until explicit save', async () => {
  const f = fixture();
  await f.manager.open();
  f.manager.selectedSubprojects.add('project-C');
  f.manager.templateSelect.value = 'builtin:general';
  f.manager.draft[2].archived = true;
  f.manager.draft[2].visible = false;
  const archived = structuredClone(f.manager.draft[2]);
  const moved = f.manager.draft[0];
  const movedBefore = structuredClone(moved);
  f.document.querySelector('#rg-reorder-fields').click();
  assert.equal(f.document.querySelector('#rg-reorder-panel').hasAttribute('hidden'), false);
  const orderBefore = f.manager.draft.filter(field => !field.archived).map(field => field.id);
  f.document.querySelector('.rg-fields-order-list').scrollTop = 42;
  f.document.querySelector(`[data-reorder-field-id="${moved.id}"] [data-reorder-direction="down"]`).click();
  const orderAfter = f.manager.draft.filter(field => !field.archived).map(field => field.id);
  assert.deepEqual(orderAfter, [orderBefore[1], orderBefore[0], ...orderBefore.slice(2)]);
  assert.deepEqual(f.manager.draft.find(field => field.id === archived.id), archived);
  assert.deepEqual(f.manager.draft.find(field => field.id === moved.id), movedBefore);
  assert.equal(f.document.querySelector('.rg-fields-order-list').scrollTop, 42);
  assert.equal(f.focuses.at(-1).el.getAttribute('data-reorder-direction'), 'down');
  assert.equal(f.focuses.at(-1).el.parentElement.getAttribute('data-reorder-field-id'), moved.id);
  assert.equal(f.manager.templateSelect.value, 'builtin:general');
  assert.equal(f.document.querySelector('[data-subproject-id="project-C"]').checked, true);
  assert.equal(f.saves(), 0);
  // The same down control remains focused after another move.
  f.focuses.at(-1).el.click();
  assert.equal(f.manager.draft.filter(field => !field.archived)[2].id, moved.id);
  assert.equal(f.focuses.at(-1).el.getAttribute('data-reorder-direction'), 'down');
  await f.manager.save();
  assert.equal(f.fields().filter(field => !field.archived)[2].id, moved.id);
  assert.equal(f.subprojectSaves.length, 0);
});

test('a late beforeOpen result cannot replace a newer project dialog session', async () => {
  let release;
  const first = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const f = fixture({ beforeOpen: () => ++calls === 1 ? first : true });
  const oldOpen = f.manager.open();
  f.project({ id: 'project-B', name: '新项目 B' });
  await f.manager.open();
  f.manager.draft[0].requirement = '新会话的草稿';
  release(true);
  await oldOpen;
  assert.equal(f.manager.project.id, 'project-B');
  assert.equal(f.manager.draft[0].requirement, '新会话的草稿');
  assert.equal(f.subprojectReads(), 1);
});

test('an async save result from an obsolete session cannot close or overwrite a reopened dialog', async () => {
  let release;
  const saved = new Promise(resolve => { release = resolve; });
  const f = fixture({ saveFields: () => saved });
  await f.manager.open();
  f.manager.draft[0].requirement = '旧会话';
  const pending = f.manager.save();
  // Native window teardown can close the modal while an operation is pending.
  f.manager.dialog.close();
  f.manager.busy = false;
  f.project({ id: 'project-B', name: '新项目 B' });
  await f.manager.open();
  f.manager.draft[0].requirement = '新会话不能被改';
  release();
  await pending;
  assert.equal(f.manager.dialog.open, true);
  assert.equal(f.manager.project.id, 'project-B');
  assert.equal(f.manager.draft[0].requirement, '新会话不能被改');
  assert.ok(f.manager.dirty());
  assert.equal(f.notifications.length, 0);
});

test('selected subfolders make the combined save primary in the sticky footer with an explicit current-only alternative', async () => {
  const f = fixture();
  await f.manager.open();
  assert.equal(f.document.querySelector('#rg-save-subprojects').hasAttribute('hidden'), true);
  assert.ok(f.document.querySelector('#rg-save-fields').classList.contains('primary'));
  f.manager.selectedSubprojects.add('project-C');
  f.manager.render();
  const combined = f.document.querySelector('#rg-save-subprojects');
  assert.equal(combined.closest('.rg-fields-footer'), f.document.querySelector('.rg-fields-footer'));
  assert.equal(combined.hasAttribute('hidden'), false);
  assert.ok(combined.classList.contains('primary'));
  const currentOnly = f.document.querySelector('#rg-save-fields');
  assert.equal(currentOnly.textContent, '仅保存本项目');
  assert.equal(currentOnly.classList.contains('primary'), false);
  f.document.querySelector('#rg-reorder-fields').click();
  const moved = f.manager.draft[0];
  f.manager.moveField(moved, 1, true);
  assert.equal(f.document.querySelector('#rg-save-subprojects').hasAttribute('hidden'), false);
  assert.equal(f.document.querySelector('#rg-save-fields').textContent, '仅保存本项目');
  assert.equal(f.subprojectSaves.length, 0);
  await f.manager.saveSubprojects();
  assert.deepEqual(f.subprojectSaves[0].ids, ['project-C']);
});


test('field manager explains shared content separately from project-specific prompts and display settings', async () => {
  const f = fixture();
  await f.manager.open();
  assert.equal(F.relatedValues, undefined);
  const guidance = f.document.querySelector('#rg-fields-sharing-help');
  assert.ok(guidance);
  assert.equal(f.manager.dialog.getAttribute('aria-describedby'), guidance.id);
  assert.match(guidance.textContent, /同一 Zotero 文献复用同一字段/);
  assert.match(guidance.textContent, /所有项目中共用/);
  assert.match(guidance.textContent, /仅改名或修改填写要求不会分开内容/);
  assert.match(guidance.textContent, /添加不同字段/);
  assert.match(f.manager.dialog.textContent, /字段名称、填写要求、顺序和显示状态按项目保存/);
  assert.match(f.manager.dialog.textContent, /从同一模板添加的新字段保留同一身份/);
  const id = f.manager.draft[0].id;
  f.manager.draft[0].label = '本项目中的显示名称';
  f.manager.draft[0].requirement = '仅调整本项目的提示';
  assert.equal(f.manager.preparedFields()[0].id, id, 'editing a project definition must not silently fork its shared identity');
  assert.equal(f.saves(), 0);
});

test('newly created fields remain distinct while a reused template retains a new field identity', async () => {
  const a = fixture(), b = fixture();
  await a.manager.open();
  await b.manager.open();
  a.manager.addField();
  b.manager.addField();
  const aNew = a.manager.draft.at(-1), bNew = b.manager.draft.at(-1);
  assert.notEqual(aNew.id, bNew.id, 'different newly created fields keep distinct stable identities');
  assert.equal(aNew.label, bNew.label, 'identical placeholder labels must not establish identity');
  const target = F.applyTemplate(F.defaults(), [aNew]);
  assert.equal(target.find(field => !field.archived).id, aNew.id, 'a template adding a previously absent field preserves its identity');
  assert.equal(aNew.id, a.manager.draft.at(-1).id);
  assert.equal(bNew.id, b.manager.draft.at(-1).id);
  assert.equal(a.saves(), 0);
  assert.equal(b.saves(), 0);
});

const legacyField = (id, label = '研究证据', requirement = '记录原文及页码', extras = {}) => ({ id, label, requirement, visible: true, ...extras });
const legacyProject = (id, fields, libraryID = 1) => ({ id, libraryID, fields });

test('legacy shared aliases match exact current names and whitespace-normalized requirements deterministically', () => {
  const projects = [legacyProject('project-z', [legacyField('custom_z', '研究证据', ' 记录原文\t及\n页码 ')]),
    legacyProject('project-a', [legacyField('custom_a', '研究证据', '记录原文 及 页码')]),
    legacyProject('project-m', [legacyField('custom_m', '研究证据', '记录原文  及  页码')])];
  const before = structuredClone(projects);
  const aliases = F.legacySharedAliases(projects);
  assert.deepEqual(aliases, { 1: { custom_m: 'custom_a', custom_z: 'custom_a' } });
  assert.deepEqual(F.legacySharedAliases([...projects].reverse()), aliases);
  assert.deepEqual(JSON.parse(JSON.stringify(aliases)), aliases);
  assert.deepEqual(projects, before);
  assert.equal(Object.hasOwn(aliases[1], 'custom_a'), false, 'canonical identity entries are omitted');
});

test('legacy aliases never cross libraries or equate current names by historical aliases, casing or changed requirements', () => {
  const projects = [legacyProject('a', [legacyField('custom_a', '证据', '记录原文', { aliases: ['历史证据'] })]),
    legacyProject('different-prompt', [legacyField('custom_b', '证据', '记录个人解释')]),
    legacyProject('old-name', [legacyField('custom_c', '历史证据', '记录原文')]),
    legacyProject('label-spaces', [legacyField('custom_d', '证 据', '记录原文')]),
    legacyProject('case-a', [legacyField('custom_case_a', 'Evidence', 'Read original')]),
    legacyProject('case-b', [legacyField('custom_case_b', 'evidence', 'Read original')]),
    legacyProject('other-library', [legacyField('custom_aa', '证据', '记录原文')], 2)];
  assert.deepEqual(F.legacySharedAliases(projects), {});
  projects.push(legacyProject('other-library-match', [legacyField('custom_zz', '证据', '记录原文')], 2));
  assert.deepEqual(F.legacySharedAliases(projects), { 2: { custom_zz: 'custom_aa' } });
});

test('legacy matching ignores archived definitions and leaves already-shared stable identities untouched', () => {
  const projects = [legacyProject('a', [legacyField('findings', '本项目结论', '本项目要求'),
    legacyField('custom_archived', '证据', '记录原文', { archived: true })]),
    legacyProject('b', [legacyField('findings', '核心结论', '另一项目要求'), legacyField('custom_active', '证据', '记录原文')])];
  assert.deepEqual(F.legacySharedAliases(projects), {});
  assert.deepEqual(F.legacySharedAliases([legacyProject('a', [legacyField('custom_z', '证据', '')]),
    legacyProject('b', [{ id: 'custom_a', label: '证据' }])]), { 1: { custom_z: 'custom_a' } });
});

test('legacy aliases reject an entire transitive component that would collapse distinct fields in one project', () => {
  const projects = [
    legacyProject('contains-both', [legacyField('custom_a', '名称 A'), legacyField('custom_c', '名称 C')]),
    legacyProject('renamed-a', [legacyField('custom_a', '名称 B')]),
    legacyProject('matches-a', [legacyField('custom_b', '名称 A')]),
    legacyProject('matches-renamed', [legacyField('custom_c', '名称 B')]),
    legacyProject('safe-1', [legacyField('custom_safe_z', '另一个独立组')]),
    legacyProject('safe-2', [legacyField('custom_safe_a', '另一个独立组')]),
  ];
  assert.deepEqual(F.legacySharedAliases(projects), { 1: { custom_safe_z: 'custom_safe_a' } });
  // Separate records for one project still count as that same project's fields.
  assert.deepEqual(F.legacySharedAliases([
    legacyProject('same-project', [legacyField('custom_a')]), legacyProject('same-project', [legacyField('custom_b')]),
    legacyProject('third', [legacyField('custom_c')]),
  ]), {});
});

test('legacy aliases follow stable-identity rename bridges without using aliases as matching edges', () => {
  const projects = [legacyProject('a', [legacyField('custom_a', '旧显示名称')]),
    legacyProject('b', [legacyField('custom_b', '旧显示名称')]),
    legacyProject('c', [legacyField('custom_b', '新显示名称')]),
    legacyProject('d', [legacyField('custom_c', '新显示名称')])];
  assert.deepEqual(F.legacySharedAliases(projects), { 1: { custom_b: 'custom_a', custom_c: 'custom_a' } });
});

test('legacy alias computation is sparse and skips invalid snapshots without mutating field identities', () => {
  assert.deepEqual(F.legacySharedAliases(null), {});
  const projects = [null, legacyProject('missing-fields', null), { id: 'no-library', fields: [] },
    legacyProject('a', [legacyField('custom_z'), legacyField('bad id', 'invalid'),
      legacyField('constructor', 'unsafe'), legacyField('custom_no_name', ''), legacyField('custom_bad_requirement', '研究证据', {})]),
    legacyProject('b', [legacyField('custom_a')]), legacyProject('empty-library', [], 3)];
  const aliases = F.legacySharedAliases(projects);
  assert.deepEqual(aliases, { 1: { custom_z: 'custom_a' } });
  assert.equal(projects[3].fields[0].id, 'custom_z');
  aliases[1].custom_z = 'caller-edit';
  assert.deepEqual(F.legacySharedAliases(projects), { 1: { custom_z: 'custom_a' } });
});

test('inline fields keep visibility, identity and edited values through removal and undo', async () => {
  const f = fixture();
  await f.manager.open();
  const get = selector => f.document.querySelector(selector);
  assert.match(get('.rg-field-count').textContent, /7 个字段 · 显示 4 列/);
  assert.equal(get('.rg-fields-templates').hasAttribute('open'), false);
  const originalID = f.fields()[0].id;
  for (const [selector, value] of [['.rg-fields-name input', '分析对象'], ['.rg-fields-requirement textarea', '记录类型\n注明依据']]) {
    const input = get(selector);
    input.value = value;
    input.dispatchEvent(new f.window.Event('input'));
  }
  const check = get('.rg-fields-card input[type=checkbox]');
  assert.match(check.getAttribute('aria-label'), /分析对象/);
  check.checked = false;
  check.dispatchEvent(new f.window.Event('change'));
  assert.match(get('.rg-field-count').textContent, /显示 3 列/);
  get('.rg-field-remove').click();
  assert.match(get('.rg-field-count').textContent, /6 个字段/);
  get('#rg-undo-remove').click();
  assert.equal(Boolean(get('.rg-fields-card input[type=checkbox]').checked), false);
  assert.equal(f.manager.draft[0].visible, false);
  assert.equal(get('.rg-fields-requirement textarea').value, '记录类型\n注明依据');
  assert.equal(get('.rg-fields-card').dataset.fieldId, originalID);
  get('#rg-show-all').click();
  assert.match(get('.rg-field-count').textContent, /显示 7 列/);
  assert.equal(f.saves(), 0);
  await f.manager.save();
  assert.equal(f.fields()[0].label, '分析对象');
  assert.equal(f.fields()[0].visible, true);
  assert.equal(f.fields()[0].id, originalID);
});

test('drag reorders active fields by insertion and ignores external drops without changing archived entries', async () => {
  const f = fixture();
  await f.manager.open();
  const original = f.manager.draft.slice();
  original[1].archived = true;
  f.manager.render();
  const rows = () => [...f.document.querySelectorAll('.rg-fields-card')];
  const event = name => Object.assign(new f.window.Event(name, { bubbles: true, cancelable: true }), {
    dataTransfer: { setData() {} },
  });
  rows()[3].dispatchEvent(event('drop'));
  assert.deepEqual(f.manager.draft, original);
  rows()[0].querySelector('.rg-field-grip').dispatchEvent(event('dragstart'));
  rows()[3].dispatchEvent(event('dragover'));
  assert.equal(rows()[3].dataset.drop, 'after');
  rows()[3].dispatchEvent(event('drop'));
  assert.deepEqual(f.manager.draft, [2,1,3,4,0,5,6].map(i => original[i]));
  assert.equal(f.saves(), 0);
  rows()[3].querySelector('.rg-field-grip').dispatchEvent(event('dragstart'));
  rows()[0].dispatchEvent(event('drop'));
  assert.deepEqual(f.manager.draft, original);
});

test('adding a field exits compact mode and a save shortcut saves only the current project', async () => {
  const f = fixture();
  await f.manager.open();
  f.manager.selectedSubprojects.add('project-B');
  f.document.querySelector('#rg-reorder-fields').click();
  assert.equal(f.document.querySelector('#rg-fields-list').hasAttribute('hidden'), true);
  f.document.querySelector('#rg-add-field').click();
  assert.equal(f.document.querySelector('#rg-fields-list').hasAttribute('hidden'), false);
  assert.equal(f.focuses.at(-1).el.value, '新字段');
  const save = new f.window.Event('keydown', { cancelable: true });
  Object.assign(save, { key: 's', metaKey: true });
  f.manager.dialog.dispatchEvent(save);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.saves(), 1);
  assert.equal(f.subprojectSaves.length, 0);
  assert.equal(f.fields().length, 8);
});
