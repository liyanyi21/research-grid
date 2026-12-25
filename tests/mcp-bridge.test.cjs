/* ResearchGrid MCP mailbox tests. AGPL-3.0-or-later. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const path = require("node:path").posix;
const Bridge = require("../plugin/content/mcp-bridge.js");

const profile = "/test/profile";
const dir = path.join(profile, "research-grid-mcp");
const file = name => path.join(dir, name);
function fixture(dispatch) {
  const files = new Map(), timers = new Map(), calls = [], reads = [];
  const stats = name => files.get(file(name));
  const value = name => JSON.parse(stats(name).text);
  const put = (name, text = "", extra = {}) => files.set(file(name), {
    type: "regular", size: Buffer.byteLength(text), lastModified: Date.now(), permissions: 0o600, text, ...extra,
  });
  function precreate() {
    put("", "", { type: "directory", permissions: 0o700 });
    put("enabled", "", { permissions: 0o644 });
  }
  let stopped = 0;
  const io = {
    async exists(p) { return files.has(p); },
    async stat(p) { if (!files.has(p)) throw new Error("missing"); return files.get(p); },
    async getChildren(p) { return [...files.keys()].filter(child => path.dirname(child) === p); },
    async makeDirectory(p, { permissions, ignoreExisting }) {
      assert.equal(p, dir); assert.equal(ignoreExisting, false);
      put("", "", { type: "directory", permissions });
    },
    async remove(p, { ignoreAbsent = true } = {}) {
      if (!files.delete(p) && !ignoreAbsent) throw new Error("already removed");
    },
    async writeUTF8(p, text, { mode }) {
      assert.equal(mode, "create"); assert.ok(!files.has(p));
      assert.match(path.basename(p), /^tmp-.*\.tmp$/);
      put(path.basename(p), text, { permissions: 0o644 });
    },
    async setPermissions(p, n) { files.get(p).permissions = n; },
    async move(from, to, { noOverwrite }) {
      assert.equal(noOverwrite, true);
      if (files.has(to)) throw new Error("already exists");
      assert.equal(files.get(from).permissions, 0o600);
      files.set(to, files.get(from)); files.delete(from);
    },
    async readUTF8(p) { reads.push(p); return files.get(p).text; },
  };
  const bridge = new Bridge({
    io, paths: { join: path.join, filename: path.basename }, profile, uuid: randomUUID, version: "test",
    isSymlink: p => !!files.get(p)?.symlink,
    setTimeout(fn, ms) { assert.equal(ms, 650); timers.set(fn, fn); return fn; },
    clearTimeout(id) { timers.delete(id); },
    stopJobs() { stopped++; },
    async dispatch(method, params) {
      calls.push([method, params]);
      return dispatch ? dispatch(method, params) : { ok: true, result: { count: 2 } };
    },
  });
  async function tick() {
    assert.equal(timers.size, 1);
    const [callback] = timers.keys(); timers.delete(callback);
    await callback();
  }
  function send(overrides = {}, options = {}, id = randomUUID()) {
    put("req-" + id + ".json", JSON.stringify({
      session: value("session.json").session, id, method: "search", params: { query: "驾驶" },
      expiresAt: Date.now() + 90000, ...overrides,
    }), options);
    return "res-" + id + ".json";
  }
  return { bridge, io, files, stats, value, calls, timers, put, reads, precreate, tick, send, stopped: () => stopped };
}

test("opt-in marker controls startup and session rotation; shutdown retains opt-in, disabling removes it", async () => {
  const f = fixture();
  await f.bridge.init();
  assert.equal(f.bridge.enabled, false);
  assert.equal(f.files.size, 0);
  assert.equal(f.timers.size, 0);
  await f.bridge.setEnabled(true);
  assert.equal(f.stats("").permissions, 0o700);
  assert.equal(f.stats("enabled").permissions, 0o600);
  const first = f.value("session.json");
  assert.equal(first.version, "test");
  assert.equal(f.bridge.enabled, true);
  await f.bridge.shutdown();
  assert.equal(f.stopped(), 1);
  assert.equal(f.timers.size, 0);
  assert.ok(f.stats("enabled"));
  assert.ok(!f.stats("session.json"));
  await f.bridge.init();
  assert.notEqual(f.value("session.json").session, first.session);
  await f.bridge.setEnabled(false);
  assert.equal(f.stopped(), 2);
  assert.ok(!f.stats("enabled"));
  assert.ok(!f.stats("session.json"));
  assert.equal(f.timers.size, 0);
});

test("pre-existing opt-in, all methods, private atomic replies and duplicate rejection", async () => {
  const f = fixture();
  f.precreate();
  await f.bridge.init();
  const methods = ["search", "plan", "start", "status", "cancel"];
  const id = randomUUID();
  const names = methods.map((method, i) => f.send({ method }, {}, i ? undefined : id));
  await f.tick();
  assert.deepEqual(f.calls, methods.map(method => [method, { query: "驾驶" }]));
  for (const name of names) {
    assert.deepEqual(f.value(name), { ok: true, result: { count: 2 } });
    assert.equal(f.stats(name).permissions, 0o600);
  }
  f.files.delete(file(names[0]));
  f.send({}, {}, id);
  await f.tick();
  assert.equal(f.calls.length, methods.length);
  assert.ok(!f.stats(names[0]));
  assert.ok(![...f.files.keys()].some(p => /\/(req|tmp)-/.test(p)));
});

test("reject stale, oversize, malformed, spoofed, unknown and untrusted requests, clean only mailbox leftovers", async () => {
  const f = fixture();
  await f.bridge.setEnabled(true);
  for (const change of [
    { session: randomUUID() }, { id: randomUUID() }, { expiresAt: Date.now() - 1 },
    { expiresAt: Date.now() + 3600000 }, { method: "constructor" }, { params: [] }, { params: null },
  ]) f.send(change);
  f.send({}, { size: 1048577 });
  f.send({}, { permissions: 0o666 });
  f.send({}, { symlink: true });
  f.put("req-" + randomUUID() + ".json", "{");
  f.put("req-wrong.json", "malformed");
  const stale = "res-" + randomUUID() + ".json";
  const temp = "req-" + randomUUID() + ".tmp";
  for (const name of [stale, temp, "unrelated.txt"]) f.put(name, "", { lastModified: Date.now() - 150000 });
  await f.tick();
  assert.equal(f.calls.length, 0);
  assert.equal(f.reads.length, 8);
  assert.ok(!f.stats(stale));
  assert.ok(!f.stats(temp));
  assert.ok(f.stats("unrelated.txt"));
  f.send();
  await f.tick();
  assert.equal(f.calls.length, 1);
});

test("dispatch errors never expose exception details, explicit safe errors are forwarded", async () => {
  const f = fixture(method => {
    if (method === "start") throw new Error("private provider message");
    return { ok: false, error: "计划过期", internal: "private" };
  });
  await f.bridge.setEnabled(true);
  const failed = f.send({ method: "start" }), safe = f.send();
  await f.tick();
  assert.equal(f.value(failed).ok, false);
  assert.doesNotMatch(f.stats(failed).text, /private/);
  assert.deepEqual(f.value(safe), { ok: false, error: "计划过期" });
});

test("unsafe directory or marker cannot activate; missing marker while running cancels jobs", async () => {
  for (const [name, extra] of [["", { permissions: 0o755 }], ["", { symlink: true }], ["enabled", { symlink: true }]]) {
    const f = fixture(); f.precreate(); Object.assign(f.stats(name), extra);
    await assert.rejects(f.bridge.init());
    assert.equal(f.timers.size, 0);
    assert.ok(!f.stats("session.json"));
  }
  const f = fixture();
  await f.bridge.setEnabled(true);
  f.send({ method: "start" });
  f.files.delete(file("enabled"));
  await f.tick();
  assert.equal(f.calls.length, 0);
  assert.equal(f.stopped(), 1);
  assert.equal(f.timers.size, 0);
});

test("shutdown while dispatch is pending suppresses late writes, queued commands and timer reactivation", async () => {
  const started = Promise.withResolvers();
  const finished = Promise.withResolvers();
  const f = fixture(() => { started.resolve(); return finished.promise; });
  await f.bridge.setEnabled(true);
  const reply = f.send();
  f.send();
  const tick = f.tick();
  await started.promise;
  await f.bridge.shutdown();
  finished.resolve({ ok: true, result: {} });
  await tick;
  assert.equal(f.calls.length, 1);
  assert.equal(f.timers.size, 0);
  assert.ok(!f.stats(reply));
  await f.bridge.init();
  await f.tick();
  assert.equal(f.calls.length, 1);
});
