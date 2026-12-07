"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { main, post, defaultName, randomPassword, setWriter } = require("../lib.js");

const META = { os_images: [{ id: "ubuntu", provider: "vultr", versions: ["Ubuntu 24.04 LTS x64", "Ubuntu 22.04 LTS x64"] }] };

function setup(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nkz-"));
  const env = {
    GITHUB_OUTPUT: path.join(dir, "out"), GITHUB_STATE: path.join(dir, "state"),
    GITHUB_REPOSITORY: "acme/Web App", GITHUB_RUN_ID: "42", "INPUT_API-KEY": "nek_k", ...extra,
  };
  const calls = [];
  const servers = new Map();
  let polls = 0;
  const fetch = async (url, init) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method, path: u.pathname, body, auth: init.headers.Authorization });
    const json = (s, b) => new Response(JSON.stringify(b), { status: s });
    if (u.pathname === "/api/meta") return json(200, META);
    if (init.method === "POST") {
      if (body.plan_id === "broke") return json(402, { detail: "Not enough balance" });
      const s = { id: "srv1", name: body.name, status: "installing", ip: "" };
      servers.set(s.id, s);
      return json(200, s);
    }
    const id = u.pathname.split("/").pop();
    if (init.method === "GET") {
      polls++;
      const s = servers.get(id);
      if (polls >= 2) Object.assign(s, { status: "running", ip: "203.0.113.9", login: "root" });
      return json(200, s);
    }
    if (init.method === "DELETE") return servers.delete(id) ? json(200, { ok: true }) : json(404, { detail: "Server not found" });
    return json(404, {});
  };
  const sleeps = [];
  const connect = () => { const e = new EventEmitter(); e.destroy = () => {}; setImmediate(() => e.emit("connect")); return e; };
  const read = (f) => {
    const out = {};
    if (!fs.existsSync(env[f])) return out;
    const re = /^(\w+)<<(\S+)\n([\s\S]*?)\n\2$/gm;
    for (const m of fs.readFileSync(env[f], "utf8").matchAll(re)) out[m[1]] = m[3];
    return out;
  };
  return { env, calls, servers, deps: { fetch, sleep: async (ms) => sleeps.push(ms), connect }, read, sleeps };
}

function quiet(fn) {
  const lines = [];
  setWriter((s) => lines.push(String(s)));
  return fn().then((r) => ({ r, lines }));
}

test("default name is safe and short", () => {
  assert.equal(defaultName({ GITHUB_REPOSITORY: "acme/Web App", GITHUB_RUN_ID: "42" }), "ci-web-app-42");
  assert.equal(defaultName({ GITHUB_REPOSITORY: "a/b", GITHUB_RUN_ID: "1", GITHUB_RUN_ATTEMPT: "2" }), "ci-b-1-2");
  assert.ok(defaultName({ GITHUB_REPOSITORY: "a/" + "x".repeat(100), GITHUB_RUN_ID: "1" }).length <= 63);
});

test("random password meets the API rules", () => {
  const p = randomPassword();
  assert.ok(p.length >= 12 && p.length <= 72 && !p.includes(" "));
  assert.match(p, /\d/);
});

test("create: waits, saves state before waiting, sets outputs, masks password", async () => {
  const t = setup();
  const { lines } = await quiet(() => main(t.env, t.deps));
  const out = t.read("GITHUB_OUTPUT");
  const state = t.read("GITHUB_STATE");
  assert.equal(state.server_id, "srv1");
  assert.equal(state.delete_on_finish, "true");
  assert.equal(out.id, "srv1");
  assert.equal(out.ip, "203.0.113.9");
  assert.equal(out.name, "ci-web-app-42");
  assert.equal(out.status, "running");
  const create = t.calls.find((c) => c.method === "POST");
  assert.equal(create.body.os_version, "Ubuntu 24.04 LTS x64");
  assert.equal(create.body.plan_id, "quark");
  assert.equal(create.body.root_password, out.password);
  assert.ok(lines.includes(`::add-mask::${out.password}\n`));
  assert.ok(lines.includes("::add-mask::nek_k\n"));
});

test("create with an SSH key sends no password and outputs none", async () => {
  const t = setup({ "INPUT_SSH-PUBLIC-KEY": "ssh-ed25519 AAAA ci", INPUT_PLAN: "ion", INPUT_LOCATION: "FRA" });
  await quiet(() => main(t.env, t.deps));
  const create = t.calls.find((c) => c.method === "POST");
  assert.equal(create.body.ssh_key, "ssh-ed25519 AAAA ci");
  assert.equal("root_password" in create.body, false);
  assert.equal(t.read("GITHUB_OUTPUT").password, "");
  assert.equal(create.body.location_code, "FRA");
});

test("ssh key together with cloud-init is refused before anything is created", async () => {
  const t = setup({ "INPUT_SSH-PUBLIC-KEY": "ssh-ed25519 AAAA", "INPUT_CLOUD-INIT": "#cloud-config\n" });
  await assert.rejects(quiet(() => main(t.env, t.deps)), /cloud-init/);
  assert.equal(t.calls.filter((c) => c.method === "POST").length, 0);
});

test("402 is explained", async () => {
  const t = setup({ INPUT_PLAN: "broke" });
  await assert.rejects(quiet(() => main(t.env, t.deps)), /top up/);
  assert.equal(t.read("GITHUB_STATE").server_id, undefined);
});

test("post step deletes the server; a second run is harmless", async () => {
  const t = setup();
  await quiet(() => main(t.env, t.deps));
  const env = { ...t.env, STATE_server_id: "srv1", STATE_delete_on_finish: "true" };
  await quiet(() => post(env, t.deps));
  assert.equal(t.servers.size, 0);
  const { lines } = await quiet(() => post(env, t.deps));
  assert.ok(lines.some((l) => l.includes("already gone")));
});

test("delete-on-finish false keeps the server", async () => {
  const t = setup({ "INPUT_DELETE-ON-FINISH": "false" });
  await quiet(() => main(t.env, t.deps));
  assert.equal(t.read("GITHUB_STATE").delete_on_finish, "false");
  await quiet(() => post({ ...t.env, STATE_server_id: "srv1", STATE_delete_on_finish: "false" }, t.deps));
  assert.equal(t.servers.size, 1);
});

test("action delete needs server-id", async () => {
  const t = setup({ INPUT_ACTION: "delete" });
  await assert.rejects(quiet(() => main(t.env, t.deps)), /server-id/);
});

test("missing api key", async () => {
  const t = setup({ "INPUT_API-KEY": "" });
  await assert.rejects(quiet(() => main(t.env, t.deps)), /api-key/);
});

test("bad boolean input", async () => {
  const t = setup({ INPUT_WAIT: "maybe" });
  await assert.rejects(quiet(() => main(t.env, t.deps)), /true or false/);
});
