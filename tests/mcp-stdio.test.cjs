/* ResearchGrid MCP stdio tests. AGPL-3.0-or-later. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { createInterface } = require("node:readline");
const { setTimeout: delay } = require("node:timers/promises");

async function until(check) {
  for (let i = 0; i < 250; i++) {
    const result = await check();
    if (result) return result;
    await delay(10);
  }
  assert.fail("Timed out waiting for the mock bridge");
}
async function client(t) {
  const profile = await fs.mkdtemp(path.join(tmpdir(), "rg-stdio-测试 "));
  const dir = path.join(profile, "research-grid-mcp");
  const child = spawn(process.execPath, [path.resolve(__dirname, "../scripts/research-grid-mcp.cjs"), "--profile", profile]);
  const output = [], errors = [];
  const closed = new Promise(resolve => child.once("close", resolve));
  createInterface({ input: child.stdout }).on("line", line => output.push(JSON.parse(line)));
  child.stderr.on("data", chunk => errors.push(chunk.toString()));
  t.after(async () => {
    child.kill();
    await closed;
    await fs.rm(profile, { recursive: true, force: true });
    assert.equal(errors.join(""), "");
  });
  const raw = line => child.stdin.write(line + "\n");
  const send = (id, method, params) => raw(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  const call = (id, tool, args) => send(id, "tools/call", { name: "research_grid_" + tool, arguments: args });
  const next = () => until(() => output.shift());
  async function connect(session = randomUUID()) {
    await fs.mkdir(dir, { mode: 0o700, recursive: true });
    await fs.writeFile(path.join(dir, "session.json"), JSON.stringify({ session, version: "test" }));
    return session;
  }
  const files = async () => (await fs.readdir(dir)).filter(f => f !== "session.json");
  async function request() {
    const file = await until(async () => (await files()).find(f => /^req-.+\.json$/.test(f)));
    const pathname = path.join(dir, file);
    const data = JSON.parse(await fs.readFile(pathname, "utf8"));
    assert.match(data.id, /^[0-9a-f-]{36}$/);
    assert.equal(file, `req-${data.id}.json`);
    if (process.getuid) assert.equal((await fs.stat(pathname)).mode & 0o777, 0o600);
    assert.ok(data.expiresAt > Date.now() + 80000 && data.expiresAt <= Date.now() + 90000);
    await fs.unlink(pathname);
    return data;
  }
  async function respond(req, reply) {
    const response = path.join(dir, `res-${req.id}.json`);
    await fs.writeFile(response + ".tmp", JSON.stringify(reply));
    await fs.rename(response + ".tmp", response);
  }
  send(0, "initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "test", version: "1" }, capabilities: {} });
  const ready = await next();
  assert.equal(ready.result.protocolVersion, "2025-06-18");
  assert.equal(ready.result.capabilities.tools.listChanged, false);
  send(undefined, "notifications/initialized");
  return { profile, dir, send, call, next, raw, files, connect, request, respond };
}

test("MCP discovery and ping work without Zotero, notifications do not emit stdout", async t => {
  const c = await client(t);
  c.send(1, "ping");
  assert.deepEqual(await c.next(), { jsonrpc: "2.0", id: 1, result: {} });
  c.send("list", "tools/list");
  const { result: { tools } } = await c.next();
  assert.deepEqual(tools.map(tool => tool.name), ["search", "plan", "start", "status", "cancel"].map(x => "research_grid_" + x));
  assert.deepEqual(tools.map(tool => tool.annotations.readOnlyHint), [true, true, false, true, false]);
  assert.equal(tools[2].annotations.openWorldHint, true);
  c.call(2, "search");
  const unavailable = await c.next();
  assert.equal(unavailable.result.isError, true);
  assert.ok(!JSON.stringify(unavailable).includes(c.profile));
  assert.deepEqual(await fs.readdir(c.profile), []);
});

test("MCP rejects unexpected parameters, invalid plans and unconfirmed starts without writing any requests", async t => {
  const c = await client(t);
  await c.connect();
  c.raw("{");
  assert.equal((await c.next()).error.code, -32700);
  c.send("x", "invalid");
  assert.equal((await c.next()).error.code, -32601);
  c.call(0, "unknown");
  assert.equal((await c.next()).error.code, -32602);
  const plan = { projectId: "user:collection:ABCD", action: "fill", columns: [{ label: "结论" }] };
  for (const [tool, args] of [
    ["start", { planId: "id", confirm: false }], ["start", { planId: "id" }], ["start", { planId: "id", confirm: "true" }],
    ["plan", { ...plan, apiKey: "should-never-appear" }], ["plan", { ...plan, columns: [{ label: "x", extra: "y" }] }],
    ["plan", { ...plan, provider: "unknown" }], ["plan", { ...plan, columns: [] }], ["plan", { ...plan, limit: 1001 }], ["plan", { ...plan, recursive: "true" }],
    ["status", null], ["cancel", { jobId: " " }], ["search", { limit: 1.2 }],
  ]) {
    c.call(12, tool, args);
    const reply = await c.next();
    assert.equal(reply.result.isError, true);
    assert.ok(!JSON.stringify(reply).includes("should-never-appear"));
  }
  assert.deepEqual(await c.files(), []);
});

test("five stdio tools relay exact inputs and rotated sessions, propagate safe failures and clean up", async t => {
  const c = await client(t);
  for (const [tool, args] of [
    ["search", { query: "人机 / 乘客", limit: 10 }],
    ["plan", { projectId: "user:collection:ABCD", columns: [{ label: "结论", requirement: "保留数值\n注明方向" }],
      action: "fill", provider: "deepseek", model: "example-model", limit: 1000, recursive: false, source: "indexed", detail: "detailed" }],
    ["plan", { projectId: "user:collection:ABCD", columns: [{ label: "结果" }], action: "configure" }],
    ["start", { planId: "plan1", confirm: true }], ["status"], ["cancel", { jobId: "job1" }],
  ]) {
    const session = await c.connect();
    c.call(tool, tool, args);
    const request = await c.request();
    assert.equal(request.method, tool);
    assert.equal(request.session, session);
    assert.deepEqual(request.params, args || {});
    const result = { message: "成功", jobId: "中文 1" };
    await c.respond(request, tool === "cancel" ? { ok: false, error: "已经结束" } : { ok: true, result });
    const reply = await c.next();
    assert.equal(reply.id, tool);
    assert.ok(!JSON.stringify(reply).includes(session));
    if (tool === "cancel") {
      assert.equal(reply.result.isError, true);
      assert.equal(reply.result.content[0].text, "已经结束");
    } else assert.deepEqual(JSON.parse(reply.result.content[0].text), result);
    assert.deepEqual(await c.files(), []);
  }
});

test("a stalled plan does not block ping, and cancellation retracts an unread request", async t => {
  const c = await client(t);
  await c.connect();
  c.call(2, "plan", { projectId: "id1", action: "configure", columns: [{ label: "文献" }] });
  await until(async () => (await c.files()).some(f => f.endsWith(".json")));
  c.send(3, "ping");
  assert.equal((await c.next()).id, 3);
  c.send(undefined, "notifications/cancelled", { requestId: 2 });
  await until(async () => !(await c.files()).length);
  c.send(4, "ping");
  assert.equal((await c.next()).id, 4);
});

test("stdio rejects public IPC directories and does not echo the session token", { skip: !process.getuid }, async t => {
  const c = await client(t);
  const session = await c.connect();
  await fs.chmod(c.dir, 0o755);
  c.call(1, "search");
  assert.match((await c.next()).result.content[0].text, /0700/);
  assert.deepEqual(await c.files(), []);
  await fs.chmod(c.dir, 0o700);
  c.call(2, "search");
  await c.respond(await c.request(), { ok: false, error: "reflected " + session });
  const reply = await c.next();
  assert.equal(reply.result.isError, true);
  assert.ok(!JSON.stringify(reply).includes(session));
});
