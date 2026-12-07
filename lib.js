// Neckrez GitHub Action: create a server for the length of a job, delete it at the end.
// No dependencies: it talks to the runner through the documented environment files
// (GITHUB_OUTPUT, GITHUB_STATE) and workflow commands on stdout.
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");

const VERSION = "1.0.0";
const DEFAULT_URL = "https://neckrez.tech";

let write = (s) => process.stdout.write(s);
/** For tests: send log lines and workflow commands somewhere else. */
function setWriter(fn) { write = fn; }

function input(name, env = process.env, fallback = "") {
  const v = env["INPUT_" + name.replace(/ /g, "_").toUpperCase()];
  return v === undefined || v.trim() === "" ? fallback : v.trim();
}

function bool(name, env, fallback) {
  const v = input(name, env, fallback ? "true" : "false").toLowerCase();
  if (["true", "yes", "1", "on"].includes(v)) return true;
  if (["false", "no", "0", "off"].includes(v)) return false;
  throw new Error(`input ${name} must be true or false, got '${v}'`);
}

function appendFile(envName, key, value, env = process.env) {
  const file = env[envName];
  const val = String(value ?? "");
  if (!file) {
    // Outside Actions (local runs): print instead.
    write(`${envName} ${key}=${val}\n`);
    return;
  }
  const delim = "ghadelim_" + crypto.randomBytes(8).toString("hex");
  fs.appendFileSync(file, `${key}<<${delim}\n${val}\n${delim}\n`);
}

const setOutput = (k, v, env) => appendFile("GITHUB_OUTPUT", k, v, env);
const saveState = (k, v, env) => appendFile("GITHUB_STATE", k, v, env);
const mask = (v) => v && write(`::add-mask::${v}\n`);
const log = (m) => write(m + "\n");
const warn = (m) => write(`::warning::${m}\n`);

function randomPassword() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = crypto.randomBytes(24);
  let out = "";
  for (const b of bytes) out += alphabet[b % alphabet.length];
  return out + "-9a"; // always has a digit, a lower-case letter and a symbol
}

class Api {
  constructor({ key, url, fetchFn, sleep }) {
    this.key = key;
    this.url = (url || DEFAULT_URL).replace(/\/+$/, "");
    this.fetch = fetchFn || globalThis.fetch;
    this.sleep = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async call(method, path, body, auth = true) {
    const headers = { Accept: "application/json", "User-Agent": `neckrez-action/${VERSION}` };
    if (auth) headers.Authorization = `Bearer ${this.key}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await this.fetch(this.url + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      } catch (e) {
        if (attempt < 3) { await this.sleep(2000 * (attempt + 1)); continue; }
        throw new Error(`cannot reach ${this.url}: ${e.message}`);
      }
      const text = await res.text();
      let data = {};
      try { data = text ? JSON.parse(text) : {}; } catch { data = { detail: text.slice(0, 300) }; }
      if (res.ok) return data;
      if ([429, 502, 503, 504].includes(res.status) && attempt < 3) {
        await this.sleep(2 ** (attempt + 1) * 1000);
        continue;
      }
      const detail = Array.isArray(data.detail) ? data.detail.map((d) => d.msg || d).join("; ") : data.detail || text;
      const scope = res.headers.get("X-Required-Scope");
      const hint = {
        401: "the api-key input is missing, wrong, expired or revoked",
        402: "the Neckrez balance does not cover the first hour: top up at https://neckrez.tech/dashboard/billing",
        403: scope ? `the API key needs the '${scope}' permission` : "forbidden",
      }[res.status];
      const err = new Error(`${method} ${path}: ${res.status} ${detail}${hint ? ` (${hint})` : ""}`);
      err.status = res.status;
      throw err;
    }
  }
}

async function matchVersion(api, provider, osId, wanted) {
  if (!osId || !wanted) return wanted;
  const meta = await api.call("GET", "/api/meta", undefined, false);
  const image = (meta.os_images || []).find((i) => i.id === osId && i.provider === provider);
  if (!image) return wanted;
  if (image.versions.includes(wanted)) return wanted;
  const hit = image.versions.find((v) => v.toLowerCase().includes(wanted.toLowerCase()));
  if (!hit) throw new Error(`no ${osId} version matching '${wanted}' on ${provider}; available: ${image.versions.join(", ")}`);
  return hit;
}

function waitPort(host, port, deadline, sleep, connect = net.connect) {
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      const sock = connect({ host, port, timeout: 5000 });
      const retry = () => {
        sock.destroy();
        if (Date.now() >= deadline) return reject(new Error(`port ${port} on ${host} did not open in time`));
        sleep(3000).then(tryOnce);
      };
      sock.once("connect", () => { sock.destroy(); resolve(); });
      sock.once("timeout", retry);
      sock.once("error", retry);
    };
    tryOnce();
  });
}

function defaultName(env) {
  const repo = (env.GITHUB_REPOSITORY || "local/ci").split("/").pop();
  const run = env.GITHUB_RUN_ID || String(Date.now());
  const attempt = env.GITHUB_RUN_ATTEMPT && env.GITHUB_RUN_ATTEMPT !== "1" ? `-${env.GITHUB_RUN_ATTEMPT}` : "";
  return `ci-${repo}-${run}${attempt}`.toLowerCase().replace(/[^a-z0-9._-]/g, "-").slice(0, 63);
}

async function create(api, env, deps = {}) {
  const provider = input("provider", env, "vultr");
  const osId = input("os", env, "ubuntu");
  const sshKey = input("ssh-public-key", env);
  const wait = bool("wait", env, true);
  const waitSsh = bool("wait-for-ssh", env, true);
  const timeoutMin = Number(input("timeout-minutes", env, "15"));
  if (!Number.isFinite(timeoutMin) || timeoutMin <= 0) throw new Error("timeout-minutes must be a positive number");

  let password = input("root-password", env);
  let generated = false;
  if (!password && !sshKey) { password = randomPassword(); generated = true; }
  mask(password);

  let cloudInit = input("cloud-init", env);
  const cloudInitFile = input("cloud-init-file", env);
  if (cloudInitFile) cloudInit = fs.readFileSync(cloudInitFile, "utf8");
  if (cloudInit && sshKey) {
    throw new Error("cloud-init replaces the Neckrez first-boot script, so ssh-public-key is not applied with it: put the key in your cloud-init (ssh_authorized_keys)");
  }

  const body = {
    name: input("name", env) || defaultName(env),
    plan_id: input("plan", env, "quark"),
    location_code: input("location", env, "AMS"),
    provider,
    os_id: osId,
    os_version: await matchVersion(api, provider, osId, input("os-version", env, "24.04")),
    app_id: input("app", env),
  };
  if (sshKey) body.ssh_key = sshKey;
  if (password) body.root_password = password;
  if (cloudInit) body.cloud_init = cloudInit;

  log(`Creating ${body.name}: ${body.plan_id} in ${body.location_code} on ${provider}`);
  let server = await api.call("POST", "/api/v1/servers", body);
  // Save the id first: the post step deletes the server even if anything below fails.
  saveState("server_id", server.id, env);
  saveState("delete_on_finish", bool("delete-on-finish", env, true) ? "true" : "false", env);

  const deadline = Date.now() + timeoutMin * 60_000;
  if (wait) {
    while (server.status !== "running") {
      if (Date.now() >= deadline) throw new Error(`server ${server.id} is still '${server.status}' after ${timeoutMin} minutes`);
      await api.sleep(5000);
      server = await api.call("GET", `/api/v1/servers/${encodeURIComponent(server.id)}`);
    }
    log(`Running: ${server.ip}`);
    if (waitSsh && server.ip) {
      await waitPort(server.ip, Number(input("ssh-port", env, "22")), deadline, api.sleep, deps.connect);
      log("SSH answers");
    }
  }

  setOutput("id", server.id, env);
  setOutput("name", server.name, env);
  setOutput("ip", server.ip || "", env);
  setOutput("ipv6", server.ipv6 || "", env);
  setOutput("login", server.login || "root", env);
  setOutput("status", server.status, env);
  setOutput("password", generated || input("root-password", env) ? password : "", env);
  return server;
}

async function destroy(api, id) {
  try {
    await api.call("DELETE", `/api/v1/servers/${encodeURIComponent(id)}`);
    log(`Deleted server ${id}; billing stopped`);
  } catch (e) {
    if (e.status === 404) { log(`Server ${id} is already gone`); return; }
    throw e;
  }
}

async function main(env = process.env, deps = {}) {
  const key = input("api-key", env);
  if (!key) throw new Error("the api-key input is required: store a Neckrez API key as a repository secret and pass it in");
  mask(key);
  const api = new Api({ key, url: input("api-url", env, DEFAULT_URL), fetchFn: deps.fetch, sleep: deps.sleep });
  const action = input("action", env, "create");
  if (action === "create") return create(api, env, deps);
  if (action === "delete") {
    const id = input("server-id", env);
    if (!id) throw new Error("action: delete needs the server-id input");
    return destroy(api, id);
  }
  throw new Error(`unknown action '${action}': use create or delete`);
}

async function post(env = process.env, deps = {}) {
  const id = env.STATE_server_id;
  if (!id || env.STATE_delete_on_finish !== "true") return;
  const key = input("api-key", env);
  const api = new Api({ key, url: input("api-url", env, DEFAULT_URL), fetchFn: deps.fetch, sleep: deps.sleep });
  await destroy(api, id);
}

module.exports = { main, post, setWriter, input, defaultName, randomPassword, waitPort, matchVersion, Api, VERSION, warn };
