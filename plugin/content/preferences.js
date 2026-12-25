/* ResearchGrid. AGPL-3.0-or-later. */
/* global Zotero, document, window, RGAI, AbortController */
"use strict";

// Zotero runs each preference pane script in its own sandbox.
var ResearchGridPreferences = {
  init() {
    const version = Zotero.ProjectLitMatrix?.version;
    document.getElementById("research-grid-version").textContent = version ? `v${version}` : "";
    this.bindPlatformControls();
    this.loadAIConfig();
    this.refreshMCP();
    if (!this.aiUnloadBound) {
      window.addEventListener?.("unload", () => this.cancelAITest(), { once: true });
      this.aiUnloadBound = true;
    }
  },

  refreshMCP() {
    const api = Zotero.ProjectLitMatrix?.mcp;
    const toggle = document.getElementById("rg-mcp-toggle");
    toggle.disabled = !api;
    toggle.setAttribute("label", api?.enabled ? "关闭本地连接" : "开启本地连接");
    const job = api?.status();
    const names = { running: "运行中", completed: "已完成", completed_with_errors: "部分失败",
      failed: "已停止", cancelling: "正在停止", cancelled: "已取消" };
    this.currentJobID = job?.jobId;
    document.getElementById("rg-mcp-cancel").disabled = job?.state !== "running";
    const connection = !api ? "当前环境无法加载本地连接" : api.enabled ? "本地连接已开启" : "本地连接已关闭";
    document.getElementById("rg-mcp-status").textContent = !job?.jobId ? connection :
      `${connection} · ${job.path} · ${names[job.state]} · 已处理 ${job.processed}/${job.total} 篇，写入 ${job.cells} 格，失败 ${job.failed} 篇。${job.error || ""}`;
  },
  async toggleMCP() {
    const api = Zotero.ProjectLitMatrix?.mcp;
    if (!api) return;
    document.getElementById("rg-mcp-toggle").disabled = true;
    try { await api.setEnabled(!api.enabled); this.refreshMCP(); }
    catch (_) {
      this.refreshMCP();
      document.getElementById("rg-mcp-status").textContent = "连接设置未完成，请检查 Zotero 配置目录权限。";
    }
  },
  cancelMCP() {
    try { if (this.currentJobID) Zotero.ProjectLitMatrix?.mcp?.cancel(this.currentJobID); }
    catch (_) { /* The displayed job may already have finished. */ }
    this.refreshMCP();
  },
  store() { return new RGAI.ConfigStore(Zotero); },
  credentials() {
    const credentials = Zotero.ProjectLitMatrix?.credentials;
    if (!credentials) throw new Error("密钥存储暂不可用，请重新启用研矩。");
    return credentials;
  },
  status(message) { document.getElementById("rg-ai-status").textContent = message; },
  providerID: "custom",
  unsaved: false,
  keyCheck: 0,
  bindPlatformControls() {
    const url = document.getElementById("rg-ai-url");
    if (this.boundURL === url) return;
    this.boundURL = url;
    document.getElementById("research-grid-ai-settings").addEventListener("input", () => { this.unsaved = true; });
    url.addEventListener("input", () => {
      // A typed, unsaved credential must never follow an edited host.
      document.getElementById("rg-ai-key").value = "";
      this.keyCheck++;
      document.getElementById("rg-ai-key-status").textContent = "地址已更改，请核对后再填写密钥。";
    });
    url.addEventListener("change", () => this.updateKeyStatus().catch(() => this.status("密钥状态读取失败。")));
  },
  button(label, onClick) {
    const button = document.createElementNS("http://www.w3.org/1999/xhtml", "button");
    button.setAttribute("type", "button");
    button.textContent = label;
    button.addEventListener("click", onClick);
    return button;
  },
  renderPlatforms(state) {
    const active = state.profiles[state.active];
    document.getElementById("rg-ai-active").textContent = active ? "默认 · " + RGAI.providerFor(state.active).name : "未设默认平台";
    const root = document.getElementById("rg-ai-providers");
    if (!root.childElementCount) {
      for (const p of RGAI.PROVIDERS) {
        const button = this.button(p.name, () => this.selectPlatform(p.id));
        button.setAttribute("data-provider", p.id);
        root.appendChild(button);
      }
    }
    for (const button of root.children) {
      const id = button.getAttribute("data-provider");
      button.setAttribute("aria-pressed", String(this.providerID === id));
      button.setAttribute("title", state.profiles[id] ? "已保存 · " + state.profiles[id].model : "尚未配置");
    }
    const p = RGAI.providerFor(this.providerID);
    const url = document.getElementById("rg-ai-url");
    url.readOnly = !!p.baseURL;
    document.getElementById("rg-ai-preset-help").textContent = p.id === "custom"
      ? "支持 OpenAI 兼容的基础地址或完整的 /chat/completions 地址。"
      : p.id === "qwen" ? "使用百炼北京地域。业务空间专属域名或其他地域请选择自定义。"
      : "使用官方接口。其他地址或代理服务请选择自定义。";
    const models = document.getElementById("rg-ai-models");
    models.replaceChildren();
    for (const model of p.models) models.appendChild(this.button(model, () => {
      if (this.aiBusy) return;
      document.getElementById("rg-ai-model").value = model;
      this.unsaved = true;
      this.status("已选择模型，保存后生效。");
    }));
    document.getElementById("rg-ai-save-only").hidden = state.active === this.providerID;
    document.getElementById("rg-ai-save").setAttribute("label", state.active === this.providerID ? "保存 API 设置" : "保存并设为默认");
  },
  async selectPlatform(id) {
    if (this.aiBusy || this.providerID === id) return;
    if ((this.unsaved || document.getElementById("rg-ai-key").value) &&
        !window.confirm("切换平台将放弃当前未保存的输入，已保存的设置和密钥会保留。继续切换？")) return;
    this.status("");
    await this.loadAIConfig(id);
  },
  async loadAIConfig(id) {
    try {
      const state = this.store().read();
      this.providerID = id ?? state.active;
      const preset = RGAI.providerFor(this.providerID);
      const config = state.profiles[this.providerID] ||
        { ...RGAI.DEFAULTS, baseURL: preset.baseURL, model: preset.models[0] || "" };
      this.renderPlatforms(state);
      document.getElementById("rg-ai-url").value = config.baseURL;
      document.getElementById("rg-ai-model").value = config.model;
      document.getElementById("rg-ai-summary-detail").value = config.summaryDetail;
      document.getElementById("rg-ai-max-chars").value = config.maxChars;
      document.getElementById("rg-ai-timeout").value = config.timeoutSeconds;
      document.getElementById("rg-ai-max-tokens").value = config.maxTokens;
      document.getElementById("rg-ai-key").value = "";
      this.unsaved = false;
      await this.updateKeyStatus();
    } catch (_) { this.status("无法读取 AI 配置，请检查设置和密钥存储。"); }
  },
  async updateKeyStatus() {
    const check = ++this.keyCheck;
    let endpoint;
    try { endpoint = RGAI.endpointFor(document.getElementById("rg-ai-url").value); }
    catch (_) { document.getElementById("rg-ai-key-status").textContent = "先填写 API 地址。密钥按地址分别保存在本机 Zotero 密码管理器。"; return; }
    const hasKey = !!(await this.credentials().getKey(endpoint));
    if (check !== this.keyCheck) return;
    document.getElementById("rg-ai-key-status").textContent = hasKey
      ? "当前 API 地址已有密钥；留空保持不变。不同地址的密钥分别保存。"
      : "尚未保存 API Key。无鉴权的本地服务可以留空。";
  },
  inputConfig() {
    return RGAI.profileConfig(this.providerID, {
      baseURL: document.getElementById("rg-ai-url").value,
      model: document.getElementById("rg-ai-model").value,
      summaryDetail: document.getElementById("rg-ai-summary-detail").value,
      maxChars: Number(document.getElementById("rg-ai-max-chars").value),
      timeoutSeconds: Number(document.getElementById("rg-ai-timeout").value),
      maxTokens: Number(document.getElementById("rg-ai-max-tokens").value),
    });
  },
  setAIBusy(value) {
    this.aiBusy = value;
    for (const el of document.querySelectorAll("#rg-ai-providers button, #rg-ai-models button")) el.disabled = value;
    for (const id of ["rg-ai-save-only", "rg-ai-save", "rg-ai-test", "rg-ai-clear-key", "rg-ai-reset", "rg-ai-url", "rg-ai-model", "rg-ai-summary-detail", "rg-ai-key", "rg-ai-max-chars", "rg-ai-timeout", "rg-ai-max-tokens"]) {
      document.getElementById(id).disabled = value;
    }
    document.getElementById("rg-ai-cancel").disabled = !value || !this.aiController;
    document.getElementById("rg-ai-cancel").hidden = !value || !this.aiController;
  },
  async saveAIConfig(activate = true) {
    if (this.aiBusy) return;
    let credentials, previousKey, endpoint, changedKey = false, committed = false;
    try {
      const config = this.inputConfig();
      endpoint = RGAI.endpointFor(config.baseURL);
      this.setAIBusy(true);
      const typed = document.getElementById("rg-ai-key").value.trim();
      if (typed) {
        credentials = this.credentials();
        previousKey = await credentials.getKey(endpoint);
        await credentials.setKey(endpoint, typed);
        changedKey = true;
      }
      this.store().saveConfig(config, this.providerID, activate);
      committed = true;
      this.unsaved = false;
      this.renderPlatforms(this.store().read());
      document.getElementById("rg-ai-key").value = "";
      try { await this.updateKeyStatus(); } catch (_) { this.status("已保存 AI 设置，密钥状态暂时无法读取。"); return; }
      this.status(activate ? "已保存 AI 设置。默认平台为 " + RGAI.providerFor(this.providerID).name + "。" : "已保存此平台，默认平台未切换。");
    } catch (e) {
      if (changedKey && !committed) {
        try { if (previousKey) await credentials.setKey(endpoint, previousKey); else await credentials.clearKey(endpoint); }
        catch (_) { this.status("保存失败，密钥回滚也未完成，请重新检查密钥配置。"); return; }
      }
      this.status(e instanceof RGAI.AIError ? e.message : "保存 AI 设置失败，请检查本机密钥存储和输入内容。");
    } finally { this.setAIBusy(false); }
  },
  async clearAIKey() {
    if (this.aiBusy) return;
    try {
      this.setAIBusy(true);
      await this.credentials().clearKey(RGAI.endpointFor(document.getElementById("rg-ai-url").value));
      document.getElementById("rg-ai-key").value = "";
      await this.updateKeyStatus(); this.status("已清除研矩保存的 API Key。");
    } catch (_) { this.status("无法清除密钥，请重试。"); }
    finally { this.setAIBusy(false); }
  },
  async clearAIConfig() {
    if (this.aiBusy) return;
    try {
      this.store().clearConfig(this.providerID);
      await this.loadAIConfig(this.providerID);
      this.status("已清空此平台配置。各地址的密钥仍保留，可单独清除；论文和笔记没有改动。");
    } catch (_) { this.status("无法清空 AI 配置，请重试。"); }
  },
  cancelAITest() { this.aiController?.abort(); },
  async testAI() {
    if (this.aiBusy) return;
    try {
      const config = this.inputConfig();
      this.aiController = new AbortController(); this.setAIBusy(true);
      this.status("正在测试连接，只发送简短测试句…");
      const key = document.getElementById("rg-ai-key").value.trim() || await this.credentials().getKey(RGAI.endpointFor(config.baseURL));
      await RGAI.testConnection(config, key, { signal: this.aiController.signal,
        fetchImpl: (...args) => window.fetch(...args) });
      this.status("连接成功。如需默认使用此服务，请保存为默认平台。");
    } catch (e) { this.status(e instanceof RGAI.AIError ? e.message : "连接测试失败，请检查设置后重试。"); }
    finally { this.aiController = null; this.setAIBusy(false); }
  },

  openMatrix() {
    this.launch("open");
  },

  openFields() {
    this.launch("openFields");
  },

  launch(action) {
    const error = document.getElementById("research-grid-preferences-error");
    error.textContent = "";
    try {
      Zotero.ProjectLitMatrix[action]();
    } catch (e) {
      Zotero.logError(e);
      error.textContent = "文献矩阵暂时无法打开，请关闭设置窗口后从工具菜单重试。";
    }
  },
};
