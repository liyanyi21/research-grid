/* ResearchGrid local automation. AGPL-3.0-or-later. */
(function (root) {
  "use strict";
  const UI = "extensions.projectlitmatrix.ui";
  const Fields = root.RGFields || require("./fields.js");
  const AI = root.RGAI || require("./ai.js");
  const Core = root.PLMCore || require("./core.js");
  const Repository = root.PLMRepository || require("./repository.js");
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const object = value => !!value && typeof value === "object" && !Array.isArray(value);
  class PublicError extends Error {}
  function check(value, message) { if (!value) throw new PublicError(message); }
  function keys(input, allowed) {
    check(object(input) && Object.keys(input).every(k => allowed.includes(k)), "参数格式有误或包含不支持的选项。");
  }
  function limit(value, max) {
    check(Number.isInteger(value) && value >= 1 && value <= max, `数量上限应在 1–${max} 之间。`);
    return value;
  }
  function fieldsFor(prefs, project) {
    const saved = prefs.projects[project.id];
    if (saved?.fields !== undefined) return Fields.normalize(saved.fields);
    const fields = Fields.defaults();
    if (Array.isArray(saved?.columns)) {
      for (const f of fields) f.visible = saved.columns.includes(f.id);
      if (!fields.some(f => f.visible)) fields[0].visible = true;
    }
    return fields;
  }
  function arrange(existing, requested) {
    check(Array.isArray(requested) && requested.length && requested.length <= Fields.MAX_FIELDS, "请提供 1–40 列。");
    const chosen = requested.map(column => {
      keys(column, ["label", "requirement"]);
      const { label, requirement } = column;
      check(typeof label === "string" && label.trim() && label.length <= 80 &&
        (requirement === undefined || (typeof requirement === "string" && requirement.length <= 5000)), "列名或填写要求无效。");
      const old = existing.find(f => f.label === label.trim());
      return old ? { ...old, visible: true, archived: false, requirement: requirement ?? old.requirement }
        : Fields.newField(label.trim(), requirement);
    });
    check(chosen.reduce((n, f) => n + f.label.length + f.requirement.length, 0) <= 30000, "列名和要求合计超过 30000 字，请精简。");
    const ids = new Set(chosen.map(f => f.id));
    const rest = existing.filter(f => !ids.has(f.id)).map(f => ({ ...f, visible: false }));
    try { return Fields.normalize([...chosen, ...rest]); }
    catch (_) { throw new PublicError("字段名重复、与历史名称冲突或超出 40 个活动字段。请核对项目字段。"); }
  }
  function blank(row, field) {
    return row.values[field.id] === "" && !row.sharedEntries?.[field.id]?.versions?.length;
  }
  const errors = {
    auth: "API 身份验证失败，请检查密钥或模型权限。", rate_limit: "服务限流或额度不足。",
    http: "API 请求失败，请检查模型 ID 和接口地址。", config: "请检查研矩的 AI 设置和密钥。",
    timeout: "请求超时。", network: "无法连接所配置的 API。", response: "模型未返回有效的字段结果。",
    truncated: "模型输出被截断。", source: "没有可用的指定文本，或文献已变化。",
    save: "写入失败，请检查字段冲突、分类和编辑权限。", read: "文献已移出、不可编辑或笔记无法读取。"
  };

  class Jobs {
    constructor({ Zotero, Parser, uuid, matrix = () => null, transport = {}, Controller = root.AbortController }) {
      this.Z = Zotero;
      this.Parser = Parser;
      this.uuid = uuid;
      this.matrix = matrix;
      this.transport = transport;
      this.Controller = Controller;
      this.plans = new Map();
      this.history = new Map();
      this.epoch = 0;
    }
    prefs() {
      const raw = this.Z.Prefs.get(UI, true);
      if (!raw) return { version: 1, projects: {} };
      let p;
      try { p = JSON.parse(raw); } catch (_) {}
      check(p?.version === 1 && object(p.projects), "项目配置无法读取，未修改任何设置。");
      return p;
    }
    config(id) { return new AI.ConfigStore(this.Z).getConfig(id); }
    context(id) {
      const prefs = this.prefs();
      const repo = new Repository(this.Z, Core, this.Parser, {
        sharedProjectFields: p => fieldsFor(prefs, p),
        sharedFieldID: (p, field) => prefs.sharedFieldAliases?.[p.libraryID]?.[field] || field,
      });
      const projects = repo.projects().filter(p => !p.collection.deleted);
      const project = projects.find(p => p.id === id);
      check(project, "找不到分类，请先搜索并使用完整项目 ID。");
      check(project.library.editable, "该文献库不可写。");
      if (!object(prefs.sharedFieldAliases)) {
        prefs.sharedFieldAliases = Fields.legacySharedAliases(projects.map(p => ({ ...p, fields: fieldsFor(prefs, p) })));
      }
      return { prefs, repo, project };
    }
    search(input) {
      keys(input, ["query", "limit"]);
      const { query = "", limit: count = 30 } = input;
      check(typeof query === "string" && query.length <= 500, "请提供分类名或路径。");
      let config, defaultProvider = null, providers = [];
      try {
        const { active, profiles } = new AI.ConfigStore(this.Z).read();
        config = profiles[active];
        if (config) defaultProvider = active;
        providers = Object.entries(profiles).map(([id, p]) => ({ id, name: AI.providerFor(id).name, model: p.model }));
      } catch (_) {}
      const all = new Repository(this.Z, Core, this.Parser).projects().filter(p => !p.collection.deleted &&
        [p.label, p.id].some(s => s.toLowerCase().includes(query.trim().toLowerCase())));
      return { providers, defaultProvider, configuredModel: config?.model || null, apiConfigured: !!config?.baseURL, total: all.length,
        projects: all.slice(0, limit(count, 100)).map(p => ({ projectId: p.id, path: p.label, editable: !!p.library.editable })) };
    }
    async plan(input) {
      keys(input, ["projectId", "columns", "action", "provider", "model", "source", "recursive", "limit", "detail"]);
      const { projectId, columns, action, model, source = "indexed", recursive = false, detail, limit: max = 100 } = input;
      check(["fill", "configure"].includes(action) && typeof recursive === "boolean" &&
        ["indexed", "abstract"].includes(source), "请检查任务类型和原文范围。");
      limit(max, 1000);
      const epoch = this.epoch;
      const { prefs, repo, project } = this.context(projectId);
      const previous = fieldsFor(prefs, project);
      const fields = arrange(previous, columns);
      const target = fields.filter(f => f.visible);
      const shared = target.map(f => repo.sharedFieldID(project, f.id));
      check(new Set(shared).size === target.length, "多个列指向同一共享字段，请检查字段设置。");
      let saved, config, providerId;
      if (action === "fill") {
        providerId = input.provider === undefined ? new AI.ConfigStore(this.Z).read().active : input.provider;
        try { saved = this.config(providerId); }
        catch (_) { throw new PublicError("平台未配置，请先在研矩设置中保存该平台。不会改用其他服务。"); }
        config = AI.normalizeConfig({ ...saved, model: model === undefined ? saved.model : model,
          summaryDetail: detail === undefined ? saved.summaryDetail : detail });
      }
      const papers = (await repo.itemsFor(project, recursive)).filter(p => p.isRegularItem());
      const candidates = [];
      let unavailable = 0, conflicts = 0, eligible = 0;
      if (config) {
        const scope = { ...project, fields };
        const ctx = repo.sharedContext(scope);
        await this.Z.Items.loadDataTypes(papers, ["childItems", "itemData"]);
        for (const paper of papers) {
          check(epoch === this.epoch, "研矩连接已关闭。");
          if (paper.isEditable?.() === false) { unavailable++; continue; }
          let row;
          try { row = await repo.noteFor(paper, scope, undefined, ctx); }
          catch (_) { unavailable++; continue; }
          if (row.note?.isEditable?.() === false) { unavailable++; continue; }
          const ids = target.filter(f => blank(row, f)).map(f => f.id);
          conflicts += target.filter(f => row.sharedEntries?.[f.id]?.versions?.length).length;
          if (!ids.length) continue;
          if (source === "abstract" && !paper.getField("abstractNote")?.trim()) { unavailable++; continue; }
          eligible++;
          if (candidates.length < max) candidates.push({ id: paper.id, key: paper.key, ids });
        }
      }
      check(epoch === this.epoch, "研矩连接已关闭。");
      const planId = this.uuid(), expiresAt = Date.now() + 10 * 60000;
      for (const [id, plan] of this.plans) if (plan.expiresAt <= Date.now()) this.plans.delete(id);
      if (this.plans.size >= 12) this.plans.delete(this.plans.keys().next().value);
      const description = { planId, expiresAt, action, projectId, path: project.label, recursive,
        previousRecursive: prefs.projects[projectId]?.recursive !== false,
        columns: target.map(({ label, requirement }) => ({ label, requirement })),
        hidden: previous.filter(f => f.visible && !target.some(t => t.id === f.id)).map(f => f.label),
        papers: papers.length, maxRequests: candidates.length, eligible, unavailable, conflicts,
        pendingBeyondLimit: eligible - candidates.length,
        ...(config && { providerId, model: config.model, provider: new URL(config.baseURL).origin, detail: config.summaryDetail,
          source, maxChars: config.maxChars, cells: candidates.reduce((n, c) => n + c.ids.length, 0),
          notice: "将向研矩已配置的 API 发送项目名、选中字段、文献元数据和指定文本，可能收费。仅补空白，按篇自动写入共享笔记。" +
            (source === "abstract" ? "正文范围仅限摘要。" : "索引可能不完整，原文不可用时会尝试摘要。") }) };
      this.plans.set(planId, { ...description, saved, config, selectedProvider: input.provider, fields, previous, candidates,
        aliases: prefs.sharedFieldAliases[project.libraryID] });
      return description;
    }
    verify(plan, initial = false) {
      const ctx = this.context(plan.projectId);
      const { project, prefs } = ctx;
      check(project.label === plan.path && same(fieldsFor(prefs, project), initial ? plan.previous : plan.fields) &&
        (prefs.projects[project.id]?.recursive !== false) === (initial ? plan.previousRecursive : plan.recursive) &&
        same(prefs.sharedFieldAliases[project.libraryID], plan.aliases), "分类或字段设置已变化，请重新预览。");
      if (plan.config) {
        let current;
        try { current = this.config(plan.selectedProvider); } catch (_) {}
        check(same(current, plan.saved), "API 设置已变化，请重新预览。");
      }
      return ctx;
    }
    start(input) {
      keys(input, ["planId", "confirm"]);
      const plan = this.plans.get(input.planId);
      check(input.confirm === true, "需明确同意应用项目设置和执行预览中的任务。");
      check(plan && plan.expiresAt > Date.now(), "预览已失效或已使用，请先查询任务状态，必要时重新预览。");
      check(!this.current, "已有任务运行中，请查看进度或取消。");
      const { prefs, project } = this.verify(plan, true);
      const control = new this.Controller();
      const prior = prefs.projects[project.id] || {};
      const next = { ...prior, fields: plan.fields, columns: plan.fields.filter(f => f.visible).map(f => f.id), recursive: plan.recursive };
      if (!same(prior, next) || !object(this.prefs().sharedFieldAliases)) {
        const win = this.matrix();
        const ui = win?.ProjectLitMatrixUI;
        check(!win || ui?.canApplyPreferences?.(), "研矩窗口正在操作或有草稿，请保存后重试。");
        prefs.projects[project.id] = next;
        this.Z.Prefs.set(UI, JSON.stringify(prefs), true);
        ui?.applyPreferences?.();
      }
      this.plans.delete(plan.planId);
      const job = { jobId: this.uuid(), projectId: plan.projectId, path: plan.path, action: plan.action,
        providerId: plan.providerId || null, model: plan.config?.model || null, state: "running", startedAt: Date.now(), total: plan.candidates.length,
        processed: 0, requests: 0, saved: 0, cells: 0, skipped: 0, failed: 0, abstractOnly: 0, truncated: 0, issues: [] };
      this.history.set(job.jobId, job);
      if (this.history.size > 20) this.history.delete(this.history.keys().next().value);
      this.latest = job;
      this.current = { job, control };
      this.run(plan, job, control.signal);
      return this.status({ jobId: job.jobId });
    }
    status(input) {
      keys(input, ["jobId"]);
      const job = input.jobId === undefined ? this.latest : this.history.get(input.jobId);
      if (input.jobId !== undefined) check(job, "未找到该任务，Zotero 重启会清空任务记录。");
      return job ? { ...job, issues: job.issues.slice() } : { state: "idle" };
    }
    cancel(input) {
      keys(input, ["jobId"]);
      check(this.current && input.jobId === this.current.job.jobId, "该任务未在运行。");
      this.current.job.state = "cancelling";
      this.current.control.abort();
      return this.status(input);
    }
    stop() {
      this.epoch++;
      this.plans.clear();
      this.current?.control.abort();
    }
    async dispatch(method, params) {
      try {
        check(["search", "plan", "start", "status", "cancel"].includes(method), "不支持的命令。");
        return { ok: true, result: await this[method](params) };
      } catch (e) {
        return { ok: false, error: e instanceof PublicError ? e.message :
          e instanceof AI.AIError ? errors[e.code] || errors.config : "研矩未能完成操作，请检查项目字段、文献库及设置。" };
      }
    }
    async run(plan, job, signal) {
      let consecutive = 0;
      try {
        for (const item of plan.candidates) {
          if (signal.aborted) break;
          let stage = "read";
          try {
            const { repo, project } = this.verify(plan);
            const scope = { ...project, fields: plan.fields, recursive: plan.recursive };
            const row = await repo.automationRow(scope, item);
            if (!row) throw new Error();
            const fields = plan.fields.filter(f => item.ids.includes(f.id) && blank(row, f));
            if (!fields.length) { job.skipped++; job.processed++; continue; }
            stage = "source";
            const source = await repo.paperSource(row, { mode: plan.source, maxChars: plan.config.maxChars, signal });
            if (signal.aborted) break;
            const messages = AI.buildMessages({ project, fields, paper: source.paper, source, summaryDetail: plan.config.summaryDetail });
            stage = "config";
            const endpoint = AI.endpointFor(plan.config.baseURL);
            const key = await this.Z.ProjectLitMatrix.credentials.getKey(endpoint);
            check(key || endpoint.startsWith("http://") || ["127.0.0.1", "localhost", "[::1]"].includes(new URL(endpoint).hostname),
              "当前服务没有保存 API Key，请检查研矩设置。");
            const members = await repo.itemsFor(project, plan.recursive);
            if (signal.aborted) break;
            this.verify(plan);
            stage = "read";
            if (!members.some(p => p.id === item.id && p.key === item.key)) throw new Error();
            if (source.label.startsWith("仅摘要")) job.abstractOnly++;
            if (source.truncated) job.truncated++;
            job.requests++;
            stage = "response";
            const reply = await AI.request(plan.config, key, messages, { ...this.transport, signal });
            if (signal.aborted) break;
            const changes = AI.parseResult(reply.content, fields);
            const live = this.verify(plan);
            stage = "save";
            const written = await live.repo.importRows({ ...scope, ...live.project }, [{ row, changes, expected: row.values }]);
            job.cells += written.changedFields;
            job.saved += written.importedRows;
            consecutive = 0;
          } catch (error) {
            if (signal.aborted) break;
            if (error instanceof PublicError) { job.failed++; job.processed++; throw error; }
            const reason = error instanceof AI.AIError && Object.hasOwn(errors, error.code) ? error.code : stage;
            if (job.issues.length < 30) job.issues.push({ key: item.key, reason, message: errors[reason] });
            job.failed++;
            consecutive = ["read", "source"].includes(reason) ? 0 : consecutive + 1;
            if (["auth", "rate_limit", "http", "config"].includes(reason) || consecutive >= 3) {
              job.processed++;
              throw new PublicError(errors[reason]);
            }
          }
          job.processed++;
        }
        job.state = signal.aborted ? "cancelled" : job.failed ? "completed_with_errors" : "completed";
      } catch (error) {
        job.state = signal.aborted ? "cancelled" : "failed";
        job.error = error instanceof PublicError ? error.message : "任务已停止，请检查研矩的设置。";
      } finally {
        job.finishedAt = Date.now();
        this.current = null;
      }
    }
  }
  root.RGMCPJobs = Jobs;
  if (typeof module !== "undefined" && module.exports) module.exports = Jobs;
})(globalThis);
