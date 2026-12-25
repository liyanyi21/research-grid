/* ResearchGrid. Native DOM patterns adapted from LitMatrix 1.1.0. AGPL-3.0-or-later. */
"use strict";
const Z = (() => {
  try { return ChromeUtils.importESModule("chrome://zotero/content/zotero.mjs").Zotero; }
  catch (_) { return window.opener?.Zotero || window.top?.Zotero; }
})();
const C = PLMCore;
const repo = new PLMRepository(Z, C, undefined, { sharedProjectFields: allFields, sharedFieldID });
const PREF = "extensions.projectlitmatrix.ui";
const $ = selector => document.querySelector(selector);
const state = { projects: [], projectIDs: [], project: null, rows: [], shown: [], loading: false,
  generation: 0, selected: new Set(), pendingReload: false, editing: null, saving: false, view: "table", loadError: false, preferences: { version: 1, projects: {} } };

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") el.className = value;
    else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children.flat()) if (child !== null && child !== undefined) el.append(child instanceof Node ? child : String(child));
  return el;
}
function readPrefs() {
  try {
    const saved = JSON.parse(Z.Prefs.get(PREF, true) || "{}");
    if (saved.version === 1 && saved.projects && typeof saved.projects === "object") state.preferences = saved;
  } catch (_) { /* damaged UI preferences should not affect notes */ }
}
function prefs(project = state.project) {
  const saved = state.preferences.projects[project?.id] || {};
  let fields = RGFields.defaults();
  if (Array.isArray(saved.fields)) {
    try { fields = RGFields.normalize(saved.fields); } catch (e) { Z.logError(e); }
  } else if (Array.isArray(saved.columns)) {
    fields = fields.map(f => ({ ...f, visible: saved.columns.includes(f.id) }));
  }
  if (!fields.some(f => !f.archived && f.visible)) {
    const first = fields.find(f => !f.archived);
    if (first) first.visible = true;
  }
  return { ...saved, fields, columns: fields.filter(f => !f.archived && f.visible).map(f => f.id),
    display: RGDisplay.normalize(saved.display), recursive: saved.recursive !== false, sort: RGDisplay.normalizeSort(saved.sort) };
}
function allFields(project = state.project) { return prefs(project).fields; }
function activeFields(project = state.project) { return allFields(project).filter(f => !f.archived); }
function sharedFieldID(project, id) {
  const aliases = state.preferences.sharedFieldAliases?.[project?.libraryID];
  const target = aliases && Object.prototype.hasOwnProperty.call(aliases, id) ? aliases[id] : null;
  return typeof target === "string" && /^[a-zA-Z][a-zA-Z0-9_-]{0,119}$/.test(target)
    && !["constructor", "prototype"].includes(target) ? target : id;
}
function initializeSharedFieldAliases() {
  const saved = state.preferences.sharedFieldAliases;
  if (saved && typeof saved === "object" && !Array.isArray(saved)) return;
  const sharedFieldAliases = RGFields.legacySharedAliases(state.projects.map(project => ({ ...project, fields: allFields(project) })));
  const next = { ...state.preferences, sharedFieldAliases };
  Z.Prefs.set(PREF, JSON.stringify(next), true);
  state.preferences = next;
}
function savePrefs(patch = {}) {
  return saveProjectPrefs(state.project, patch);
}
function saveProjectPrefs(project, patch = {}) {
  if (project) saveProjectsPrefs([[project, patch]]);
}
function saveProjectsPrefs(updates) {
  const projects = { ...state.preferences.projects };
  for (const [project, patch] of updates) projects[project.id] = { ...prefs(project), ...patch };
  const next = { ...state.preferences, lastProject: state.project?.id || null, lastProjectSelection: [...state.projectIDs],
    projects };
  Z.Prefs.set(PREF, JSON.stringify(next), true);
  state.preferences = next;
  const changed = new Set(updates.map(([project]) => project.id));
  for (const owner of state.projects) if (changed.has(owner.id)) owner.fields = allFields(owner);
}
const chromePanels = { filtersOpen: ["toggleFilters", "filtersPanel"], actionsOpen: ["toggleActions", "actionsPanel"], batchOpen: ["toggleBatch", "batchPanel"] };
function chromePrefs() {
  const saved = state.preferences.uiChrome || {};
  return Object.fromEntries([...Object.keys(chromePanels), "showFieldGuidance"].map(key => [key, saved[key] === true]));
}
function syncFilterBadge() {
  const count = [$("#search").value.trim(), ($("#analysisState").value || "all") !== "all", ($("#sort").value || "title") !== "title"].filter(Boolean).length;
  $("#toggleFilters").textContent = count ? `筛选 · ${count} 项` : "筛选";
  $("#toggleFilters").dataset.active = String(count > 0);
  $("#toggleFilters").title = count ? "已启用搜索、分析状态或排序条件，展开可查看或清除" : "展开搜索、分析状态和排序";
  $("#clearFilters").disabled = !count;
}
function setProjectSort(project, sort, headerGroup) {
  try {
    if (!project || state.loading || state.saving || layoutBusy() || widthManager?.gesture) return;
    if (state.editing) { toast("请先保存或取消正在编辑的字段。"); return; }
    saveProjectPrefs(project, { sort: RGDisplay.normalizeSort(sort) });
    render();
    if (headerGroup) {
      const heading = [...document.querySelectorAll("[data-sort-group]")].find(button =>
        button.dataset.sortGroup === headerGroup && button.closest("table")?.dataset.widthProject === project.id);
      heading?.focus({ preventScroll: true });
    }
  } finally {
    $("#sort").value = prefs().sort;
    syncFilterBadge();
  }
}
function syncChrome() {
  const settings = chromePrefs();
  for (const [key, [button, panel]] of Object.entries(chromePanels)) {
    $("#" + panel).hidden = !settings[key];
    $("#" + button).setAttribute("aria-expanded", String(settings[key]));
  }
  $("#showFieldGuidance").checked = settings.showFieldGuidance;
  $("#results").classList.toggle("show-field-guidance", settings.showFieldGuidance);
  syncFilterBadge();
}
function saveChrome(patch) {
  const position = readingPosition();
  const next = { ...state.preferences, uiChrome: { ...chromePrefs(), ...patch } };
  Z.Prefs.set(PREF, JSON.stringify(next), true); state.preferences = next;
  syncChrome(); restoreReadingPosition(position);
}
let fieldManager;
let displayManager;
let projectPicker;
let aiManager;
let questionManager;
let batchManager;
let highlightManager;
let tableManager;
let templateExport;
let widthManager;
let rowHeightManager;
let mindmapManager;
let readingPane;
function layoutBusy() { return !!(mindmapManager?.busy || rowHeightManager?.busy); }
async function setView(view) {
  if (!["table", "mindmap"].includes(view) || state.loading || state.saving || layoutBusy()) return false;
  if (projectPicker?.isOpen() || displayManager?.isOpen() || fieldManager?.dialog?.open || aiManager?.isOpen()
    || batchManager?.isOpen() || tableManager?.isOpen() || $("#templateDialog").open) return false;
  if (state.editing && !closeEditor()) return false;
  const next = { ...state.preferences, viewMode: view };
  Z.Prefs.set(PREF, JSON.stringify(next), true); state.preferences = next; state.view = view;
  highlightManager?.clear(); syncView(); syncSelection();
  if (state.pendingReload) scheduleReload();
  return true;
}
function syncView() {
  const graph = state.view === "mindmap" && !!state.project && !state.loading && !state.loadError;
  $("#viewTable").setAttribute("aria-pressed", String(state.view === "table"));
  $("#viewMindmap").setAttribute("aria-pressed", String(state.view === "mindmap"));
  $("#viewMindmap").disabled = !state.project || state.loading;
  $("#viewTable").disabled = state.loading;
  $("#resetWidths").hidden = state.view !== "table";
  $("#resetWidths").disabled = !state.project || state.loading || state.saving;
  $("#rowHeightSetting").hidden = $("#resetRowHeights").hidden = state.view !== "table";
  $("#defaultRowHeight").disabled = $("#resetRowHeights").disabled = !state.project || state.loading || state.saving;
  $("#defaultRowHeight").value = String(prefs().defaultRowHeight || "");
  $("#viewHint").textContent = state.view === "mindmap"
    ? `导图：${state.project?.name || "当前操作项目"} · 跟随当前筛选 · 拖动节点或空白处，双击字段编辑`
    : "拖表头右缘调列宽，拖左侧文献格底边调行高，双击恢复默认";
  $("#matrixView").hidden = graph;
  $("#results").classList.toggle("mindmap-results", graph);
  if (graph) {
    if (mindmapManager?.isOpen()) mindmapManager.update(); else mindmapManager?.show();
  } else mindmapManager?.hide();
}
function resetColumnWidths() {
  if (!state.project || state.loading || state.saving) return;
  savePrefs({ columnWidths: {} });
  // Reattach only the current project's handles; do not discard an inline draft.
  for (const table of document.querySelectorAll(".matrix-table")) {
    if (table.dataset.widthProject === state.project.id) attachColumnWidths(table, state.project);
  }
  toast("已恢复当前项目的默认列宽");
}
function attachColumnWidths(table, project) {
  if (!project || !widthManager) return;
  const fields = allFields(project).filter(field => !field.archived && field.visible);
  const columns = [{ id: "identity", label: "文献与原文", width: 320, min: 180 },
    ...metadataColumns(project).map(column => ({ id: `metadata:${column.id}`, label: column.label, width: column.width })),
    ...fields.map(field => ({ id: `field:${field.id}`, label: field.label, width: field.id === "remarks" ? 320 : 290 }))];
  table.dataset.widthProject = project.id;
  widthManager.attach(table, { projectID: project.id, columns, widths: prefs(project).columnWidths || {},
    onChange: widths => saveProjectPrefs(project, { columnWidths: widths }) });
}
function setRowHeightSettings(patch) {
  if (!state.project || state.loading || state.saving || layoutBusy() || state.editing) {
    $("#defaultRowHeight").value = String(prefs().defaultRowHeight || "");
    if (state.editing) toast("请先保存或取消正在编辑的字段。");
    return;
  }
  try { savePrefs(patch); }
  finally { render(); }
}
function attachRowHeights(table, project, rows) {
  if (!project || !rowHeightManager) return;
  const settings = prefs(project);
  rowHeightManager.attach(table, {
    projectID: project.id, rows, heights: settings.rowHeights || {}, defaultHeight: settings.defaultRowHeight || null,
    onChange: heights => saveProjectPrefs(project, { rowHeights: heights }),
  });
}
function fieldSettings(fields) {
  return { fields, columns: fields.filter(field => !field.archived && field.visible).map(field => field.id) };
}
function subprojectsOf(project) {
  return RGProjectPicker.descendants(repo.projects(), project.id);
}
async function saveFieldsToSubprojects(fields, ids) {
  const source = state.project;
  const targets = new Map(subprojectsOf(source).map(project => [project.id, project]));
  if (!ids.length || new Set(ids).size !== ids.length || ids.some(id => !targets.has(id))) {
    throw new Error("所选子文件夹已变化。请重新打开项目字段并核对选择。");
  }
  const normalized = RGFields.normalize(fields);
  // A child keeps the names used in its own historical notes.
  const template = normalized.filter(field => !field.archived).map(field => ({ ...field, aliases: [] }));
  const updates = [[source, fieldSettings(normalized)]];
  for (const id of ids) {
    const target = targets.get(id);
    try {
      updates.push([target, fieldSettings(RGFields.applyTemplate(allFields(target), template))]);
    } catch (error) {
      throw new Error(`无法应用到“${target.path || target.name}”。${error.message}`);
    }
  }
  saveProjectsPrefs(updates);
  await reload();
  return { count: ids.length };
}
function showColumns() {
  if (!state.project || state.loading) return;
  if (projectPicker?.isOpen() || displayManager?.isOpen() || aiManager?.isOpen() || batchManager?.isOpen() || tableManager?.isOpen() || $("#templateDialog").open) { toast("请先关闭当前分类选择、显示选项、AI 或表格窗口。"); return; }
  if (!fieldManager) fieldManager = new RGFields.Manager({
    document, getProject: () => state.project, getFields: allFields,
    getTemplates: () => state.preferences.templates || [],
    getSubprojects: subprojectsOf, saveToSubprojects: saveFieldsToSubprojects,
    beforeOpen: () => !state.editing || closeEditor(),
    saveFields: async fields => {
      savePrefs(fieldSettings(RGFields.normalize(fields)));
      await reload();
    },
    saveTemplates: async templates => {
      const next = { ...state.preferences, templates };
      Z.Prefs.set(PREF, JSON.stringify(next), true);
      state.preferences = next;
    },
    notify: toast,
  });
  return fieldManager.open().catch(failure);
}
function metadataColumns(project = state.project) {
  return prefs(project).display.metadataColumns.map(id => RGDisplay.COLUMNS.find(column => column.id === id));
}
function syncDisplayControls() {
  $("#showTags").checked = prefs().display.showTags;
  for (const id of ["showTags", "displayOptions"]) $("#" + id).disabled = state.loading || !state.project;
  for (const tags of document.querySelectorAll(".matrix-table tbody .tags")) {
    const project = state.projects.find(project => project.id === tags.dataset.project) || state.project;
    tags.hidden = !prefs(project).display.showTags;
  }
}
function toggleTags() {
  try {
    if (!state.project || state.loading || state.saving || displayManager?.isOpen()) return;
    savePrefs({ display: { ...prefs().display, showTags: $("#showTags").checked } });
  } catch (error) { failure(error); }
  finally { syncDisplayControls(); }
}
async function showDisplayOptions() {
  if (!state.project || state.loading || state.saving) return;
  if (projectPicker?.isOpen() || fieldManager?.dialog?.open || aiManager?.isOpen() || batchManager?.isOpen() || tableManager?.isOpen() || $("#templateDialog").open) return;
  highlightManager?.clear();
  if (!displayManager) displayManager = new RGDisplay.Manager({
    document, getProject: () => state.project, getDisplay: () => prefs().display,
    beforeOpen: () => !state.editing || closeEditor(),
    save: async display => { savePrefs({ display: RGDisplay.normalize(display) }); render(); },
    notify: toast,
  });
  return displayManager.open();
}
async function requestPaperAI({ config, messages, signal }) {
  const current = () => RGAI.normalizeConfig(new RGAI.ConfigStore(Z).getConfig());
  const snapshot = RGAI.normalizeConfig(config);
  const connectionSettings = value => {
    const { summaryDetail, ...settings } = value;
    return JSON.stringify(settings);
  };
  // The dialog may override its summary length for this request. Provider,
  // model, source and transport limits must still match the saved settings.
  const unchanged = () => connectionSettings(current()) === connectionSettings(snapshot);
  if (!unchanged()) throw new Error("API 设置已变化，请点击“刷新 API 设置”后再生成。");
  let key;
  try { key = await Z.ProjectLitMatrix.credentials.getKey(RGAI.endpointFor(snapshot.baseURL)); }
  catch (_) { throw new Error("无法读取当前 API 地址的密钥，请到研矩设置检查密钥存储。"); }
  if (!unchanged()) throw new Error("API 设置已变化，请刷新设置后重试。");
  return RGAI.request(snapshot, key, messages, { signal, fetchImpl: (...args) => window.fetch(...args) });
}
async function generateAI({ config, project, fields, paper, source, signal }) {
  const messages = RGAI.buildMessages({ project, fields, paper, source, summaryDetail: config.summaryDetail });
  const result = await requestPaperAI({ config, messages, signal });
  return RGAI.parseResult(result.content, fields);
}
function ownerProject(row) { return state.projects.find(project => project.id === row?.projectID) || state.project; }
function rowKey(row) { return row.contextKey || String(row.id); }
function viewProjects() { return state.projectIDs.map(id => state.projects.find(project => project.id === id)).filter(Boolean); }
function activeRows(rows = state.rows) { return rows.filter(row => !row.projectID || row.projectID === state.project?.id); }
function paperRows(paper) {
  return state.rows.filter(row => row.id === paper?.id && row.key === paper?.key && row.libraryID === paper?.libraryID);
}
function refreshExcerpts(paper, excerpts) {
  const peers = paperRows(paper);
  for (const peer of peers) {
    peer.excerpts = excerpts;
    peer.excerptError = "";
  }
  if (peers.length) readingPane.refresh(peers[0]);
}
function makeRoomForReadingNote() {
  if (state.loading || state.saving) return false;
  if (questionManager?.isOpen()) {
    if (questionManager.operation?.kind === "ask" && !window.confirm("停止当前 AI 回答，打开文献笔记？")) return false;
    questionManager.close();
  }
  highlightManager?.clear();
  return true;
}
function updateNoteLink(row, library, note) {
  row.noteKey = note?.key || null;
  row.noteURL = row.noteKey ? C.itemLink(library, row.noteKey) : "";
}
function updateRating(row, rating) {
  row.rating = rating;
  row.metadata = { ...row.metadata, ranking: rating == null ? "" : String(rating) };
}
function updateSavedRecord(project, record) {
  const peers = paperRows(record.row);
  const targets = new Set([record.row, ...peers.filter(row => record.sharedEntries || !row.projectID || row.projectID === project.id)]);
  for (const target of targets) {
    if (!target) continue;
    if (record.sharedEntries) {
      const fields = allFields(ownerProject(target));
      target.sharedEntries = record.sharedEntries;
      target.values = Object.fromEntries(fields.map(field => [field.id, record.sharedEntries[field.id]?.value || ""]));
      target.highlights = Object.fromEntries(fields.map(field => [field.id, record.sharedEntries[field.id]?.highlights || []]));
    } else {
      target.values = record.values;
      target.highlights = record.highlights || {};
    }
    if (record.rating !== undefined) updateRating(target, record.rating);
    updateNoteLink(target, project.library, record.note);
  }
  return [...targets].filter(Boolean);
}
const CELL_SCROLLERS = ".matrix-table .rg-row-content, .matrix-table .cell-text, .matrix-table .metadata-text";
function cellScrollKey(element) {
  const cell = element.closest("td"), table = element.closest("table");
  return JSON.stringify([table.dataset.widthProject, element.classList.contains("rg-row-content"), element.dataset.row || cell.dataset.row,
    element.dataset.field || cell.dataset.field || `metadata:${cell.dataset.metadata}`]);
}
function readingPosition() {
  const results = $("#results"), cells = new Map();
  for (const element of document.querySelectorAll(CELL_SCROLLERS)) {
    if (!element.scrollTop && !element.scrollLeft) continue;
    cells.set(cellScrollKey(element), { top: element.scrollTop, left: element.scrollLeft });
  }
  return { top: results.scrollTop, left: results.scrollLeft, cells };
}
function restoreReadingPosition(position) {
  for (const element of document.querySelectorAll(CELL_SCROLLERS)) {
    const saved = position.cells.get(cellScrollKey(element));
    if (saved) { element.scrollTop = saved.top; element.scrollLeft = saved.left; }
  }
  $("#results").scrollTop = position.top;
  $("#results").scrollLeft = position.left;
}
function updateHighlightCells(rows, editedRow, fieldID) {
  const position = readingPosition();
  const byKey = new Map(rows.map(row => [rowKey(row), row]));
  const sharedID = sharedFieldID(ownerProject(editedRow), fieldID);
  for (const element of document.querySelectorAll(".matrix-table tbody .cell-text")) {
    const row = byKey.get(element.dataset.row);
    const id = element.dataset.field;
    if (!row || sharedFieldID(ownerProject(row), id) !== sharedID) continue;
    element.replaceChildren(RGHighlights.render(document, row.values[id] || "", row.highlights?.[id] || []));
  }
  restoreReadingPosition(position);
}
const rowIdentity = row => `${row.projectID || state.project?.id || ""}|${row.libraryID}:${row.key}`;
function selectedRows() { return state.rows.filter(row => state.selected.has(rowIdentity(row))); }
function syncSelection() {
  const rows = selectedRows();
  const shown = new Set((state.view === "mindmap" ? activeRows(state.shown) : state.shown).map(rowIdentity));
  const hidden = rows.filter(row => !shown.has(rowIdentity(row))).length;
  $("#selectionCount").textContent = `已选 ${rows.length} 篇${hidden ? `（当前筛选外 ${hidden} 篇）` : ""}`;
  $("#toggleBatch").textContent = rows.length ? `批量操作 · ${rows.length} 篇` : "批量操作";
  $("#toggleBatch").dataset.active = String(rows.length > 0);
  const activeSelected = activeRows(rows);
  $("#batchAI").textContent = state.projectIDs.length > 1
    ? `批量 AI · ${state.project?.name || "当前项目"}（${activeSelected.length}）` : `批量 AI 总结（${rows.length}）`;
  $("#batchAI").disabled = state.loading || !activeSelected.length;
  $("#clearSelection").disabled = state.loading || !rows.length;
  $("#selectShown").disabled = state.loading || !state.shown.length;
  $("#selectZotero").disabled = state.loading || !state.project;
  for (const box of document.querySelectorAll(".matrix-table tbody [data-paper-select]")) {
    box.checked = state.selected.has(box.dataset.paperSelect);
  }
}
function selectShown() {
  if (state.loading) return;
  for (const row of state.view === "mindmap" ? activeRows(state.shown) : state.shown) state.selected.add(rowIdentity(row));
  syncSelection();
}
function selectFromZotero() {
  if (state.loading || !state.project) return;
  const items = repo.mainWindow?.()?.ZoteroPane?.getSelectedItems?.() || [];
  const ids = new Set(items.map(item => item.id));
  const matched = state.rows.filter(row => ids.has(row.id));
  if (!matched.length) { toast("请先在 Zotero 主窗口选中当前项目的文献。"); return; }
  for (const row of matched) state.selected.add(rowIdentity(row));
  syncSelection(); toast(`已勾选 Zotero 中所选的 ${matched.length} 篇项目文献`);
}
async function showBatchAI() {
  if (!state.project || state.loading || state.saving || !activeRows(selectedRows()).length) return;
  if (projectPicker?.isOpen() || displayManager?.isOpen() || aiManager?.isOpen() || fieldManager?.dialog?.open || batchManager?.isOpen() || tableManager?.isOpen() || $("#templateDialog").open) return;
  highlightManager?.clear();
  if (!batchManager) batchManager = new RGAIBatch.Manager({
    document, getProject: () => state.project ? { ...state.project, recursive: prefs().recursive } : null,
    getFields: activeFields, getConfig: () => new RGAI.ConfigStore(Z).getConfig(),
    getSource: (paper, options) => repo.paperSource(paper, options), generate: generateAI,
    beforeOpen: () => !state.editing || closeEditor(),
    openSettings: () => Z.ProjectLitMatrix.openSettings(),
    save: async (project, operations) => {
      state.saving = true;
      try {
        const result = await repo.importRows({ ...project, fields: allFields() }, operations);
        for (const record of result.records) updateSavedRecord(project, record);
        render(); $("#saveStatus").textContent = "批量 AI 草稿已写入选中字段";
        return result;
      } finally { state.saving = false; if (state.pendingReload) scheduleReload(); }
    }, notify: toast,
  });
  return batchManager.open(activeRows(selectedRows()));
}
async function showAI(row) {
  if (!state.project || state.loading || state.saving) return;
  if (projectPicker?.isOpen() || displayManager?.isOpen() || fieldManager?.dialog?.open || batchManager?.isOpen() || tableManager?.isOpen()) return;
  if (!aiManager) aiManager = new RGAIDialog.Manager({
    document, getProject: row => row ? ownerProject(row) : state.project,
    getFields: row => activeFields(row ? ownerProject(row) : state.project)
      .filter(field => !row?.sharedEntries?.[field.id]?.versions?.length),
    beforeOpen: () => !state.editing || closeEditor(),
    getConfig: () => new RGAI.ConfigStore(Z).getConfig(),
    getSource: (paper, options) => repo.paperSource(paper, options),
    openSettings: () => Z.ProjectLitMatrix.openSettings(),
    generate: generateAI,
    save: async (project, row, changes, expected, options = {}) => {
      state.saving = true;
      try {
        const record = await repo.saveFields({ ...project, fields: allFields(project) }, row, changes, expected, options);
        updateSavedRecord(project, { ...record, row });
        $("#saveStatus").textContent = "AI 草稿已写入所选项目字段";
        render();
        return record;
      } finally {
        state.saving = false;
        if (state.pendingReload) scheduleReload();
      }
    },
    notify: toast,
  });
  return aiManager.open(row);
}
function showPaperQuestion(row, trigger) {
  if (state.loading || state.saving || (readingPane?.isOpen() && !readingPane.close())) return;
  highlightManager?.clear();
  if (!questionManager) questionManager = new RGAIQuestion.Manager({
    document,
    getConfig: () => new RGAI.ConfigStore(Z).getConfig(),
    getSource: (paper, options) => repo.paperSource(paper, options),
    openSettings: () => Z.ProjectLitMatrix.openSettings(),
    openOriginal: paper => repo.openPaper(paper),
    openCitation: (paper, source, page) => repo.openPaperPage(paper, source, page),
    ask: async ({ config, paper, source, question, history, signal }) => {
      const messages = RGAI.buildQuestionMessages({ paper, source, question, history });
      return (await requestPaperAI({ config, messages, signal })).content;
    },
  });
  return questionManager.open(row, trigger);
}
let toastTimer;
function toast(message) {
  $("#toast").textContent = message;
  $("#toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("#toast").hidden = true; }, 4500);
}
function failure(error) { Z.logError(error); toast(error.message || String(error)); }
function safe(fn) { return (...args) => Promise.resolve().then(() => fn(...args)).catch(failure); }
function refreshChoices() {
  state.projects = repo.projects();
  syncProjectChoice();
}
function syncProjectChoice() {
  $("#project").textContent = state.projectIDs.length > 1 ? `已选 ${state.projectIDs.length} 个分类 · ${state.project?.name || ""}` : state.project?.name || "选择 Zotero 分类…";
  $("#project").title = viewProjects().map(project => project.label).join("\n") || "搜索、展开分类树并勾选分类";
  $("#project").setAttribute("aria-label", state.project ? `选择分类：${state.project.label}` : "选择 Zotero 分类");
  $("#project").value = state.project?.id || "";
}
async function showProjectPicker() {
  if (state.loading || state.saving || displayManager?.isOpen() || fieldManager?.dialog?.open || aiManager?.isOpen()
    || batchManager?.isOpen() || tableManager?.isOpen() || $("#templateDialog").open) return;
  highlightManager?.clear();
  if (!projectPicker) projectPicker = new RGProjectPicker.Manager({
    document, getProjects: () => repo.projects(), getSelected: () => [...state.projectIDs],
    beforeOpen: () => !state.editing || closeEditor(),
    apply: async ids => {
      refreshChoices();
      const selected = await selectProjects(ids, { fromPicker: true });
      if (selected === false) throw new Error("请先关闭其他窗口后再切换分类。");
    }, notify: toast,
  });
  return projectPicker.open();
}
function setBusy(value) {
  state.loading = value;
  for (const id of ["project", "current", "recursive", "refresh", "columns"]) $("#" + id).disabled = value;
  $("#export").disabled = value || !state.shown.length;
  $("#exportTemplate").disabled = value || !state.shown.length;
  $("#importTable").disabled = value || !state.project || !state.project.library.editable;
  $("#columns").disabled = value || !state.project;
  $("#sort").disabled = value || !state.project;
  $("#viewTable").disabled = value;
  $("#viewMindmap").disabled = value || !state.project;
  $("#resetWidths").disabled = value || !state.project || state.saving;
  $("#defaultRowHeight").disabled = $("#resetRowHeights").disabled = value || !state.project || state.saving;
  $("#results").setAttribute("aria-busy", String(value));
  syncDisplayControls();
}
function syncControls() {
  const p = prefs();
  $("#recursive").checked = p.recursive;
  $("#sort").value = p.sort;
  $("#search").value = p.search || "";
  $("#analysisState").value = p.analysisState || "all";
  syncProjectChoice(); renderProjectTabs();
  $("#projectHint").textContent = state.project
    ? state.projectIDs.length > 1 ? `已选 ${state.projectIDs.length} 个分类 · 同一文献的同一字段共享内容 · 当前操作项目 ${state.project.name}`
      : `${state.project.label} · 同一文献的同一字段共享内容${state.project.library.editable ? "" : " · 此文献库为只读"}`
    : "在 Zotero 中选择分类，再点击“使用 Zotero 所选分类”。同一文献的同一字段跨项目共享。";
  syncDisplayControls(); syncChrome();
}
function selectionLocked(ids, { fromPicker = false } = {}) {
  const unchanged = JSON.stringify(ids) === JSON.stringify(state.projectIDs);
  if (state.saving || layoutBusy()) { toast("正在保存，请稍后切换项目。"); return true; }
  if ((projectPicker?.isOpen() && !fromPicker) || displayManager?.isOpen() || tableManager?.isOpen()
    || $("#templateDialog").open || aiManager?.isOpen() || batchManager?.isOpen() || fieldManager?.dialog?.open) {
    if (!unchanged) toast("请先保存或关闭当前窗口，再切换项目。");
    return !unchanged;
  }
  return false;
}
async function selectProject(target, options = {}) {
  return selectProjects(Array.isArray(target) ? target : target ? [target] : [], options);
}
async function selectProjects(targets, options = {}) {
  if (!Array.isArray(targets)) throw new Error("分类选择格式无效。");
  refreshChoices();
  const ids = [];
  for (const target of targets) {
    const project = state.projects.find(project => typeof target === "string" ? project.id === target :
      project.libraryID === Number(target?.libraryID) && project.collectionKey === target?.collectionKey);
    if (!project) throw new Error("部分所选分类已不存在，请重新打开分类选择核对。");
    if (!ids.includes(project.id)) ids.push(project.id);
  }
  if (JSON.stringify(ids) === JSON.stringify(state.projectIDs) && !state.loading
    && (projectPicker?.isOpen() || displayManager?.isOpen() || tableManager?.isOpen() || $("#templateDialog").open
      || aiManager?.isOpen() || batchManager?.isOpen() || fieldManager?.dialog?.open)) return true;
  if (selectionLocked(ids, options)) return false;
  if (state.editing && !closeEditor()) return false;
  const previous = { ids: state.projectIDs, project: state.project };
  const changed = JSON.stringify(ids) !== JSON.stringify(state.projectIDs);
  state.projectIDs = ids;
  state.project = state.projects.find(project => ids.includes(project.id) && project.id === (previous.project?.id || state.preferences.lastProject))
    || state.projects.find(project => project.id === ids[0]) || null;
  try {
    if (state.project) savePrefs();
    else {
      const next = { ...state.preferences, lastProject: null, lastProjectSelection: [] };
      Z.Prefs.set(PREF, JSON.stringify(next), true); state.preferences = next;
    }
  } catch (error) { state.projectIDs = previous.ids; state.project = previous.project; syncControls(); throw error; }
  if (changed) state.selected.clear();
  highlightManager?.clear(); syncControls(); await reload({ reset: changed }); return true;
}
function scrollToProject(id) {
  if (state.view !== "table" || state.loading || state.loadError || $("#projectGroups").hidden) return false;
  const section = [...document.querySelectorAll("[data-project-group]")].find(group => group.dataset.projectGroup === id);
  const results = $("#results");
  if (!section || typeof section.getBoundingClientRect !== "function" || typeof results.getBoundingClientRect !== "function") return false;
  // Scroll only the table viewport. scrollIntoView can also move the page or
  // pan sideways when the user is reading columns far to the right.
  const left = results.scrollLeft;
  const top = section.getBoundingClientRect().top - results.getBoundingClientRect().top
    + results.scrollTop - (results.clientTop || 0);
  highlightManager?.clear();
  results.scrollTop = Math.max(0, top);
  results.scrollLeft = left;
  return true;
}
async function focusProject(id) {
  const project = state.projects.find(project => project.id === id && state.projectIDs.includes(id));
  if (!project) throw new Error("此项目不在当前选择中。");
  if (state.loading) { toast("正在读取文献，完成后即可定位项目。"); return false; }
  if (state.saving || layoutBusy() || projectPicker?.isOpen() || displayManager?.isOpen() || tableManager?.isOpen()
    || aiManager?.isOpen() || batchManager?.isOpen() || fieldManager?.dialog?.open || $("#templateDialog").open) {
    toast("请先关闭当前窗口，再更改操作项目。"); return false;
  }
  if (state.editing && !closeEditor()) return false;
  if (project.id === state.project?.id) { scrollToProject(id); return true; }
  const previous = state.project; state.project = project;
  try { savePrefs(); } catch (error) { state.project = previous; throw error; }
  syncControls(); render(); scrollToProject(id); return true;
}
function renderProjectTabs() {
  $("#projectTabs").hidden = state.projectIDs.length < 2;
  $("#projectTabs").replaceChildren(h("span", { class: "hint" }, "当前操作项目："), ...viewProjects().map(project =>
    h("button", { type: "button", "data-active-project": project.id, "aria-pressed": String(project.id === state.project?.id),
      title: project.label, onclick: safe(() => focusProject(project.id)) }, project.name)));
}
async function reload({ reset = false } = {}) {
  if (state.editing || state.saving || layoutBusy()) { state.pendingReload = true; return; }
  state.loadError = false;
  const generation = ++state.generation;
  highlightManager?.clear(); refreshChoices();
  if (!state.projectIDs.length) {
    state.project = null; state.rows = []; state.pendingReload = false;
    readingPane.refreshRows(state.rows);
    setBusy(false); syncControls(); render(); return;
  }
  state.pendingReload = false; setBusy(true);
  if (reset || !state.rows.length) { state.rows = []; render(); }
  else $("#status").textContent = "正在更新项目文献、笔记和批注…";
  try {
    const projects = state.projectIDs.map(id => {
      const project = state.projects.find(project => project.id === id);
      if (!project) throw new Error("部分所选分类已删除，请在分类选择中移除或重新选择。");
      return { ...project, fields: allFields(project) };
    });
    const recursive = Object.fromEntries(projects.map(project => [project.id, prefs(project).recursive]));
    let rows = [];
    if (repo.loadProjects) rows = await repo.loadProjects(projects, recursive, allFields);
    else for (const project of projects) {
      rows.push(...(await repo.loadProject(project, recursive[project.id])).map(row => Object.assign(row,
        { projectID: project.id, projectName: project.name, project })));
    }
    if (generation !== state.generation) return;
    state.project = state.projects.find(project => project.id === state.project?.id)
      || state.projects.find(project => project.id === state.projectIDs[0]);
    state.rows = rows.map(row => {
      if (state.projectIDs.length > 1) row.contextKey = `${row.projectID}::${row.id}`;
      else delete row.contextKey;
      return row;
    });
    readingPane.refreshRows(state.rows);
    const live = new Set(state.rows.map(rowIdentity));
    state.selected = new Set([...state.selected].filter(id => live.has(id)));
    setBusy(false); syncControls(); render();
  } catch (error) {
    if (generation !== state.generation) return;
    Z.logError(error); $("#status").textContent = "加载失败";
    state.loadError = true;
    $("#grid").hidden = true; $("#projectGroups").hidden = true; $("#empty").hidden = false;
    $("#empty").replaceChildren(h("h2", {}, "文献暂时无法加载"), h("p", {}, error.message || String(error)),
      h("button", { onclick: safe(reload) }, "重试"));
    syncView();
  } finally {
    if (generation === state.generation) { setBusy(false); if (state.pendingReload) scheduleReload(); }
  }
}
async function resolveSharedField(row, field, versions, selected) {
  if (state.saving || state.loading || layoutBusy()) return;
  if (state.editing) { toast("请先保存或取消正在编辑的字段。"); return; }
  if (!row.editable || !state.rows.includes(row) || row.sharedEntries?.[field.id]?.versions !== versions) {
    throw new Error("旧版本已变化，请刷新后核对。");
  }
  const project = ownerProject(row);
  state.saving = true;
  try {
    const record = await repo.saveField({ ...project, fields: allFields(project) }, row, field.id, selected.value, "", {
      highlights: selected.highlights, expectedHighlights: [], resolveShared: versions,
    });
    updateSavedRecord(project, { ...record, row });
  } finally {
    state.saving = false;
    if (state.pendingReload) scheduleReload();
  }
  $("#saveStatus").textContent = "已设为共享内容";
  render();
}
function sharedConflict(row, field, versions) {
  return h("details", { class: "shared-conflict" },
    h("summary", {}, `核对 ${versions.length} 个旧版本`),
    ...versions.map(version => h("section", {},
      h("p", { class: "shared-conflict-source" }, version.projectPath || version.projectName || "旧项目笔记"),
      h("div", {}, RGHighlights.render(document, version.value, version.highlights || [])),
      row.editable ? h("button", { type: "button", class: "set-shared-version",
        title: "在所有项目使用这份内容，保留原有笔记",
        onclick: safe(() => resolveSharedField(row, field, versions, version)) }, "设为共享内容") : null)));
}
const METADATA_SORT_GROUPS = { title: "title", creators: "author", year: "year",
  publicationTitle: "venue", ranking: "ranking", dateAdded: "dateAdded" };
function tableHeading(project, current, label, groupID, attributes = {}, source = null) {
  const group = project && RGDisplay.SORT_GROUPS.find(entry => entry.id === groupID);
  if (!group) return h("th", { scope: "col", ...attributes }, h("div", {}, label), source);
  const { ascending, descending } = group;
  const direction = current === ascending.id ? "ascending" : current === descending.id ? "descending" : null;
  const preferRecent = groupID === "year" || groupID === "dateAdded";
  const next = direction === "ascending" || (!direction && preferRecent) ? descending : ascending;
  const shownDirection = groupID === "ranking" && direction ? (direction === "ascending" ? "descending" : "ascending") : direction;
  return h("th", { scope: "col", ...attributes, "aria-sort": shownDirection },
    h("button", { type: "button", class: "sort-header-button", "data-sort-group": groupID,
      title: `按${group.label} ${next.label}`, "aria-label": `${label}，切换排序 ${next.label}`,
      onclick: safe(() => setProjectSort(project, next.id, groupID)) }, label,
    h("span", { class: "sort-indicator", "aria-hidden": "true" }, shownDirection === "ascending" ? "↑" : shownDirection === "descending" ? "↓" : "↕")),
    source);
}
async function savePaperRating(row, rating) {
  if (state.saving || state.loading || layoutBusy() || widthManager?.gesture) return;
  if (state.editing) { toast("请先保存或取消正在编辑的字段。"); return; }
  if (!row.editable || !state.rows.includes(row)) return;
  const expected = row.rating ?? null;
  if (rating === expected) return;
  const project = ownerProject(row);
  state.saving = true;
  try {
    const saved = await repo.saveRating(row, rating, expected);
    for (const peer of paperRows(row)) {
      updateRating(peer, saved.rating);
      if (saved.note) updateNoteLink(peer, project.library, saved.note);
    }
  } finally {
    state.saving = false;
    if (state.pendingReload) scheduleReload();
  }
  $("#saveStatus").textContent = rating == null ? "已清除评分" : `已保存 ${rating} 星评分`;
  render();
  const controls = [...document.querySelectorAll(".rating-control")].find(control => control.dataset.ratingRow === rowKey(row));
  controls?.querySelector(`[data-rating="${rating ?? 1}"]`)?.focus({ preventScroll: true });
}
function ratingControl(row) {
  const rating = row.rating ?? null;
  return h("div", { class: "rating-control", role: "group", "data-rating-row": rowKey(row),
    "aria-label": rating == null ? "未评分" : `当前评分 ${rating} 星` },
    h("span", { class: "rating-stars" }, ...[1, 2, 3, 4, 5].map(stars => h("button", {
      type: "button", class: stars <= rating ? "rating-star filled" : "rating-star", "data-rating": stars,
      "aria-label": `评为 ${stars} 星`, "aria-pressed": rating === stars ? "true" : "false", title: `评为 ${stars} 星`,
      disabled: !row.editable, onclick: safe(() => savePaperRating(row, stars)),
    }, stars <= rating ? "★" : "☆"))),
    row.editable && rating != null ? h("button", { type: "button", class: "rating-clear",
      title: "清除评分", "aria-label": "清除评分", onclick: safe(() => savePaperRating(row, null)),
    }, "清除") : null);
}
function renderTable(table, project, shown) {
  const p = prefs(project);
  const fields = p.fields.filter(f => !f.archived && f.visible);
  const metadata = metadataColumns(project);
  const widths = [320, ...metadata.map(column => column.width), ...fields.map(f => f.id === "remarks" ? 320 : 290)];
  table.style.width = `${widths.reduce((a, b) => a + b, 0)}px`;
  table.querySelector("colgroup").replaceChildren(...widths.map(width => h("col", { style: `width:${width}px` })));
  const titleGroup = metadata.some(column => column.id === "title") ? null : "title";
  table.querySelector("thead").replaceChildren(h("tr", {}, tableHeading(project, p.sort, "文献与原文", titleGroup),
    ...metadata.map(column => tableHeading(project, p.sort, column.label, METADATA_SORT_GROUPS[column.id], {
      class: "metadata-heading", "data-metadata": column.id,
      title: column.id === "ranking" ? "个人星级评分，点击单元格内的星星评分" : "来自 Zotero 条目，只读；可在 Zotero 中编辑原条目",
    }, h("span", { class: "metadata-source" }, column.id === "ranking" ? "个人星级评分" : "Zotero 条目信息"))),
    ...fields.map(f => h("th", { scope: "col", title: f.requirement || f.label }, h("div", {}, f.label), f.requirement ? h("div", { class: "field-requirement" }, f.requirement) : null))));
  const fragment = document.createDocumentFragment(), rowElements = [];
  for (const row of shown) {
    const checkbox = h("input", { type: "checkbox", "data-paper-select": rowIdentity(row),
      "aria-label": `选择文献：${row.title}`, onchange: event => {
        if (event.target.checked) state.selected.add(rowIdentity(row)); else state.selected.delete(rowIdentity(row));
        syncSelection();
      } });
    checkbox.checked = state.selected.has(rowIdentity(row));
    const identity = h("td", { class: "identity" },
      h("div", { class: "paper-byline" }, h("label", { class: "paper-select", title: "选择文献" }, checkbox),
      h("div", { class: "paper-author" }, `${row.authors || "作者未记录"}${row.year ? `（${row.year}）` : ""}`)),
      h("button", { class: "paper-title", onclick: safe(() => repo.openPaper(row)), title: row.attachmentID ? "打开原文" : "在 Zotero 中定位文献" }, row.title),
      h("div", { class: "paper-reference" }, readingPane.toggle(row),
        h("button", { class: "zotero-link", onclick: safe(() => repo.selectItem(row.id)) }, "Zotero 条目"),
        h("div", { class: "citekey", title: row.citekey }, row.citekey)),
      state.projectIDs.length > 1 ? h("div", { class: "row-project" }, project.name) : null,
      h("div", { class: "tags", "data-project": project.id, hidden: !p.display.showTags }, ...row.tags.map(t => h("span", { class: "tag" }, t))),
      h("div", { class: "paper-actions" },
        h("button", { onclick: safe(() => repo.openPaper(row)) }, row.attachmentID ? "打开原文" : "定位文献"),
        h("button", { class: "ai-summary", onclick: safe(() => showAI(row)), title: "按当前项目字段生成 AI 草稿" }, "AI 总结"),
        h("button", { class: "ai-question", "aria-controls": "paperQuestionPane",
          onclick: safe(event => showPaperQuestion(row, event.target)), title: "打开论文提问窗格" }, "AI 提问"),
        h("button", { onclick: () => showAnnotations(row), disabled: !row.annotations.length }, `批注 ${row.annotations.length}`)),
      row.noteError ? h("p", { class: "error" }, row.noteError) : null,
      !row.editable && !row.noteError ? h("p", { class: "hint" }, row.paper.isAttachment() ? "独立附件：创建父条目后可填写分析" : "只读文献库") : null);
    const cells = fields.map(field => {
      const value = row.values[field.id] || "";
      const versions = row.sharedEntries?.[field.id]?.versions;
      const conflicted = versions?.length > 0;
      const editable = row.editable && !conflicted;
      const td = h("td", { class: editable ? "analysis-cell" : "", tabindex: editable ? "0" : null,
        "data-row": rowKey(row), "data-field": field.id,
        "aria-label": `${row.title} · ${field.label}${editable ? "，双击或按回车编辑" : ""}` },
        conflicted ? sharedConflict(row, field, versions)
          : value.trim() ? h("div", { class: "cell-text", "data-row": rowKey(row), "data-field": field.id }, RGHighlights.render(document, value, row.highlights?.[field.id] || []))
            : h("span", { class: "placeholder" }, editable ? "双击填写…" : "—"));
      if (editable) {
        td.append(h("button", { class: "expand-cell", title: "在弹窗中编辑长内容", onclick: safe(async event => {
          event.stopPropagation(); await openEditor(row, field, "modal");
        }) }, "展开编辑"));
        td.addEventListener("dblclick", safe(event => {
          if (event.target.closest("button, textarea, input")) return;
          return openEditor(row, field);
        }));
        td.addEventListener("keydown", event => {
          if (event.target === td && event.key === "Enter") { event.preventDefault(); safe(() => openEditor(row, field))(); }
        });
      }
      return td;
    });
    const metadataCells = metadata.map(column => {
      const rating = column.id === "ranking";
      return h("td", { class: "metadata-cell", "data-metadata": column.id, "data-row": rowKey(row),
        "aria-label": `${row.title} · ${rating ? "个人星级评分" : column.label + "，Zotero 条目信息，只读"}` },
        rating ? ratingControl(row) : h("div", { class: "metadata-text" }, String(row.metadata?.[column.id] ?? "") || "—"));
    });
    const element = h("tr", {}, identity, ...metadataCells, ...cells);
    rowElements.push({ element, key: `${row.libraryID}:${row.key}`, contextKey: rowKey(row), label: row.title });
    fragment.append(element);
  }
  table.querySelector("tbody").replaceChildren(fragment);
  attachColumnWidths(table, project);
  attachRowHeights(table, project, rowElements);
}
function render() {
  if (state.editing) return;
  if (rowHeightManager?.busy) { state.pendingReload = true; return; }
  const position = readingPosition();
  highlightManager?.clear();
  widthManager?.dispose();
  rowHeightManager?.dispose();
  const projects = viewProjects(), query = $("#search").value, analysis = $("#analysisState").value;
  const groups = projects.map(project => {
    const sort = prefs(project).sort;
    const rows = C.filterRows(state.rows.filter(row => !row.projectID || row.projectID === project.id),
      query, analysis, activeFields(project)).sort((a, b) => RGDisplay.compareRows(sort, a, b));
    return { project, rows };
  });
  state.shown = groups.flatMap(group => group.rows);
  const multi = state.projectIDs.length > 1;
  const unique = new Set(state.shown.map(row => `${row.libraryID}:${row.key}`)).size;
  $("#status").textContent = state.loading ? "正在读取项目文献、笔记和批注…" : multi
    ? `${projects.length} 个分类 · ${state.shown.length} / ${state.rows.length} 条项目记录 · ${unique} 篇文献`
    : state.project ? `${state.shown.length} / ${state.rows.length} 篇文献 · ${state.shown.reduce((n, row) => n + row.annotations.length, 0)} 条批注` : "请选择研究项目";
  $("#export").disabled = state.loading || !activeRows(state.shown).length;
  $("#exportTemplate").disabled = state.loading || !activeRows(state.shown).length;
  $("#importTable").disabled = state.loading || !state.project || !state.project.library.editable;
  $("#columns").disabled = state.loading || !state.project;
  $("#grid").hidden = multi || !state.shown.length;
  $("#projectGroups").hidden = !multi || !state.shown.length;
  if (multi) {
    $("#grid tbody").replaceChildren();
    $("#projectGroups").replaceChildren(...groups.map(({ project, rows }) => {
      const table = h("table", { class: "matrix-table" }, h("colgroup"), h("thead"), h("tbody"));
      renderTable(table, project, rows);
      return h("section", { class: "project-group", "data-project-group": project.id },
        h("div", { class: "project-group-heading" }, h("div", {}, h("h2", { title: project.label }, project.name),
          h("p", { class: "hint" }, `${project.label} · ${rows.length} 条项目记录`)),
          h("button", { type: "button", "data-focus-project": project.id, disabled: project.id === state.project?.id,
            onclick: safe(() => focusProject(project.id)) }, project.id === state.project?.id ? "当前操作项目" : "设为当前操作项目")),
        rows.length ? table : h("p", { class: "hint" }, "本分类没有符合当前筛选的文献。"));
    }));
  } else {
    $("#projectGroups").replaceChildren();
    renderTable($("#grid"), state.project, state.shown);
  }
  $("#empty").hidden = state.shown.length > 0;
  $("#empty").replaceChildren(h("h2", {}, state.loading ? "正在整理文献…" : !state.project ? "从一个研究项目开始" : state.rows.length ? "没有符合条件的文献" : "所选分类还没有文献"),
    h("p", {}, !state.project ? "点击研究项目，搜索并勾选需要的 Zotero 分类。" : state.rows.length ? "可以清空搜索或切换分析状态。" : "添加文献后点击刷新；子分类可通过上方开关包含。"));
  if (!state.loading && !state.shown.length) {
    $("#empty").append(h("button", { type: "button", class: "primary", onclick: safe(showProjectPicker) }, "选择研究项目"));
  }
  renderProjectTabs(); syncDisplayControls(); syncSelection(); syncView(); syncChrome();
  restoreReadingPosition(position);
}
function editorValue() {
  return state.editing?.mode === "inline" ? $("#inlineValue").value : $("#editValue").value;
}
function syncEditorText() {
  const edit = state.editing;
  if (!edit) return;
  const value = editorValue();
  if (value !== edit.textSnapshot) {
    edit.highlights = C.rebaseHighlights(edit.textSnapshot, value, edit.highlights);
    edit.textSnapshot = value;
  }
}
function editorDirty() {
  if (!state.editing) return false;
  syncEditorText();
  return editorValue() !== state.editing.original || JSON.stringify(state.editing.highlights) !== JSON.stringify(state.editing.originalHighlights);
}
function autoSizeInline() {
  const input = $("#inlineValue");
  if (!input) return;
  input.style.height = "auto";
  input.style.height = `${Math.min(170, Math.max(70, input.scrollHeight || 70))}px`;
}
async function openEditor(row, field, mode = "inline") {
  if (state.saving || state.loading) return false;
  if (row.sharedEntries?.[field.id]?.versions?.length) {
    toast("请先在表格中核对旧版本并确定共享内容。"); return false;
  }
  highlightManager?.clear();
  if (state.editing) {
    if (rowKey(state.editing.row) === rowKey(row) && state.editing.field.id === field.id) {
      if (mode === "modal") expandEditor();
      return true;
    }
    // Committing the previous cell must succeed before moving to another one.
    if (!(await saveEditor())) return false;
  }
  const original = row.values[field.id] || "";
  const originalHighlights = C.normalizeHighlights(original, row.highlights?.[field.id] || []);
  state.editing = { row, field, project: { ...ownerProject(row), fields: allFields(ownerProject(row)) }, original, mode,
    originalHighlights, highlights: originalHighlights.map(range => ({ ...range })), textSnapshot: original };
  if (mode === "modal") {
    prepareDialog(original);
  } else {
    const cell = [...document.querySelectorAll(".matrix-table tbody td[data-field]")]
      .find(td => td.getAttribute("data-row") === rowKey(row) && td.getAttribute("data-field") === field.id);
    if (!cell) { state.editing = null; return false; }
    state.editing.cell = cell;
    cell.classList.add("editing-cell");
    const input = h("textarea", { id: "inlineValue", rows: 3, "aria-label": `${field.label} · 直接填写`,
      placeholder: field.requirement || "直接填写，Shift+Enter 换行", oninput: () => { syncEditorText(); autoSizeInline(); },
      onkeydown: event => {
        if (event.isComposing) return;
        if (event.key === "Escape") { event.preventDefault(); closeEditor(); }
        else if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); safe(saveEditor)(); }
        else if (event.key === "Tab") { event.preventDefault(); safe(() => saveAndMove(event.shiftKey ? -1 : 1))(); }
      } });
    input.value = state.editing.original;
    (cell.querySelector(".rg-row-content") || cell).replaceChildren(...[input,
      field.requirement ? h("p", { class: "inline-requirement" }, field.requirement) : null,
      h("div", { class: "inline-actions" },
        h("button", { id: "inlineSave", class: "primary", onclick: safe(saveEditor) }, "保存"),
        h("button", { id: "inlineExpand", onclick: expandEditor }, "展开编辑"),
        h("button", { id: "inlineCancel", onclick: () => closeEditor() }, "取消")),
      h("p", { class: "inline-help" }, "Enter 保存 · Shift+Enter 换行 · Tab 下一格"),
      h("p", { id: "inlineError", class: "error", role: "alert" })].filter(Boolean));
    // Events on the inline controls must not open another editor on the parent cell.
    for (const event of ["click", "dblclick", "keydown"]) cell.addEventListener(event, e => e.stopPropagation());
    autoSizeInline(); input.focus();
  }
  return true;
}
function prepareDialog(value) {
  const { row, field, project } = state.editing;
  $("#editHeading").textContent = field.label;
  $("#editContext").textContent = `${project.name} · ${row.title}`;
  $("#editRequirement").textContent = field.requirement || "";
  $("#editRequirement").hidden = !field.requirement;
  $("#editValue").value = value;
  $("#editValue").placeholder = field.requirement || "填写你的分析，支持多行文本…";
  $("#editCollapse").hidden = ![...document.querySelectorAll(".matrix-table tbody td[data-field]")]
    .some(cell => cell.dataset.row === rowKey(row) && cell.dataset.field === field.id);
  $("#editError").textContent = "";
  $("#editDialog").showModal(); $("#editValue").focus();
}
function expandEditor() {
  if (!state.editing || state.saving || state.editing.mode === "modal") return;
  syncEditorText();
  const value = editorValue();
  state.editing.mode = "modal";
  const cell = state.editing.cell;
  (cell.querySelector(".rg-row-content") || cell).replaceChildren(h("div", { class: "cell-text" }, value), h("span", { class: "placeholder" }, "正在弹窗中编辑…"));
  prepareDialog(value);
}
function collapseEditor() {
  if (!state.editing || state.saving) return;
  syncEditorText();
  const previous = state.editing;
  const { row, field, original } = previous;
  const value = editorValue();
  if (state.view === "mindmap") {
    // Keep the same draft, but expose its existing table cell before mounting it.
    const next = { ...state.preferences, viewMode: "table" };
    try { Z.Prefs.set(PREF, JSON.stringify(next), true); }
    catch (error) { failure(error); return; }
    state.preferences = next; state.view = "table"; syncView();
  }
  // Keep the existing row in place: pending search/filter changes must not hide
  // it between collapsing the modal and mounting the inline draft.
  state.editing = null; $("#editDialog").close();
  return openEditor(row, field).then(opened => {
    if (!opened || !state.editing) {
      state.editing = { ...previous, mode: "modal" };
      prepareDialog(value);
      return;
    }
    state.editing.original = original;
    state.editing.originalHighlights = previous.originalHighlights;
    state.editing.highlights = previous.highlights;
    state.editing.textSnapshot = value;
    $("#inlineValue").value = value; autoSizeInline();
  }).catch(failure);
}
function closeEditor(force = false) {
  if (state.saving) return false;
  if (!force && state.editing && editorDirty() && !window.confirm("放弃尚未保存的分析内容？")) return false;
  state.editing = null;
  $("#editDialog").close(); render();
  if (state.pendingReload) scheduleReload();
  return true;
}
async function saveAndMove(direction) {
  const cells = [...document.querySelectorAll(".matrix-table tbody td.analysis-cell")];
  const old = state.editing;
  const at = cells.findIndex(td => td.getAttribute("data-row") === rowKey(old.row) && td.getAttribute("data-field") === old.field.id);
  const next = cells[at + direction];
  const target = next ? { rowID: next.getAttribute("data-row"), fieldID: next.getAttribute("data-field") } : null;
  if (!(await saveEditor()) || !target) return;
  const row = state.shown.find(r => rowKey(r) === target.rowID);
  const field = activeFields(ownerProject(row)).find(f => f.id === target.fieldID);
  if (row && field) await openEditor(row, field);
}
async function saveEditor(event) {
  event?.preventDefault(); event?.stopPropagation?.();
  if (!state.editing || state.saving) return false;
  syncEditorText();
  const { row, field, project, original, mode, highlights, originalHighlights } = state.editing;
  const value = editorValue();
  state.saving = true;
  const controls = mode === "inline" ? ["inlineSave", "inlineCancel", "inlineExpand", "inlineValue"] : ["editSave", "editCancel", "editClose", "editCollapse", "editValue"];
  for (const id of controls) $("#" + id).disabled = true;
  const error = mode === "inline" ? $("#inlineError") : $("#editError");
  error.textContent = "";
  let successful = false;
  try {
    const saved = await repo.saveField(project, row, field.id, value, original,
      { highlights, expectedHighlights: originalHighlights });
    updateSavedRecord(project, { ...saved, row });
    $("#saveStatus").textContent = "已保存到文献分析笔记";
    successful = true;
  } catch (e) { Z.logError(e); error.textContent = e.message || String(e); }
  finally {
    state.saving = false;
    for (const id of controls) $("#" + id).disabled = false;
  }
  if (successful) { closeEditor(true); toast(`已保存“${field.label}”`); }
  return successful;
}
function showAnnotations(row) {
  $("#annotationTitle").textContent = row.title;
  $("#annotationsList").replaceChildren(...row.annotations.map(annotation =>
    h("article", { class: "annotation", style: `--annotation-color:${/^#[0-9a-f]{6}$/i.test(annotation.color) ? annotation.color : "#999999"}` },
      h("p", {}, annotation.text || "图片、绘图或无文本批注"),
      annotation.comment ? h("p", { class: "comment" }, annotation.comment) : null,
      h("button", { onclick: safe(() => repo.openAnnotation(annotation)) }, `打开原文 · 第 ${annotation.page || "?"} 页`))));
  $("#annotationsDialog").showModal();
}
function showTemplateExport() {
  if (!state.project || state.loading || !activeRows(state.shown).length || state.saving) return;
  if (projectPicker?.isOpen() || displayManager?.isOpen() || aiManager?.isOpen() || batchManager?.isOpen() || tableManager?.isOpen() || fieldManager?.dialog?.open) return;
  if (state.editing && !closeEditor()) return;
  templateExport = { project: { ...state.project }, fields: activeFields(), rows: [...activeRows(state.shown)] };
  $("#templateContext").textContent = `${state.project.name} · 当前筛选的 ${templateExport.rows.length} 篇文献 · ${activeFields().length} 个字段`;
  $("#templateInstructions").value = "请依据我提供的论文原文或 PDF，填写表格中的项目分析字段。\n"
    + "1. 保留表头、字段 ID、项目标识、文献标识、文献Key和文献链接，保持每篇论文一行，不新增或合并文献。\n"
    + "2. 第一条“填写要求”记录说明每个字段应填写什么，不是一篇论文。只填写“文献”行的分析字段。\n"
    + "3. 根据每列的填写要求，用中文提取原文明确报告的客观事实，保留研究条件与关键数据；不添加个人解读或泛泛评价。原文未提及的内容只写“未提及”，不要仅凭标题编造。\n"
    + "4. 保留逗号、引号和换行的正确 CSV/TSV 转义。返回完整的 UTF-8 CSV 或 TSV 文件，不要转为图片。\n"
    + "5. 不想导入的分析格子请留空。导入默认忽略空白，并保留 Zotero 中已有的内容。";
  $("#templateError").textContent = "";
  $("#templateDialog").showModal();
}
async function saveTemplateFile() {
  if (!templateExport || $("#templateSave").disabled) return;
  const snapshot = templateExport;
  const format = $("#templateFormat").value === "tsv" ? "tsv" : "csv";
  $("#templateSave").disabled = true;
  $("#templateError").textContent = "";
  try {
    const content = RGTable.exportTemplate(snapshot.rows, snapshot.project, snapshot.fields, { delimiter: format === "tsv" ? "\t" : "," });
    const { FilePicker } = ChromeUtils.importESModule("chrome://zotero/content/modules/filePicker.mjs");
    const fp = new FilePicker();
    fp.init(window, "导出待填模板", fp.modeSave);
    fp.defaultString = `${snapshot.project.name.replace(/[\\/:*?"<>|]/g, "_")}-待填模板.${format}`;
    fp.defaultExtension = format;
    fp.appendFilter(format === "tsv" ? "TSV 表格" : "CSV 表格", `*.${format}`);
    const result = await fp.show();
    if (result !== fp.returnOK && result !== fp.returnReplace) return;
    await Z.File.putContentsAsync(fp.file, content);
    $("#templateDialog").close(); templateExport = null;
    toast(`已导出 ${snapshot.rows.length} 篇文献的待填模板`);
  } catch (error) { $("#templateError").textContent = error.message || String(error); }
  finally { $("#templateSave").disabled = false; }
}
async function readImportFile() {
  const { FilePicker } = ChromeUtils.importESModule("chrome://zotero/content/modules/filePicker.mjs");
  const fp = new FilePicker();
  fp.init(window, "选择已填写的 CSV / TSV 表格", fp.modeOpen);
  fp.appendFilter("CSV / TSV 表格", "*.csv; *.tsv; *.txt");
  if (await fp.show() !== fp.returnOK) return null;
  const file = Z.File.pathToFile(fp.file);
  const limit = 10 * 1024 * 1024;
  if (file.fileSize > limit) throw new Error("导入文件超过 10 MB，请拆分后重试。");
  const prefix = await Z.File.getBinaryContentsAsync(fp.file, 3);
  const charset = prefix.startsWith("\xff\xfe") ? "utf-16le" : prefix.startsWith("\xfe\xff") ? "utf-16be" : "utf-8";
  const text = await Z.File.getContentsAsync(fp.file, charset, limit + 4);
  if (file.fileSize > limit) throw new Error("导入文件超过 10 MB，请拆分后重试。");
  if (text.includes("\ufffd") || text.includes("\u0000")) throw new Error("文件编码无法可靠识别，请在 Excel/WPS 中另存为 UTF-8 CSV 或 Unicode TSV。");
  return { name: file.leafName, text };
}
async function showTableImport() {
  if (!state.project || state.loading || state.saving || !state.project.library.editable) return;
  if (projectPicker?.isOpen() || displayManager?.isOpen() || aiManager?.isOpen() || batchManager?.isOpen() || fieldManager?.dialog?.open) return;
  if (!tableManager) tableManager = new RGTableDialog.Manager({
    document, getProject: () => state.project ? { ...state.project, recursive: prefs().recursive } : null, getFields: activeFields, getRows: () => activeRows(),
    beforeOpen: () => !state.editing || closeEditor(), readFile: readImportFile,
    save: async (project, operations) => {
      state.saving = true;
      try {
        const result = await repo.importRows({ ...project, fields: allFields() }, operations);
        for (const record of result.records) updateSavedRecord(project, record);
        render();
        $("#saveStatus").textContent = "已导入所选表格内容";
        return result;
      } finally {
        state.saving = false;
        if (state.pendingReload) scheduleReload();
      }
    },
    notify: toast,
  });
  return tableManager.open();
}
async function exportCSV() {
  if (!state.project || !activeRows(state.shown).length) return;
  const project = state.project;
  const rows = activeRows(state.shown);
  const csv = C.toCSV(rows, project.name, project.id, activeFields(), metadataColumns());
  const count = rows.length;
  const { FilePicker } = ChromeUtils.importESModule("chrome://zotero/content/modules/filePicker.mjs");
  const fp = new FilePicker();
  fp.init(window, "导出研矩", fp.modeSave);
  fp.defaultString = `${project.name.replace(/[\\/:*?"<>|]/g, "_")}-文献矩阵.csv`;
  fp.defaultExtension = "csv";
  fp.appendFilter("CSV 文献矩阵", "*.csv");
  const result = await fp.show();
  if (result !== fp.returnOK && result !== fp.returnReplace) return;
  await Z.File.putContentsAsync(fp.file, csv);
  toast(`已导出 ${count} 篇文献（包含当前项目全部字段）`);
}
let reloadTimer;
function scheduleReload() {
  state.pendingReload = true;
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    if (state.loading || state.editing || state.saving || layoutBusy()) return;
    safe(reload)();
  }, 650);
}
async function init() {
  if (!Z) throw new Error("无法连接 Zotero，请从 Zotero 工具菜单打开插件。");
  $("#sort").replaceChildren(...RGDisplay.SORT_GROUPS.map(group =>
    h("optgroup", { label: group.label }, ...[group.ascending, group.descending].map(option =>
      h("option", { value: option.id }, `${group.label} · ${option.label}`)))));
  readPrefs(); refreshChoices(); initializeSharedFieldAliases();
  $("#sort").value = prefs().sort;
  $("#sort").disabled = !state.project;
  syncChrome();
  state.view = state.preferences.viewMode === "mindmap" ? "mindmap" : "table";
  readingPane = new RGReadingPane({
    h, repo, document, beforeOpen: makeRoomForReadingNote, notify: toast, confirm: message => window.confirm(message),
    copy: text => Z.Utilities.Internal.copyTextToClipboard(text),
    settled: () => { if (state.pendingReload) scheduleReload(); },
    canWrite: () => {
      if (!state.loading && !state.saving) return true;
      toast("正在更新文献，请稍后再试。"); return false;
    },
    writeMarkdown: async (row, markdown, expected) => {
      state.saving = true;
      try {
        const saved = await repo.saveReadingMarkdown(row, markdown, expected);
        row.readingMarkdown = saved;
        for (const peer of paperRows(row)) peer.readingMarkdown = saved;
        return saved;
      } finally { state.saving = false; }
    },
    write: async (row, save) => {
      state.saving = true;
      try { refreshExcerpts(row, await save()); }
      finally { state.saving = false; }
    },
  });
  widthManager = new RGColumnWidths.Manager({ document, notify: toast });
  rowHeightManager = new RGRowHeights.Manager({
    document, notify: toast, canResize: () => !state.loading && !state.saving,
    onSettled: () => { if (state.pendingReload) scheduleReload(); },
  });
  mindmapManager = new RGMindmap.Manager({
    document, container: $("#mindmapView"), getProject: () => state.project,
    getRows: () => activeRows(state.shown), getFields: activeFields,
    getLayout: project => prefs(project).mindmapLayout,
    saveLayout: (project, layout) => {
      saveProjectPrefs(project, { mindmapLayout: layout });
      if (state.pendingReload) scheduleReload();
    },
    onEdit: async (row, field) => {
      if (state.loading || state.saving || layoutBusy()) return false;
      const live = state.rows.find(candidate => candidate.projectID === row.projectID && candidate.id === row.id
        && candidate.key === row.key && candidate.libraryID === row.libraryID);
      const liveField = activeFields(ownerProject(live)).find(candidate => candidate.id === field.id);
      if (!live || !live.editable || !liveField) return false;
      return openEditor(live, liveField, "modal");
    },
    onOpenPaper: row => repo.openPaper(row), onLocate: row => repo.selectItem(row.id), notify: toast,
  });
  const syncService = () => {
    const button = $("#serviceSettings");
    try {
      const { active, profiles } = new RGAI.ConfigStore(Z).read();
      const config = profiles[active];
      button.textContent = config ? RGAI.providerFor(active).name + " · " + config.model : "设置 AI 服务";
      button.title = button.textContent + "  ·  打开研矩设置";
    } catch (_) { button.textContent = "检查 AI 设置"; }
  };
  syncService();
  window.addEventListener("focus", syncService);
  $("#serviceSettings").addEventListener("click", safe(() => Z.ProjectLitMatrix.openSettings()));
  $("#viewTable").addEventListener("click", safe(() => setView("table")));
  $("#viewMindmap").addEventListener("click", safe(() => setView("mindmap")));
  $("#resetWidths").addEventListener("click", safe(resetColumnWidths));
  $("#defaultRowHeight").addEventListener("change", safe(() => setRowHeightSettings({ defaultRowHeight: Number($("#defaultRowHeight").value) || null })));
  $("#resetRowHeights").addEventListener("click", safe(() => setRowHeightSettings({ defaultRowHeight: null, rowHeights: {} })));
  for (const [key, [button]] of Object.entries(chromePanels)) {
    $("#" + button).addEventListener("click", safe(() => saveChrome({ [key]: !chromePrefs()[key] })));
  }
  $("#showFieldGuidance").addEventListener("change", safe(() => {
    try { saveChrome({ showFieldGuidance: $("#showFieldGuidance").checked }); } finally { syncChrome(); }
  }));
  $("#clearFilters").addEventListener("click", safe(() => {
    $("#search").value = ""; $("#analysisState").value = "all"; $("#sort").value = "title";
    savePrefs({ search: "", analysisState: "all", sort: "title" }); syncFilterBadge(); render();
  }));
  highlightManager = new RGHighlights.Manager({
    document, getProject: () => state.project, getProjectForRow: ownerProject,
    getFields: row => activeFields(ownerProject(row)), getRowID: rowKey, getRows: () => state.rows,
    beforeSave: () => !state.editing && !state.saving && !state.loading && !projectPicker?.isOpen() && !displayManager?.isOpen() && !aiManager?.isOpen() && !batchManager?.isOpen() && !tableManager?.isOpen() && !fieldManager?.dialog?.open && !$("#templateDialog").open,
    save: async (project, row, fieldID, value, expected, options) => {
      if (state.saving || state.editing) throw new Error("请先保存或关闭正在编辑的内容。");
      state.saving = true;
      try {
        const record = await repo.saveField({ ...project, fields: allFields(project) }, row, fieldID, value, expected, options);
        const updatedRows = updateSavedRecord(project, { ...record, row });
        updateHighlightCells(updatedRows, row, fieldID); $("#saveStatus").textContent = "文字高亮已保存到文献分析笔记";
        return record;
      } finally { state.saving = false; if (state.pendingReload) scheduleReload(); }
    }, notify: toast,
  });
  $("#selectShown").addEventListener("click", selectShown);
  $("#clearSelection").addEventListener("click", () => { state.selected.clear(); syncSelection(); });
  $("#selectZotero").addEventListener("click", selectFromZotero);
  $("#batchAI").addEventListener("click", safe(showBatchAI));
  $("#project").addEventListener("click", safe(showProjectPicker));
  $("#current").addEventListener("click", safe(async () => {
    refreshChoices();
    const projects = repo.currentProjects ? repo.currentProjects() : [repo.currentProject()].filter(Boolean);
    if (!projects.length) throw new Error("请先在 Zotero 主窗口选择一个或多个分类。");
    await selectProjects(projects.map(project => project.id));
  }));
  $("#recursive").addEventListener("change", safe(async () => { savePrefs({ recursive: $("#recursive").checked }); await reload(); }));
  $("#refresh").addEventListener("click", safe(reload));
  $("#export").addEventListener("click", safe(exportCSV));
  $("#exportTemplate").addEventListener("click", showTemplateExport);
  $("#templateSave").addEventListener("click", safe(saveTemplateFile));
  for (const id of ["templateClose", "templateCancel"]) $("#" + id).addEventListener("click", () => { $("#templateDialog").close(); templateExport = null; });
  $("#templateDialog").addEventListener("cancel", () => { templateExport = null; });
  $("#importTable").addEventListener("click", safe(showTableImport));
  $("#columns").addEventListener("click", showColumns);
  $("#displayOptions").addEventListener("click", safe(showDisplayOptions));
  $("#showTags").addEventListener("change", toggleTags);
  $("#annotationsClose").addEventListener("click", () => $("#annotationsDialog").close());
  let searchTimer;
  $("#search").addEventListener("input", () => { syncFilterBadge(); clearTimeout(searchTimer); searchTimer = setTimeout(() => { savePrefs({ search: $("#search").value }); render(); }, 150); });
  $("#analysisState").addEventListener("change", () => { savePrefs({ analysisState: $("#analysisState").value }); syncFilterBadge(); render(); });
  $("#sort").addEventListener("change", safe(() => setProjectSort(state.project, $("#sort").value)));
  $("#editCollapse").addEventListener("click", collapseEditor);
  $("#editForm").addEventListener("submit", event => { event.preventDefault(); safe(saveEditor)(); });
  for (const id of ["editCancel", "editClose"]) $("#" + id).addEventListener("click", () => closeEditor());
  $("#editDialog").addEventListener("cancel", event => { event.preventDefault(); closeEditor(); });
  $("#editValue").addEventListener("input", syncEditorText);
  $("#editValue").addEventListener("keydown", event => {
    if (!event.isComposing && event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); safe(saveEditor)(); }
  });
  window.addEventListener("beforeunload", event => {
    if (state.saving || layoutBusy() || readingPane.hasDrafts() || mindmapManager?.dirty() || (state.editing && editorDirty()) ||
      (projectPicker?.isOpen() && (projectPicker.busy || projectPicker.dirty())) ||
      (displayManager?.isOpen() && (displayManager.busy || displayManager.dirty())) ||
      (fieldManager?.dialog?.open && (fieldManager.busy || fieldManager.dirty())) ||
      (aiManager?.isOpen() && (aiManager.busy || aiManager.dirty())) ||
      (batchManager?.isOpen() && (batchManager.busy || batchManager.dirty())) ||
      (tableManager?.isOpen() && (tableManager.busy || tableManager.dirty()))) { event.preventDefault(); event.returnValue = ""; }
  });
  const observerID = Z.Notifier.registerObserver({ notify: () => scheduleReload() },
    ["item", "item-tag", "collection", "collection-item"], "projectlitmatrix");
  window.addEventListener("unload", () => { aiManager?.cancel(); questionManager?.abort(); batchManager?.cancel(); highlightManager?.dispose(); widthManager?.dispose(); rowHeightManager?.dispose(); mindmapManager?.dispose(); Z.Notifier.unregisterObserver(observerID); clearTimeout(reloadTimer); clearTimeout(toastTimer); clearTimeout(searchTimer); });
  window.ProjectLitMatrixUI = { selectProject, selectProjects, reload, refreshExcerpts, showFields: showColumns,
    canApplyPreferences: () => !state.loading && !state.editing && !state.saving && !layoutBusy()
      && !mindmapManager?.dirty() && !readingPane.hasDrafts() && !document.querySelector("dialog[open]"),
    applyPreferences() {
      readPrefs();
      for (const project of state.projects) project.fields = allFields(project);
      scheduleReload();
    },
  };
  const query = new URLSearchParams(location.search);
  let requested = window.__plmRequestedProjects;
  if (!requested && query.get("projects")) {
    try { requested = JSON.parse(query.get("projects")); } catch (_) { throw new Error("传入的分类选择无法读取，请重新选择分类。"); }
  }
  requested ||= window.__plmRequestedProject ? [window.__plmRequestedProject]
    : query.get("collection") ? [{ libraryID: query.get("library"), collectionKey: query.get("collection") }] : null;
  if (requested && !Array.isArray(requested)) throw new Error("传入的分类选择格式无效，请重新选择分类。");
  const native = repo.currentProjects ? repo.currentProjects() : [repo.currentProject()].filter(Boolean);
  const restored = Array.isArray(state.preferences.lastProjectSelection) ? state.preferences.lastProjectSelection : null;
  const initial = requested || restored || (native.length ? native.map(project => project.id)
    : state.preferences.lastProject ? [state.preferences.lastProject] : []);
  if (initial.length) await selectProjects(initial); else render();
  if (window.__plmOpenFields) showColumns();
}
init().catch(error => { $("#status").textContent = error.message || String(error); if (Z) Z.logError(error); });
