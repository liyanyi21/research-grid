/* ResearchGrid project fields and reusable templates. AGPL-3.0-or-later. */
(function (root) {
  "use strict";
  const C = root.PLMCore || (typeof require === "function" ? require("./core.js") : null);
  const MAX_FIELDS = 40;
  const MAX_STORED_FIELDS = 200;
  const REQUIREMENTS = {
    task_evidence: "说明研究任务、文献类型，以及它为当前项目提供哪类证据。",
    methods_sample: "记录研究设计、参与者或样本、实验条件与主要分析方法。",
    outcomes: "列出关注的观测指标、测量方法及关键结果。",
    findings: "概括论文明确报告的发现与作者结论，保留条件、方向、数值及原文定位，不加入个人解释。",
    limitations: "仅记录作者明确陈述的研究局限和适用条件，不补写读者推测。",
    relevance: "说明这篇文献如何支持、补充或挑战当前项目的研究问题。",
    remarks: "填写自己的想法、待办事项或需要回看原文的内容。",
  };
  let sequence = 0;
  function uniqueID(prefix = "custom_") {
    return prefix + (root.crypto?.randomUUID?.() || `${Date.now().toString(36)}_${(++sequence).toString(36)}_${Math.random().toString(36).slice(2, 10)}`).replace(/-/g, "_");
  }
  function defaults() {
    return C.FIELDS.map(f => ({ ...f, requirement: REQUIREMENTS[f.id] || "", archived: false, aliases: [] }));
  }
  function newField(label, requirement = "") {
    return { id: uniqueID(), label, requirement, visible: true, archived: false, aliases: [] };
  }
  function parseBulkFields(text, available) {
    const entries = text.split(/[;；\r\n]+/u).map(entry => entry.trim()).filter(Boolean);
    if (!entries.length) throw new Error("请输入至少一个字段，例如“研究对象：记录参与者特征”。");
    if (entries.length > available) throw new Error(`本次输入了 ${entries.length} 个字段，当前项目还可添加 ${available} 个（上限 ${MAX_FIELDS} 个）。`);
    return entries.map((entry, index) => {
      const separator = entry.search(/[:：]/u);
      if (separator < 0) throw new Error(`第 ${index + 1} 项缺少冒号，请按“字段名称：填写要求”输入。`);
      const label = entry.slice(0, separator).trim();
      if (!label) throw new Error(`第 ${index + 1} 项缺少字段名称。`);
      return newField(label, entry.slice(separator + 1).trim());
    });
  }
  function normalize(fields) {
    if (!Array.isArray(fields)) throw new Error("字段配置格式不正确。");
    if (fields.length > MAX_STORED_FIELDS) throw new Error(`字段记录过多，最多保留 ${MAX_STORED_FIELDS} 个字段。`);
    const ids = new Set();
    const owners = new Map();
    const reserved = new Map(C.FIELDS.map(f => [f.label, f.id]));
    const normalized = fields.map(f => {
      if (!f || typeof f !== "object" || typeof f.id !== "string" || !/^[a-zA-Z][a-zA-Z0-9_-]{0,119}$/.test(f.id)
        || ["constructor", "prototype"].includes(f.id)) throw new Error("字段标识无效，请重新添加这个字段。");
      if (ids.has(f.id)) throw new Error("字段标识重复，请重新添加重复的字段。");
      ids.add(f.id);
      const label = typeof f.label === "string" ? f.label.trim() : "";
      if (!label) throw new Error("每个字段都需要填写名称。");
      if (label.length > 80) throw new Error("字段名称不能超过 80 个字符。");
      const requirement = typeof f.requirement === "string" ? f.requirement.trim() : "";
      if (requirement.length > 5000) throw new Error(`“${label}”的填写要求不能超过 5000 个字符。`);
      const aliases = [...new Set((Array.isArray(f.aliases) ? f.aliases : []).filter(a => typeof a === "string" && a.trim()).map(a => a.trim()))];
      if (aliases.some(a => a.length > 80)) throw new Error(`“${label}”的历史名称过长。`);
      for (const name of [label, ...aliases]) {
        if (reserved.has(name) && reserved.get(name) !== f.id) throw new Error(`“${name}”是原有字段名称，请使用原字段或换一个名称。`);
        if (owners.has(name) && owners.get(name) !== f.id) throw new Error(`字段名称或历史名称“${name}”重复，请换一个名称。`);
        owners.set(name, f.id);
      }
      return { id: f.id, label, requirement, visible: !f.archived && f.visible !== false, archived: !!f.archived, aliases };
    });
    const active = normalized.filter(f => !f.archived);
    if (!active.length) throw new Error("至少保留一个项目字段。");
    if (active.length > MAX_FIELDS) throw new Error(`一个项目最多使用 ${MAX_FIELDS} 个字段。`);
    if (!active.some(f => f.visible)) throw new Error("至少显示一个项目字段。");
    return normalized;
  }
  function builtins() {
    const base = defaults();
    const byID = id => ({ ...base.find(f => f.id === id), visible: true, aliases: [] });
    return [
      { id: "general", name: "通用文献分析", fields: base },
      { id: "empirical", name: "实证研究", fields: [
        { id: "research_question", label: "研究问题与假设", requirement: "记录作者的研究问题、主要假设，以及与当前项目的对应关系。", visible: true, archived: false, aliases: [] },
        byID("methods_sample"), byID("outcomes"), byID("findings"), byID("limitations"), byID("relevance"), byID("remarks"),
      ] },
      { id: "theory_review", name: "理论与综述", fields: [
        { id: "theory_framework", label: "理论框架与概念", requirement: "说明核心理论、概念定义及它们之间的关系。", visible: true, archived: false, aliases: [] },
        byID("task_evidence"),
        { id: "review_scope", label: "文献范围与研究脉络", requirement: "记录综述覆盖范围、纳入标准、研究分支和主要争议。", visible: true, archived: false, aliases: [] },
        byID("findings"), byID("limitations"), byID("relevance"), byID("remarks"),
      ] },
    ].map(t => ({ ...t, fields: normalize(t.fields) }));
  }
  function applyTemplate(existing, templateFields) {
    const current = normalize(existing);
    const incoming = normalize(templateFields).filter(f => !f.archived);
    const used = new Set();
    const applied = incoming.map(field => {
      const previous = current.find(f => f.id === field.id) || current.find(f => f.label === field.label && !used.has(f.id));
      const id = previous?.id || field.id;
      if (used.has(id)) throw new Error("模板含重复字段，无法应用。");
      used.add(id);
      const aliases = [...new Set([...(previous?.aliases || []), ...(field.aliases || []),
        ...(previous && previous.label !== field.label ? [previous.label] : [])])];
      return { ...field, id, aliases, archived: false };
    });
    return normalize([...applied, ...current.filter(f => !used.has(f.id)).map(f => ({ ...f, archived: true, visible: false }))]);
  }

  // Build a one-time compatibility map from a snapshot of legacy definitions.
  // New fields must not be fed back into this migration after their creation.
  function legacySharedAliases(projects) {
    const libraries = new Map();
    for (const project of Array.isArray(projects) ? projects : []) {
      if (!project || typeof project.id !== "string" || !project.id || !Array.isArray(project.fields)
        || !Number.isSafeInteger(project.libraryID) || project.libraryID < 0) continue;
      if (!libraries.has(project.libraryID)) libraries.set(project.libraryID, { parent: new Map(), definitions: new Map(), uses: new Map() });
      const library = libraries.get(project.libraryID);
      if (!library.uses.has(project.id)) library.uses.set(project.id, new Set());
      for (const field of project.fields) {
        if (!field || field.archived || typeof field.id !== "string" || !/^[a-zA-Z][a-zA-Z0-9_-]{0,119}$/.test(field.id)
          || ["constructor", "prototype"].includes(field.id) || typeof field.label !== "string" || !field.label.trim()
          || (field.requirement != null && typeof field.requirement !== "string")) continue;
        const id = field.id;
        if (!library.parent.has(id)) library.parent.set(id, id);
        library.uses.get(project.id).add(id);
        const definition = JSON.stringify([field.label.trim(), (field.requirement || "").trim().replace(/\s+/gu, " ")]);
        if (!library.definitions.has(definition)) library.definitions.set(definition, new Set());
        library.definitions.get(definition).add(id);
      }
    }
    const result = [];
    for (const [libraryID, { parent, definitions, uses }] of [...libraries].sort(([a], [b]) => a - b)) {
      const rank = new Map();
      const find = id => {
        let root = id;
        while (parent.get(root) !== root) root = parent.get(root);
        while (parent.get(id) !== id) { const next = parent.get(id); parent.set(id, root); id = next; }
        return root;
      };
      const union = (a, b) => {
        a = find(a); b = find(b);
        if (a === b) return;
        if ((rank.get(a) || 0) < (rank.get(b) || 0)) [a, b] = [b, a];
        parent.set(b, a);
        if ((rank.get(a) || 0) === (rank.get(b) || 0)) rank.set(a, (rank.get(a) || 0) + 1);
      };
      for (const ids of definitions.values()) {
        const [first, ...rest] = ids;
        for (const id of rest) union(first, id);
      }
      const components = new Map();
      for (const id of parent.keys()) {
        const root = find(id);
        if (!components.has(root)) components.set(root, []);
        components.get(root).push(id);
      }
      const ambiguous = new Set();
      for (const ids of uses.values()) {
        const roots = new Set();
        for (const id of ids) {
          const root = find(id);
          if (roots.has(root)) ambiguous.add(root);
          roots.add(root);
        }
      }
      const aliases = [];
      for (const [root, ids] of components) {
        if (ambiguous.has(root) || ids.length < 2) continue;
        ids.sort();
        for (const id of ids.slice(1)) aliases.push([id, ids[0]]);
      }
      if (aliases.length) result.push([String(libraryID), Object.fromEntries(aliases.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))]);
    }
    return Object.fromEntries(result);
  }

  class Manager {
    constructor(options) {
      this.options = options;
      this.document = options.document;
      this.dialog = null;
      this.busy = false;
      this.draft = [];
      this.session = 0;
    }
    el(tag, attrs = {}, ...children) {
      const el = this.document.createElement(tag);
      for (const [key, value] of Object.entries(attrs)) {
        if (value == null || value === false) continue;
        if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
        else if (key === "value") el.value = value;
        else if (key === "checked" || key === "disabled") el[key] = !!value;
        else el.setAttribute(key, value === true ? "" : String(value));
      }
      for (const child of children.flat()) if (child != null) el.append(typeof child === "string" ? this.document.createTextNode(child) : child);
      return el;
    }
    async open() {
      if (this.dialog?.open) { this.dialog.focus(); return; }
      const session = ++this.session;
      if (this.options.beforeOpen && !await this.options.beforeOpen()) return;
      if (session !== this.session) return;
      const project = this.options.getProject();
      if (!project) { this.options.notify?.("请先选择一个研究项目。"); return; }
      this.project = { id: project.id, name: project.name };
      this.originalFields = normalize(this.options.getFields());
      this.draft = normalize(this.originalFields);
      this.initial = JSON.stringify(this.draft);
      this.errorText = "";
      this.statusText = "";
      this.selectedTemplateID = "";
      this.templateNameValue = "";
      this.selectedSubprojects = new Set();
      this.subprojectsExpanded = false;
      this.reorderExpanded = false;
      this.removed = this.dragged = this.dropTarget = null;
      this.archiveExpanded = this.templatesExpanded = this.helpExpanded = false;
      this.bulkExpanded = false;
      this.bulkText = "";
      this.bulkError = "";
      this.subprojects = [];
      try {
        const seen = new Set([project.id]);
        this.subprojects = (this.options.getSubprojects?.(project) || []).filter(p => {
          if (!p?.id || seen.has(p.id)) return false;
          seen.add(p.id);
          return true;
        }).map(p => ({ id: p.id, label: p.path || p.label || p.name || p.id }));
      } catch (e) { this.errorText = e.message || String(e); }
      this.ensureDialog();
      this.render();
      this.dialog.showModal();
    }
    ensureDialog() {
      if (this.dialog) return;
      this.dialog = this.el("dialog", { id: "fieldManagerDialog", "aria-labelledby": "rg-fields-title", "aria-describedby": "rg-fields-sharing-help" });
      this.dialog.addEventListener("cancel", event => { event.preventDefault(); this.close(); });
      this.dialog.addEventListener("keydown", event => {
        if (event.isComposing || event.repeat || this.busy || !this.dialog.open) return;
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
          event.preventDefault();
          event.stopPropagation();
          this.save();
        }
      });
      this.document.body.append(this.dialog);
    }
    dirty() { return Boolean(this.bulkText.trim()) || JSON.stringify(this.draft) !== this.initial; }
    close(force = false) {
      if (this.busy) return false;
      if (!force && this.dirty() && !this.document.defaultView.confirm("放弃尚未保存的项目字段修改？")) return false;
      this.dialog.close();
      this.session++;
      return true;
    }
    fail(error) {
      this.errorText = error.message || String(error);
      if (this.errorNode) {
        this.errorNode.textContent = this.errorText;
        this.errorNode.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
      }
    }
    allTemplates() {
      return [...builtins().map(t => ({ ...t, optionID: `builtin:${t.id}`, builtin: true })),
        ...this.options.getTemplates().map(t => ({ ...t, optionID: `custom:${t.id}`, builtin: false }))];
    }
    assertCurrentProject() {
      if (this.options.getProject()?.id !== this.project.id) throw new Error("当前项目已经变化，请关闭窗口后重新打开项目字段。");
    }
    isCurrentSession(session) { return session === this.session && this.dialog?.open; }
    render(overrides = {}) {
      if (this.dialog.open) {
        this.templatesExpanded = !!this.dialog.querySelector(".rg-fields-templates")?.open;
        this.archiveExpanded = !!this.dialog.querySelector(".rg-fields-archived")?.open;
        this.helpExpanded = !!this.dialog.querySelector(".rg-fields-help")?.open;
        this.selectedTemplateID = this.templateSelect?.value || "";
        this.templateNameValue = this.templateName?.value || "";
      }
      Object.assign(this, overrides);
      const scroll = this.dialog.open && !overrides.reorderExpanded ? this.dialog.querySelector(".rg-fields-body")?.scrollTop || 0 : 0;
      const active = this.draft.filter(f => !f.archived);
      const archived = this.draft.filter(f => f.archived);
      const selectedSubprojects = this.subprojects.filter(p => this.selectedSubprojects.has(p.id));
      const templates = this.allTemplates();
      this.templateSelect = this.el("select", { id: "rg-template-select", "aria-label": "通用字段模板" });
      this.templateSelect.append(this.el("option", { value: "" }, "选择通用字段模板"),
        ...templates.map(t => this.el("option", { value: t.optionID }, `${t.builtin ? "内置" : "我的模板"} · ${t.name}`)));
      this.templateSelect.value = templates.some(t => t.optionID === this.selectedTemplateID) ? this.selectedTemplateID : "";
      const templateControls = this.el("details", { class: "rg-fields-templates", open: this.templatesExpanded },
        this.el("summary", {}, "通用字段模板"),
        this.el("p", { class: "rg-fields-hint" }, "预览会替换草稿。未匹配字段移入“已移出字段”，原分析与备注保留。"),
        this.el("div", { class: "rg-fields-row" }, this.templateSelect,
          this.el("button", { type: "button", id: "rg-template-apply", onclick: () => this.loadTemplate() }, "载入模板并预览"),
          this.el("button", { type: "button", onclick: () => this.deleteTemplate() }, "删除我的模板")));
      this.templateName = this.el("input", { id: "rg-template-name", type: "text", value: this.templateNameValue, maxlength: "80", placeholder: "模板名称", "aria-label": "新模板名称" });
      templateControls.append(this.el("p", { class: "rg-fields-hint rg-fields-template-save-hint" }, "另存模板供其他项目复用，不会保存项目字段或更新子文件夹。其他项目从同一模板添加的新字段保留同一身份，共用同一文献的对应内容。"));
      templateControls.append(this.el("div", { class: "rg-fields-row" }, this.templateName,
        this.el("button", { type: "button", id: "rg-save-template", onclick: () => this.saveTemplate() }, "另存为通用模板")));
      const list = this.el("div", { id: "rg-fields-list", class: "rg-fields-list", hidden: this.reorderExpanded },
        this.el("div", { class: "rg-fields-columns", "aria-hidden": "true" },
          ...["排序", "字段名称", "填写要求", "显示", "操作"].map(title => this.el("span", {}, title))),
        ...active.map((field, index) => this.fieldCard(field, index, active.length)));
      this.statusNode = this.el("div", { class: "rg-fields-status", role: "status", id: "rg-fields-status", "aria-live": "polite", hidden: !this.statusText }, this.statusText);
      this.errorNode = this.el("p", { class: "rg-fields-error", role: "alert", id: "rg-fields-error" }, this.errorText);
      this.countNode = this.el("span", { class: "rg-field-count", "aria-live": "polite" });
      const showAll = this.el("button", { type: "button", id: "rg-show-all", onclick: () => {
        for (const field of active) field.visible = true;
        this.render();
      } }, "全部显示");
      const header = this.el("div", { class: "rg-fields-top" },
        this.el("div", { class: "rg-fields-heading" },
          this.el("h2", { id: "rg-fields-title" }, "项目字段"),
          this.el("span", { class: "rg-fields-project", title: this.project.name }, this.project.name),
          this.el("button", { type: "button", class: "rg-fields-close", "aria-label": "关闭项目字段", onclick: () => this.close() }, "×")),
        this.el("div", { class: "rg-fields-toolbar" },
          this.countNode, showAll,
          this.el("div", { class: "rg-fields-row" },
            this.el("button", { type: "button", id: "rg-reorder-fields", "aria-expanded": String(this.reorderExpanded), "aria-controls": "rg-reorder-panel", onclick: () => {
              this.render({ reorderExpanded: !this.reorderExpanded });
              this.dialog.querySelector("#rg-reorder-fields").focus();
            } }, this.reorderExpanded ? "返回编辑" : "精简排序"),
            this.el("button", { type: "button", id: "rg-bulk-toggle", "aria-expanded": String(this.bulkExpanded), "aria-controls": "rg-bulk-panel", onclick: () => {
              this.render({ bulkExpanded: !this.bulkExpanded, reorderExpanded: false });
              if (this.bulkExpanded) this.dialog.querySelector(".rg-fields-body").scrollTop = 0;
              this.dialog.querySelector(this.bulkExpanded ? "#rg-bulk-text" : "#rg-bulk-toggle").focus();
            } }, this.bulkExpanded ? "收起批量输入" : "批量添加"),
            this.el("button", { type: "button", class: "primary", id: "rg-add-field", disabled: active.length >= MAX_FIELDS, onclick: () => this.addField() }, "＋ 添加字段"))));
      const archive = archived.length ? this.el("details", { class: "rg-fields-archived", open: this.archiveExpanded },
        this.el("summary", {}, `已移出字段（${archived.length}）`),
        this.el("p", { class: "rg-fields-hint" }, "移出不会删除笔记中的历史内容。恢复后可继续查看和编辑。"),
        ...archived.map(field => this.el("div", { class: "rg-fields-row", "data-archived-field-id": field.id },
          this.el("span", {}, field.label || "未命名字段"), this.el("button", { type: "button", onclick: () => this.restore(field) }, "恢复字段")))) : null;
      const help = this.el("details", { class: "rg-fields-help", open: this.helpExpanded },
        this.el("summary", {}, "字段共享说明"),
        this.el("p", { class: "rg-fields-hint" }, "字段名称、填写要求、顺序和显示状态按项目保存。字段配置与模板保存在本机。"),
        this.el("p", { id: "rg-fields-sharing-help", class: "rg-fields-hint" }, "同一 Zotero 文献复用同一字段时，分析和高亮在所有项目中共用。仅改名或修改填写要求不会分开内容。需要单独记录时，请添加不同字段。"));
      const more = this.el("div", { class: "rg-fields-more" }, archive, templateControls,
        this.options.saveToSubprojects && this.subprojects.length ? this.subprojectsSection() : null, help);
      const body = this.el("div", { class: "rg-fields-body" }, this.statusNode, this.bulkPanel(),
        this.reorderPanel(active), list, more);
      const footer = this.el("div", { class: "rg-fields-footer" },
        this.el("span", { class: "rg-fields-save-scope" }, selectedSubprojects.length
          ? `已选 ${selectedSubprojects.length} 个子文件夹`
          : "点击文字编辑，拖动左侧手柄排序。"),
        this.el("button", { type: "button", onclick: () => this.close() }, "取消"),
        this.el("button", { type: "button", class: selectedSubprojects.length ? "" : "primary", id: "rg-save-fields", title: "保存当前项目字段（⌘ / Ctrl + S）", onclick: () => this.save() }, selectedSubprojects.length ? "仅保存本项目" : "保存项目字段"),
        this.options.saveToSubprojects ? this.el("button", { type: "button", class: "primary", id: "rg-save-subprojects", hidden: !selectedSubprojects.length, disabled: !selectedSubprojects.length, onclick: () => this.saveSubprojects() }, "保存并应用到所选子文件夹") : null);
      if (this.removed && archived.includes(this.removed.field)) {
        const { field, visible } = this.removed;
        footer.firstChild.replaceChildren(this.el("span", {}, "已移出“" + (field.label || "未命名字段") + "”"),
          this.el("button", { type: "button", id: "rg-undo-remove", onclick: () => this.restore(field, visible) }, "撤销"));
      }
      this.dialog.replaceChildren(header, body, this.errorNode, footer);
      this.updateVisible();
      body.scrollTop = scroll;
    }
    updateVisible() {
      const fields = this.draft.filter(field => !field.archived);
      const count = fields.filter(field => field.visible).length;
      this.countNode.textContent = `${fields.length} 个字段 · 显示 ${count} 列`;
      this.countNode.title = `最多 ${MAX_FIELDS} 个字段，还可添加 ${MAX_FIELDS - fields.length} 个`;
      this.dialog.querySelector("#rg-show-all").disabled = count === fields.length;
    }
    restore(field, visible = true) {
      if (this.busy) return;
      if (this.draft.filter(f => !f.archived).length >= MAX_FIELDS) return this.fail(new Error("已达字段上限，请先移出其他字段。"));
      field.archived = false;
      field.visible = visible;
      this.render({ reorderExpanded: false, errorText: "", removed: null });
      this.focusField(field);
    }
    focusField(field, selector = 'input[type="text"]') {
      const row = this.dialog.querySelector(`[data-field-id="${field.id}"]`);
      row?.querySelector(selector)?.focus({ preventScroll: true });
      row?.scrollIntoView?.({ block: "nearest" });
    }
    bulkPanel() {
      const input = this.el("textarea", { id: "rg-bulk-text", rows: 3, value: this.bulkText,
        "aria-describedby": "rg-bulk-help rg-bulk-error", "aria-invalid": String(!!this.bulkError),
        placeholder: "研究对象：记录参与者人数和特征；研究场景：记录实验地点和条件",
        oninput: event => {
          this.bulkText = event.target.value;
          this.bulkError = "";
          event.target.setAttribute("aria-invalid", "false");
          this.dialog.querySelector("#rg-bulk-error").textContent = "";
        } });
      return this.el("section", { id: "rg-bulk-panel", class: "rg-fields-bulk", hidden: !this.bulkExpanded, "aria-label": "批量添加字段" },
        this.el("label", { for: "rg-bulk-text" }, "批量输入字段"),
        this.el("p", { class: "rg-fields-hint", id: "rg-bulk-help" }, "按“字段名称：填写要求”输入，用分号或换行分隔。支持中英文标点，填写要求可留空。"),
        input, this.el("p", { id: "rg-bulk-error", role: "alert" }, this.bulkError),
        this.el("button", { type: "button", id: "rg-bulk-add", onclick: () => this.addBulkFields() }, "加入字段草稿"));
    }
    addBulkFields() {
      if (this.busy) return false;
      try {
        this.assertCurrentProject();
        const available = MAX_FIELDS - this.draft.filter(f => !f.archived).length;
        const additions = parseBulkFields(this.bulkText, Math.max(0, available));
        this.preparedFields([...this.draft, ...additions]);
        this.draft.push(...additions);
        this.reorderExpanded = false;
        this.statusText = `已加入 ${additions.length} 个字段，保存项目字段后生效。`;
        this.errorText = this.bulkText = this.bulkError = "";
        this.bulkExpanded = false;
        this.render();
        this.focusField(additions[0]);
        return true;
      } catch (e) {
        this.bulkError = e.message || String(e);
        this.bulkExpanded = true;
        this.render();
        this.dialog.querySelector("#rg-bulk-text").focus();
        return false;
      }
    }
    subprojectsSection() {
      const selected = this.subprojects.filter(p => this.selectedSubprojects.has(p.id));
      const section = this.el("details", { id: "rg-subprojects-section", class: "rg-fields-subprojects", open: this.subprojectsExpanded,
        ontoggle: event => { this.subprojectsExpanded = event.target.open; } },
        this.el("summary", {}, `应用到子文件夹（已选 ${selected.length} / ${this.subprojects.length}）`),
        this.el("p", { class: "rg-fields-hint" }, "保存当前草稿到本项目及所选子文件夹。目标字段配置将被替换；未匹配的原字段移入“已移出字段”，分析与备注保留。"));
      if (!this.subprojects.length) {
        section.append(this.el("p", { class: "rg-fields-hint" }, "当前项目没有可应用的子文件夹。"));
        return section;
      }
      const all = this.el("input", { type: "checkbox", id: "rg-subproject-select-all", checked: selected.length === this.subprojects.length,
        onchange: event => {
          this.subprojectsExpanded = true;
          this.selectedSubprojects = new Set(event.target.checked ? this.subprojects.map(p => p.id) : []);
          this.render();
          this.dialog.querySelector('#rg-subproject-select-all')?.focus({ preventScroll: true });
        } });
      all.indeterminate = selected.length > 0 && selected.length < this.subprojects.length;
      section.append(this.el("label", { class: "rg-fields-check" }, all, "全选子文件夹"),
        this.el("div", { class: "rg-fields-subproject-list" }, ...this.subprojects.map(p =>
          this.el("label", { class: "rg-fields-subproject" },
            this.el("input", { type: "checkbox", "data-subproject-id": p.id, checked: this.selectedSubprojects.has(p.id),
              onchange: event => {
                this.subprojectsExpanded = true;
                if (event.target.checked) this.selectedSubprojects.add(p.id); else this.selectedSubprojects.delete(p.id);
                this.render();
                [...this.dialog.querySelectorAll('[data-subproject-id]')].find(input => input.getAttribute('data-subproject-id') === p.id)?.focus({ preventScroll: true });
              } }), this.el("span", {}, p.label)))),
        this.el("p", { class: "rg-fields-hint" }, "勾选后使用底部的“保存并应用到所选子文件夹”。"));
      return section;
    }
    reorderPanel(active) {
      return this.el("section", { id: "rg-reorder-panel", class: "rg-fields-reorder", hidden: !this.reorderExpanded, "aria-label": "调整字段顺序" },
        this.el("p", { class: "rg-fields-hint" }, "用箭头调整顺序，点击“返回编辑”查看填写要求。"),
        this.el("ol", { class: "rg-fields-order-list" }, ...active.map((field, index) =>
          this.el("li", { "data-reorder-field-id": field.id },
            this.el("span", {}, `${index + 1}. ${field.label}`),
            this.el("button", { type: "button", disabled: index === 0, "data-reorder-direction": "up", "aria-label": `顺序上移：${field.label}`, onclick: () => this.moveField(field, -1, true) }, "↑"),
            this.el("button", { type: "button", disabled: index === active.length - 1, "data-reorder-direction": "down", "aria-label": `顺序下移：${field.label}`, onclick: () => this.moveField(field, 1, true) }, "↓")))));
    }
    moveField(field, offset, compact = false) {
      if (this.busy) return;
      const active = this.draft.filter(f => !f.archived);
      const from = active.indexOf(field), to = from + offset;
      if (from < 0 || !active[to] || !offset) return;
      const listScroll = this.dialog.querySelector('.rg-fields-order-list')?.scrollTop || 0;
      active.splice(from, 1);
      active.splice(to, 0, field);
      let index = 0;
      this.draft = this.draft.map(item => item.archived ? item : active[index++]);
      this.render();
      if (compact) {
        this.dialog.querySelector('.rg-fields-order-list').scrollTop = listScroll;
        const card = [...this.dialog.querySelectorAll('[data-reorder-field-id]')].find(el => el.getAttribute('data-reorder-field-id') === field.id);
        const sameDirection = card?.querySelector(`[data-reorder-direction="${offset < 0 ? "up" : "down"}"]`);
        (sameDirection?.disabled ? [...card.querySelectorAll('button')].find(button => !button.disabled) : sameDirection)?.focus({ preventScroll: true });
        card?.scrollIntoView?.({ block: "nearest" });
      } else {
        const direction = to === 0 ? 1 : to === active.length - 1 ? -1 : Math.sign(offset);
        this.focusField(field, `[data-step="${direction}"]`);
      }
    }
    fieldCard(field, index, length) {
      const name = this.el("input", { type: "text", value: field.label, maxlength: "80", "aria-label": `字段名称：${field.label}`,
        title: field.label, placeholder: "填写名称",
        oninput: event => {
          field.label = event.target.value;
          name.title = field.label;
          name.setAttribute("aria-label", "字段名称：" + field.label);
          check.setAttribute("aria-label", "显示字段：" + field.label);
          for (const button of actions.querySelectorAll("button")) {
            const action = button.dataset.step ? button.title + "字段" : "移出项目";
            button.setAttribute("aria-label", action + "：" + field.label);
          }
          requirement.setAttribute("aria-label", "填写要求：" + field.label);
        } });
      const requirement = this.el("textarea", { rows: "1", maxlength: "5000", "aria-label": `填写要求：${field.label}`,
        placeholder: "点击填写要求…",
        onfocus: () => description.classList.add("expanded"),
        oninput: event => {
          field.requirement = event.target.value;
          description.dataset.value = field.requirement;
        } });
      requirement.value = field.requirement;
      const description = this.el("div", { class: "rg-fields-requirement", "data-value": field.requirement }, requirement);
      const handle = this.el("span", { class: "rg-field-grip", draggable: "true", title: "拖动调整顺序", "aria-hidden": "true",
        ondragstart: event => {
          if (this.busy) { event.preventDefault(); return; }
          this.dragged = field;
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("application/x-researchgrid-field", field.id);
          row.classList.add("moving");
        },
        ondragend: () => this.clearDrag() }, String(index + 1));
      const check = this.el("input", { type: "checkbox", checked: field.visible, "aria-label": `显示字段：${field.label}`,
        onchange: event => {
          field.visible = event.target.checked;
          this.updateVisible();
        } });
      const actions = this.el("div", { class: "rg-field-actions" },
        ...[-1, 1].map(direction => {
          const verb = direction < 0 ? "上移" : "下移";
          return this.el("button", { type: "button", disabled: direction < 0 ? index === 0 : index === length - 1,
            "aria-label": `${verb}字段：${field.label}`, title: verb, "data-step": direction,
            onclick: () => this.moveField(field, direction) }, direction < 0 ? "↑" : "↓");
        }),
        this.el("button", { type: "button", class: "rg-field-remove", title: "移出项目，保留历史分析", "aria-label": "移出项目：" + field.label,
          onclick: () => {
            if (this.busy) return;
            this.removed = { field, visible: field.visible };
            field.archived = true;
            field.visible = false;
            this.render({ errorText: "", statusText: "" });
            this.dialog.querySelector("#rg-undo-remove")?.focus({ preventScroll: true });
          } }, "移出"));
      const row = this.el("article", { class: "rg-fields-card", "data-field-id": field.id,
        ondragover: event => {
          if (this.busy || !this.dragged) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          if (this.dropTarget !== row) {
            this.dropTarget?.removeAttribute("data-drop");
            this.dropTarget = row;
            if (field !== this.dragged) row.dataset.drop = this.draft.indexOf(this.dragged) < this.draft.indexOf(field) ? "after" : "before";
          }
        },
        ondrop: event => {
          if (!this.dragged) return;
          event.preventDefault();
          const moving = this.dragged;
          this.clearDrag();
          const from = this.draft.filter(f => !f.archived).indexOf(moving);
          if (from >= 0 && from !== index) this.moveField(moving, index - from);
        } }, handle, this.el("div", { class: "rg-fields-name" }, name), description,
        this.el("label", { class: "rg-fields-check" }, check, this.el("span", {}, "显示")), actions);
      return row;
    }
    clearDrag() {
      this.dragged = null;
      this.dropTarget?.removeAttribute("data-drop");
      this.dropTarget = null;
      this.dialog.querySelector(".rg-fields-card.moving")?.classList.remove("moving");
    }
    addField() {
      if (this.draft.filter(f => !f.archived).length >= MAX_FIELDS) { this.fail(new Error(`一个项目最多使用 ${MAX_FIELDS} 个字段。`)); return; }
      let label = "新字段", suffix = 2;
      while (this.draft.some(f => f.label === label)) label = `新字段 ${suffix++}`;
      this.draft.push(newField(label));
      this.render({ reorderExpanded: false, errorText: "" });
      this.focusField(this.draft.at(-1));
      this.dialog.querySelector('.rg-fields-card:last-child input[type="text"]')?.select?.();
    }
    preparedFields(fields = this.draft) {
      const previous = this.originalFields;
      return normalize(fields.map(field => {
        const old = previous.find(f => f.id === field.id);
        return { ...field, aliases: [...new Set([...(field.aliases || []), ...(old?.aliases || []),
          ...(old && old.label !== field.label.trim() ? [old.label] : [])])] };
      }));
    }
    loadTemplate() {
      if (this.busy) return;
      const selected = this.allTemplates().find(t => t.optionID === this.templateSelect.value);
      if (!selected) { this.fail(new Error("请先选择一个通用字段模板。")); return; }
      try {
        this.assertCurrentProject();
        this.draft = applyTemplate(this.preparedFields(), selected.fields);
        this.errorText = "";
        this.statusText = `已载入“${selected.name}”：${this.draft.filter(f => !f.archived).length} 个字段。下方为项目草稿，检查后使用底部保存按钮生效。勾选子文件夹可一并应用。`;
        this.render({ selectedTemplateID: selected.optionID, removed: null, reorderExpanded: false, templatesExpanded: false });
        this.statusNode.scrollIntoView?.({ block: "start", behavior: "smooth" });
      } catch (e) { this.fail(e); }
    }
    setBusy(value) {
      if (this.busy === value) return;
      this.busy = value;
      for (const control of this.dialog.querySelectorAll("button,input,select,textarea")) {
        if (value) {
          control.dataset.rgDisabled = control.disabled ? "1" : "0";
          control.disabled = true;
        } else {
          control.disabled = control.dataset.rgDisabled === "1";
          delete control.dataset.rgDisabled;
        }
      }
    }
    async save() {
      if (this.busy) return;
      const session = this.session;
      try {
        this.assertCurrentProject();
        if (this.bulkText.trim() && !this.addBulkFields()) return;
        const fields = this.preparedFields();
        this.setBusy(true);
        await this.options.saveFields(fields);
        if (!this.isCurrentSession(session)) return;
        this.assertCurrentProject();
        this.initial = JSON.stringify(fields);
        this.draft = fields;
        this.setBusy(false);
        this.close(true);
        this.options.notify?.("已保存当前项目的字段。");
      } catch (e) { if (this.isCurrentSession(session)) { this.setBusy(false); this.fail(e); } }
    }
    async saveSubprojects() {
      if (this.busy) return;
      const session = this.session;
      try {
        this.assertCurrentProject();
        const ids = this.subprojects.filter(p => this.selectedSubprojects.has(p.id)).map(p => p.id);
        if (!ids.length) throw new Error("请先勾选需要应用的子文件夹。");
        if (this.bulkText.trim() && !this.addBulkFields()) return;
        const fields = this.preparedFields();
        this.setBusy(true);
        const result = await this.options.saveToSubprojects(fields, ids);
        if (!this.isCurrentSession(session)) return;
        this.assertCurrentProject();
        this.initial = JSON.stringify(fields);
        this.draft = fields;
        this.setBusy(false);
        this.close(true);
        this.options.notify?.(`已保存当前项目，并应用到 ${result?.count ?? ids.length} 个子文件夹。分析与备注保留。`);
      } catch (e) { if (this.isCurrentSession(session)) { this.setBusy(false); this.fail(e); } }
    }
    async saveTemplate() {
      if (this.busy) return;
      const session = this.session;
      try {
        this.assertCurrentProject();
        const name = this.templateName.value.trim();
        if (!name) throw new Error("请填写模板名称。");
        const templates = this.options.getTemplates();
        if (templates.some(t => t.name === name)) throw new Error("已有同名模板，请换一个名称。");
        if (templates.length >= 50) throw new Error("最多保存 50 个通用模板，请先删除不再使用的模板。");
        if (this.bulkText.trim() && !this.addBulkFields()) return;
        const template = { id: uniqueID("template_"), name, fields: normalize(this.preparedFields().filter(f => !f.archived)) };
        this.setBusy(true);
        await this.options.saveTemplates([...templates, template]);
        if (!this.isCurrentSession(session)) return;
        this.assertCurrentProject();
        this.setBusy(false);
        this.errorText = "";
        this.statusText = `已保存通用模板“${name}”，可在其他项目复用。本次仅保存模板，项目字段及子文件夹未更新。`;
        this.render({ selectedTemplateID: `custom:${template.id}`, templateNameValue: "" });
      } catch (e) { if (this.isCurrentSession(session)) { this.setBusy(false); this.fail(e); } }
    }
    async deleteTemplate() {
      if (this.busy) return;
      const session = this.session;
      try {
        this.assertCurrentProject();
        const selected = this.allTemplates().find(t => t.optionID === this.templateSelect.value);
        if (!selected || selected.builtin) throw new Error("请选择一个“我的模板”；内置模板会保留。");
        if (!this.document.defaultView.confirm(`删除通用模板“${selected.name}”？已经应用到项目的字段不会改变。`)) return;
        this.setBusy(true);
        await this.options.saveTemplates(this.options.getTemplates().filter(t => t.id !== selected.id));
        if (!this.isCurrentSession(session)) return;
        this.assertCurrentProject();
        this.setBusy(false);
        this.errorText = "";
        this.statusText = `已删除通用模板“${selected.name}”，已应用的项目字段保留。`;
        this.render({ selectedTemplateID: "" });
      } catch (e) { if (this.isCurrentSession(session)) { this.setBusy(false); this.fail(e); } }
    }
  }
  const api = { MAX_FIELDS, defaults, newField, normalize, builtins, applyTemplate, legacySharedAliases, Manager };
  root.RGFields = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis);
