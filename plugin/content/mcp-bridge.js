/* Local ResearchGrid MCP mailbox. AGPL-3.0-or-later. */
var RGMCPBridge = (function () {
  "use strict";
  const UUID = "[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}";
  const envelope = new RegExp("^(req|res|tmp)-(" + UUID + ")\\.(json|tmp)$", "i");
  const methods = new Set(["search", "plan", "start", "status", "cancel"]);
  const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const invalidReply = { ok: false, error: "研矩无法完成此操作，请检查设置和任务状态。" };

  return class RGMCPBridge {
    constructor({ io, paths, profile, uuid, version, setTimeout, clearTimeout, dispatch, stopJobs, isSymlink }) {
      this.io = io;
      this.paths = paths;
      this.dir = paths.join(profile, "research-grid-mcp");
      this.uuid = uuid;
      this.version = version;
      this.defer = setTimeout;
      this.clear = clearTimeout;
      this.dispatch = dispatch;
      this.stopJobs = stopJobs;
      this.isSymlink = isSymlink;
      this.enabled = false;
      this.epoch = 0;
      this.seen = new Set();
    }

    file(name) { return this.paths.join(this.dir, name); }
    async checkDir() {
      const stat = await this.io.stat(this.dir);
      if (this.isSymlink(this.dir) || stat.type !== "directory" || !Number.isInteger(stat.permissions)
          || (stat.permissions & 0o777) !== 0o700) throw new Error("研矩通信目录必须是权限为 0700 的独立目录。");
    }
    async marker() {
      const path = this.file("enabled");
      if (!await this.io.exists(path)) return false;
      const stat = await this.io.stat(path);
      if (this.isSymlink(path) || stat.type !== "regular" || (stat.permissions & 0o022)) {
        throw new Error("研矩本地连接标记无效。");
      }
      return true;
    }
    async publish(name, value, epoch) {
      const temp = this.file("tmp-" + this.uuid() + ".tmp");
      await this.io.writeUTF8(temp, JSON.stringify(value), { mode: "create" });
      try {
        await this.io.setPermissions(temp, 0o600);
        if (epoch === this.epoch) await this.io.move(temp, this.file(name), { noOverwrite: true });
      } finally {
        await this.io.remove(temp, { ignoreAbsent: true });
      }
    }

    async init() { await this.configure(null); }
    async setEnabled(value) { await this.configure(!!value); }
    async configure(enable) {
      if (enable === false) this.stop();
      if (this.enabled) return;
      const epoch = ++this.epoch;
      if (!await this.io.exists(this.dir)) {
        if (!enable) return;
        await this.io.makeDirectory(this.dir, { permissions: 0o700, ignoreExisting: false });
      }
      await this.checkDir();
      const marked = await this.marker();
      if (epoch !== this.epoch || (!marked && enable === null)) return;
      if (enable === false) await this.io.remove(this.file("enabled"), { ignoreAbsent: true });
      await this.io.remove(this.file("session.json"), { ignoreAbsent: true });
      if (enable === false || epoch !== this.epoch) return;
      if (!marked) await this.publish("enabled", true, epoch);
      const session = this.uuid();
      await this.publish("session.json", { session, version: this.version }, epoch);
      if (epoch !== this.epoch) return;
      this.enabled = true;
      this.session = session;
      this.schedule(epoch);
    }
    stop() {
      ++this.epoch;
      if (this.timer != null) this.clear(this.timer);
      this.timer = null;
      const running = this.enabled;
      this.enabled = false;
      this.session = null;
      this.seen.clear();
      if (running) this.stopJobs();
    }
    async shutdown() {
      const active = this.enabled;
      this.stop();
      if (!active) return;
      const epoch = this.epoch;
      try {
        await this.checkDir();
        if (epoch === this.epoch) await this.io.remove(this.file("session.json"), { ignoreAbsent: true });
      } catch (_) { /* Profile IO can be unavailable during application exit. */ }
    }
    schedule(epoch) {
      if (epoch === this.epoch) this.timer = this.defer(() => this.poll(epoch), 650);
    }
    async poll(epoch) {
      if (epoch !== this.epoch) return;
      try {
        await this.checkDir();
        if (!await this.marker()) throw new Error();
        const files = await this.io.getChildren(this.dir);
        for (const path of files) {
          if (epoch !== this.epoch) return;
          const match = envelope.exec(this.paths.filename(path));
          if (!match) continue;
          try {
            const stat = await this.io.stat(path);
            if (stat.type !== "regular" || this.isSymlink(path)) continue;
            const [, kind, id, ext] = match;
            if (kind === "req" && ext === "json") await this.consume(path, stat, id, epoch);
            else if (Date.now() - stat.lastModified > 120000) await this.io.remove(path);
          } catch (_) { /* The client can cancel and remove its files at any time. */ }
        }
      } catch (_) {
        if (epoch === this.epoch) await this.shutdown();
        return;
      }
      this.schedule(epoch);
    }
    async consume(path, stat, id, epoch) {
      if (epoch !== this.epoch) return;
      let req;
      if (stat.size > 0 && stat.size <= 1024 * 1024 && (stat.permissions & 0o077) === 0) {
        try { req = JSON.parse(await this.io.readUTF8(path)); }
        catch (_) { /* Discard malformed requests. */ }
      }
      // Claim before dispatch. If the sender has already cancelled, remove rejects.
      await this.io.remove(path, { ignoreAbsent: false });
      const now = Date.now();
      if (epoch !== this.epoch || !isObject(req) || req.session !== this.session || req.id !== id
          || !Number.isSafeInteger(req.expiresAt) || req.expiresAt <= now || req.expiresAt > now + 120000
          || !methods.has(req.method) || !isObject(req.params) || this.seen.has(id)) return;
      this.seen.add(id);
      let reply = invalidReply;
      try {
        const value = await this.dispatch(req.method, req.params);
        if (value?.ok === true && isObject(value.result)) reply = { ok: true, result: value.result };
        else if (value?.ok === false && typeof value.error === "string") reply = { ok: false, error: value.error };
      } catch (_) { /* Never return internal exception messages or provider responses. */ }
      if (epoch !== this.epoch) return;
      await this.checkDir();
      if (epoch === this.epoch) await this.publish("res-" + id + ".json", reply, epoch);
    }
  };
})();
if (typeof module !== "undefined" && module.exports) module.exports = RGMCPBridge;
