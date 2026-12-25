const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DOMParser } = require('linkedom');
const C = require('../plugin/content/core.js');
const Repository = require('../plugin/content/repository.js');

function fixture() {
  const items = new Map();
  let nextID = 10;
  const library = { libraryType: 'user', libraryID: 1, name: '我的文献库', editable: true };
  class Item {
    constructor(type = 'journalArticle') { this.type = type; this.id = nextID++; this.key = `ITEM${this.id}`; this.libraryID = 1; this.parentID = null; this.tags = []; this.html = ''; this.deleted = false; this.notes = []; this.attachments = []; }
    isRegularItem() { return this.type === 'journalArticle'; }
    isAttachment() { return this.type === 'attachment'; }
    isNote() { return this.type === 'note'; }
    isEditable() { return library.editable; }
    getNotes() { return this.notes.filter(id => !items.get(id).deleted); }
    getAttachments() { return this.attachments; }
    getTags() { return this.tags.map(tag => ({ tag })); }
    addTag(tag) { this.tags.push(tag); }
    getNote() { return this.html; }
    setNote(html) { this.html = html; }
    getField(name) { return { title: this.title || '未批注文献', date: '2026', citationKey: 'Example2026' }[name] || ''; }
    getDisplayTitle() { return this.getField('title'); }
    getCreators() { return [{ firstName: '三', lastName: '张', creatorType: 'author' }]; }
    async save() { items.set(this.id, this); if (this.parentID) { const p = items.get(this.parentID); if (!p.notes.includes(this.id)) p.notes.push(this.id); } return this.id; }
  }
  const parent = new Item(); items.set(parent.id, parent);
  const makeCol = (id, key, name, parentID = null, itemIDs = []) => ({ id, key, name, parentID, libraryID: 1, async loadDataType() {}, getChildItems() { return itemIDs; } });
  const a = makeCol(1, 'PROJECTA', '远程监控', null, [parent.id]);
  const b = makeCol(2, 'PROJECTB', '驾驶疲劳', null, [parent.id]);
  const sub = makeCol(3, 'PROJECTC', '子分类', 1, [parent.id]);
  const Z = {
    Libraries: { getAll: () => [library], get: () => library },
    Collections: { getByLibrary: () => [a, b, sub], getByParent: id => id === 1 ? [sub] : [] },
    Items: { getAsync: async ids => Array.isArray(ids) ? ids.map(id => items.get(id)) : items.get(ids), loadDataTypes: async () => {} },
    Item, DB: { executeTransaction: async fn => fn() },
    getMainWindow: () => ({ ZoteroPane: { getSelectedCollection: () => a } }),
    CreatorTypes: { getID: () => 1 },
  };
  const repo = new Repository(Z, C, DOMParser);
  const [projectA, projectB] = repo.projects();
  const row = { id: parent.id, key: parent.key, libraryID: 1, editable: true };
  return { repo, Z, Item, parent, row, items, library, projectA, projectB, a };
}

test('one paper saves independent notes in two projects; switching back restores values', async () => {
  const f = fixture();
  await f.repo.saveField(f.projectA, f.row, 'remarks', '项目 A 的备注', '');
  await f.repo.saveField(f.projectB, f.row, 'remarks', '项目 B 的备注', '');
  const a = await f.repo.noteFor(f.parent, f.projectA);
  const b = await f.repo.noteFor(f.parent, f.projectB);
  assert.equal(a.values.remarks, '项目 A 的备注');
  assert.equal(b.values.remarks, '项目 B 的备注');
  assert.notEqual(a.note.id, b.note.id);
  assert.equal(f.parent.notes.length, 2);
});

test('loading multiple projects retains duplicate paper identities with independent values, highlights and schemas', async () => {
  const f = fixture();
  f.projectA.fields = [{ id: 'remarks', label: '项目甲备注', aliases: ['甲旧名'], visible: true }];
  f.projectB.fields = [{ id: 'remarks', label: '项目乙备注', aliases: ['乙旧名'], visible: true }];
  await f.repo.saveField(f.projectA, f.row, 'remarks', '项目甲的事实', '', {
    highlights: [{ start: 0, end: 3, color: 'yellow' }], expectedHighlights: [],
  });
  await f.repo.saveField(f.projectB, f.row, 'remarks', '项目乙的事实', '', {
    highlights: [{ start: 3, end: 6, color: 'blue' }], expectedHighlights: [],
  });
  const rows = await f.repo.loadProjects([f.projectB, f.projectA]);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(row => [row.id, row.key]), [[f.parent.id, f.parent.key], [f.parent.id, f.parent.key]]);
  assert.deepEqual(rows.map(row => row.projectID), [f.projectB.id, f.projectA.id]);
  assert.deepEqual(rows.map(row => row.projectName), [f.projectB.name, f.projectA.name]);
  assert.deepEqual(rows.map(row => row.values.remarks), ['项目乙的事实', '项目甲的事实']);
  assert.deepEqual(rows.map(row => row.highlights.remarks), [
    [{ start: 3, end: 6, color: 'blue' }], [{ start: 0, end: 3, color: 'yellow' }],
  ]);
  assert.notEqual(rows[0].noteKey, rows[1].noteKey);
  assert.notEqual(rows[0].project.fields, f.projectB.fields);
  assert.notEqual(rows[0].project.fields[0].aliases, f.projectB.fields[0].aliases);
  assert.notEqual(rows[0].project.fields, rows[1].project.fields);
  assert.deepEqual(rows.map(row => row.relatedAnalyses.map(source => [source.projectID, source.values.remarks])), [
    [[f.projectA.id, '项目甲的事实']], [[f.projectB.id, '项目乙的事实']],
  ]);
  assert.notEqual(rows[0].relatedAnalyses[0].values, rows[1].values);
  assert.notEqual(rows[0].relatedAnalyses[0].fields, rows[1].project.fields);
  rows[0].project.fields[0].aliases.push('只改返回快照');
  rows[0].values.remarks = '只改乙项目行';
  assert.deepEqual(f.projectB.fields[0].aliases, ['乙旧名']);
  assert.equal(rows[1].values.remarks, '项目甲的事实');
  assert.equal((await f.repo.noteFor(f.parent, f.projectB)).values.remarks, '项目乙的事实');
});

test('multi-project loading keeps cross-library equal collection and paper keys separate', async () => {
  const f = fixture();
  const group = { libraryID: 2, libraryType: 'group', groupID: 200, name: 'Fixture Group', editable: true };
  const groupPaper = new f.Item(); groupPaper.libraryID = 2; groupPaper.key = f.parent.key;
  f.items.set(groupPaper.id, groupPaper);
  const groupCollection = { id: 20, libraryID: 2, key: f.a.key, name: f.a.name,
    getChildItems: () => [groupPaper.id] };
  f.Z.Libraries.getAll = () => [f.library, group];
  const personalCollections = f.Z.Collections.getByLibrary(1);
  f.Z.Collections.getByLibrary = libraryID => libraryID === 1 ? personalCollections : [groupCollection];
  const groupProject = f.repo.projects().find(project => project.libraryID === 2);
  const rows = await f.repo.loadProjects([f.projectA, groupProject], { [f.projectA.id]: false, [groupProject.id]: false });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(row => [row.libraryID, row.id, row.key, row.projectID]), [
    [1, f.parent.id, f.parent.key, f.projectA.id], [2, groupPaper.id, f.parent.key, groupProject.id],
  ]);
  assert.notEqual(rows[0].project.id, rows[1].project.id);
  assert.notEqual(rows[0].itemURL, rows[1].itemURL);
  assert.equal(rows[1].project.library.libraryType, 'group');
});

test('multi-project loading snapshots all schemas and recursive preferences before sequential reads begin', async () => {
  const f = fixture(), calls = [];
  const sharedFields = [{ id: 'remarks', label: '原始名称', aliases: ['原始别名'], visible: true }];
  f.projectA.fields = f.projectB.fields = sharedFields;
  const recursive = { [f.projectA.id]: false, [f.projectB.id]: true };
  f.repo.loadProject = async (project, descendants) => {
    calls.push([project.id, descendants]);
    sharedFields[0].label = '读取中改名'; sharedFields[0].aliases.push('读取中新增');
    recursive[f.projectB.id] = false;
    return [{ id: f.parent.id, key: f.parent.key, values: {} }];
  };
  const rows = await f.repo.loadProjects([f.projectA, f.projectB], recursive);
  assert.deepEqual(calls, [[f.projectA.id, false], [f.projectB.id, true]]);
  assert.deepEqual(rows.map(row => row.project.fields[0].label), ['原始名称', '原始名称']);
  assert.deepEqual(rows.map(row => row.project.fields[0].aliases), [['原始别名'], ['原始别名']]);
  assert.notEqual(rows[0].project.fields, rows[1].project.fields);
});

test('duplicate, missing and mismatched multi-project selections reject before loading any project', async () => {
  const f = fixture();
  let loads = 0;
  f.repo.loadProject = async () => { loads++; return []; };
  for (const projects of [[f.projectA, f.projectA], [f.projectA, null],
    [f.projectA, { ...f.projectB, id: 'user:collection:MISSING1' }],
    [f.projectA, { ...f.projectB, libraryID: 2 }], [f.projectA, { ...f.projectB, collectionKey: 'MISSING1' }]]) {
    await assert.rejects(f.repo.loadProjects(projects), /项目|重复/);
  }
  assert.equal(loads, 0);
  assert.deepEqual(await f.repo.loadProjects([]), []);
  await assert.rejects(f.repo.loadProjects(null), /无效/);
  await assert.rejects(f.repo.loadProjects([f.projectA], null), /无效/);
  await assert.rejects(f.repo.loadProjects([f.projectA], {}, {}), /无效/);
});

async function relatedNote(f, project, { paper = f.parent, fields = project.fields || C.FIELDS, values = {}, highlights = {}, tags,
  html = C.createNote(project.name, values, fields, highlights), libraryID = paper.libraryID } = {}) {
  const note = new f.Item('note');
  note.parentID = paper.id; note.libraryID = libraryID;
  for (const tag of tags || [C.noteTag(project.id)]) note.addTag(tag);
  note.setNote(html); await note.save();
  return note;
}

test('an unselected source project supplies read-only custom and archived analysis on the exact paper', async () => {
  const f = fixture();
  f.projectB.fields = [
    { id: 'custom_question', label: '原研究问题', requirement: '父项目关注的问题', aliases: [], visible: false },
    { id: 'custom_history', label: '历史分析', aliases: [], visible: true },
  ];
  await f.repo.saveField(f.projectA, f.row, 'remarks', '本项目的人工备注', '');
  const source = await relatedNote(f, f.projectB, { values: { custom_question: '其他项目研究问题', custom_history: '归档内容' },
    highlights: { custom_question: [{ start: 0, end: 4, color: 'yellow' }] } });
  source.html = source.html.replace(/ data-plm-field="[^"]+"/g, '');
  f.projectB.fields[0].label = '项目专用研究问题';
  f.projectB.fields[0].aliases.push('原研究问题');
  f.projectB.fields[1].archived = true;
  const sourceFieldsBefore = structuredClone(f.projectB.fields);
  const sourceHTMLBefore = source.html;
  const collectionB = f.Z.Collections.getByLibrary(1).find(collection => collection.key === f.projectB.collectionKey);
  collectionB.getChildItems = () => { throw new Error('must not read the unselected source collection'); };
  let writes = 0;
  f.Item.prototype.save = async () => { writes++; throw new Error('read-only loading must not save'); };
  f.Z.DB.executeTransaction = async () => { writes++; throw new Error('read-only loading must not start transactions'); };
  const rows = await f.repo.loadProjects([f.projectA], { [f.projectA.id]: false },
    project => project.id === f.projectB.id ? f.projectB.fields : C.FIELDS);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].values.remarks, '本项目的人工备注');
  assert.equal(rows[0].editable, true);
  assert.equal(rows[0].noteError, '');
  assert.deepEqual(rows[0].relatedAnalyses.map(analysis => analysis.projectID), [f.projectB.id]);
  const analysis = rows[0].relatedAnalyses[0];
  assert.equal(analysis.projectName, f.projectB.name);
  assert.equal(analysis.projectPath, f.projectB.path);
  assert.equal(analysis.values.custom_question, '其他项目研究问题');
  assert.equal(analysis.values.custom_history, '归档内容');
  assert.deepEqual(analysis.highlights.custom_question, [{ start: 0, end: 4, color: 'yellow' }]);
  assert.equal(analysis.fields[0].visible, false);
  assert.equal(analysis.fields[1].archived, true);
  analysis.fields[0].aliases.push('只修改返回副本');
  analysis.values.custom_question = '只修改显示副本';
  analysis.highlights.custom_question[0].color = 'pink';
  assert.deepEqual(f.projectB.fields, sourceFieldsBefore);
  assert.equal(source.html, sourceHTMLBefore);
  assert.equal(writes, 0);
});

test('one load generation reads each paper child-note list once and a later generation sees fresh source notes', async () => {
  const f = fixture();
  await relatedNote(f, f.projectA, { values: { remarks: '甲内容' } });
  const noteB = await relatedNote(f, f.projectB, { values: { remarks: '乙内容' } });
  const getNotes = f.parent.getNotes.bind(f.parent);
  let childReads = 0, noteLoads = 0;
  f.parent.getNotes = () => { childReads++; return getNotes(); };
  const loadDataTypes = f.Z.Items.loadDataTypes;
  f.Z.Items.loadDataTypes = async (items, types) => {
    if (types.includes('note')) noteLoads++;
    return loadDataTypes(items, types);
  };
  const rows = await f.repo.loadProjects([f.projectA, f.projectB]);
  assert.equal(childReads, 1);
  assert.equal(noteLoads, 1);
  assert.equal(rows[0].relatedAnalyses[0].values.remarks, '乙内容');
  assert.equal(rows[1].relatedAnalyses[0].values.remarks, '甲内容');
  rows[0].relatedAnalyses[0].fields[0].label = '只改甲行的相关快照';
  rows[0].relatedAnalyses[0].values.remarks = '只改甲行';
  assert.equal(rows[1].values.remarks, '乙内容');
  noteB.html = C.updateNote(noteB.html, 'remarks', '乙内容更新', DOMParser);
  const fresh = await f.repo.loadProjects([f.projectA]);
  assert.equal(childReads, 2);
  assert.equal(noteLoads, 2);
  assert.equal(fresh[0].relatedAnalyses[0].values.remarks, '乙内容更新');
});

test('related notes never match another item or library by equal paper or collection keys', async () => {
  const f = fixture();
  await relatedNote(f, f.projectA, { values: { remarks: '当前项目' } });
  const real = await relatedNote(f, f.projectB, { values: { remarks: '同一条目的其他项目' } });
  const otherPaper = new f.Item(); otherPaper.key = f.parent.key; f.items.set(otherPaper.id, otherPaper);
  const wrongParent = await relatedNote(f, f.projectB, { paper: otherPaper, values: { remarks: '另一个条目，禁止串读' } });
  const group = { libraryID: 2, libraryType: 'group', groupID: 200, name: '群组库', editable: true };
  const groupPaper = new f.Item(); groupPaper.libraryID = 2; groupPaper.key = f.parent.key; f.items.set(groupPaper.id, groupPaper);
  const groupCollection = { id: 20, libraryID: 2, key: f.projectB.collectionKey, name: f.projectB.name,
    getChildItems: () => [groupPaper.id] };
  const personalCollections = f.Z.Collections.getByLibrary(1);
  f.Z.Libraries.getAll = () => [f.library, group];
  f.Z.Collections.getByLibrary = libraryID => libraryID === 1 ? personalCollections : [groupCollection];
  const groupProject = f.repo.projects().find(project => project.libraryID === 2);
  const groupNote = await relatedNote(f, groupProject, { paper: groupPaper, values: { remarks: '群组条目内容' } });
  const wrongLibrary = await relatedNote(f, groupProject, { paper: f.parent, libraryID: 2, values: { remarks: '跨库伪子笔记' } });
  f.parent.notes.push(wrongParent.id, groupNote.id);
  const rows = await f.repo.loadProjects([f.projectA], { [f.projectA.id]: false });
  assert.deepEqual(rows[0].relatedAnalyses.map(analysis => [analysis.projectID, analysis.values.remarks]), [
    [f.projectB.id, '同一条目的其他项目'],
  ]);
  assert.equal(rows[0].noteError, '');
  assert.equal(real.parentID, f.parent.id);
  assert.equal(wrongLibrary.libraryID, 2);
});

test('repeated identical tags and child IDs dedupe while distinct project markers are not guessed', async () => {
  const f = fixture();
  await relatedNote(f, f.projectA, { values: { remarks: '当前项目' } });
  const noteB = await relatedNote(f, f.projectB, { tags: [C.noteTag(f.projectB.id), C.noteTag(f.projectB.id)], values: { remarks: '乙内容' } });
  f.parent.notes.push(noteB.id);
  let rows = await f.repo.loadProjects([f.projectA]);
  assert.deepEqual(rows[0].relatedAnalyses.map(analysis => analysis.projectID), [f.projectB.id]);
  const projectC = f.repo.projects().find(project => project.collectionKey === 'PROJECTC');
  noteB.addTag(C.noteTag(projectC.id));
  rows = await f.repo.loadProjects([f.projectA]);
  assert.deepEqual(rows[0].relatedAnalyses, []);
  assert.equal(rows[0].values.remarks, '当前项目');
  assert.equal(rows[0].editable, true);
});

test('duplicate source notes omit that project without hiding another valid source or the local note', async () => {
  const f = fixture();
  await relatedNote(f, f.projectA, { values: { remarks: '当前项目' } });
  await relatedNote(f, f.projectB, { values: { remarks: '乙副本一' } });
  const duplicate = await relatedNote(f, f.projectB, { values: { remarks: '乙副本二' } });
  duplicate.getNote = () => { throw new Error('one duplicate is unreadable'); };
  const projectC = f.repo.projects().find(project => project.collectionKey === 'PROJECTC');
  await relatedNote(f, projectC, { values: { remarks: '唯一的丙内容' } });
  const [row] = await f.repo.loadProjects([f.projectA]);
  assert.deepEqual(row.relatedAnalyses.map(analysis => [analysis.projectID, analysis.values.remarks]), [[projectC.id, '唯一的丙内容']]);
  assert.equal(row.values.remarks, '当前项目');
  assert.equal(row.noteError, '');
  assert.equal(row.editable, true);
});

test('malformed related notes and unavailable schemas do not turn a valid local analysis into a load error', async () => {
  for (const failure of ['duplicate-section', 'ordinary-html', 'read-error', 'schema-error', 'schema-format']) {
    const f = fixture();
    await relatedNote(f, f.projectA, { values: { remarks: '本项目保留' } });
    const noteB = await relatedNote(f, f.projectB, { values: { remarks: '其他项目内容' } });
    if (failure === 'duplicate-section') noteB.html = noteB.html.replace('</div>', '<h2 data-plm-field="remarks">我的备注</h2><p>重复分区</p></div>');
    if (failure === 'ordinary-html') noteB.html = '<div><p>仅被错误加上项目标签的普通笔记</p></div>';
    if (failure === 'read-error') noteB.getNote = () => { throw new Error('failed related note read'); };
    const [row] = await f.repo.loadProjects([f.projectA], {}, project => {
      if (project.id === f.projectB.id && failure === 'schema-error') throw new Error('failed schema read');
      return project.id === f.projectB.id && failure === 'schema-format' ? {} : C.FIELDS;
    });
    assert.deepEqual(row.relatedAnalyses, [], failure);
    assert.equal(row.values.remarks, '本项目保留', failure);
    assert.equal(row.noteError, '', failure);
    assert.equal(row.editable, true, failure);
  }
});

test('only live available project note children are shown as related analysis', async () => {
  const f = fixture();
  await relatedNote(f, f.projectA, { values: { remarks: '本项目' } });
  await relatedNote(f, f.projectB, { values: { remarks: '有效来源' } });
  const projectC = f.repo.projects().find(project => project.collectionKey === 'PROJECTC');
  const deleted = await relatedNote(f, projectC, { values: { remarks: '已删除笔记' } }); deleted.deleted = true;
  await relatedNote(f, { id: 'user:collection:ORPHAN01', name: '已删除分类' }, { values: { remarks: '孤立项目' } });
  const fake = new f.Item('attachment'); fake.parentID = f.parent.id;
  fake.addTag(C.noteTag(f.projectB.id)); fake.setNote(C.createNote('伪笔记', { remarks: '附件不能作为分析笔记' })); await fake.save();
  let rows = await f.repo.loadProjects([f.projectA]);
  assert.deepEqual(rows[0].relatedAnalyses.map(analysis => analysis.values.remarks), ['有效来源']);
  const collectionB = f.Z.Collections.getByLibrary(1).find(collection => collection.key === f.projectB.collectionKey);
  collectionB.deleted = true;
  rows = await f.repo.loadProjects([f.projectA]);
  assert.deepEqual(rows[0].relatedAnalyses, []);
  assert.equal(rows[0].editable, true);
});

test('unselected related schemas are copied before asynchronous reads can mutate their labels or aliases', async () => {
  const f = fixture();
  const sourceFields = [{ id: 'custom_question', label: '原字段名', requirement: '原要求', aliases: ['原历史名'], visible: true }];
  await relatedNote(f, f.projectB, { fields: sourceFields, values: { custom_question: '已有内容' } });
  const getAsync = f.Z.Items.getAsync;
  f.Z.Items.getAsync = async ids => {
    sourceFields[0].label = '读取中改名'; sourceFields[0].aliases.push('读取中增加');
    return getAsync(ids);
  };
  const [row] = await f.repo.loadProjects([f.projectA], {}, project => project.id === f.projectB.id ? sourceFields : C.FIELDS);
  assert.equal(row.relatedAnalyses[0].fields[0].label, '原字段名');
  assert.equal(row.relatedAnalyses[0].fields[0].requirement, '原要求');
  assert.deepEqual(row.relatedAnalyses[0].fields[0].aliases, ['原历史名']);
  assert.equal(row.relatedAnalyses[0].values.custom_question, '已有内容');
});

test('a later project read failure rejects the complete load and never returns an earlier partial project', async () => {
  const f = fixture(), calls = [];
  f.repo.loadProject = async project => {
    calls.push(project.id);
    if (project.id === f.projectB.id) throw new Error('synthetic second-project read failure');
    return [{ id: f.parent.id, key: f.parent.key, values: { remarks: '前一个项目' } }];
  };
  await assert.rejects(f.repo.loadProjects([f.projectA, f.projectB]), /second-project read failure/);
  assert.deepEqual(calls, [f.projectA.id, f.projectB.id]);
  assert.equal(f.parent.notes.length, 0);
});

test('a row tagged with another project cannot be saved or imported and causes zero transactions or writes', async () => {
  const f = fixture();
  const row = { ...f.row, projectID: f.projectA.id };
  let transactions = 0, writes = 0;
  f.Z.DB.executeTransaction = async callback => { transactions++; return callback(); };
  f.Item.prototype.save = async () => { writes++; throw new Error('must never save a mismatched project row'); };
  await assert.rejects(f.repo.saveFields(f.projectB, row, { remarks: '不能写入乙项目' }, { remarks: '' }), /另一个项目/);
  await assert.rejects(f.repo.saveField(f.projectB, row, 'remarks', '不能写入乙项目', ''), /另一个项目/);
  await assert.rejects(f.repo.importRows(f.projectB, [
    { row: f.row, changes: { remarks: '之前的合法行' }, expected: { remarks: '' } },
    { row: { ...row, id: row.id + 100, key: 'OTHERKEY' }, changes: { remarks: '错误项目行' }, expected: { remarks: '' } },
  ]), /另一个项目/);
  assert.equal(transactions, 0);
  assert.equal(writes, 0);
  assert.equal(f.parent.notes.length, 0);
  assert.equal(f.items.size, 1);
});

test('a row tagged with its matching project remains editable and importable', async () => {
  const f = fixture(), row = { ...f.row, projectID: f.projectA.id };
  await f.repo.saveField(f.projectA, row, 'remarks', '正确项目内容', '');
  await f.repo.importRows(f.projectA, [{ row, changes: { remarks: '正确项目导入' }, expected: { remarks: '正确项目内容' } }]);
  assert.equal((await f.repo.noteFor(f.parent, f.projectA)).values.remarks, '正确项目导入');
  assert.equal((await f.repo.noteFor(f.parent, f.projectB)).values.remarks, '');
});
test('normal LitMatrix notes with the same title are never selected or overwritten', async () => {
  const f = fixture();
  const old = new f.Item('note'); old.parentID = f.parent.id;
  old.setNote(C.createNote(f.projectA.name, { remarks: '原插件内容' })); await old.save();
  await f.repo.saveField(f.projectA, f.row, 'remarks', '独立项目内容', '');
  assert.equal(C.parseNote(old.getNote(), DOMParser).values.remarks, '原插件内容');
  assert.equal(f.parent.notes.length, 2);
});
test('editing a second field preserves first field, and clearing a field persists', async () => {
  const f = fixture();
  await f.repo.saveField(f.projectA, f.row, 'findings', '结论 A', '');
  await f.repo.saveField(f.projectA, f.row, 'remarks', '备注 B', '');
  await f.repo.saveField(f.projectA, f.row, 'findings', '', '结论 A');
  const saved = await f.repo.noteFor(f.parent, f.projectA);
  assert.equal(saved.values.findings, '');
  assert.equal(saved.values.remarks, '备注 B');
  assert.equal(f.parent.notes.length, 1);
});
test('concurrent modification to the same field rejects stale save', async () => {
  const f = fixture();
  await f.repo.saveField(f.projectA, f.row, 'remarks', '别处刚写的内容', '');
  await assert.rejects(f.repo.saveField(f.projectA, f.row, 'remarks', '旧窗口内容', ''), /其他窗口/);
  assert.equal((await f.repo.noteFor(f.parent, f.projectA)).values.remarks, '别处刚写的内容');
});
test('duplicate project notes block ambiguous writes', async () => {
  const f = fixture();
  await f.repo.saveField(f.projectA, f.row, 'remarks', '原内容', '');
  const duplicate = new f.Item('note'); duplicate.parentID = f.parent.id;
  duplicate.addTag(C.noteTag(f.projectA.id)); duplicate.setNote(C.createNote('复制')); await duplicate.save();
  await assert.rejects(f.repo.saveField(f.projectA, f.row, 'remarks', '新内容', '原内容'), /多份/);
});
test('read-only library and deleted paper cannot be written', async () => {
  const f = fixture(); f.library.editable = false;
  await assert.rejects(f.repo.saveField(f.projectA, f.row, 'remarks', 'x', ''), /不能编辑/);
  f.library.editable = true; f.parent.deleted = true;
  await assert.rejects(f.repo.saveField(f.projectA, f.row, 'remarks', 'x', ''), /已删除/);
  assert.equal(f.parent.notes.length, 0);
});
test('collection rename changes display, not project note identity', async () => {
  const f = fixture();
  await f.repo.saveField(f.projectA, f.row, 'remarks', '保留', '');
  f.a.name = '分类新名称';
  const renamed = f.repo.projects()[0];
  assert.equal(renamed.id, f.projectA.id);
  assert.equal(renamed.name, '分类新名称');
  assert.equal((await f.repo.noteFor(f.parent, renamed)).values.remarks, '保留');
});
test('all collection papers appear without annotations, with recursive deduplication', async () => {
  const f = fixture();
  const rows = await f.repo.loadProject(f.projectA, true);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].annotations.length, 0);
  assert.equal(rows[0].title, '未批注文献');
  assert.equal(rows[0].editable, true);
  assert.equal(rows[0].metadata.title, '未批注文献');
  assert.equal(rows[0].metadata.citationKey, rows[0].citekey);
});

test('item metadata exposes full author names and raw string fields without changing existing row summaries or source data', () => {
  const f = fixture();
  const fields = { title: '<img src=x onerror=alert(1)> 原始标题', date: '2024-05-06', publicationTitle: '期刊原名',
    proceedingsTitle: '会议来源', bookTitle: '图书来源', websiteTitle: '网站来源', DOI: '10.0000/fixture',
    url: 'javascript:fixture-is-only-text', abstractNote: '<b>摘要原文</b>\n第二行', volume: 0, issue: 2, pages: '1–9',
    publisher: '测试出版社', place: '测试地点', language: 'zh-CN', ISBN: 'fixture-isbn', ISSN: 'fixture-issn',
    accessDate: '2026-11-04 08:00:00', dateAdded: '2026-01-02 03:04:05', dateModified: '2026-02-03 04:05:06',
    extra: '保留额外原文\n第二行', citationKey: 'Fixture2024' };
  const before = JSON.stringify(fields);
  f.parent.getField = name => fields[name];
  f.parent.getDisplayTitle = () => '已有展示标题';
  f.parent.getCreators = () => [
    { firstName: 'Ada', lastName: 'Lovelace', creatorType: 'author' },
    { name: '中文研究机构', creatorTypeID: 1 },
    { firstName: '不应重复', lastName: '张三', fieldMode: 1, creatorType: 'author' },
    { firstName: 'Editor', lastName: 'Excluded', creatorType: 'editor' },
  ];
  f.parent.tags = ['原有标签'];
  f.parent.itemTypeID = 2;
  f.Z.ItemTypes = { getLocalizedString: id => { assert.equal(id, 2); return '期刊文章'; }, getName: () => 'journalArticle' };
  f.parent.setField = f.parent.setNote = f.parent.save = () => { throw new Error('metadata must never write'); };
  const row = f.repo.info(f.parent, f.library);
  assert.equal(row.title, '已有展示标题');
  assert.equal(row.authors, 'Lovelace 等');
  assert.equal(row.year, '2024');
  assert.equal(row.citekey, 'Fixture2024');
  assert.deepEqual(row.tags, ['原有标签']);
  assert.equal(row.metadata.creators, 'Ada Lovelace、中文研究机构、张三');
  assert.equal(row.metadata.itemType, '期刊文章');
  assert.equal(row.metadata.publicationTitle, '期刊原名');
  assert.equal(row.metadata.year, '2024');
  for (const [name, value] of Object.entries(fields)) {
    if (['proceedingsTitle', 'bookTitle', 'websiteTitle'].includes(name)) continue;
    assert.equal(row.metadata[name], String(value), name);
  }
  assert.ok(Object.values(row.metadata).every(value => typeof value === 'string'));
  assert.equal(JSON.stringify(fields), before);
  assert.equal(f.parent.notes.length, 0);
});

test('publication metadata falls back across journal, proceedings, book and website item types', () => {
  for (const [itemType, source, expected] of [
    ['journalArticle', { publicationTitle: 'Synthetic Journal', proceedingsTitle: 'ignored' }, 'Synthetic Journal'],
    ['conferencePaper', { publicationTitle: '  ', proceedingsTitle: 'Synthetic Conference', bookTitle: 'ignored' }, 'Synthetic Conference'],
    ['bookSection', { bookTitle: '测试图书' }, '测试图书'],
    ['webpage', { websiteTitle: '测试网站' }, '测试网站'],
    ['report', {}, ''],
  ]) {
    const f = fixture();
    f.parent.itemType = itemType;
    f.parent.getField = name => source[name] || '';
    f.parent.getCreators = () => [];
    const row = f.repo.info(f.parent, f.library);
    assert.equal(row.metadata.publicationTitle, expected, itemType);
    assert.equal(row.metadata.itemType, itemType);
    assert.equal(row.metadata.creators, '');
  }
});

test('metadata uses all creators only when no author exists and supports institutional and single-field Chinese names', () => {
  const f = fixture();
  f.parent.getCreators = () => [
    { firstName: 'Grace Brewster', lastName: 'Hopper', creatorType: 'editor' },
    { name: '中文单字段姓名', creatorType: 'translator' },
    { lastName: '测试机构', fieldMode: 1, creatorType: 'editor' },
  ];
  const row = f.repo.info(f.parent, f.library);
  assert.equal(row.metadata.creators, 'Grace Brewster Hopper、中文单字段姓名、测试机构');
  assert.equal(row.authors, 'Hopper 等', 'the existing abbreviated author display stays compatible');
});

test('metadata tolerates missing or unsupported fields and item type helpers and always returns the agreed keys as strings', () => {
  const f = fixture();
  f.parent.getField = () => { throw new Error('unsupported item field'); };
  f.parent.getDisplayTitle = () => '';
  f.parent.getCreators = () => [];
  f.Z.ItemTypes = { getLocalizedString: () => { throw new Error('no localization'); }, getName: () => 'book' };
  let row = f.repo.info(f.parent, f.library);
  assert.equal(row.metadata.itemType, 'book');
  f.Z.ItemTypes.getName = () => { throw new Error('unknown item type'); };
  f.parent.itemType = 'fallbackType';
  assert.equal(f.repo.info(f.parent, f.library).metadata.itemType, 'fallbackType');
  delete f.parent.itemType;
  row = f.repo.info(f.parent, f.library);
  const expectedKeys = ['title', 'creators', 'year', 'date', 'publicationTitle', 'itemType', 'DOI', 'url', 'abstractNote',
    'volume', 'issue', 'pages', 'publisher', 'place', 'language', 'ISBN', 'ISSN', 'accessDate', 'dateAdded', 'dateModified',
    'extra', 'citationKey', 'ranking'];
  assert.deepEqual(Object.keys(row.metadata).sort(), expectedKeys.sort());
  for (const [name, value] of Object.entries(row.metadata)) assert.equal(value, name === 'citationKey' ? f.parent.key : '', name);
});

test('metadata citation keys match existing field, Better BibTeX, Extra and item-key resolution', () => {
  const f = fixture();
  f.parent.getField = name => name === 'extra' ? 'Citation Key: FixtureExtra2026' : '';
  f.Z.BetterBibTeX = { KeyManager: { get: () => ({ citationKey: 'FixtureBBT2026' }) } };
  assert.equal(f.repo.info(f.parent, f.library).metadata.citationKey, 'FixtureBBT2026');
  f.Z.BetterBibTeX.KeyManager.get = () => { throw new Error('no Better BibTeX key'); };
  assert.equal(f.repo.info(f.parent, f.library).metadata.citationKey, 'FixtureExtra2026');
  f.parent.getField = () => '';
  assert.equal(f.repo.info(f.parent, f.library).metadata.citationKey, f.parent.key);
});

test('standalone attachment metadata remains read-only and does not request creator data', () => {
  const f = fixture();
  const attachment = new f.Item('attachment');
  attachment.itemType = 'attachment';
  attachment.getCreators = () => { throw new Error('attachment has no creators'); };
  const row = f.repo.info(attachment, f.library);
  assert.equal(row.editable, false);
  assert.equal(row.metadata.creators, '');
  assert.equal(row.metadata.itemType, 'attachment');
  assert.ok(Object.values(row.metadata).every(value => typeof value === 'string'));
});

test('unchanged empty edit never creates an empty note', async () => {
  const f = fixture();
  await f.repo.saveField(f.projectA, f.row, 'remarks', '', '');
  assert.equal(f.parent.notes.length, 0);
});
test('current project and nested collection paths use selected Zotero collection', () => {
  const f = fixture();
  assert.equal(f.repo.currentProject().id, f.projectA.id);
  assert.equal(f.repo.projects()[2].path, '远程监控 / 子分类');
});
test('current collection uses the host window and plural selection API on Zotero 11', () => {
  const f = fixture();
  f.Z.getMainWindow = () => ({ /* most recent auxiliary window */ });
  f.Z.ProjectLitMatrix = { hostWindow: { closed: false, ZoteroPane: {
    getSelectedCollection() { throw new Error('single-selection compatibility guard'); },
    getSelectedCollections: () => [f.a],
  } } };
  assert.equal(f.repo.currentProject().id, f.projectA.id);
  f.Z.ProjectLitMatrix.hostWindow.ZoteroPane.getSelectedCollections = () => [f.a, f.a];
  assert.equal(f.repo.currentProject(), null);
});

test('project tree metadata resolves parent keys within each library even with duplicate names and local numeric IDs', () => {
  const f = fixture();
  const libraries = [
    { libraryID: 1, libraryType: 'user', name: 'Fixture Library' },
    { libraryID: 2, libraryType: 'group', groupID: 200, name: 'Fixture Library' },
    { libraryID: 3, libraryType: 'group', groupID: 300, name: 'Empty Group' },
    { libraryID: 4, libraryType: 'publications', name: 'Unsupported Library' },
  ];
  const collection = (libraryID, id, key, parentID = null) => ({ libraryID, id, key, parentID, name: '同名分类' });
  const byLibrary = new Map([
    [1, [collection(1, 10, 'USERROOT'), collection(1, 11, 'USERCHLD', 10), collection(1, 12, 'ORPHAN01', 99)]],
    [2, [collection(2, 10, 'GRPROOT1'), collection(2, 11, 'GRPCHILD', 10)]],
    [3, []],
  ]);
  f.Z.Libraries.getAll = () => libraries;
  f.Z.Collections.getByLibrary = libraryID => {
    assert.notEqual(libraryID, 4, 'unsupported libraries are excluded before collection access');
    return byLibrary.get(libraryID);
  };
  const projects = f.repo.projects();
  assert.equal(projects.length, 5);
  assert.deepEqual(projects.map(project => [project.libraryID, project.collectionKey, project.parentKey, project.libraryName, project.libraryType]), [
    [1, 'USERROOT', null, 'Fixture Library', 'user'],
    [1, 'USERCHLD', 'USERROOT', 'Fixture Library', 'user'],
    [1, 'ORPHAN01', null, 'Fixture Library', 'user'],
    [2, 'GRPROOT1', null, 'Fixture Library', 'group'],
    [2, 'GRPCHILD', 'GRPROOT1', 'Fixture Library', 'group'],
  ]);
  assert.equal(projects[1].path, '同名分类 / 同名分类');
  assert.equal(projects[4].path, '同名分类 / 同名分类');
  assert.equal(new Set(projects.map(project => project.id)).size, projects.length);
});

test('currentProjects recognizes every selected native collection in stable order and removes duplicate and unavailable identities', () => {
  const f = fixture();
  const projects = f.repo.projects();
  f.Z.ProjectLitMatrix = { hostWindow: { closed: false, ZoteroPane: {
    getSelectedCollections: () => [projects[1].collection, projects[0].collection, projects[1].collection,
      { libraryID: 99, key: projects[0].collectionKey }, null, { libraryID: 1, key: 'MISSING1' }],
    getSelectedCollection() { throw new Error('must not call single-selection API for plural results'); },
  } } };
  assert.deepEqual(f.repo.currentProjects().map(project => project.id), [projects[1].id, projects[0].id]);
  assert.equal(f.repo.currentProject(), null, 'legacy API does not choose one item from a native multi-selection');
  f.Z.ProjectLitMatrix.hostWindow.ZoteroPane.getSelectedCollections = () => [f.a, f.a];
  assert.equal(f.repo.currentProjects().length, 1);
  assert.equal(f.repo.currentProject(), null, 'legacy single-selection behavior stays unchanged for duplicate native entries');
});

test('currentProjects preserves cross-library collections with the same key and falls back to older single-selection APIs', () => {
  const f = fixture();
  const group = { libraryID: 2, libraryType: 'group', groupID: 200, name: 'Fixture Group' };
  const groupCollection = { id: 20, libraryID: 2, key: f.a.key, name: f.a.name };
  f.Z.Libraries.getAll = () => [f.library, group];
  const personalCollections = f.Z.Collections.getByLibrary(1);
  f.Z.Collections.getByLibrary = libraryID => libraryID === 1 ? personalCollections : [groupCollection];
  f.Z.getMainWindow = () => ({ ZoteroPane: { getSelectedCollections: () => [groupCollection, f.a] } });
  assert.deepEqual(f.repo.currentProjects().map(project => project.id), ['group:200:collection:PROJECTA', f.projectA.id]);
  f.Z.getMainWindow = () => ({ ZoteroPane: { getSelectedCollection: () => f.a } });
  assert.deepEqual(f.repo.currentProjects().map(project => project.id), [f.projectA.id]);
  assert.equal(f.repo.currentProject().id, f.projectA.id);
});

test('currentProjects returns an empty list for empty, unsupported, missing or unreadable native selections', () => {
  const f = fixture();
  for (const pane of [
    {},
    { getSelectedCollections: () => [], getSelectedCollection: () => f.a },
    { getSelectedCollections: () => [{ libraryID: 99, key: f.a.key }] },
    { getSelectedCollections: () => { throw new Error('selection unavailable'); } },
    { getSelectedCollection: () => null },
  ]) {
    f.Z.getMainWindow = () => ({ ZoteroPane: pane });
    assert.deepEqual(f.repo.currentProjects(), []);
  }
  f.Z.getMainWindow = () => null;
  assert.deepEqual(f.repo.currentProjects(), []);
});

test('custom fields save independently by project and survive label changes', async () => {
  const f = fixture();
  const field = { id: 'custom_project_question', label: '研究问题', requirement: '当前项目需要回答什么', visible: true };
  f.projectA.fields = [field];
  f.projectB.fields = [{ ...field, label: '另一个项目的问题' }];
  await f.repo.saveField(f.projectA, f.row, field.id, '项目 A 的问题', '');
  await f.repo.saveField(f.projectB, f.row, field.id, '项目 B 的问题', '');
  f.projectA.fields = [{ ...field, label: '重新命名的问题' }];
  assert.equal((await f.repo.noteFor(f.parent, f.projectA)).values[field.id], '项目 A 的问题');
  assert.equal((await f.repo.loadProject(f.projectB))[0].values[field.id], '项目 B 的问题');
  await f.repo.saveField(f.projectA, f.row, field.id, '项目 A 更新', '项目 A 的问题');
  assert.equal((await f.repo.noteFor(f.parent, f.projectA)).values[field.id], '项目 A 更新');
  assert.equal((await f.repo.noteFor(f.parent, f.projectB)).values[field.id], '项目 B 的问题');
  assert.equal(f.parent.notes.length, 2);
});
test('archived fields cannot be saved and retain note data when other custom fields change', async () => {
  const f = fixture();
  const field = { id: 'custom_archived', label: '待归档字段', visible: true };
  const other = { id: 'custom_current', label: '当前字段', visible: true };
  f.projectA.fields = [field, other];
  await f.repo.saveField(f.projectA, f.row, field.id, '历史内容', '');
  f.projectA.fields = [{ ...field, archived: true }, other];
  await assert.rejects(f.repo.saveField(f.projectA, f.row, field.id, '不能覆盖', '历史内容'), /已移除/);
  await f.repo.saveField(f.projectA, f.row, other.id, '新字段内容', '');
  const values = (await f.repo.noteFor(f.parent, f.projectA)).values;
  assert.equal(values[field.id], '历史内容');
  assert.equal(values[other.id], '新字段内容');
});
test('custom field stale saves reject conflicts without overwriting another edit', async () => {
  const f = fixture();
  const field = { id: 'custom_conflict', label: '项目字段', visible: true };
  f.projectA.fields = [field];
  await f.repo.saveField(f.projectA, f.row, field.id, '新窗口已保存', '');
  await assert.rejects(f.repo.saveField(f.projectA, f.row, field.id, '旧窗口草稿', ''), /其他窗口/);
  assert.equal((await f.repo.noteFor(f.parent, f.projectA)).values[field.id], '新窗口已保存');
});

test('an AI batch creates exactly one project note and saves every selected field once', async () => {
  const f = fixture();
  let saves = 0;
  const save = f.Item.prototype.save;
  f.Item.prototype.save = async function () { saves++; return save.call(this); };
  const result = await f.repo.saveFields(f.projectA, f.row,
    { findings: 'AI 结论草稿', remarks: '用户确认的备注草稿' }, { findings: '', remarks: '' });
  assert.equal(saves, 1);
  assert.equal(f.parent.notes.length, 1);
  assert.equal(result.values.findings, 'AI 结论草稿');
  assert.equal(result.values.remarks, '用户确认的备注草稿');
  assert.equal(result.values.methods_sample, '');
  assert.ok(result.note.getTags().some(t => t.tag === C.noteTag(f.projectA.id)));
});

test('one stale field rejects the whole AI batch before changing an earlier valid field', async () => {
  const f = fixture();
  await f.repo.saveFields(f.projectA, f.row, { findings: '原结论', remarks: '原备注' }, { findings: '', remarks: '' });
  const original = await f.repo.noteFor(f.parent, f.projectA);
  const expected = { ...original.values };
  await f.repo.saveField(f.projectA, f.row, 'findings', '其他窗口的新结论', '原结论');
  const untouchedHTML = original.note.getNote();
  let writes = 0;
  const setNote = original.note.setNote.bind(original.note);
  original.note.setNote = html => { writes++; setNote(html); };
  await assert.rejects(f.repo.saveFields(f.projectA, f.row,
    { remarks: '不应写入的备注', findings: '过期 AI 结论' }, expected), /其他窗口/);
  assert.equal(writes, 0, 'all selected conflicts must be checked before note mutation');
  assert.equal(original.note.getNote(), untouchedHTML);
  assert.equal(f.parent.notes.length, 1);
});

test('a caller cannot bypass an AI batch conflict by mutating the expected snapshot during a transaction wait', async () => {
  const f = fixture();
  await f.repo.saveField(f.projectA, f.row, 'remarks', '服务器的新值', '');
  const expected = { remarks: '过期的原值' };
  f.Z.DB.executeTransaction = async callback => { expected.remarks = '服务器的新值'; return callback(); };
  await assert.rejects(f.repo.saveFields(f.projectA, f.row, { remarks: '不应覆盖' }, expected), /其他窗口/);
  assert.equal((await f.repo.noteFor(f.parent, f.projectA)).values.remarks, '服务器的新值');
});

test('AI batch validation rejects archived fields and incomplete expected values without any write', async () => {
  const f = fixture();
  f.projectA.fields = C.FIELDS.map(field => ({ ...field, archived: field.id === 'findings' }));
  let transactions = 0;
  f.Z.DB.executeTransaction = async callback => { transactions++; return callback(); };
  await assert.rejects(f.repo.saveFields(f.projectA, f.row, { remarks: '有效草稿', findings: '已归档' }, { remarks: '', findings: '' }), /已移除/);
  await assert.rejects(f.repo.saveFields(f.projectA, f.row, { remarks: '缺少原值' }, {}), /原值/);
  await assert.rejects(f.repo.saveFields(f.projectA, f.row, {}, {}), /选择/);
  assert.equal(transactions, 0);
  assert.equal(f.parent.notes.length, 0);
});

test('AI batches update only selected fields and retain newer unselected notes', async () => {
  const f = fixture();
  const old = C.blankValues();
  await f.repo.saveField(f.projectA, f.row, 'findings', '未选字段的新结论', '');
  await f.repo.saveFields(f.projectA, f.row, { remarks: '仅选备注' }, old);
  const result = await f.repo.noteFor(f.parent, f.projectA);
  assert.equal(result.values.remarks, '仅选备注');
  assert.equal(result.values.findings, '未选字段的新结论');
  assert.equal(f.parent.notes.length, 1);
});

function sourceFixture({ abstract = '<p>摘要证据。</p>', indexed = 'INDEXED ARTICLE TEXT', partial = false, exists = true } = {}) {
  const f = fixture();
  const originalGetField = f.parent.getField.bind(f.parent);
  f.parent.getField = name => name === 'abstractNote' ? abstract : originalGetField(name);
  const attachment = new f.Item('attachment');
  attachment.parentID = f.parent.id;
  attachment.attachmentContentType = 'application/pdf';
  f.items.set(attachment.id, attachment);
  f.parent.attachments.push(attachment.id);
  Object.assign(f.row, { title: 'Synthetic source paper', authors: 'Test Author', year: '2026', attachmentID: attachment.id,
    annotations: [{ text: 'PRIVATE_ANNOTATION_SENTINEL', comment: 'PRIVATE_COMMENT_SENTINEL' }],
    values: { remarks: 'PRIVATE_PROJECT_REMARK_SENTINEL' } });
  const cache = { path: '/synthetic-zotero-cache/source.txt', exists: () => exists, fileSize: indexed.length };
  const reads = [], extracts = [];
  f.Z.FullText = { INDEX_STATE_PARTIAL: 2,
    getItemCacheFile(item) { assert.equal(item.id, attachment.id); return cache; },
    getIndexedState: async () => partial ? 2 : 1,
  };
  f.Z.File = { getContentsAsync: async (...args) => { reads.push(args); return indexed; } };
  f.Z.PDFWorker = { getFullText: async (...args) => { extracts.push(args); return { text: 'EXTRACTED PDF TEXT' }; } };
  return { ...f, attachment, cache, reads, extracts };
}

function assertNoPrivateNotes(result) {
  const serialized = JSON.stringify(result);
  for (const marker of ['PRIVATE_ANNOTATION_SENTINEL', 'PRIVATE_COMMENT_SENTINEL', 'PRIVATE_PROJECT_REMARK_SENTINEL']) {
    assert.ok(!serialized.includes(marker), 'paper source must not include personal notes or annotations');
  }
}

test('AI source uses the selected paper indexed cache with bounded reads and excludes notes and annotations', async () => {
  const f = sourceFixture();
  const result = await f.repo.paperSource(f.row);
  assert.equal(result.text, 'INDEXED ARTICLE TEXT');
  assert.match(result.label, /已索引/);
  assert.equal(result.chars, result.text.length);
  assert.equal(result.truncated, false);
  assert.deepEqual(f.reads, [[f.cache.path, 'utf-8', 2000000]]);
  assert.equal(f.extracts.length, 0);
  assertNoPrivateNotes(result);
});

test('partial PDF indexes are replaced with locally extracted text before preparing an AI source', async () => {
  const f = sourceFixture({ partial: true, indexed: 'PARTIAL EXCERPT ONLY' });
  const result = await f.repo.paperSource(f.row);
  assert.equal(result.text, 'EXTRACTED PDF TEXT');
  assert.equal(result.label, '本地 PDF 提取文本');
  assert.equal(result.warning, '');
  assert.deepEqual(f.extracts, [[f.attachment.id, null]]);
  assertNoPrivateNotes(result);
});

test('a missing PDF cache can be extracted locally while an unreadable cache also falls back to extraction', async () => {
  const missing = sourceFixture({ exists: false });
  const first = await missing.repo.paperSource(missing.row);
  assert.equal(first.text, 'EXTRACTED PDF TEXT');
  assert.equal(missing.reads.length, 0);
  const unreadable = sourceFixture();
  unreadable.Z.File.getContentsAsync = async () => { throw new Error('synthetic cache vanished'); };
  const second = await unreadable.repo.paperSource(unreadable.row);
  assert.equal(second.text, 'EXTRACTED PDF TEXT');
  assert.equal(unreadable.extracts.length, 1);
});

test('failed PDF extraction keeps partial indexed evidence or explicitly falls back to an available abstract', async () => {
  const partial = sourceFixture({ partial: true });
  partial.Z.PDFWorker.getFullText = async () => { throw new Error('synthetic extraction failure'); };
  const indexed = await partial.repo.paperSource(partial.row);
  assert.equal(indexed.text, 'INDEXED ARTICLE TEXT');
  assert.match(indexed.warning, /未完成/);
  const missing = sourceFixture({ exists: false });
  missing.Z.PDFWorker.getFullText = async () => { throw new Error('synthetic extraction failure'); };
  const abstract = await missing.repo.paperSource(missing.row);
  assert.equal(abstract.text, '摘要证据。');
  assert.match(abstract.label, /仅摘要/);
  assert.match(abstract.warning, /不能代表通读全文/);
  assertNoPrivateNotes(abstract);
});

test('abstract-only mode never reads a PDF, does not duplicate the abstract and fails when evidence is unavailable', async () => {
  const f = sourceFixture();
  Object.defineProperty(f.Z, 'FullText', { get() { throw new Error('abstract mode must not inspect full text'); } });
  const result = await f.repo.paperSource(f.row, { mode: 'abstract' });
  assert.equal(result.text, '摘要证据。');
  assert.equal(result.paper.abstract, '');
  assert.equal(result.label, '仅摘要');
  assertNoPrivateNotes(result);
  const empty = sourceFixture({ abstract: '', exists: false });
  empty.Z.PDFWorker.getFullText = async () => ({ text: '' });
  await assert.rejects(empty.repo.paperSource(empty.row), /没有可用/);
  await assert.rejects(empty.repo.paperSource(empty.row, { mode: 'abstract' }), /没有可用/);
  assert.equal(empty.parent.notes.length, 0);
});

test('AI source rejects stale rows and never reads an attachment belonging to another paper', async () => {
  const f = sourceFixture();
  await assert.rejects(f.repo.paperSource({ ...f.row, key: 'OTHERKEY' }), /文献已变化/);
  await assert.rejects(f.repo.paperSource({ ...f.row, libraryID: 99 }), /文献已变化/);
  assert.equal(f.reads.length, 0);
  f.attachment.parentID = 999;
  const result = await f.repo.paperSource(f.row);
  assert.match(result.label, /仅摘要/);
  assert.equal(f.reads.length, 0);
  assert.equal(f.extracts.length, 0);
});

test('cancellation before or during source extraction stops without a usable source or note writes', async () => {
  const before = sourceFixture();
  const stopped = new AbortController(); stopped.abort();
  await assert.rejects(before.repo.paperSource(before.row, { signal: stopped.signal }), /已取消/);
  assert.equal(before.reads.length, 0);
  const during = sourceFixture({ exists: false });
  let resolveText, entered;
  const didEnter = new Promise(resolve => { entered = resolve; });
  during.Z.PDFWorker.getFullText = async () => { entered(); return new Promise(resolve => { resolveText = resolve; }); };
  const controller = new AbortController();
  const pending = during.repo.paperSource(during.row, { signal: controller.signal });
  await didEnter;
  controller.abort(); resolveText({ text: 'late PDF text must be ignored' });
  await assert.rejects(pending, /已取消/);
  assert.equal(during.parent.notes.length, 0);
});

test('source truncation preserves both ends within the exact maxChars cap and reports partial evidence', async () => {
  for (const limit of [1000, 300000]) {
    const f = sourceFixture({ abstract: 'A'.repeat(10000), indexed: 'BEGIN|' + 'middle '.repeat(50000) + '|END' });
    f.cache.fileSize = 3000000;
    const result = await f.repo.paperSource(f.row, { maxChars: limit });
    assert.equal(result.truncated, true);
    assert.equal(result.chars, limit);
    assert.equal(result.text.length, limit);
    assert.ok(result.text.startsWith('BEGIN|'));
    assert.ok(result.text.endsWith('|END'));
    assert.match(result.text, /中间部分因长度限制省略/);
    assert.match(result.warning, /开头与结尾摘录/);
    assert.match(result.warning, /2 MB/);
    assert.equal(result.paper.abstract.length, 6000);
    assertNoPrivateNotes(result);
  }
});

function pageSourceFixture({ pages = ['Physical page one evidence.', '', 'Physical page three evidence.'], extraction } = {}) {
  const f = sourceFixture();
  f.attachment.attachmentModificationTime = 1700000000123;
  const opens = [], focus = [];
  const window = { ZoteroPane: {}, focus: () => focus.push(true) };
  f.Z.getMainWindow = () => window;
  // Waking an unloaded native reader tab can successfully return undefined.
  f.Z.Reader = { open: async (...args) => { opens.push(args); } };
  f.Z.PDFWorker.getFullText = async (...args) => {
    f.extracts.push(args);
    const selected = Array.isArray(args[1]) ? args[1] : pages.map((_, index) => index);
    const result = { text: selected.map(index => pages[index] || '').join('\f').trim(), extractedPages: selected.length, totalPages: pages.length };
    return Array.isArray(args[1]) || extraction === undefined ? result : extraction;
  };
  return { ...f, opens, focus, window };
}

test('page-referenced sources prefer physical PDF extraction and retain an inner blank page hole', async () => {
  const f = pageSourceFixture();
  const source = await f.repo.paperSource(f.row, { pageReferences: true });
  assert.deepEqual(f.extracts[0], [f.attachment.id, null]);
  assert.ok(f.reads.length <= 1);
  assert.ok(f.reads.every(([, , limit]) => limit === 2000000), 'an optional flat-index fallback stays bounded');
  assert.deepEqual(source.pages, [
    { page: 1, text: 'Physical page one evidence.' },
    { page: 3, text: 'Physical page three evidence.' },
  ]);
  assert.match(source.text, /\[P1\].*Physical page one evidence\./s);
  assert.match(source.text, /\[P3\].*Physical page three evidence\./s);
  assert.ok(!source.text.includes('[P2]'));
  assert.ok(!source.text.includes('INDEXED ARTICLE TEXT'), 'verified worker evidence takes precedence over an available flat index');
  assert.equal(source.chars, source.text.length);
  assert.equal(source.truncated, false);
  assert.deepEqual(source.attachment, { id: f.attachment.id, key: f.attachment.key,
    libraryID: f.attachment.libraryID, modified: 1700000000123 });
  assertNoPrivateNotes(source);
  assert.equal(f.parent.notes.length, 0);
});

test('trimmed blank edge pages can be recovered without renumbering the first nonblank PDF page', async () => {
  const f = pageSourceFixture({ pages: ['', 'Actual physical page two.', 'Actual physical page three.', ''] });
  const source = await f.repo.paperSource(f.row, { pageReferences: true });
  assert.deepEqual(source.pages, [
    { page: 2, text: 'Actual physical page two.' },
    { page: 3, text: 'Actual physical page three.' },
  ]);
  assert.ok(f.extracts.some(([, selection]) => Array.isArray(selection)), 'edge recovery must verify physical pages rather than guess an offset');
  assert.ok(!source.text.includes('[P1]'));
  assert.ok(!source.text.includes('[P4]'));
});

test('missing, partial and ambiguous extraction metadata never invent a physical PDF page map', async () => {
  const cases = [
    { text: 'First\fLast' },
    { text: 'First\fLast', extractedPages: 2, totalPages: 3 },
    { text: 'First\fLast', extractedPages: '2', totalPages: 2 },
    { text: 'First\fLast', extractedPages: 2, totalPages: 2.5 },
    { text: 'First\fLast', extractedPages: 0, totalPages: 0 },
    { text: 'First\fLast', extractedPages: 1, totalPages: 1 },
    { text: 'The merged text has no verifiable page boundaries.', extractedPages: 2, totalPages: 2 },
    'A legacy worker result has text but no page counts.',
  ];
  for (const extraction of cases) {
    const f = pageSourceFixture({ pages: ['Actual first page.', 'Actual second page.'], extraction });
    const source = await f.repo.paperSource(f.row, { pageReferences: true });
    assert.deepEqual(source.pages || [], [], JSON.stringify(extraction));
    assert.equal(source.attachment ?? null, null, JSON.stringify(extraction));
    assert.ok(!/\[P\d+\]/.test(source.text), JSON.stringify(extraction));
    await assert.rejects(f.repo.openPaperPage(f.row, source, 1));
    assert.equal(f.opens.length, 0);
  }
});

test('page-referenced truncation bounds the actual provided page excerpts while keeping physical first and last pages', async () => {
  const f = pageSourceFixture({ pages: [
    'FIRST_PAGE_BEGIN|' + 'one '.repeat(1500),
    'MIDDLE_PAGE_SENTINEL|' + 'two '.repeat(1500),
    'three '.repeat(1500) + '|LAST_PAGE_END',
  ] });
  const source = await f.repo.paperSource(f.row, { pageReferences: true, maxChars: 1000 });
  assert.equal(source.truncated, true);
  assert.ok(source.text.length <= 1000);
  assert.equal(source.chars, source.text.length);
  assert.match(source.text, /FIRST_PAGE_BEGIN/);
  assert.match(source.text, /LAST_PAGE_END/);
  assert.match(source.text, /\[P1\]/);
  assert.match(source.text, /\[P3\]/);
  assert.ok(!source.text.includes('MIDDLE_PAGE_SENTINEL'));
  assert.deepEqual(source.pages.map(entry => entry.page), [1, 3]);
  assert.ok(source.pages.reduce((sum, entry) => sum + entry.text.length, 0) <= 1000,
    'the AI pages payload must contain the bounded excerpts, not full hidden pages');
  assert.ok(source.pages.every(entry => typeof entry.text === 'string' && entry.text.trim()));
  assert.ok(source.pages[0].text.startsWith('FIRST_PAGE_BEGIN|'));
  assert.ok(source.pages.at(-1).text.endsWith('|LAST_PAGE_END'));
  await assert.rejects(f.repo.openPaperPage(f.row, source, 2), 'an omitted middle page is not a supplied citation target');
  assert.equal(f.opens.length, 0);
  assertNoPrivateNotes(source);
});

test('an oversized single PDF page combines both excerpts under one citation target', async () => {
  const f = pageSourceFixture({ pages: ['BEGIN ' + 'first '.repeat(200) + 'OMITTED_MIDDLE '
    + 'last '.repeat(200) + ' END'] });
  const source = await f.repo.paperSource(f.row, { pageReferences: true, maxChars: 1000 });
  assert.equal(source.truncated, true);
  assert.equal(source.pages.length, 1);
  assert.equal(source.pages[0].page, 1);
  assert.match(source.pages[0].text, /^BEGIN .*中间部分因长度限制省略.* END$/s);
  assert.ok(!source.text.includes('OMITTED_MIDDLE'));
  assert.ok(source.chars <= 1000);
});

test('page source identity awaits native modification times and cannot verify a missing or nonfinite timestamp', async () => {
  const native = pageSourceFixture();
  native.attachment.attachmentModificationTime = Promise.resolve(1700000000123);
  const source = await native.repo.paperSource(native.row, { pageReferences: true });
  assert.equal(source.attachment.modified, 1700000000123);
  for (const modified of [undefined, null, NaN, Infinity, 'unknown']) {
    const f = pageSourceFixture();
    f.attachment.attachmentModificationTime = modified;
    const unverified = await f.repo.paperSource(f.row, { pageReferences: true });
    assert.deepEqual(unverified.pages || [], [], String(modified));
    assert.equal(unverified.attachment ?? null, null, String(modified));
    await assert.rejects(f.repo.openPaperPage(f.row, unverified, 1));
    assert.equal(f.opens.length, 0);
  }
});

test('a PDF changed while extraction was pending cannot stamp old page text with its new modification time', async () => {
  const f = pageSourceFixture();
  const extract = f.Z.PDFWorker.getFullText;
  f.Z.PDFWorker.getFullText = async (...args) => {
    const result = await extract(...args);
    f.attachment.attachmentModificationTime += 1000;
    return result;
  };
  let source;
  try { source = await f.repo.paperSource(f.row, { pageReferences: true }); }
  catch (_) { return; } // Rejecting a changed document is also a safe outcome.
  assert.deepEqual(source.pages || [], []);
  assert.equal(source.attachment ?? null, null);
  await assert.rejects(f.repo.openPaperPage(f.row, source, 1));
  assert.equal(f.opens.length, 0);
});

test('a verified page opens the source attachment at the zero-based physical PDF page index', async () => {
  const f = pageSourceFixture();
  const source = await f.repo.paperSource(f.row, { pageReferences: true });
  await f.repo.openPaperPage(f.row, source, 3);
  assert.equal(f.opens.length, 1);
  assert.equal(f.opens[0][0], f.attachment.id);
  assert.deepEqual(f.opens[0][1], { pageIndex: 2 });
  assert.equal(f.parent.notes.length, 0);
});

test('page navigation rejects nonexistent, empty and malformed citation targets before opening any reader', async () => {
  const f = pageSourceFixture();
  const source = await f.repo.paperSource(f.row, { pageReferences: true });
  for (const page of [0, -1, 1.5, NaN, Infinity, '3', 2, 99]) {
    await assert.rejects(f.repo.openPaperPage(f.row, source, page));
  }
  for (const invalid of [null, {}, { ...source, pages: [] }, { ...source, pages: [{ page: 1, text: '' }] },
    { ...source, attachment: null }]) await assert.rejects(f.repo.openPaperPage(f.row, invalid, 1), JSON.stringify(invalid));
  assert.equal(f.opens.length, 0);
});

test('page navigation rechecks the exact paper, attachment identity, parent, library and PDF modification time', async () => {
  for (const changed of ['paper-key', 'paper-library', 'paper-deleted', 'attachment-key', 'attachment-library',
    'attachment-parent', 'attachment-deleted', 'attachment-type', 'attachment-missing', 'file-modified']) {
    const f = pageSourceFixture();
    const source = await f.repo.paperSource(f.row, { pageReferences: true });
    if (changed === 'paper-key') f.parent.key = 'REPLACED_PAPER';
    if (changed === 'paper-library') f.parent.libraryID = 99;
    if (changed === 'paper-deleted') f.parent.deleted = true;
    if (changed === 'attachment-key') f.attachment.key = 'REPLACED_ATTACHMENT';
    if (changed === 'attachment-library') f.attachment.libraryID = 99;
    if (changed === 'attachment-parent') f.attachment.parentID = 999;
    if (changed === 'attachment-deleted') f.attachment.deleted = true;
    if (changed === 'attachment-type') f.attachment.attachmentContentType = 'text/html';
    if (changed === 'attachment-missing') f.items.delete(f.attachment.id);
    if (changed === 'file-modified') f.attachment.attachmentModificationTime += 1;
    await assert.rejects(f.repo.openPaperPage(f.row, source, 1), changed);
    assert.equal(f.opens.length, 0, changed);
  }
});

function importFixture() {
  const f = fixture();
  const second = new f.Item();
  second.title = '第二篇文献';
  f.items.set(second.id, second);
  const originalChildren = f.a.getChildItems;
  f.a.getChildItems = () => [...originalChildren(), second.id];
  const secondRow = { id: second.id, key: second.key, libraryID: 1, editable: true };
  return { ...f, second, secondRow };
}

function importOperation(row, changes = { remarks: '表格里的备注' }, expected = { remarks: '' }) {
  return { row, changes, expected };
}

test('table import saves all selected papers in one transaction with one note save per changed paper', async () => {
  const f = importFixture();
  let transactions = 0, noteSaves = 0;
  f.Z.DB.executeTransaction = async callback => { transactions++; return callback(); };
  const save = f.Item.prototype.save;
  f.Item.prototype.save = async function () { if (this.type === 'note') noteSaves++; return save.call(this); };
  const result = await f.repo.importRows(f.projectA, [
    importOperation(f.row, { findings: '第一篇结论', remarks: '第一篇备注' }, { findings: '', remarks: '' }),
    importOperation(f.secondRow, { findings: '第二篇结论' }, { findings: '' }),
  ]);
  assert.equal(transactions, 1);
  assert.equal(noteSaves, 2);
  assert.equal(result.importedRows, 2);
  assert.equal(result.changedFields, 3);
  assert.equal(result.records.length, 2);
  assert.equal(result.records[0].row, f.row);
  assert.equal(result.records[1].row, f.secondRow);
  assert.equal(result.records[0].values.findings, '第一篇结论');
  assert.equal(result.records[1].values.findings, '第二篇结论');
  assert.equal(result.records[0].note.parentID, f.parent.id);
  assert.equal(result.records[1].note.parentID, f.second.id);
  for (const { note } of result.records) assert.ok(note.getTags().some(t => t.tag === C.noteTag(f.projectA.id)));
  assert.deepEqual(f.row, { id: f.parent.id, key: f.parent.key, libraryID: 1, editable: true }, 'repository must not update caller table state before the UI accepts the result');
});

test('a stale field in a later paper rejects the entire import before changing any earlier note', async () => {
  const f = importFixture();
  await f.repo.saveFields(f.projectA, f.row, { findings: '首篇原结论', remarks: '首篇原备注' }, { findings: '', remarks: '' });
  await f.repo.saveField(f.projectA, f.secondRow, 'findings', '第二篇其他窗口的新结论', '');
  const first = await f.repo.noteFor(f.parent, f.projectA);
  const second = await f.repo.noteFor(f.second, f.projectA);
  const originalHTML = [first.note.getNote(), second.note.getNote()];
  let writes = 0;
  for (const { note } of [first, second]) {
    const setNote = note.setNote.bind(note);
    note.setNote = html => { writes++; setNote(html); };
  }
  await assert.rejects(f.repo.importRows(f.projectA, [
    importOperation(f.row, { remarks: '不应写入的首篇备注' }, { remarks: '首篇原备注' }),
    importOperation(f.secondRow, { findings: '表格过期结论' }, { findings: '' }),
  ]), /没有导入/);
  assert.equal(writes, 0);
  assert.deepEqual([first.note.getNote(), second.note.getNote()], originalHTML);
});

test('later paper validation failures leave an earlier new project note uncreated', async () => {
  for (const failure of ['deleted', 'identity', 'foreign-library', 'not-editable', 'standalone-attachment', 'child-item']) {
    const f = importFixture();
    if (failure === 'deleted') f.second.deleted = true;
    if (failure === 'identity') f.second.key = 'REPLACEDKEY';
    if (failure === 'foreign-library') f.second.libraryID = 99;
    if (failure === 'not-editable') f.second.isEditable = () => false;
    if (failure === 'standalone-attachment') f.second.type = 'attachment';
    if (failure === 'child-item') f.second.parentID = f.parent.id;
    await assert.rejects(f.repo.importRows(f.projectA, [importOperation(f.row), importOperation(f.secondRow)]), /变化|不可编辑/);
    assert.equal(f.parent.notes.length, 0, failure);
    assert.equal([...f.items.values()].filter(item => item.type === 'note').length, 0, failure);
  }
});

test('import rejects read-only rows and libraries before beginning a write transaction', async () => {
  const f = importFixture();
  let transactions = 0;
  f.Z.DB.executeTransaction = async callback => { transactions++; return callback(); };
  await assert.rejects(f.repo.importRows(f.projectA, [importOperation({ ...f.row, editable: false })]), /不可编辑/);
  await assert.rejects(f.repo.importRows(f.projectA, [importOperation({ ...f.row, libraryID: 99 })]), /文献库/);
  f.library.editable = false;
  await assert.rejects(f.repo.importRows(f.projectA, [importOperation(f.row)]), /不能编辑/);
  assert.equal(transactions, 0);
  assert.equal(f.parent.notes.length, 0);
});

test('a library becoming read-only while the import waits is checked again inside its transaction', async () => {
  const f = importFixture();
  f.Z.DB.executeTransaction = async callback => { f.library.editable = false; return callback(); };
  await assert.rejects(f.repo.importRows(f.projectA, [importOperation(f.row)]), /不能编辑/);
  assert.equal(f.parent.notes.length, 0);
});

test('duplicate paper IDs or keys cannot produce multiple writes from separate table rows', async () => {
  const f = importFixture();
  let transactions = 0;
  f.Z.DB.executeTransaction = async callback => { transactions++; return callback(); };
  await assert.rejects(f.repo.importRows(f.projectA, [importOperation(f.row), importOperation({ ...f.row })]), /出现多次/);
  await assert.rejects(f.repo.importRows(f.projectA, [importOperation(f.row), importOperation({ ...f.secondRow, key: f.row.key })]), /出现多次/);
  assert.equal(transactions, 0);
  assert.equal(f.parent.notes.length, 0);
});

test('archived, unknown and malformed table fields are rejected before any transaction', async () => {
  const f = importFixture();
  f.projectA.fields = C.FIELDS.map(field => ({ ...field, archived: field.id === 'findings' }));
  let transactions = 0;
  f.Z.DB.executeTransaction = async callback => { transactions++; return callback(); };
  for (const operation of [
    importOperation(f.row, { findings: '已移出字段' }, { findings: '' }),
    importOperation(f.row, { unknown: '未知字段' }, { unknown: '' }),
    importOperation(f.row, { remarks: '缺少原值' }, {}),
    importOperation(f.row, { remarks: 123 }, { remarks: '' }),
    importOperation(f.row, {}, {}),
    { row: f.row, changes: [], expected: {} },
    { row: f.row, changes: { remarks: 'x' }, expected: null },
  ]) await assert.rejects(f.repo.importRows(f.projectA, [operation]), /字段|原值/);
  await assert.rejects(f.repo.importRows(f.projectA, []), /选择/);
  assert.equal(transactions, 0);
  assert.equal(f.parent.notes.length, 0);
});

test('table import bounds large inputs before requesting a transaction', async () => {
  const f = importFixture();
  let transactions = 0;
  f.Z.DB.executeTransaction = async callback => { transactions++; return callback(); };
  await assert.rejects(f.repo.importRows(f.projectA, Array.from({ length: 10001 }, () => importOperation(f.row))), /10000/);
  await assert.rejects(f.repo.importRows(f.projectA, [importOperation(f.row, { remarks: 'x'.repeat(200001) }, { remarks: '' })]), /200000/);
  const text = 'x'.repeat(200000);
  const oversized = Array.from({ length: 26 }, (_, index) => importOperation(
    { id: index + 100, key: `PAPER${index}`, libraryID: 1, editable: true },
    { findings: text, remarks: text }, { findings: '', remarks: '' }));
  await assert.rejects(f.repo.importRows(f.projectA, oversized), /内容过长/);
  assert.equal(transactions, 0);
});

test('import snapshots values, field definitions and paper identity before transaction waits', async () => {
  const f = importFixture();
  const fields = [{ id: 'custom_import', label: '导入字段', visible: true, aliases: [] }];
  f.projectA.fields = fields;
  const changes = { custom_import: '确认时的表格文本' }, expected = { custom_import: '' };
  const originalKey = f.row.key;
  f.Z.DB.executeTransaction = async callback => {
    changes.custom_import = '调用者稍后修改的文本';
    expected.custom_import = '修改过的原值';
    fields[0].label = '等待时改名'; fields[0].archived = true;
    f.row.key = 'CHANGEDCALLERKEY';
    return callback();
  };
  const result = await f.repo.importRows(f.projectA, [importOperation(f.row, changes, expected)]);
  assert.equal(result.records[0].values.custom_import, '确认时的表格文本');
  assert.equal(f.parent.key, originalKey);
  assert.match(result.records[0].note.getNote(), /导入字段/);
  assert.ok(!result.records[0].note.getNote().includes('等待时改名'));
});

test('mutating expected values during an import wait cannot authorize overwriting newer text', async () => {
  const f = importFixture();
  await f.repo.saveField(f.projectA, f.row, 'remarks', '其他窗口的新内容', '');
  const expected = { remarks: '过期原值' };
  f.Z.DB.executeTransaction = async callback => { expected.remarks = '其他窗口的新内容'; return callback(); };
  await assert.rejects(f.repo.importRows(f.projectA, [importOperation(f.row, { remarks: '不应覆盖' }, expected)]), /没有导入/);
  assert.equal((await f.repo.noteFor(f.parent, f.projectA)).values.remarks, '其他窗口的新内容');
});

test('no-op table rows do not create empty notes, while explicit blank updates can clear a selected value', async () => {
  const f = importFixture();
  const empty = await f.repo.importRows(f.projectA, [importOperation(f.row, { remarks: '' }, { remarks: '' })]);
  assert.equal(empty.records.length, 1);
  assert.equal(empty.records[0].note, null);
  assert.equal(empty.importedRows, 0);
  assert.equal(empty.changedFields, 0);
  assert.equal(f.parent.notes.length, 0);
  await f.repo.saveField(f.projectA, f.row, 'remarks', '明确选择清空的旧值', '');
  const cleared = await f.repo.importRows(f.projectA, [importOperation(f.row, { remarks: '' }, { remarks: '明确选择清空的旧值' })]);
  assert.equal(cleared.importedRows, 1);
  assert.equal(cleared.changedFields, 1);
  assert.equal(cleared.records[0].values.remarks, '');
  assert.equal(f.parent.notes.length, 1);
});

test('import retains unselected and archived sections and never modifies another project note', async () => {
  const f = importFixture();
  const current = { id: 'custom_current', label: '当前字段', visible: true };
  const archived = { id: 'custom_history', label: '历史字段', visible: true };
  f.projectA.fields = [current, archived];
  await f.repo.saveFields(f.projectA, f.row, { custom_current: '旧值', custom_history: '归档内容' }, { custom_current: '', custom_history: '' });
  await f.repo.saveField(f.projectB, f.row, 'remarks', '另一个项目的个人备注', '');
  const a = await f.repo.noteFor(f.parent, f.projectA);
  const b = await f.repo.noteFor(f.parent, f.projectB);
  a.note.setNote(a.note.getNote().replace('</div>', '<h2>未知富文本分区</h2><p><strong>不能删除</strong></p></div>'));
  const otherProjectHTML = b.note.getNote();
  f.projectA.fields = [current, { ...archived, archived: true }];
  const result = await f.repo.importRows(f.projectA, [importOperation(f.row, { custom_current: '<script>纯文本</script>\n新行' }, { custom_current: '旧值' })]);
  assert.equal(result.records[0].values.custom_current, '<script>纯文本</script>\n新行');
  assert.equal(result.records[0].values.custom_history, '归档内容');
  assert.match(result.records[0].note.getNote(), /<strong>不能删除<\/strong>/);
  assert.ok(!result.records[0].note.getNote().includes('<script>'));
  assert.equal(b.note.getNote(), otherProjectHTML);
  assert.equal(f.parent.notes.length, 2);
});

test('a later ambiguous project note prevents creation of an earlier paper import note', async () => {
  const f = importFixture();
  for (let index = 0; index < 2; index++) {
    const note = new f.Item('note'); note.parentID = f.second.id;
    note.addTag(C.noteTag(f.projectA.id)); note.setNote(C.createNote(f.projectA.name)); await note.save();
  }
  await assert.rejects(f.repo.importRows(f.projectA, [importOperation(f.row), importOperation(f.secondRow)]), /多份/);
  assert.equal(f.parent.notes.length, 0);
  assert.equal(f.second.notes.length, 2);
});

// Keep the database separate from cached Item objects, as SQLite rollback does
// not itself restore the objects changed by an earlier successful Item.save().
function installRollbackDatabase(f, failParentID) {
  let database = new Map([...f.items].map(([id, item]) => [id, { html: item.html, notes: [...item.notes] }]));
  const reloads = [], cleared = [];
  let fail = true;
  const save = f.Item.prototype.save;
  f.Item.prototype.save = async function () {
    if (fail && this.type === 'note' && this.parentID === failParentID) {
      fail = false;
      throw new Error('simulated later SQLite write failure');
    }
    const result = await save.call(this);
    database.set(this.id, { html: this.html, notes: [...this.notes] });
    if (this.parentID) database.get(this.parentID).notes = [...f.items.get(this.parentID).notes];
    return result;
  };
  f.Item.prototype.reload = async function (types, force) {
    reloads.push({ id: this.id, types, force });
    const stored = database.get(this.id);
    if (!stored) throw new Error('cannot reload rolled-back new note');
    this.html = stored.html;
    this.notes = [...stored.notes];
  };
  f.Item.prototype._clearChanged = function () { cleared.push(this.id); };
  f.Z.DB.executeTransaction = async callback => {
    const previous = new Map([...database].map(([id, data]) => [id, { html: data.html, notes: [...data.notes] }]));
    try { return await callback(); }
    catch (error) {
      database = previous;
      // Zotero's standard rollback callback unloads newly registered Items.
      for (const id of f.items.keys()) if (!database.has(id)) f.items.delete(id);
      throw error;
    }
  };
  return { reloads, cleared, database: () => database };
}

test('later save failure rolls back existing note caches as well as SQLite, allowing a clean retry', async () => {
  const f = importFixture();
  await f.repo.saveField(f.projectA, f.row, 'remarks', '第一篇原值', '');
  await f.repo.saveField(f.projectA, f.secondRow, 'remarks', '第二篇原值', '');
  const first = await f.repo.noteFor(f.parent, f.projectA);
  const second = await f.repo.noteFor(f.second, f.projectA);
  const html = [first.note.getNote(), second.note.getNote()];
  const db = installRollbackDatabase(f, f.second.id);
  const operations = [
    importOperation(f.row, { remarks: '第一篇导入值' }, { remarks: '第一篇原值' }),
    importOperation(f.secondRow, { remarks: '第二篇导入值' }, { remarks: '第二篇原值' }),
  ];
  await assert.rejects(f.repo.importRows(f.projectA, operations), /later SQLite write failure/);
  assert.deepEqual([first.note.getNote(), second.note.getNote()], html, 'cached notes must not retain rolled-back text');
  assert.deepEqual([db.database().get(first.note.id).html, db.database().get(second.note.id).html], html);
  assert.deepEqual(new Set(db.cleared), new Set([first.note.id, second.note.id]));
  assert.ok(db.reloads.every(reload => reload.force === true));
  assert.deepEqual(new Set(db.reloads.filter(reload => Array.isArray(reload.types)).map(reload => reload.id)), new Set([f.parent.id, f.second.id]));
  const retry = await f.repo.importRows(f.projectA, operations);
  assert.equal(retry.importedRows, 2);
  assert.equal((await f.repo.noteFor(f.parent, f.projectA)).values.remarks, '第一篇导入值');
});

test('rollback clears a newly saved note from the parent childItems cache when a later save fails', async () => {
  const f = importFixture();
  await f.repo.saveField(f.projectA, f.secondRow, 'remarks', '第二篇原值', '');
  const second = await f.repo.noteFor(f.second, f.projectA);
  const html = second.note.getNote();
  installRollbackDatabase(f, f.second.id);
  await assert.rejects(f.repo.importRows(f.projectA, [
    importOperation(f.row),
    importOperation(f.secondRow, { remarks: '第二篇导入值' }, { remarks: '第二篇原值' }),
  ]), /later SQLite write failure/);
  assert.deepEqual(f.parent.notes, [], 'parent must not keep a rolled-back new child ID');
  assert.equal((await f.repo.noteFor(f.parent, f.projectA)).note, null);
  assert.equal(second.note.getNote(), html);
});

test('a marked post-commit error returns the saved import result without rollback cache repair', async () => {
  const f = importFixture();
  await f.repo.saveField(f.projectA, f.row, 'remarks', '提交前的原值', '');
  const original = await f.repo.noteFor(f.parent, f.projectA);
  let reloads = 0;
  f.Item.prototype.reload = async () => { reloads++; throw new Error('committed writes must not be restored'); };
  const error = Object.assign(new Error('post-commit cleanup failed'), { committed: true });
  const logged = [];
  f.Z.logError = value => logged.push(value);
  f.Z.DB.executeTransaction = async callback => { await callback(); throw error; };
  const result = await f.repo.importRows(f.projectA, [
    importOperation(f.row, { remarks: '已经提交的新值' }, { remarks: '提交前的原值' }),
    importOperation(f.secondRow, { findings: '第二篇已经提交的结论' }, { findings: '' }),
  ]);
  assert.equal(result.importedRows, 2);
  assert.equal(result.changedFields, 2);
  assert.equal(result.records.length, 2);
  assert.equal(result.records[0].note, original.note);
  assert.equal(result.records[0].values.remarks, '已经提交的新值');
  assert.equal(result.records[1].values.findings, '第二篇已经提交的结论');
  assert.equal((await f.repo.noteFor(f.parent, f.projectA)).values.remarks, '已经提交的新值');
  assert.equal(f.second.notes.length, 1);
  assert.equal(reloads, 0);
  assert.deepEqual(logged, [error]);
});

test('import rechecks current project membership after the preview and before changing any note', async () => {
  const f = importFixture();
  f.a.getChildItems = () => [f.parent.id]; // Second paper was removed while preview stayed open.
  await assert.rejects(f.repo.importRows({ ...f.projectA, recursive: false }, [importOperation(f.row), importOperation(f.secondRow)]), /文献范围已变化/);
  assert.equal(f.parent.notes.length, 0);
  assert.equal(f.second.notes.length, 0);
});

test('import honors recursive membership and refuses deleted or replaced project collections', async () => {
  const f = importFixture();
  f.a.getChildItems = () => [];
  const sub = { id: 3, key: 'PROJECTC', libraryID: 1, getChildItems: () => [f.parent.id] };
  f.Z.Collections.getByParent = () => [sub];
  await assert.rejects(f.repo.importRows({ ...f.projectA, recursive: false }, [importOperation(f.row)]), /文献范围已变化/);
  assert.equal((await f.repo.importRows({ ...f.projectA, recursive: true }, [importOperation(f.row)])).importedRows, 1);
  f.Z.Collections.getByLibrary = () => [{ ...f.a, key: 'REPLACED' }];
  await assert.rejects(f.repo.importRows(f.projectA, [importOperation(f.row)]), /项目分类已变化/);
});

test('highlight-only saves persist in project notes, load back into matrix rows and remain project independent', async () => {
  const f = fixture();
  const text = '客观事实与原文证据';
  await f.repo.saveField(f.projectA, f.row, 'findings', text, '');
  await f.repo.saveField(f.projectB, f.row, 'findings', text, '');
  const ranges = [{ start: 0, end: 4, color: 'yellow' }];
  const result = await f.repo.saveField(f.projectA, f.row, 'findings', text, text,
    { highlights: ranges, expectedHighlights: [] });
  assert.equal(result.values.findings, text);
  assert.deepEqual(result.highlights.findings, ranges);
  assert.deepEqual((await f.repo.loadProject(f.projectA))[0].highlights.findings, ranges);
  assert.deepEqual((await f.repo.noteFor(f.parent, f.projectB)).highlights.findings, []);
  assert.equal(f.parent.notes.length, 2);
  const cleared = await f.repo.saveField(f.projectA, f.row, 'findings', text, text,
    { highlights: [], expectedHighlights: ranges });
  assert.equal(cleared.values.findings, text);
  assert.deepEqual(cleared.highlights.findings, []);
});

test('formatting snapshots reject stale AI text writes and stale highlight changes without altering newer marks', async () => {
  const f = fixture(), text = '原文结果待阅读';
  await f.repo.saveField(f.projectA, f.row, 'findings', text, '');
  const stale = { ...f.row, highlights: { findings: [] } };
  const ranges = [{ start: 0, end: 4, color: 'blue' }];
  await f.repo.saveField(f.projectA, f.row, 'findings', text, text, { highlights: ranges, expectedHighlights: [] });
  await assert.rejects(f.repo.saveFields(f.projectA, stale, { findings: '过期 AI 内容' }, { findings: text }), /高亮已在其他窗口/);
  await assert.rejects(f.repo.saveField(f.projectA, f.row, 'findings', text, text,
    { highlights: [{ start: 0, end: 2, color: 'pink' }], expectedHighlights: [] }), /高亮已在其他窗口/);
  assert.deepEqual((await f.repo.noteFor(f.parent, f.projectA)).highlights.findings, ranges);
});

test('text edits rebase unaffected formatting and return a full formatting map including untouched fields', async () => {
  const f = fixture(), before = 'before MID after';
  const first = await f.repo.saveFields(f.projectA, f.row, { findings: before, remarks: '原备注' }, { findings: '', remarks: '' },
    { highlights: { findings: [{ start: 11, end: 16, color: 'green' }], remarks: [{ start: 0, end: 1, color: 'pink' }] },
      expectedHighlights: { findings: [], remarks: [] } });
  const loaded = { ...f.row, highlights: first.highlights };
  const updated = await f.repo.saveField(f.projectA, loaded, 'findings', 'before NEWLONG after', before);
  assert.deepEqual(updated.highlights.findings, [{ start: 15, end: 20, color: 'green' }]);
  assert.deepEqual(updated.highlights.remarks, [{ start: 0, end: 1, color: 'pink' }]);
  assert.equal(updated.values.remarks, '原备注');
});

test('highlight changes with surrounding whitespace compare and persist against the trimmed plain value', async () => {
  const f = fixture();
  await f.repo.saveField(f.projectA, f.row, 'remarks', '客观事实', '');
  const saved = await f.repo.saveField(f.projectA, f.row, 'remarks', '  客观事实  ', '客观事实',
    { highlights: [{ start: 2, end: 6, color: 'blue' }], expectedHighlights: [] });
  assert.equal(saved.values.remarks, '客观事实');
  assert.deepEqual(saved.highlights.remarks, [{ start: 0, end: 4, color: 'blue' }]);
});

test('formatting options are copied before awaiting the transaction and cannot mutate a conflict snapshot', async () => {
  const f = fixture(), text = '事实与结果';
  await f.repo.saveField(f.projectA, f.row, 'findings', text, '');
  const options = { highlights: [{ start: 0, end: 2, color: 'yellow' }], expectedHighlights: [] };
  f.Z.DB.executeTransaction = async callback => {
    options.highlights[0].color = 'pink'; options.highlights[0].end = 5;
    options.expectedHighlights.push({ start: 2, end: 4, color: 'green' });
    return callback();
  };
  const result = await f.repo.saveField(f.projectA, f.row, 'findings', text, text, options);
  assert.deepEqual(result.highlights.findings, [{ start: 0, end: 2, color: 'yellow' }]);
});

test('malformed or foreign highlight fields are rejected before opening a transaction', async () => {
  const f = fixture();
  let transactions = 0;
  f.Z.DB.executeTransaction = async callback => { transactions++; return callback(); };
  for (const options of [
    { highlights: { findings: [{ start: 0, end: 2, color: 'url(x)' }] } },
    { highlights: { unknown: [] } }, { highlights: [] },
    { expectedHighlights: { findings: [{ start: 0, end: 1, color: 'blue' }] } },
  ]) await assert.rejects(f.repo.saveFields(f.projectA, f.row, { findings: '内容' }, { findings: '' }, options), /高亮/);
  assert.equal(transactions, 0);
  assert.equal(f.parent.notes.length, 0);
});

test('an aggregate import with a later stale highlight rejects every selected paper before any write', async () => {
  const f = importFixture();
  const text = '第二篇事实';
  await f.repo.saveField(f.projectA, f.secondRow, 'findings', text, '');
  await f.repo.saveField(f.projectA, f.secondRow, 'findings', text, text,
    { highlights: [{ start: 0, end: 3, color: 'blue' }], expectedHighlights: [] });
  await assert.rejects(f.repo.importRows(f.projectA, [
    importOperation(f.row),
    { ...importOperation(f.secondRow, { findings: '过期的新总结' }, { findings: text }), expectedHighlights: { findings: [] } },
  ]), /没有导入/);
  assert.equal(f.parent.notes.length, 0);
  assert.deepEqual((await f.repo.noteFor(f.second, f.projectA)).highlights.findings, [{ start: 0, end: 3, color: 'blue' }]);
});

test('aggregate formatting saves return durable marks and rollback restores the prior highlighted HTML', async () => {
  const f = importFixture();
  await f.repo.saveField(f.projectA, f.row, 'remarks', '第一篇原值', '', { highlights: [{ start: 0, end: 3, color: 'yellow' }] });
  await f.repo.saveField(f.projectA, f.secondRow, 'remarks', '第二篇原值', '');
  const first = await f.repo.noteFor(f.parent, f.projectA);
  const originalHTML = first.note.getNote();
  installRollbackDatabase(f, f.second.id);
  const operations = [
    { ...importOperation(f.row, { remarks: '第一篇原值' }, { remarks: '第一篇原值' }), highlights: { remarks: [{ start: 3, end: 5, color: 'green' }] }, expectedHighlights: { remarks: first.highlights.remarks } },
    importOperation(f.secondRow, { remarks: '第二篇新内容' }, { remarks: '第二篇原值' }),
  ];
  await assert.rejects(f.repo.importRows(f.projectA, operations), /later SQLite write failure/);
  assert.equal(first.note.getNote(), originalHTML);
  assert.deepEqual((await f.repo.noteFor(f.parent, f.projectA)).highlights.remarks, [{ start: 0, end: 3, color: 'yellow' }]);
  const retry = await f.repo.importRows(f.projectA, operations);
  assert.equal(retry.importedRows, 2);
  assert.deepEqual(retry.records[0].highlights.remarks, [{ start: 3, end: 5, color: 'green' }]);
});

test('a failed single formatting save reloads caches and can be retried with the original text and marks', async () => {
  const f = fixture(), text = '事实与结果';
  await f.repo.saveField(f.projectA, f.row, 'findings', text, '');
  const old = await f.repo.noteFor(f.parent, f.projectA);
  const originalHTML = old.note.getNote();
  installRollbackDatabase(f, f.parent.id);
  const options = { highlights: [{ start: 0, end: 2, color: 'yellow' }], expectedHighlights: [] };
  await assert.rejects(f.repo.saveField(f.projectA, f.row, 'findings', text, text, options), /later SQLite write failure/);
  assert.equal(old.note.getNote(), originalHTML);
  assert.deepEqual((await f.repo.noteFor(f.parent, f.projectA)).highlights.findings, []);
  assert.deepEqual((await f.repo.saveField(f.projectA, f.row, 'findings', text, text, options)).highlights.findings, options.highlights);
});

function sharedFixture(options = {}) {
  const f = fixture();
  f.projectA.fields = C.FIELDS.map(field => ({ ...field, aliases: [] }));
  f.projectB.fields = C.FIELDS.map(field => ({ ...field, aliases: [] }));
  f.repo = new Repository(f.Z, C, DOMParser, { sharedProjectFields: project =>
    project.id === f.projectA.id ? f.projectA.fields : project.id === f.projectB.id ? f.projectB.fields : C.FIELDS, ...options });
  return f;
}
const SHARED_TAG = '_researchgrid:shared:v1';

test('shared mode writes one canonical child note and every project reads the same stable field and highlights', async () => {
  const f = sharedFixture();
  f.projectB.fields = [{ id: 'findings', label: '乙项目改名后的结果', requirement: '不同要求也不改变字段身份', visible: true }];
  const saved = await f.repo.saveField(f.projectA, f.row, 'findings', '同一条目共享的事实', '', {
    highlights: [{ start: 0, end: 4, color: 'yellow' }], expectedHighlights: [],
  });
  assert.equal(f.parent.notes.length, 1);
  assert.deepEqual(saved.note.tags, [SHARED_TAG]);
  assert.ok(saved.note.getNote().includes('data-plm-field="findings"'));
  assert.ok(!saved.note.getNote().includes('data-plm-field="remarks"'), 'unwritten blank headings must not hide legacy values');
  const peer = await f.repo.noteFor(f.parent, f.projectB);
  assert.deepEqual(peer.values, { findings: '同一条目共享的事实' });
  assert.deepEqual(peer.highlights.findings, [{ start: 0, end: 4, color: 'yellow' }]);
  assert.deepEqual(saved.sharedEntries.findings, peer.sharedEntries.findings);
  assert.ok(Object.hasOwn(peer.sharedEntries, 'remarks'), 'records include fields outside the caller project schema');
  const rows = await f.repo.loadProjects([f.projectA, f.projectB]);
  assert.ok(rows.every(row => row.sharedEntries.findings.value === '同一条目共享的事实'));
  assert.ok(rows.every(row => row.relatedAnalyses.length === 0));
  assert.notEqual(rows[0].sharedEntries, rows[1].sharedEntries);
});

test('unique legacy analysis is transparently shared across renames and requirements without changing any old note', async () => {
  const f = sharedFixture();
  f.projectA.fields = [{ id: 'custom_question', label: '研究问题', requirement: '旧要求', aliases: [], visible: true },
    { id: 'remarks', label: '我的备注', visible: true }];
  const old = await relatedNote(f, f.projectA, { values: { custom_question: '原有研究问题', remarks: '旧备注' },
    highlights: { custom_question: [{ start: 0, end: 2, color: 'green' }] } });
  old.html = old.html.replace(/ data-plm-field="[^"]+"/g, '');
  f.projectB.fields = [{ id: 'custom_question', label: '更名且重新要求', requirement: '新要求', visible: true }];
  const before = old.html;
  const [row] = await f.repo.loadProjects([f.projectB]);
  assert.equal(row.values.custom_question, '原有研究问题');
  assert.deepEqual(row.highlights.custom_question, [{ start: 0, end: 2, color: 'green' }]);
  assert.equal(row.sharedEntries.remarks.value, '旧备注');
  assert.equal(row.noteKey, null, 'a legacy read must not create a canonical note');
  assert.equal(f.parent.notes.length, 1);
  assert.equal(old.html, before);
});

test('same-label fields with different stable IDs remain separate in shared storage', async () => {
  const f = sharedFixture();
  f.projectA.fields = [{ id: 'custom_a', label: '研究问题', visible: true }];
  f.projectB.fields = [{ id: 'custom_b', label: '研究问题', visible: true }];
  const a = await relatedNote(f, f.projectA, { values: { custom_a: '甲含义' } });
  const b = await relatedNote(f, f.projectB, { values: { custom_b: '乙含义' } });
  const html = [a.html, b.html];
  await f.repo.saveField(f.projectA, f.row, 'custom_a', '甲的新含义', '甲含义');
  const peer = await f.repo.noteFor(f.parent, f.projectB);
  assert.deepEqual(peer.values, { custom_b: '乙含义' });
  assert.equal(peer.sharedEntries.custom_a.value, '甲的新含义');
  assert.equal(peer.sharedEntries.custom_b.value, '乙含义');
  assert.deepEqual([a.html, b.html], html);
});

test('a canonical blank is a shared tombstone and unselected legacy fields stay visible after first save', async () => {
  const f = sharedFixture();
  const old = await relatedNote(f, f.projectA, { values: { findings: '旧项目结果', remarks: '必须保留的旧备注' } });
  const before = old.html;
  await f.repo.saveField(f.projectB, f.row, 'findings', '', '旧项目结果');
  let record = await f.repo.noteFor(f.parent, f.projectA);
  assert.equal(record.values.findings, '');
  assert.equal(record.values.remarks, '必须保留的旧备注');
  assert.equal(record.sharedEntries.findings.versions, undefined);
  assert.ok(record.note.html.includes('data-plm-field="findings"'));
  assert.ok(!record.note.html.includes('data-plm-field="remarks"'));
  await f.repo.saveField(f.projectA, f.row, 'remarks', '新的全局备注', '必须保留的旧备注');
  record = await f.repo.noteFor(f.parent, f.projectB);
  assert.equal(record.values.findings, '', 'later writes cannot resurrect cleared legacy text');
  assert.equal(record.values.remarks, '新的全局备注');
  assert.equal(old.html, before);
});

test('legacy conflicts include text and marks, ordinary writes to them fail, and unrelated fields remain editable', async () => {
  for (const differentMarks of [false, true]) {
    const f = sharedFixture();
    const valueA = '同一条目事实';
    const valueB = differentMarks ? valueA : '另一种旧项目事实';
    const a = await relatedNote(f, f.projectA, { values: { findings: valueA, remarks: '可用备注' },
      highlights: { findings: [{ start: 0, end: 2, color: 'yellow' }] } });
    const b = await relatedNote(f, f.projectB, { values: { findings: valueB },
      highlights: { findings: [{ start: 0, end: 2, color: 'blue' }] } });
    const before = [a.html, b.html];
    const record = await f.repo.noteFor(f.parent, f.projectA);
    assert.equal(record.values.findings, '');
    assert.deepEqual(record.highlights.findings, []);
    assert.equal(record.sharedEntries.findings.versions.length, 2);
    await assert.rejects(f.repo.saveField(f.projectA, f.row, 'findings', '普通编辑不能默默覆盖冲突', ''), /旧项目分析|共享/);
    await assert.rejects(f.repo.saveFields(f.projectA, f.row, { remarks: '早先有效', findings: 'AI 内容' },
      { remarks: '可用备注', findings: '' }), /旧项目分析|共享/);
    assert.equal(f.parent.notes.length, 2);
    const saved = await f.repo.saveField(f.projectA, f.row, 'remarks', '独立编辑成功', '可用备注');
    assert.equal(saved.sharedEntries.remarks.value, '独立编辑成功');
    assert.equal(saved.sharedEntries.findings.versions.length, 2);
    assert.deepEqual([a.html, b.html], before);
  }
});

test('explicit shared conflict resolution verifies all variants atomically and preserves old project notes', async () => {
  const f = sharedFixture();
  const a = await relatedNote(f, f.projectA, { values: { findings: '甲旧版' } });
  const b = await relatedNote(f, f.projectB, { values: { findings: '乙旧版' },
    highlights: { findings: [{ start: 0, end: 1, color: 'pink' }] } });
  const before = [a.html, b.html];
  const fresh = await f.repo.noteFor(f.parent, f.projectA);
  const versions = fresh.sharedEntries.findings.versions;
  const chosen = versions.find(version => version.projectID === f.projectB.id);
  const resolved = await f.repo.saveField(f.projectA, f.row, 'findings', chosen.value, '', {
    resolveShared: versions, highlights: chosen.highlights, expectedHighlights: [],
  });
  assert.equal(resolved.sharedEntries.findings.versions, undefined);
  assert.equal(resolved.values.findings, '乙旧版');
  assert.deepEqual(resolved.highlights.findings, [{ start: 0, end: 1, color: 'pink' }]);
  assert.equal((await f.repo.noteFor(f.parent, f.projectB)).values.findings, '乙旧版');
  assert.deepEqual([a.html, b.html], before);
});

test('changed legacy variants reject stale conflict resolution, and mutating caller versions cannot bypass the snapshot', async () => {
  const f = sharedFixture();
  await relatedNote(f, f.projectA, { values: { findings: '甲旧版' } });
  const b = await relatedNote(f, f.projectB, { values: { findings: '乙旧版' } });
  const record = await f.repo.noteFor(f.parent, f.projectA);
  const versions = record.sharedEntries.findings.versions;
  f.Z.DB.executeTransaction = async callback => {
    b.html = C.updateNote(b.html, 'findings', '乙已发生新变化', DOMParser);
    versions.find(version => version.projectID === f.projectB.id).value = '乙已发生新变化';
    return callback();
  };
  await assert.rejects(f.repo.saveField(f.projectA, f.row, 'findings', '甲旧版', '', {
    resolveShared: versions, highlights: [], expectedHighlights: [],
  }), /旧版本已变化|共享/);
  assert.equal(f.parent.notes.length, 2);
});

test('shared AI aggregate saves and formatting edits see other-project conflicts and write the same note once', async () => {
  const f = sharedFixture();
  const initial = await f.repo.saveFields(f.projectA, f.row, { findings: '共享结论', remarks: '共享备注' }, { findings: '', remarks: '' });
  let saves = 0;
  const originalSave = initial.note.save.bind(initial.note);
  initial.note.save = async () => { saves++; return originalSave(); };
  const changed = await f.repo.saveFields(f.projectB, { ...f.row, highlights: initial.highlights },
    { findings: 'AI 更新', remarks: 'AI 备注' }, { findings: '共享结论', remarks: '共享备注' });
  assert.equal(saves, 1);
  assert.equal(changed.note, initial.note);
  await f.repo.saveField(f.projectA, f.row, 'findings', 'AI 更新', 'AI 更新', {
    highlights: [{ start: 0, end: 2, color: 'green' }], expectedHighlights: [],
  });
  await assert.rejects(f.repo.saveFields(f.projectB, { ...f.row, highlights: changed.highlights },
    { remarks: '先选有效', findings: '过期 AI' }, { remarks: 'AI 备注', findings: 'AI 更新' }), /高亮|修改/);
  const final = await f.repo.noteFor(f.parent, f.projectB);
  assert.equal(final.values.remarks, 'AI 备注');
  assert.deepEqual(final.highlights.findings, [{ start: 0, end: 2, color: 'green' }]);
  assert.equal(f.parent.notes.length, 1);
});

test('shared import stages every paper before writes and includes all project fields in successful records', async () => {
  const f = sharedFixture();
  const second = new f.Item(); second.title = '第二篇'; f.items.set(second.id, second);
  const ownItems = f.a.getChildItems; f.a.getChildItems = () => [...ownItems(), second.id];
  const row2 = { id: second.id, key: second.key, libraryID: 1, editable: true };
  f.projectB.fields.push({ id: 'custom_peer_only', label: '另一项目字段', visible: true });
  await relatedNote(f, f.projectB, { paper: second, values: { findings: '后篇已有值', custom_peer_only: '跨项目保留' } });
  await assert.rejects(f.repo.importRows(f.projectA, [
    importOperation(f.row, { findings: '首篇不应先写入' }, { findings: '' }),
    importOperation(row2, { findings: '后篇过期导入' }, { findings: '' }),
  ]), /修改/);
  assert.equal(f.parent.notes.length, 0);
  const result = await f.repo.importRows(f.projectA, [
    importOperation(f.row, { findings: '首篇全局值' }, { findings: '' }),
    importOperation(row2, { findings: '后篇全局值' }, { findings: '后篇已有值' }),
  ]);
  assert.equal(result.importedRows, 2);
  assert.equal(result.records[1].sharedEntries.custom_peer_only.value, '跨项目保留');
  assert.equal(result.records[0].note.tags[0], SHARED_TAG);
  assert.equal((await f.repo.noteFor(f.parent, f.projectB)).values.findings, '首篇全局值');
});

test('shared import rejects unresolved legacy conflicts on a later paper before creating earlier notes', async () => {
  const f = sharedFixture();
  const second = new f.Item(); f.items.set(second.id, second);
  const ownItems = f.a.getChildItems; f.a.getChildItems = () => [...ownItems(), second.id];
  await relatedNote(f, f.projectA, { paper: second, values: { findings: '版本甲' } });
  await relatedNote(f, f.projectB, { paper: second, values: { findings: '版本乙' } });
  const row2 = { id: second.id, key: second.key, libraryID: 1, editable: true };
  await assert.rejects(f.repo.importRows(f.projectA, [importOperation(f.row),
    importOperation(row2, { findings: '不得直接导入覆盖' }, { findings: '' })]), /旧项目分析|共享/);
  assert.equal(f.parent.notes.length, 0);
  assert.equal(second.notes.length, 2);
});

test('shared storage rejects duplicate canonical notes and ignores foreign-library or wrong-parent notes', async () => {
  const f = sharedFixture();
  const other = new f.Item(); f.items.set(other.id, other);
  await relatedNote(f, f.projectA, { paper: other, tags: [SHARED_TAG], values: { remarks: '另一个条目' } });
  await relatedNote(f, f.projectA, { libraryID: 2, tags: [SHARED_TAG], values: { remarks: '另一个库' } });
  assert.equal((await f.repo.noteFor(f.parent, f.projectA)).values.remarks, '');
  await f.repo.saveField(f.projectA, f.row, 'remarks', '正确共享值', '');
  const before = await f.repo.noteFor(f.parent, f.projectA);
  await relatedNote(f, f.projectA, { tags: [SHARED_TAG], values: { remarks: '重复共享值' } });
  await assert.rejects(f.repo.saveField(f.projectA, f.row, 'remarks', '不得覆盖任一个', '正确共享值'), /多份共享/);
  assert.ok(before.note.html.includes('正确共享值'));
});

test('registered raw-field aliases share legacy values and canonical edits both ways without changing old notes', async () => {
  const f = sharedFixture({ sharedFieldID: (_project, id) => id === 'raw_subject_b' ? 'raw_subject_a' : id });
  f.projectA.fields = [{ id: 'raw_subject_a', label: '研究对象', requirement: '记录样本', visible: true }];
  f.projectB.fields = [{ id: 'raw_subject_b', label: '已匹配后改名', requirement: '要求变化不拆分已有身份', visible: true }];
  const legacy = await relatedNote(f, f.projectA, { values: { raw_subject_a: '相同字段的原研究对象' },
    highlights: { raw_subject_a: [{ start: 0, end: 4, color: 'green' }] } });
  const original = legacy.html;
  const [row] = await f.repo.loadProjects([f.projectB]);
  assert.deepEqual(row.values, { raw_subject_b: '相同字段的原研究对象' });
  assert.equal(row.sharedEntries.raw_subject_a.value, row.sharedEntries.raw_subject_b.value);
  const fromB = await f.repo.saveField(f.projectB, f.row, 'raw_subject_b', '相同字段的原研究对象及新条件', '相同字段的原研究对象');
  assert.ok(fromB.note.html.includes('data-plm-field="raw_subject_a"'));
  assert.ok(!fromB.note.html.includes('data-plm-field="raw_subject_b"'));
  assert.deepEqual(fromB.highlights.raw_subject_b, [{ start: 0, end: 4, color: 'green' }]);
  assert.equal((await f.repo.noteFor(f.parent, f.projectA)).values.raw_subject_a, '相同字段的原研究对象及新条件');
  await f.repo.saveField(f.projectA, f.row, 'raw_subject_a', '', '相同字段的原研究对象及新条件');
  const cleared = await f.repo.noteFor(f.parent, f.projectB);
  assert.equal(cleared.values.raw_subject_b, '');
  assert.equal(cleared.sharedEntries.raw_subject_a.value, '');
  assert.equal(legacy.html, original);
});

test('alias-indexed legacy conflicts resolve from either raw field ID against the same exact versions', async () => {
  const f = sharedFixture({ sharedFieldID: (_project, id) => id === 'raw_b' ? 'raw_a' : id });
  f.projectA.fields = [{ id: 'raw_a', label: '研究对象', visible: true }];
  f.projectB.fields = [{ id: 'raw_b', label: '研究对象', visible: true }];
  await relatedNote(f, f.projectA, { values: { raw_a: '旧版甲' } });
  await relatedNote(f, f.projectB, { values: { raw_b: '旧版乙' } });
  const record = await f.repo.noteFor(f.parent, f.projectB);
  assert.equal(record.values.raw_b, '');
  assert.deepEqual(record.sharedEntries.raw_a.versions, record.sharedEntries.raw_b.versions);
  const versions = record.sharedEntries.raw_b.versions;
  const saved = await f.repo.saveField(f.projectB, f.row, 'raw_b', '旧版甲', '', {
    resolveShared: versions, highlights: [], expectedHighlights: [],
  });
  assert.equal(saved.sharedEntries.raw_a.value, '旧版甲');
  assert.equal((await f.repo.noteFor(f.parent, f.projectA)).values.raw_a, '旧版甲');
});

test('an existing canonical note gains a marked legacy field through import without losing its highlights', async () => {
  const f = sharedFixture();
  const old = await relatedNote(f, f.projectB, { values: { findings: '保留前缀 后文' },
    highlights: { findings: [{ start: 0, end: 4, color: 'yellow' }] } });
  const html = old.html;
  const first = await f.repo.saveField(f.projectA, f.row, 'remarks', '先有共享备注', '');
  assert.ok(!first.note.html.includes('data-plm-field="findings"'));
  const result = await f.repo.importRows(f.projectA, [importOperation(f.row,
    { findings: '保留前缀 后文补充' }, { findings: '保留前缀 后文' })]);
  assert.equal(result.records[0].note, first.note);
  assert.deepEqual(result.records[0].highlights.findings, [{ start: 0, end: 4, color: 'yellow' }]);
  assert.deepEqual((await f.repo.noteFor(f.parent, f.projectB)).highlights.findings, [{ start: 0, end: 4, color: 'yellow' }]);
  assert.equal(old.html, html);
});

test('shared saves refuse an uneditable canonical note and resolve schemas before entering aggregate transactions', async () => {
  const f = sharedFixture();
  const initial = await f.repo.saveField(f.projectA, f.row, 'remarks', '原共享内容', '');
  initial.note.isEditable = () => false;
  await assert.rejects(f.repo.saveField(f.projectB, f.row, 'remarks', '不能覆盖', '原共享内容'), /不可编辑/);
  assert.ok(initial.note.html.includes('原共享内容'));
  initial.note.isEditable = () => true;
  let insideTransaction = false, resolutions = 0;
  const resolve = f.repo.sharedProjectFields;
  f.repo.sharedProjectFields = project => {
    assert.equal(insideTransaction, false, 'schema resolution must be snapshotted before transaction entry');
    resolutions++; return resolve(project);
  };
  f.Z.DB.executeTransaction = async callback => {
    insideTransaction = true;
    try { return await callback(); } finally { insideTransaction = false; }
  };
  const result = await f.repo.importRows(f.projectA, [importOperation(f.row, { remarks: '导入后的共享内容' }, { remarks: '原共享内容' })]);
  assert.ok(resolutions > 0);
  assert.equal(result.records[0].values.remarks, '导入后的共享内容');
});

test('failed shared aggregate saves roll back canonical caches and preserve legacy notes for clean retry', async () => {
  const f = sharedFixture();
  const second = new f.Item(); f.items.set(second.id, second);
  const ownItems = f.a.getChildItems; f.a.getChildItems = () => [...ownItems(), second.id];
  const secondRow = { id: second.id, key: second.key, libraryID: 1, editable: true };
  const old = await relatedNote(f, f.projectB, { values: { findings: '原来的旧项目内容' } });
  const first = await f.repo.saveField(f.projectA, f.row, 'remarks', '首篇原值', '');
  const later = await f.repo.saveField(f.projectA, secondRow, 'remarks', '后篇原值', '');
  const html = [old.html, first.note.html, later.note.html];
  installRollbackDatabase(f, second.id);
  const operations = [importOperation(f.row, { remarks: '首篇新值' }, { remarks: '首篇原值' }),
    importOperation(secondRow, { remarks: '后篇新值' }, { remarks: '后篇原值' })];
  await assert.rejects(f.repo.importRows(f.projectA, operations), /later SQLite/);
  assert.deepEqual([old.html, first.note.html, later.note.html], html);
  const retry = await f.repo.importRows(f.projectA, operations);
  assert.equal(retry.importedRows, 2);
  assert.equal(retry.records[0].sharedEntries.findings.value, '原来的旧项目内容');
  assert.equal((await f.repo.noteFor(f.parent, f.projectB)).values.remarks, '首篇新值');
  assert.equal(old.html, html[0]);
});

test('existing canonical raw aliases normalize on edit, while two collapsing sections fail closed', async () => {
  const f = sharedFixture({ sharedFieldID: (_project, id) => id === 'old_alias' ? 'canonical_id' : id });
  f.projectA.fields = [{ id: 'canonical_id', label: '统一字段', visible: true }];
  f.projectB.fields = [{ id: 'old_alias', label: '旧字段名称', visible: true }];
  const note = await relatedNote(f, f.projectB, { tags: [SHARED_TAG], values: { old_alias: '迁移前共享内容' } });
  assert.equal((await f.repo.noteFor(f.parent, f.projectA)).values.canonical_id, '迁移前共享内容');
  const saved = await f.repo.saveField(f.projectA, f.row, 'canonical_id', '迁移后内容', '迁移前共享内容');
  assert.equal(saved.note, note);
  assert.ok(note.html.includes('data-plm-field="canonical_id"'));
  assert.ok(!note.html.includes('data-plm-field="old_alias"'));
  note.html = note.html.replace('</div>', '<h2 data-plm-field="old_alias">旧字段名称</h2><p>另一个冲突分区</p></div>');
  await assert.rejects(f.repo.noteFor(f.parent, f.projectB), /多个分区对应/);
  const foreign = new f.Item(); foreign.libraryID = 2; f.items.set(foreign.id, foreign);
  await assert.rejects(f.repo.noteFor(foreign, f.projectA), /文献库/);
});

const RATING_FIELD = 'researchgrid_rating';

test('personal one-to-five ratings use the same paper across projects and export plain numeric metadata', async () => {
  const f = sharedFixture();
  assert.equal((await f.repo.loadProjects([f.projectA]))[0].rating, null);
  assert.equal((await f.repo.loadProjects([f.projectA]))[0].metadata.ranking, '');
  const saved = await f.repo.saveRating(f.row, 4, null);
  assert.equal(saved.rating, 4);
  assert.deepEqual(saved.note.tags, [SHARED_TAG]);
  assert.equal(f.parent.notes.length, 1);
  assert.ok(saved.note.html.includes(`data-plm-field="${RATING_FIELD}"`));
  const rows = await f.repo.loadProjects([f.projectA, f.projectB]);
  assert.deepEqual(rows.map(row => row.rating), [4, 4]);
  assert.deepEqual(rows.map(row => row.metadata.ranking), ['4', '4']);
  assert.ok(rows.every(row => !Object.hasOwn(row.values, RATING_FIELD)));
  assert.ok(rows.every(row => !Object.hasOwn(row.highlights, RATING_FIELD)));
  assert.ok(rows.every(row => !Object.hasOwn(row.sharedEntries, RATING_FIELD)));
  assert.equal(f.row.rating, undefined, 'repository does not mutate the caller before the UI accepts a result');
  const cleared = await f.repo.saveRating({ ...f.row, projectID: f.projectB.id }, null, 4);
  assert.equal(cleared.note, saved.note);
  assert.equal(cleared.rating, null);
  const [row] = await f.repo.loadProjects([f.projectA]);
  assert.equal(row.rating, null);
  assert.equal(row.metadata.ranking, '');
});

test('Extra journal ranks, tags and old project analysis never become a personal rating and Style is never read', async () => {
  const f = sharedFixture();
  const extra = 'Ranking: Q1\nRank: 5\nJCR分区: Q1\n中科院分区升级版: 工程技术1区';
  const getField = f.parent.getField.bind(f.parent);
  f.parent.getField = name => name === 'extra' ? extra : getField(name);
  f.parent.tags = ['★★★★★', 'Rating: 5', 'Q1'];
  const legacy = await relatedNote(f, f.projectA, { fields: [{ id: RATING_FIELD, label: 'ResearchGrid 用户评分', visible: true }],
    values: { [RATING_FIELD]: '5' } });
  const before = legacy.html;
  f.Z.DataDirectory = { get dir() { throw new Error('rating must not inspect Style cache location'); } };
  f.Z.File = { pathToFile() { throw new Error('rating must not read a ranking cache'); } };
  f.Z.HTTP = { request() { throw new Error('rating never fetches journal ranking'); } };
  f.parent.setField = () => { throw new Error('rating must not write Extra or other metadata'); };
  let rows = await f.repo.loadProjects([f.projectA]);
  assert.equal(rows[0].rating, null);
  assert.equal(rows[0].metadata.ranking, '');
  await f.repo.saveRating(f.row, 2, null);
  rows = await f.repo.loadProjects([f.projectB]);
  assert.equal(rows[0].rating, 2);
  assert.equal(rows[0].metadata.ranking, '2');
  assert.equal(rows[0].metadata.extra, extra);
  assert.equal(legacy.html, before);
});

test('invalid rating requests reject before transactions and an unrated no-op creates no note', async () => {
  const f = sharedFixture();
  let transactions = 0;
  f.Z.DB.executeTransaction = async callback => { transactions++; return callback(); };
  for (const rating of [undefined, 0, 6, -1, 1.5, NaN, Infinity, '5', {}, []]) {
    await assert.rejects(f.repo.saveRating(f.row, rating, null), /1–5/);
  }
  for (const expected of [undefined, 0, 6, '3', NaN]) {
    await assert.rejects(f.repo.saveRating(f.row, 3, expected), /1–5/);
  }
  assert.equal(transactions, 0);
  const result = await f.repo.saveRating(f.row, null, null);
  assert.deepEqual(result, { note: null, rating: null });
  assert.equal(f.parent.notes.length, 0);
});

test('rating optimistic originals reject stale cross-project updates without changing the newer score', async () => {
  const f = sharedFixture();
  await f.repo.saveRating(f.row, 3, null);
  await assert.rejects(f.repo.saveRating({ ...f.row, projectID: f.projectB.id }, 5, null), /评分已在其他窗口或项目中修改/);
  const after = await f.repo.ratingFor(f.parent);
  assert.equal(after.rating, 3);
  const html = after.note.html;
  await assert.rejects(f.repo.saveRating(f.row, null, 2), /评分已在其他窗口或项目中修改/);
  assert.equal(after.note.html, html);
  let saves = 0;
  const save = after.note.save.bind(after.note);
  after.note.save = async () => { saves++; return save(); };
  assert.equal((await f.repo.saveRating(f.row, 3, 3)).rating, 3);
  assert.equal(saves, 0, 'unchanged personal ratings do not rewrite the shared note');
});

test('rating writes preserve analysis, highlights and unknown HTML while manual and import writes preserve rating', async () => {
  const f = sharedFixture();
  const text = '已有共享分析';
  const initial = await f.repo.saveField(f.projectA, f.row, 'findings', text, '', {
    highlights: [{ start: 0, end: 2, color: 'green' }], expectedHighlights: [],
  });
  initial.note.html = initial.note.html.replace('</div>', '<h2 data-plm-field="unknown_old">其他设备字段</h2><p><strong>原始 HTML</strong></p></div>');
  const rating = await f.repo.saveRating(f.row, 5, null);
  assert.equal(rating.note, initial.note);
  let current = await f.repo.noteFor(f.parent, f.projectB);
  assert.equal(current.values.findings, text);
  assert.deepEqual(current.highlights.findings, [{ start: 0, end: 2, color: 'green' }]);
  assert.ok(current.note.html.includes('<strong>原始 HTML</strong>'));
  assert.equal(current.rating, 5);
  const manual = await f.repo.saveField(f.projectB, f.row, 'remarks', '另一个字段', '');
  assert.equal(manual.rating, 5);
  const imported = await f.repo.importRows(f.projectA, [importOperation(f.row, { remarks: 'CSV 更新' }, { remarks: '另一个字段' })]);
  assert.equal(imported.records[0].rating, 5);
  current = await f.repo.noteFor(f.parent, f.projectA);
  assert.equal(current.rating, 5);
  assert.equal(current.values.remarks, 'CSV 更新');
  assert.ok(current.note.html.includes('<strong>原始 HTML</strong>'));
  assert.equal(f.parent.notes.length, 1);
});

test('serialized concurrent rating and analysis writes keep both changes and stale rating races reject', async () => {
  for (const ratingFirst of [true, false]) {
    const f = sharedFixture();
    let queue = Promise.resolve();
    f.Z.DB.executeTransaction = callback => {
      const operation = queue.then(callback);
      queue = operation.catch(() => {});
      return operation;
    };
    const rate = () => f.repo.saveRating(f.row, 4, null);
    const analyze = () => f.repo.saveFields(f.projectA, f.row, { findings: '并发 AI 内容' }, { findings: '' });
    await Promise.all(ratingFirst ? [rate(), analyze()] : [analyze(), rate()]);
    const current = await f.repo.noteFor(f.parent, f.projectB);
    assert.equal(current.rating, 4);
    assert.equal(current.values.findings, '并发 AI 内容');
    assert.equal(f.parent.notes.length, 1);
    const competing = await Promise.allSettled([f.repo.saveRating(f.row, 1, 4), f.repo.saveRating(f.row, 5, 4)]);
    assert.equal(competing.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(competing.filter(result => result.status === 'rejected').length, 1);
    assert.equal((await f.repo.ratingFor(f.parent)).rating, 1);
  }
});

test('personal rating is reserved and cannot be used as an editable analysis field or imported analysis value', async () => {
  const f = sharedFixture();
  f.projectA.fields.push({ id: RATING_FIELD, label: '不应成为分析列', visible: true });
  const record = await f.repo.noteFor(f.parent, f.projectA);
  assert.ok(!Object.hasOwn(record.sharedEntries, RATING_FIELD));
  assert.ok(!Object.hasOwn(record.values, RATING_FIELD));
  await assert.rejects(f.repo.saveField(f.projectA, f.row, RATING_FIELD, '5', ''), /不能通过分析字段/);
  await assert.rejects(f.repo.importRows(f.projectA, [importOperation(f.row, { [RATING_FIELD]: '5' }, { [RATING_FIELD]: '' })]), /不能通过分析字段/);
  assert.equal(f.parent.notes.length, 0);
});

test('rating writes validate exact live paper identity, regular-item permissions and shared note permissions', async () => {
  for (const failure of ['row-readonly', 'library-readonly', 'deleted', 'key', 'library', 'attachment', 'child', 'item-readonly', 'note-readonly']) {
    const f = sharedFixture();
    if (failure === 'note-readonly') {
      const initial = await f.repo.saveRating(f.row, 1, null);
      initial.note.isEditable = () => false;
    }
    if (failure === 'row-readonly') f.row.editable = false;
    if (failure === 'library-readonly') f.library.editable = false;
    if (failure === 'deleted') f.parent.deleted = true;
    if (failure === 'key') f.parent.key = 'REPLACED';
    if (failure === 'library') f.parent.libraryID = 99;
    if (failure === 'attachment') f.parent.type = 'attachment';
    if (failure === 'child') f.parent.parentID = 999;
    if (failure === 'item-readonly') f.parent.isEditable = () => false;
    const count = f.parent.notes.length;
    await assert.rejects(f.repo.saveRating(f.row, 5, failure === 'note-readonly' ? 1 : null), failure);
    assert.equal(f.parent.notes.length, count, failure);
  }
});

test('rating rollback restores cached note content and analysis for a clean retry', async () => {
  const f = sharedFixture();
  const initial = await f.repo.saveField(f.projectA, f.row, 'remarks', '评分失败也要保留分析', '');
  await f.repo.saveRating(f.row, 2, null);
  const html = initial.note.html;
  installRollbackDatabase(f, f.parent.id);
  await assert.rejects(f.repo.saveRating(f.row, 5, 2), /later SQLite/);
  assert.equal(initial.note.html, html);
  assert.equal((await f.repo.ratingFor(f.parent)).rating, 2);
  assert.equal((await f.repo.noteFor(f.parent, f.projectB)).values.remarks, '评分失败也要保留分析');
  assert.equal((await f.repo.saveRating(f.row, 5, 2)).rating, 5);
  assert.equal(f.parent.notes.length, 1);
});

test('rating never follows equal keys across libraries or ambiguous shared child notes', async () => {
  const f = sharedFixture();
  await f.repo.saveRating(f.row, 4, null);
  const foreign = new f.Item(); foreign.libraryID = 2; foreign.key = f.parent.key; f.items.set(foreign.id, foreign);
  await relatedNote(f, f.projectA, { paper: foreign, libraryID: 2, tags: [SHARED_TAG],
    fields: [{ id: RATING_FIELD, label: 'ResearchGrid 用户评分', visible: true }], values: { [RATING_FIELD]: '1' } });
  assert.equal((await f.repo.ratingFor(f.parent)).rating, 4);
  assert.equal((await f.repo.ratingFor(foreign)).rating, 1);
  await relatedNote(f, f.projectA, { tags: [SHARED_TAG], values: { remarks: '重复共享笔记' } });
  await assert.rejects(f.repo.saveRating(f.row, 3, 4), /多份共享分析/);
});

function excerptsFixture() {
  const f = sourceFixture();
  let serial = 0;
  f.Z.Utilities = { generateObjectKey: () => 'EX' + ++serial };
  f.row.attachmentKey = f.attachment.key;
  f.attachment.isFileAttachment = () => true;
  const position = { pageIndex: 4, rects: [[31.4, 50, 90, 75]] };
  const ann = new f.Item('annotation');
  Object.assign(ann, { parentID: f.attachment.id, annotationType: 'highlight', annotationText: '原句 <tag> & “表述”',
    annotationComment: '<p>原有批注</p>', annotationPosition: JSON.stringify(position), annotationPageLabel: 'iii' });
  f.items.set(ann.id, ann);
  f.attachment.getAnnotations = () => [ann];
  const opened = [];
  f.Z.Reader = { async open(id, where) { opened.push([id, where]); } };
  f.Z.getMainWindow = () => ({ ZoteroPane: {}, focus() {} });
  const note = () => f.items.get(f.parent.notes.at(-1));
  const selected = [{ attachmentKey: f.attachment.key, key: ann.key }];
  return { ...f, note, selected, ann, opened, position };
}

test('excerpt selection stores a linked readable snapshot shared by all collections and jumps to its precise rectangles', async () => {
  const f = excerptsFixture();
  const selection = { text: '原文\n第二行 <script> & xyz', pageLabel: 'iii', pageIndex: 4, position: f.position };
  const result = await f.repo.addReaderExcerpt(f.attachment.id, selection);
  assert.equal(result.added, true);
  assert.deepEqual(result.excerpts[0].position, f.position);
  assert.equal(f.parent.notes.length, 1);
  assert.ok(f.note().getTags().some(t => t.tag === '_researchgrid:excerpts:v1'));
  assert.doesNotMatch(f.note().getNote(), /<script>/);
  assert.match(f.note().getNote(), /zotero:\/\/open-pdf\/library\/items\/.+page=5/);
  assert.equal((await f.repo.addReaderExcerpt(f.attachment.id, selection)).added, false);
  for (const row of await f.repo.loadProjects([f.projectA, f.projectB])) {
    assert.deepEqual(row.excerpts, result.excerpts);
    assert.equal(row.excerptError, '');
    assert.equal(row.annotations[0].isPDF, true);
    assert.equal(row.annotations[0].attachmentKey, f.attachment.key);
    assert.equal(row.annotations[0].pageIndex, 4);
  }
  await f.repo.openExcerpt(f.row, result.excerpts[0]);
  assert.deepEqual(f.opened, [[f.attachment.id, { position: f.position }]]);
});

test('collects actual selected highlights atomically and preserves Zotero annotations after editing or removing the snapshot', async () => {
  const f = excerptsFixture();
  await assert.rejects(f.repo.addAnnotationExcerpts(f.row, [...f.selected, { ...f.selected[0], key: 'WRONG' }]), /高亮/);
  assert.equal(f.parent.notes.length, 0);
  const [card] = await f.repo.addAnnotationExcerpts(f.row, f.selected);
  assert.equal(card.pageLabel, 'iii');
  assert.equal(card.text, f.ann.annotationText);
  assert.equal(card.comment, '原有批注');
  const [updated] = await f.repo.updateExcerptComment(f.row, card.id, '自己的新用途\n第二行', card.comment);
  assert.equal(updated.comment, '自己的新用途\n第二行');
  assert.equal((await f.repo.addAnnotationExcerpts(f.row, f.selected)).length, 1);
  await assert.rejects(f.repo.updateExcerptComment(f.row, card.id, '冲突', card.comment), /其他窗口/);
  await assert.rejects(f.repo.removeExcerpt(f.row, card), /其他窗口/);
  await f.repo.openExcerpt(f.row, updated);
  assert.deepEqual(f.opened.at(-1), [f.attachment.id, { annotationID: f.ann.key }]);
  f.ann.deleted = true;
  await f.repo.openExcerpt(f.row, updated);
  assert.deepEqual(f.opened.at(-1), [f.attachment.id, { position: f.position }]);
  f.ann.deleted = false;
  assert.deepEqual(await f.repo.removeExcerpt(f.row, updated), []);
  assert.equal(f.ann.annotationComment, '<p>原有批注</p>');
  assert.equal(f.ann.deleted, false);
  assert.deepEqual((await f.repo.loadProject(f.projectA))[0].excerpts, []);
});

test('manual excerpts verify source links, accept plain text without a PDF or page, and use only a supplied physical page', async () => {
  const f = excerptsFixture();
  const url = C.pdfLink(f.library, f.attachment.key);
  const [card] = await f.repo.addManualExcerpt(f.row, { text: 'page excerpt', url: url + '?page=8' });
  assert.equal(card.pageIndex, 7);
  await f.repo.openExcerpt(f.row, card);
  assert.deepEqual(f.opened.at(-1), [f.attachment.id, { pageIndex: 7 }]);
  const entries = await f.repo.addManualExcerpt(f.row, { text: 'formatted clipboard', url: url + '?page=50&annotation=' + f.ann.key });
  assert.equal(entries[1].text, f.ann.annotationText);
  assert.equal(entries[1].pageIndex, 4);
  assert.equal((await f.repo.addAnnotationExcerpts(f.row, f.selected)).length, 2);
  await assert.rejects(f.repo.addManualExcerpt(f.row, { text: 'bad', page: '0' }), /页码/);
  await assert.rejects(f.repo.addManualExcerpt(f.row, { text: 'bad', url: url.replace('library/', 'groups/72/') + '?page=5' }), /不属于/);
  await assert.rejects(f.repo.addManualExcerpt(f.row, { text: 'bad', url: url + '?annotation=missing' }), /高亮/);
  f.attachment.deleted = true;
  await assert.rejects(f.repo.openExcerpt(f.row, card), /移除/);
  await assert.rejects(f.repo.addManualExcerpt(f.row, { text: 'no file', page: 4 }), /变化/);
  const noPage = (await f.repo.addManualExcerpt(f.row, { text: '保留无页码原文' })).at(-1);
  assert.equal(noPage.attachmentKey, '');
  assert.equal(noPage.pageIndex, null);
});

test('excerpt edits re-read individual cards, preserve unrelated native note content, and guard library permissions', async () => {
  const f = excerptsFixture();
  const [first] = await f.repo.addAnnotationExcerpts(f.row, f.selected);
  const second = (await f.repo.addManualExcerpt(f.row, { text: '另一段' })).at(-1);
  f.note().setNote(f.note().getNote().replace('</table>', '</table><p>手动添加的附言</p>'));
  await f.repo.updateExcerptComment(f.row, first.id, '跨项目批注', first.comment);
  const cards = await f.repo.updateExcerptComment(f.row, second.id, '第二条批注', second.comment);
  assert.deepEqual(cards.map(c => c.comment), ['跨项目批注', '第二条批注']);
  assert.match(f.note().getNote(), /手动添加的附言/);
  f.library.editable = false;
  await assert.rejects(f.repo.addReaderExcerpt(f.attachment.id, { text: '不能写', pageIndex: 0 }), /不能修改/);
  await assert.rejects(f.repo.removeExcerpt(f.row, first), /不能修改/);
  f.library.editable = true;
  await assert.rejects(f.repo.updateExcerptComment({ ...f.row, key: 'wrong' }, first.id, '', ''), /文献已变化/);
  const rows = await f.repo.loadProjects([f.projectA, f.projectB]);
  assert.deepEqual(rows[0].excerpts, rows[1].excerpts);
  assert.equal(rows[1].excerpts[0].comment, '跨项目批注');
  f.note().setNote('<div><p>无法识别的摘录记录</p></div>');
  const malformed = (await f.repo.loadProject(f.projectA))[0];
  assert.match(malformed.excerptError, /表格/);
  assert.equal(malformed.noteError, '');
  await assert.rejects(f.repo.addAnnotationExcerpts(f.row, f.selected), /表格/);
  assert.match(f.note().getNote(), /无法识别的摘录记录/);
});

test('a later native highlight of a reader selection upgrades its anchor and preserves the already-written comment', async () => {
  const f = excerptsFixture();
  const [first] = (await f.repo.addReaderExcerpt(f.attachment.id, { text: f.ann.annotationText, position: f.position })).excerpts;
  await f.repo.updateExcerptComment(f.row, first.id, '已写在研矩', '');
  const cards = await f.repo.addAnnotationExcerpts(f.row, f.selected);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].id, first.id);
  assert.equal(cards[0].annotationKey, f.ann.key);
  assert.equal(cards[0].comment, '已写在研矩');
  assert.deepEqual((await f.repo.loadProject(f.projectA))[0].excerpts, cards);
});

test('identical snippets from two PDFs on one paper resolve to their own attachment keys after reloading', async () => {
  const f = excerptsFixture();
  const other = new f.Item('attachment');
  Object.assign(other, { parentID: f.parent.id, attachmentContentType: 'application/pdf', isFileAttachment: () => true, getAnnotations: () => [] });
  f.items.set(other.id, other);
  f.parent.attachments.push(other.id);
  const selection = { text: 'Same text', pageIndex: 3 };
  await f.repo.addReaderExcerpt(f.attachment.id, selection);
  await f.repo.addReaderExcerpt(other.id, selection);
  const { excerpts } = (await f.repo.loadProject(f.projectA))[0];
  assert.deepEqual(excerpts.map(card => card.attachmentKey), [f.attachment.key, other.key]);
  await f.repo.openExcerpt(f.row, excerpts[1]);
  assert.deepEqual(f.opened.at(-1), [other.id, { pageIndex: 3 }]);
  other.parentID = f.parent.id + 99;
  await assert.rejects(f.repo.openExcerpt(f.row, excerpts[1]), /移除或转移/);
  await assert.rejects(f.repo.addReaderExcerpt(other.id, selection), /文献条目/);
});

test('native highlights at the same coordinates with different keys retain separate source-specific comments', async () => {
  const f = excerptsFixture();
  const second = new f.Item('annotation');
  Object.assign(second, { parentID: f.attachment.id, annotationType: 'underline', annotationText: f.ann.annotationText,
    annotationComment: '<p>另一条批注</p>', annotationPosition: f.ann.annotationPosition, annotationPageLabel: f.ann.annotationPageLabel });
  f.attachment.getAnnotations = () => [f.ann, second];
  const picked = [...f.selected, { attachmentKey: f.attachment.key, key: second.key }];
  const cards = await f.repo.addAnnotationExcerpts(f.row, picked);
  assert.deepEqual(cards.map(card => card.comment), ['原有批注', '另一条批注']);
  assert.deepEqual(cards.map(card => card.annotationKey), [f.ann.key, second.key]);
});

test('manual excerpt attachment selection lists only owned live PDFs and binds the requested file', async () => {
  const f = excerptsFixture();
  const supplement = new f.Item('attachment');
  Object.assign(supplement, { parentID: f.parent.id, attachmentContentType: 'application/pdf', attachmentFilename: '附录.pdf',
    getField: () => '', isFileAttachment: () => true, getAnnotations: () => [] });
  f.items.set(supplement.id, supplement);
  f.parent.attachments.push(supplement.id);
  const row = (await f.repo.loadProject(f.projectA))[0];
  assert.deepEqual(row.excerptPDFs, [{ key: f.attachment.key, title: f.attachment.getField('title') }, { key: supplement.key, title: '附录.pdf' }]);
  const [card] = await f.repo.addManualExcerpt(row, { text: '附录中的选句', attachmentKey: supplement.key, page: 3 });
  await f.repo.openExcerpt(row, card);
  assert.deepEqual(f.opened.at(-1), [supplement.id, { pageIndex: 2 }]);
  supplement.attachmentContentType = 'application/epub+zip';
  assert.equal((await f.repo.loadProject(f.projectA))[0].excerptPDFs.length, 1);
});

test('reading Markdown preserves literal syntax, whitespace, tabs, mixed line endings and reference IDs on the paper across projects', async () => {
  const f = excerptsFixture();
  assert.equal(await f.repo.saveReadingMarkdown(f.row, '', ''), '');
  assert.equal(f.parent.notes.length, 0);
  const [card] = await f.repo.addAnnotationExcerpts(f.row, f.selected);
  const before = (await f.repo.loadProject(f.projectA))[0];
  assert.equal(before.readingMarkdown, '');
  f.note().setNote(f.note().getNote().replace('</table>', '</table><p>附加的原生内容</p>'));
  const markdown = '\n\r\n\t# 标题  \r保留两个空格  \n\n\u00a0[[归档]]\n\n[[摘录:' + card.id + ']]\n<script>alert(1)</script> & </pre>\n\t ';
  assert.equal(await f.repo.saveReadingMarkdown(f.row, markdown, ''), markdown);
  assert.equal(f.parent.notes.length, 1);
  assert.doesNotMatch(f.note().getNote(), /<script>/);
  assert.match(f.note().getNote(), /附加的原生内容/);
  const rows = await f.repo.loadProjects([f.projectA, f.projectB]);
  for (const row of rows) {
    assert.equal(row.readingMarkdown, markdown);
    assert.equal(row.readingMarkdownError, '');
    assert.deepEqual(row.excerpts, before.excerpts);
  }
  await f.repo.updateExcerptComment(f.row, card.id, '更新批注', card.comment);
  assert.equal((await f.repo.loadProject(f.projectB))[0].readingMarkdown, markdown);
  assert.equal(await f.repo.saveReadingMarkdown(f.row, '', markdown), '');
  assert.equal((await f.repo.loadProject(f.projectB))[0].excerpts[0].comment, '更新批注');
});

test('reading source accepts native Zotero code-block normalization and detects a native source edit before overwriting it', async () => {
  const f = excerptsFixture();
  const md = '\n\n   paragraph  \r\n\r\nend\t\n';
  await f.repo.saveReadingMarkdown(f.row, md, '');
  f.note().setNote(f.note().getNote().replace('<pre>', '<pre dir="ltr">').replace('</h2><pre', '</h2>\n<pre')
    .replace(/<a href=/g, '<a rel="noopener noreferrer nofollow" href='));
  assert.equal((await f.repo.loadProject(f.projectA))[0].readingMarkdown, md);
  const native = f.note().getNote().replace('paragraph', 'native edit');
  f.note().setNote(native);
  await assert.rejects(f.repo.saveReadingMarkdown(f.row, '另一版', md), /其他项目中修改/);
  assert.equal(f.note().getNote(), native);
  const current = md.replace('paragraph', 'native edit');
  assert.equal((await f.repo.loadProject(f.projectA))[0].readingMarkdown, current);
  assert.equal(await f.repo.saveReadingMarkdown(f.row, current + '新段落', current), current + '新段落');
});

test('ambiguous or damaged Markdown sections preserve their native contents and do not conceal the existing clip collection', async () => {
  for (const variant of ['orphan', 'missing code block', 'duplicate', 'formatted native source']) {
    const f = excerptsFixture();
    const [card] = await f.repo.addAnnotationExcerpts(f.row, f.selected);
    await f.repo.saveReadingMarkdown(f.row, '正文', '');
    const doc = new DOMParser().parseFromString('<html><body>' + f.note().getNote() + '</body></html>', 'text/html');
    const block = doc.querySelector('pre'), heading = doc.querySelector('h2');
    if (variant === 'orphan') heading.remove();
    if (variant === 'missing code block') block.remove();
    if (variant === 'duplicate') block.after(heading.cloneNode(true), block.cloneNode(true));
    if (variant === 'formatted native source') block.innerHTML = block.innerHTML.replace('正文', '<strong>正文</strong>');
    const native = doc.body.innerHTML;
    f.note().setNote(native);
    const row = (await f.repo.loadProject(f.projectA))[0];
    assert.deepEqual(row.excerpts, [card]);
    assert.equal(row.excerptError, '');
    assert.match(row.readingMarkdownError, /Markdown/);
    await assert.rejects(f.repo.saveReadingMarkdown(f.row, '不能覆盖', ''), /Markdown/);
    assert.equal(f.note().getNote(), native);
    await f.repo.updateExcerptComment(f.row, card.id, '可继续使用收藏', card.comment);
    assert.equal((await f.repo.loadProject(f.projectB))[0].excerpts[0].comment, '可继续使用收藏');
  }
});

test('serialized concurrent Markdown and reader writes share a note; competing text writes reject stale originals', async () => {
  for (const readerFirst of [true, false]) {
    const f = excerptsFixture();
    let queue = Promise.resolve();
    f.Z.DB.executeTransaction = callback => {
      const operation = queue.then(callback);
      queue = operation.catch(() => {});
      return operation;
    };
    const collect = () => f.repo.addReaderExcerpt(f.attachment.id, { text: '原句', position: f.position });
    const write = () => f.repo.saveReadingMarkdown(f.row, '首段', '');
    await Promise.all(readerFirst ? [collect(), write()] : [write(), collect()]);
    const competing = await Promise.allSettled([f.repo.saveReadingMarkdown(f.row, '第二版', '首段'),
      f.repo.saveReadingMarkdown(f.row, '第三版', '首段')]);
    assert.deepEqual(competing.map(s => s.status), ['fulfilled', 'rejected']);
    const row = (await f.repo.loadProject(f.projectB))[0];
    assert.equal(row.readingMarkdown, '第二版');
    assert.equal(row.excerpts[0].text, '原句');
    assert.equal(f.parent.notes.length, 1);
    f.library.editable = false;
    await assert.rejects(f.repo.saveReadingMarkdown(f.row, '只读', '第二版'), /不能修改/);
  }
});

test('reading Markdown returns actual persisted source and rolls back a failed update for retry', async () => {
  const f = excerptsFixture();
  await f.repo.saveReadingMarkdown(f.row, 'first', '');
  const note = f.note();
  const original = note.setNote.bind(note);
  note.setNote = html => original(html.replace('saved text', 'actual text'));
  assert.equal(await f.repo.saveReadingMarkdown(f.row, 'saved text', 'first'), 'actual text');
  installRollbackDatabase(f, f.parent.id);
  await assert.rejects(f.repo.saveReadingMarkdown(f.row, 'retry', 'actual text'), /SQLite/);
  assert.equal((await f.repo.loadProject(f.projectA))[0].readingMarkdown, 'actual text');
  assert.equal(await f.repo.saveReadingMarkdown(f.row, 'retry', 'actual text'), 'retry');
});

// Run automation against the same transaction and child-note fixture as manual editing.
function automationFixture({ matrix, onRequest } = {}) {
  const f = fixture();
  const Jobs = require('../plugin/content/mcp-jobs.js');
  const UI = 'extensions.projectlitmatrix.ui', AI = 'extensions.researchgrid.ai';
  const prefs = new Map([[AI, JSON.stringify({ baseURL: 'https://mock.example/v1', model: 'default-model' })]]);
  f.Z.Prefs = { get: k => prefs.get(k), set: (k, v) => prefs.set(k, v) };
  const calls = [], keys = [];
  f.Z.ProjectLitMatrix = { credentials: { async getKey(endpoint) { keys.push(endpoint); return 'private-marker'; } } };
  const parentField = f.parent.getField.bind(f.parent);
  f.parent.getField = name => name === 'abstractNote' ? 'Synthetic paper abstract' : parentField(name);
  const transport = { async fetchImpl(endpoint, options) {
    const payload = JSON.parse(options.body), message = payload.messages.at(-1).content;
    const packet = JSON.parse(message.slice(message.indexOf('{')));
    calls.push({ model: payload.model, packet, endpoint });
    const fields = Object.fromEntries(packet.requestedFields.map(field => [field.id, '提取结果 ' + field.label]));
    if (onRequest) {
      const override = await onRequest({ ...f, options, prefs, UI, AI });
      if (override) return override;
    }
    return { ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify({ fields }) } }] }) };
  } };
  const jobs = new Jobs({ Zotero: f.Z, Parser: DOMParser, uuid: require('node:crypto').randomUUID, matrix, transport });
  const request = { projectId: f.projectA.id, action: 'fill', columns: [{ label: '样本量', requirement: '提取 N' }, { label: '核心结论' }],
    model: 'synthetic-sol', source: 'abstract' };
  async function plan(patch = {}) { return jobs.plan({ ...request, ...patch }); }
  function start(plan) { return jobs.start({ planId: plan.planId, confirm: true }); }
  async function finish() {
    for (let n = 0; jobs.current && n < 100; n++) await new Promise(r => setImmediate(r));
    assert.equal(jobs.current, null);
    return jobs.status({});
  }
  return { ...f, jobs, UI, AI, prefs, request, calls, keys, plan, start, finish };
}

test('MCP preview disambiguates nested collections, has no side effects, and rejects untrusted arguments', async () => {
  const f = automationFixture();
  const projects = f.jobs.search({ query: '远程监控' });
  assert.equal(projects.total, 2);
  assert.equal(projects.configuredModel, 'default-model');
  assert.equal(projects.projects[1].path, '我的文献库 / 远程监控 / 子分类');
  const draft = await f.plan();
  assert.equal(draft.maxRequests, 1);
  assert.equal(draft.cells, 2);
  assert.equal(f.prefs.has(f.UI), false);
  assert.equal(f.keys.length, 0);
  assert.equal(f.parent.notes.length, 0);
  assert.equal(JSON.stringify(draft).includes('Synthetic paper abstract'), false);
  for (const patch of [{ baseURL: 'https://invalid.example' }, { apiKey: 'no' }, { columns: [{ label: 'A' }, { label: 'A' }] },
    { action: 'overwrite' }, { limit: 0 }, { recursive: 'false' }, { columns: [{ label: 'A', id: 'remarks' }] }]) {
    const result = await f.jobs.dispatch('plan', { ...f.request, ...patch });
    assert.equal(result.ok, false);
  }
  assert.throws(() => f.jobs.start({ planId: draft.planId, confirm: false }));
  f.jobs.plans.get(draft.planId).expiresAt = Date.now() - 1;
  assert.throws(() => f.start(draft), /失效/);
  assert.equal(f.calls.length, 0);
});

test('MCP configure works without provider, retains unrelated preferences and never sends papers', async () => {
  let busy = true, refreshes = 0;
  const f = automationFixture({ matrix: () => ({ ProjectLitMatrixUI: {
    canApplyPreferences: () => !busy, applyPreferences() { refreshes++; }
  } }) });
  f.prefs.delete(f.AI);
  f.prefs.set(f.UI, JSON.stringify({ version: 1, projects: { [f.projectA.id]: { columns: ['remarks'], rowHeights: { x: 144 } } }, lastProject: f.projectB.id }));
  const plan = await f.plan({ action: 'configure' });
  assert.throws(() => f.start(plan), /草稿/);
  busy = false;
  assert.equal(f.start(plan).state, 'completed');
  assert.equal(refreshes, 1);
  const ui = JSON.parse(f.prefs.get(f.UI));
  assert.equal(ui.lastProject, f.projectB.id);
  assert.deepEqual(ui.projects[f.projectA.id].rowHeights, { x: 144 });
  assert.deepEqual(ui.projects[f.projectA.id].fields.filter(x => x.visible).map(x => x.label), ['样本量', '核心结论']);
  assert.equal(ui.projects[f.projectA.id].fields.find(x => x.id === 'remarks').archived, false);
  assert.equal(f.calls.length, 0);
  assert.equal(f.keys.length, 0);
  assert.equal(f.parent.notes.length, 0);
  assert.throws(() => f.start(plan), /已使用/);
});

test('MCP fill uses saved provider, single-job model and shared fields; only blank cells are sent and written', async () => {
  const f = automationFixture();
  await f.repo.saveField(f.projectB, f.row, 'findings', '保留的其他项目结论', '');
  const plan = await f.plan();
  assert.equal(plan.cells, 1);
  f.start(plan);
  const status = await f.finish();
  assert.equal(status.state, 'completed');
  assert.equal(status.cells, 1);
  assert.equal(status.saved, 1);
  assert.deepEqual(f.keys, ['https://mock.example/v1/chat/completions']);
  assert.equal(f.calls[0].model, 'synthetic-sol');
  assert.equal(f.calls[0].packet.requestedFields.length, 1);
  assert.equal(f.calls[0].packet.requestedFields[0].label, '样本量');
  assert.ok(!JSON.stringify(f.calls).includes('保留的其他项目结论'));
  assert.ok(!JSON.stringify([status, ...f.prefs.values()]).includes('private-marker'));
  assert.equal(f.jobs.config().model, 'default-model');
  assert.equal((await f.plan()).maxRequests, 0);
  assert.equal((await f.repo.noteFor(f.parent, f.projectB)).values.findings, '保留的其他项目结论');
});

test('MCP revalidates project, source membership and settings before transmission and after provider response', async () => {
  for (const change of ['name', 'fields', 'model']) {
    const f = automationFixture();
    const draft = await f.plan();
    if (change === 'name') f.a.name = '分类已更名';
    if (change === 'fields') f.prefs.set(f.UI, JSON.stringify({ version: 1, projects: { [f.projectA.id]: { columns: ['remarks'] } } }));
    if (change === 'model') f.prefs.set(f.AI, JSON.stringify({ ...f.jobs.config(), model: 'other' }));
    assert.throws(() => f.start(draft), /变化/);
    assert.equal(f.calls.length, 0);
  }
  const before = automationFixture();
  const plan = await before.plan();
  before.a.getChildItems = () => [];
  before.start(plan);
  assert.equal((await before.finish()).requests, 0);
  for (const change of ['move', 'provider', 'concurrent']) {
    const f = automationFixture({ async onRequest({ a, prefs, AI, repo, projectA, row }) {
      if (change === 'move') a.getChildItems = () => [];
      if (change === 'provider') prefs.set(AI, JSON.stringify({ model: 'other', baseURL: 'https://other.example' }));
      if (change === 'concurrent') await repo.saveField(projectA, row, 'findings', '新填写的结论', '');
    } });
    f.start(await f.plan());
    const status = await f.finish();
    assert.equal(status.saved, 0);
    assert.equal(f.calls.length, 1);
    assert.equal(f.parent.notes.length, change === 'concurrent' ? 1 : 0);
  }
});

test('MCP cancellation aborts a request and never saves a late response', async () => {
  let entered;
  const called = new Promise(r => { entered = r; });
  const f = automationFixture({ async onRequest({ options }) {
    entered();
    await new Promise(r => options.signal.addEventListener('abort', r, { once: true }));
  } });
  const draft = await f.plan(), other = await f.plan();
  const job = f.start(draft);
  await called;
  assert.throws(() => f.start(other), /运行中/);
  f.jobs.cancel({ jobId: job.jobId });
  assert.equal((await f.finish()).state, 'cancelled');
  assert.equal(f.parent.notes.length, 0);
});

test('MCP provider rejection stops a batch without echoing credentials or provider content', async () => {
  const f = automationFixture({ onRequest: () => ({ ok: false, status: 401, text: async () => 'private-marker' }) });
  f.start(await f.plan());
  const result = await f.finish();
  assert.equal(result.state, 'failed');
  assert.equal(result.issues[0].reason, 'auth');
  assert.ok(!JSON.stringify(result).includes('private-marker'));
  assert.equal(f.parent.notes.length, 0);
});

test('MCP uses only the selected saved profile and its endpoint credential without changing the default', async () => {
  const f = automationFixture();
  const store = new (require('../plugin/content/ai.js').ConfigStore)(f.Z);
  const endpoint = 'https://api.deepseek.com/chat/completions';
  store.saveConfig({ baseURL: endpoint, model: 'deepseek-flash' }, 'deepseek', false);
  const search = f.jobs.search({});
  assert.equal(search.defaultProvider, 'custom');
  assert.deepEqual(search.providers.map(p => p.id), ['custom', 'deepseek']);
  await assert.rejects(f.plan({ provider: 'kimi' }), /未配置/);
  const draft = await f.plan({ provider: 'deepseek', model: undefined });
  assert.equal(draft.providerId, 'deepseek');
  assert.equal(draft.provider, 'https://api.deepseek.com');
  assert.equal(draft.model, 'deepseek-flash');
  assert.equal(f.keys.length, 0);
  f.start(draft);
  assert.equal((await f.finish()).state, 'completed');
  assert.deepEqual(f.keys, [endpoint]);
  assert.equal(f.calls[0].endpoint, endpoint);
  assert.equal(f.calls[0].model, 'deepseek-flash');
  assert.equal(store.getConfig().model, 'default-model');
});

test('MCP invalidates a plan when its explicitly selected platform was removed', async () => {
  const f = automationFixture();
  const store = new (require('../plugin/content/ai.js').ConfigStore)(f.Z);
  store.saveConfig({ baseURL: 'https://api.moonshot.cn/v1', model: 'saved' }, 'kimi', false);
  const draft = await f.plan({ provider: 'kimi', model: 'override' });
  assert.equal(draft.model, 'override');
  store.clearConfig('kimi');
  assert.throws(() => f.start(draft), /重新预览/);
  assert.equal(f.keys.length, 0);
  assert.equal(f.calls.length, 0);
});
