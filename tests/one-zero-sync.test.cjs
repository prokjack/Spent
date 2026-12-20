/* eslint-disable @typescript-eslint/no-require-imports -- Node CommonJS regression harness. */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { EventEmitter } = require("node:events");
const { inspect } = require("node:util");
const ts = require("typescript");

const ROOT = path.resolve(__dirname, "..");
const DEP = path.join(ROOT, "node_modules/israeli-bank-scrapers");
const SECRET = {
  password: "fixture-password-private",
  otp: "fixture-otp-private",
  old: "fixture-saved-identity-private",
  identity: "fixture-new-identity-private",
  legacy: "fixture-legacy-otp-private",
  device: "fixture-device-private",
  context: "fixture-context-private",
  otpToken: "fixture-otp-token-private",
  access: "fixture-access-private",
  body: "fixture-response-body-private",
};
const baseCredentials = () => ({
  email: "fixture@example.invalid",
  password: SECRET.password,
  phoneNumber: "+972500000000",
});
const json = (body, status = 200, contentType = "application/json") => ({ body, status, contentType });
const session = "/v1/sessions/token";
const graphql = "/mobile-graph/graphql";

// Each harness has its own CommonJS cache, globals, OTP timers, and fake database.
// Only the HTTPS and persistence boundaries are replaced, not scraper methods.
function harness({ credentials = { ...baseCredentials(), idToken: SECRET.old }, respond, otp = "deliver" } = {}) {
  const requests = [];
  const output = [];
  const events = [];
  const inserted = [];
  const failures = [];
  const rows = new Map();
  const timers = new Map();
  const cache = new Map();
  let timerId = 0;
  let runId = 0;
  let genericScrape = { success: true, accounts: [{ accountNumber: "fixture-account", transactions: [] }] };
  let genericCalls = 0;
  let bridge;
  const rowKey = (workspace, provider) => `${workspace}:${provider}`;
  if (credentials) rows.set(rowKey(999, "oneZero"), {
    provider: "oneZero", credentials_encrypted: JSON.stringify(credentials),
    iv: "fixture-iv", auth_tag: "fixture-tag", requires_manual_two_factor: 0,
    createdAt: "2026-10-13", updatedAt: "2026-10-13",
  });

  const fakeDb = {
    prepare(sql) {
      return {
        get(workspace, provider) {
          if (sql.includes("COUNT(*)")) return { count: [...rows.keys()].filter((key) => key.startsWith(`${workspace}:`)).length };
          return rows.get(rowKey(workspace, provider));
        },
        all(workspace) { return [...rows.entries()].filter(([key]) => key.startsWith(`${workspace}:`)).map(([, row]) => ({ ...row })); },
        run(...args) {
          if (sql.startsWith("INSERT INTO bank_credentials")) {
            const [workspace, provider, encrypted, iv, authTag, flag] = args;
            const key = rowKey(workspace, provider);
            rows.set(key, { ...rows.get(key), provider, credentials_encrypted: encrypted, iv,
              auth_tag: authTag, requires_manual_two_factor: flag ?? rows.get(key)?.requires_manual_two_factor ?? 0,
              createdAt: "2026-10-13", updatedAt: "2026-10-13" });
          } else if (sql.startsWith("DELETE FROM bank_credentials")) {
            rows.delete(rowKey(args[0], args[1]));
          } else if (sql.startsWith("UPDATE bank_credentials SET requires_manual_two_factor")) {
            const row = rows.get(rowKey(args[1], args[2]));
            if (row) row.requires_manual_two_factor = args[0];
          } else {
            throw new Error("Unexpected fake database statement");
          }
        },
      };
    },
  };

  function defaultResponse(endpoint, payload) {
    switch (endpoint) {
      case "/v1/devices/token": return json({ resultData: { deviceToken: SECRET.device } });
      case "/v1/otp/prepare": return json({ resultData: { otpContext: SECRET.context } });
      case "/v1/otp/verify": return json({ resultData: { otpToken: SECRET.otpToken } });
      case "/v1/getIdToken": return json({ resultData: { idToken: SECRET.identity } });
      case session: return json({ resultData: { accessToken: SECRET.access } });
      case graphql:
        if (payload.variables?.portfolioId) return json({ data: { movements: {
          movements: [{ movementId: "fixture-movement", movementTimestamp: new Date().toISOString(),
            valueDate: new Date().toISOString().slice(0, 10), movementAmount: "42.50",
            movementCurrency: "ILS", creditDebit: "DEBIT", description: "Fixture merchant", runningBalance: "100" }],
          pagination: { cursor: null, hasMore: false },
        } } });
        return json({ data: { customer: [{ portfolios: [{ portfolioId: "fixture-portfolio", portfolioNum: "fixture-account", accounts: [{ accountId: "fixture-account-id" }] }] }] } });
      default: throw new Error(`Unexpected fixture endpoint ${endpoint}`);
    }
  }

  const fakeHttps = {
    request(url, options, callback) {
      const req = new EventEmitter();
      const endpoint = new URL(url).pathname;
      let body = "";
      let destroyed = false;
      req.write = (chunk) => { body += chunk.toString(); return true; };
      req.setTimeout = () => req;
      req.destroy = (error) => {
        destroyed = true;
        if (error) queueMicrotask(() => req.emit("error", error));
        return req;
      };
      req.end = (chunk) => {
        if (chunk) body += chunk.toString();
        const payload = JSON.parse(body || "{}");
        const request = { endpoint, host: new URL(url).host, payload,
          hasCertificate: typeof options.cert === "string" && typeof options.key === "string",
          verifiesServer: options.rejectUnauthorized !== false,
          contentLength: Number(options.headers?.["Content-Length"] ?? options.headers?.["content-length"]),
          actualLength: Buffer.byteLength(body, "utf8") };
        requests.push(request);
        queueMicrotask(() => {
          if (destroyed) return;
          const fixture = respond?.(endpoint, payload, requests) ?? defaultResponse(endpoint, payload);
          if (fixture.network) { req.emit("error", new Error(SECRET.body)); return; }
          if (fixture.timeout) {
            for (const [id, timer] of [...timers]) if (timer.ms === 60000) { timers.delete(id); timer.fn(); }
            return;
          }
          const res = new EventEmitter();
          res.statusCode = fixture.status ?? 200;
          res.headers = { "content-type": fixture.contentType ?? "application/json" };
          res.setEncoding = () => res;
          res.resume = () => res;
          res.destroy = () => res;
          callback(res);
          if (fixture.abort) { res.emit("aborted"); return; }
          if (fixture.responseError) { res.emit("error", new Error(SECRET.body)); return; }
          const text = typeof fixture.body === "string" ? fixture.body : JSON.stringify(fixture.body);
          res.emit("data", Buffer.from(text));
          res.emit("end");
        });
        return req;
      };
      return req;
    },
  };

  const forbiddenFetch = async () => { throw new Error("Unexpected fetch outside scoped HTTPS transport"); };
  const context = vm.createContext({
    Buffer, URL, URLSearchParams, Request, Response, Headers, AbortController,
    Error, TypeError, Promise, queueMicrotask,
    fetch: forbiddenFetch,
    console: Object.fromEntries(["log", "info", "warn", "error", "debug"].map((level) => [level, (...args) => output.push(inspect(args))])),
    setTimeout(fn, ms) { const id = ++timerId; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    setInterval() { throw new Error("Unexpected interval"); }, clearInterval() {},
    process: { env: { ...process.env, DEBUG: "" }, version: process.version, versions: process.versions, nextTick: process.nextTick },
  });
  const stubs = {
    "server-only": {},
    "next/server": { NextResponse: { json: (body, options) => Response.json(body, options) } },
    "@/server/db/index": { getDb: () => fakeDb },
    "@/server/lib/encryption": { encrypt: (value) => ({ encrypted: value, iv: "fixture-iv", authTag: "fixture-tag" }), decrypt: ({ encrypted }) => encrypted },
    "@/server/db/queries/settings": { getAppSettings: () => ({ monthsToSync: 3, aiProvider: null }) },
    "@/server/db/queries/workspaces": { getWorkspace: () => ({ id: 999, name: "Fixture workspace" }) },
    "@/server/lib/workspace-context": { getWorkspaceIdFromRequest: () => 999, listAllWorkspaceIds: () => [999] },
    "@/server/db/queries/sync-runs": { createSyncRun: () => ++runId, completeSyncRun() {}, failSyncRun: (_, message) => failures.push(message) },
    "@/server/db/queries/transactions": { insertTransactions: (workspace, transactions, provider) => {
      assert.equal(workspace, 999); assert.equal(provider, "oneZero"); inserted.push(...transactions);
      return { added: transactions.length, updated: 0 };
    }, getUncategorizedIdsByKind: () => [] },
    "@/server/lib/merchant-memory": {},
    "@/server/db/queries/categories": {},
    "@/server/db/queries/category-corrections": {},
    "@/server/ai/factory": { createAIProvider: () => null },
    "@/server/ai/ollama-manager": {},
    "@/server/scrapers": { scrapeBank: async () => { genericCalls++; return genericScrape; } },
  };

  function load(filename) {
    filename = path.resolve(filename);
    if (cache.has(filename)) return cache.get(filename).exports;
    const loadedModule = { exports: {} };
    cache.set(filename, loadedModule);
    const localRequire = createRequire(filename);
    function requireIsolated(name) {
      if (name === "https" || name === "node:https") return fakeHttps;
      if (Object.hasOwn(stubs, name)) return stubs[name];
      if (name === "israeli-bank-scrapers") {
        // Expose the package's real concrete scraper and definitions, avoiding
        // unrelated browser scrapers and their native/browser dependencies.
        return { ...load(path.join(DEP, "lib/definitions.js")),
          OneZeroScraper: load(path.join(DEP, "lib/scrapers/one-zero.js")).default };
      }
      let resolved;
      if (name.startsWith("@/")) resolved = path.join(ROOT, "src", name.slice(2)) + ".ts";
      else if (name.startsWith(".") && filename.endsWith(".ts")) {
        resolved = path.resolve(path.dirname(filename), name);
        if (!path.extname(resolved)) resolved += ".ts";
      } else resolved = localRequire.resolve(name);
      if (Object.hasOwn(stubs, alias(resolved))) return stubs[alias(resolved)];
      if (resolved.startsWith(path.join(ROOT, "src") + path.sep) || resolved.startsWith(DEP + path.sep)) return load(resolved);
      return localRequire(name);
    }
    let source = fs.readFileSync(filename, "utf8");
    if (filename.endsWith(".ts")) source = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: filename,
    }).outputText;
    const wrapper = vm.runInContext(`(function(exports, require, module, __filename, __dirname) {\n${source}\n})`, context, { filename });
    wrapper(loadedModule.exports, requireIsolated, loadedModule, filename, path.dirname(filename));
    return loadedModule.exports;
  }
  function alias(filename) { return "@/" + path.relative(path.join(ROOT, "src"), filename).replaceAll("\\", "/").replace(/\.ts$/, ""); }
  // Persistence and encryption are replaced before their modules can open the
  // production database. Credential query functions themselves stay real.
  stubs["../index"] = stubs["@/server/db/index"];
  stubs["../../lib/encryption"] = stubs["@/server/lib/encryption"];
  const credentialsApi = load(path.join(ROOT, "src/server/db/queries/bank-credentials.ts"));
  bridge = load(path.join(ROOT, "src/server/sync/otp-bridge.ts"));
  const orchestrator = load(path.join(ROOT, "src/server/sync/orchestrator.ts"));
  function send(event, data) {
    events.push({ event, ...data });
    if (event === "provider-2fa-needed") queueMicrotask(() => {
      assert.equal(bridge.hasPendingOtp(data.syncRunId), true);
      assert.equal(bridge.deliverOtp(data.syncRunId, 998, SECRET.otp).ok, false);
      if (otp === "cancel") bridge.cancelOtpRequest(data.syncRunId);
      else if (otp === "timeout") {
        for (const [id, timer] of [...timers]) if (timer.ms === 300000) { timers.delete(id); timer.fn(); }
      } else assert.equal(bridge.deliverOtp(data.syncRunId, 999, SECRET.otp).ok, true);
    });
  }
  function assertSafe(extra = []) {
    const publicText = inspect([output, events, failures, extra], { depth: null });
    for (const value of Object.values(SECRET)) assert.equal(publicText.includes(value), false, "Synthetic private value escaped the public boundary");
    assert.equal(context.fetch, forbiddenFetch, "Global fetch identity changed");
    for (const request of requests) {
      assert.equal(request.hasCertificate, true, "One Zero request missing client certificate");
      assert.equal(request.verifiesServer, true, "Server verification disabled");
      assert.equal(request.contentLength, request.actualLength, "Incorrect UTF-8 Content-Length");
      assert.ok(["identity.tfd-bank.com", "mobile.tfd-bank.com"].includes(request.host));
      assert.equal(request.endpoint.includes("//"), false);
    }
    assert.equal(timers.size, 0, "Request or OTP timer leaked");
    for (let id = 1; id <= runId; id++) {
      assert.equal(bridge.hasPendingOtp(id), false);
      assert.equal(bridge.deliverOtp(id, 999, SECRET.otp).ok, false);
    }
  }
  return {
    requests, events, inserted, failures, credentialsApi, bridge, load, context, assertSafe,
    credentials: () => credentialsApi.getBankCredentials(999, "oneZero"),
    sync: () => orchestrator.syncWorkspace(999, "oneZero", send),
    count: (endpoint) => requests.filter((request) => request.endpoint === endpoint).length,
    eventCount: (event) => events.filter((entry) => entry.event === event).length,
    genericCalls: () => genericCalls,
    setGeneric: (result) => { genericScrape = result; },
  };
}

function request(body, method = "POST") {
  return new Request("http://127.0.0.1:3000/api/fixture", { method, headers: { "content-type": "application/json", "x-workspace-id": "999" }, body: JSON.stringify(body) });
}
const params = () => ({ params: Promise.resolve({ provider: "oneZero" }) });
function providerResult(summary) { assert.equal(summary.providers.length, 1); return summary.providers[0]; }
function expectOtp(h, count) {
  assert.equal(h.eventCount("provider-2fa-needed"), count);
  assert.equal(h.eventCount("provider-2fa-submitted"), count);
}

for (const [name, fixture, expectedCode] of [
  ["JSON 401", json({ error: SECRET.body }, 401), "SESSION_REJECTED"],
  ["vendor JSON 401", json({ error: SECRET.body }, 401, "application/problem+json"), "SESSION_REJECTED"],
  ["HTML 401", json(`<html>${SECRET.body}</html>`, 401, "text/html"), "REQUEST_FAILED"],
  ["JSON 403", json({ error: SECRET.body }, 403), "REQUEST_FAILED"],
  ["missing access token", json({ resultData: { secret: SECRET.body } }), "REQUEST_FAILED"],
]) test(`Adapter classifies ${name} using typed session transport metadata`, async () => {
  const h = harness({ respond: (endpoint) => endpoint === session ? fixture : undefined });
  const adapter = h.load(path.join(ROOT, "src/server/scrapers/one-zero.ts"));
  const result = await adapter.scrapeOneZeroWithIdToken({
    email: "fixture@example.invalid", password: SECRET.password,
    idToken: SECRET.old, startDate: new Date(),
  });
  assert.equal(result.success, false);
  assert.equal(result.errorCode, expectedCode);
  assert.equal(result.idToken, undefined);
  assert.equal(h.requests.length, 1);
  h.assertSafe(result);
});

for (const [name, fixture] of [
  ["HTTP 403 HTML", json(`<html>${SECRET.body}</html>`, 403, "text/html")],
  ["network failure", { network: true }],
  ["HTTP 429 JSON", json({ error: SECRET.body }, 429)],
  ["HTTP 401 HTML", json(`<html>${SECRET.body}</html>`, 401, "text/html")],
  ["malformed JSON", json(`{${SECRET.body}`)],
  ["non-JSON success", json(`<html>${SECRET.body}</html>`, 200, "text/html")],
  ["missing access token", json({ resultData: { secret: SECRET.body } })],
  ["response abort", { abort: true }],
  ["response error", { responseError: true }],
  ["absolute deadline", { timeout: true }],
]) test(`Saved identity: ${name} cannot erase identity or initiate SMS`, async () => {
  const h = harness({ respond: (endpoint) => endpoint === session ? fixture : undefined });
  const summary = await h.sync();
  const result = providerResult(summary);
  assert.equal(result.ok, false);
  assert.equal(h.count(session), 1);
  assert.equal(h.requests.length, 1);
  expectOtp(h, 0);
  assert.equal(h.credentials().idToken === SECRET.old, true);
  assert.equal(result.errorMessage.includes("ErrorInvalidToken"), false);
  assert.ok(result.errorMessage.includes(session) || result.errorMessage === "One Zero could not complete authentication or retrieve account data.");
  if (fixture.status >= 400) assert.ok(result.errorMessage.includes(`HTTP ${fixture.status}`));
  h.assertSafe(summary);
});

for (const media of ["application/json", "application/problem+json; charset=utf-8"]) test(`Saved identity: ${media} HTTP 401 replaces identity once via SMS`, async () => {
  const h = harness({ credentials: { ...baseCredentials(), idToken: SECRET.old, otpLongTermToken: SECRET.legacy },
    respond: (endpoint, payload) => endpoint === session && payload.idToken === SECRET.old ? json({ error: SECRET.body }, 401, media) : undefined });
  const summary = await h.sync();
  assert.equal(providerResult(summary).ok, true);
  expectOtp(h, 1);
  assert.equal(h.count(session), 2);
  assert.equal(h.count("/v1/devices/token"), 1);
  assert.equal(h.count("/v1/getIdToken"), 1);
  assert.equal(h.credentials().idToken === SECRET.identity, true);
  assert.equal(Object.hasOwn(h.credentials(), "otpLongTermToken"), false);
  assert.equal(h.inserted.length, 1);
  assert.equal(h.inserted[0].accountNumber, "fixture-account");
  assert.equal(h.inserted[0].chargedAmount, -42.5);
  assert.equal(h.inserted[0].description, "Fixture merchant");
  assert.equal(h.inserted[0].status, "completed");
  assert.equal(h.inserted[0].originalCurrency, "ILS");
  h.assertSafe(summary);
});

for (const failingEndpoint of ["/v1/otp/prepare", session]) test(`Rejected identity: replacement failure at ${failingEndpoint} retains previous identity`, async () => {
  let sessions = 0;
  const h = harness({ credentials: { ...baseCredentials(), idToken: SECRET.old, otpLongTermToken: SECRET.legacy }, respond: (endpoint) => {
    if (endpoint === session && ++sessions === 1) return json({ error: SECRET.body }, 401);
    if (endpoint === failingEndpoint) return json({ error: SECRET.body }, 401);
  } });
  const summary = await h.sync();
  assert.equal(providerResult(summary).ok, false);
  assert.equal(h.count("/v1/devices/token"), 1);
  assert.equal(h.count(session), failingEndpoint === session ? 2 : 1);
  assert.equal(h.credentials().idToken === SECRET.old, true);
  assert.equal(h.credentials().otpLongTermToken === SECRET.legacy, true);
  expectOtp(h, failingEndpoint === session ? 1 : 0);
  h.assertSafe(summary);
});

test("Legacy-only login persists identity, removes OTP, and next sync uses only session login", async () => {
  const h = harness({ credentials: { ...baseCredentials(), otpLongTermToken: SECRET.legacy } });
  const first = await h.sync();
  assert.equal(providerResult(first).ok, true);
  expectOtp(h, 1);
  assert.equal(h.credentials().idToken === SECRET.identity, true);
  assert.equal(Object.hasOwn(h.credentials(), "otpLongTermToken"), false);
  const before = h.requests.length;
  const second = await h.sync();
  assert.equal(providerResult(second).ok, true);
  assert.deepEqual(h.requests.slice(before).map((entry) => entry.endpoint), [session, graphql, graphql]);
  expectOtp(h, 1);
  h.assertSafe([first, second]);
});

test("Successful session identity survives subsequent GraphQL error and is reused", async () => {
  let failData = true;
  const h = harness({ credentials: { ...baseCredentials(), otpLongTermToken: SECRET.legacy }, respond: (endpoint) => {
    if (endpoint === graphql && failData) return json({ errors: [{ message: SECRET.body }] });
  } });
  const first = await h.sync();
  assert.equal(providerResult(first).ok, false);
  assert.ok(providerResult(first).errorMessage.includes(graphql));
  assert.equal(h.credentials().idToken === SECRET.identity, true);
  assert.equal(Object.hasOwn(h.credentials(), "otpLongTermToken"), false);
  failData = false;
  const before = h.requests.length;
  const second = await h.sync();
  assert.equal(providerResult(second).ok, true);
  assert.deepEqual(h.requests.slice(before).map((entry) => entry.endpoint), [session, graphql, graphql]);
  expectOtp(h, 1);
  h.assertSafe([first, second]);
});

for (const endpoint of ["/v1/devices/token", "/v1/otp/prepare", "/v1/otp/verify", "/v1/getIdToken", session]) {
  test(`First login rejects missing expected token at ${endpoint} without persisting identity`, async () => {
    const h = harness({ credentials: baseCredentials(), respond: (current) => current === endpoint ? json({ resultData: { secret: SECRET.body } }) : undefined });
    const summary = await h.sync();
    const result = providerResult(summary);
    assert.equal(result.ok, false);
    assert.ok(result.errorMessage.includes(endpoint));
    assert.equal(result.errorMessage.includes("ErrorInvalidToken"), false);
    assert.equal(Object.hasOwn(h.credentials(), "idToken"), false);
    assert.equal(Object.hasOwn(h.credentials(), "otpLongTermToken"), false);
    h.assertSafe(summary);
  });
}

test("First-login credential HTTP 401 is a request failure, not another OTP loop", async () => {
  const h = harness({ credentials: baseCredentials(), respond: (endpoint) => endpoint === "/v1/getIdToken" ? json({ errorResponse: { type: "ErrorInvalidPassword", detail: SECRET.body } }, 401) : undefined });
  const summary = await h.sync();
  const result = providerResult(summary);
  assert.equal(result.ok, false);
  assert.match(result.errorMessage, /accepted the SMS code, then rejected the saved email and password, ErrorInvalidPassword/);
  expectOtp(h, 1);
  assert.equal(h.count("/v1/devices/token"), 1);
  assert.equal(h.count(session), 0);
  assert.equal(Object.hasOwn(h.credentials(), "idToken"), false);
  h.assertSafe(summary);
});

for (const otp of ["cancel", "timeout"]) test(`OTP ${otp} cleans up bridge and retains identity`, async () => {
  const h = harness({ otp, respond: (endpoint) => endpoint === session ? json({ error: SECRET.body }, 401) : undefined });
  const summary = await h.sync();
  const result = providerResult(summary);
  assert.equal(result.ok, false);
  assert.ok(result.errorMessage.includes(otp === "timeout" ? "Timed out waiting" : "cancelled"));
  assert.equal(h.credentials().idToken === SECRET.old, true);
  assert.equal(h.eventCount("provider-2fa-needed"), 1);
  assert.equal(h.eventCount("provider-2fa-submitted"), 0);
  assert.equal(h.count("/v1/otp/verify"), 0);
  h.assertSafe(summary);
});

test("Credential GET and metadata expose identity presence, never identity or OTP fields", async () => {
  const h = harness({ credentials: { ...baseCredentials(), idToken: SECRET.old, otpLongTermToken: SECRET.legacy } });
  const route = h.load(path.join(ROOT, "src/app/api/integrations/[provider]/route.ts"));
  const response = await route.GET(new Request("http://127.0.0.1/api/fixture"), params());
  const body = await response.json();
  assert.equal(body.hasTwoFactorToken, true);
  assert.equal(Object.hasOwn(body.credentials, "idToken"), false);
  assert.equal(Object.hasOwn(body.credentials, "otpLongTermToken"), false);
  assert.equal(h.credentialsApi.listBankCredentials(999)[0].hasTwoFactorToken, true);
  // Password is intentionally available to the local edit form; token leakage
  // is asserted separately from sync's broader public-output secrecy contract.
  assert.equal(JSON.stringify(body).includes(SECRET.old), false);
  assert.equal(JSON.stringify(body).includes(SECRET.legacy), false);
  h.credentialsApi.updateCredentialField(999, "oneZero", "idToken", null);
  const legacyOnly = await (await route.GET(new Request("http://127.0.0.1/api/fixture"), params())).json();
  assert.equal(legacyOnly.hasTwoFactorToken, false);
  assert.equal(h.credentialsApi.listBankCredentials(999)[0].hasTwoFactorToken, false);
  h.assertSafe();
});

for (const edit of ["blank password", "new password", "changed email", "changed phone"]) test(`Credential save: ${edit} honors server-owned account identity`, async () => {
  const h = harness({ credentials: { ...baseCredentials(), idToken: SECRET.old, otpLongTermToken: SECRET.legacy } });
  const route = h.load(path.join(ROOT, "src/app/api/setup/bank/route.ts"));
  const submitted = { ...baseCredentials(), idToken: "submitted-untrusted-identity", otpLongTermToken: "submitted-untrusted-otp" };
  if (edit === "blank password") submitted.password = " ";
  if (edit === "new password") submitted.password = "new-fixture-password";
  if (edit === "changed email") submitted.email = "other@example.invalid";
  if (edit === "changed phone") submitted.phoneNumber = "+972511111111";
  const response = await route.POST(request({ provider: "oneZero", credentials: submitted }));
  assert.equal(response.status, 200);
  const saved = h.credentials();
  assert.equal(saved.idToken === SECRET.old, !edit.startsWith("changed"));
  assert.equal(Object.hasOwn(saved, "idToken"), !edit.startsWith("changed"));
  assert.equal(Object.hasOwn(saved, "otpLongTermToken"), false);
  assert.equal(saved.password === SECRET.password, edit !== "new password");
  h.assertSafe(await response.json());
});

test("Fresh credential save discards user-submitted identity and OTP tokens", async () => {
  const h = harness({ credentials: null });
  const route = h.load(path.join(ROOT, "src/app/api/setup/bank/route.ts"));
  const response = await route.POST(request({ provider: "oneZero", credentials: { ...baseCredentials(), idToken: SECRET.old, otpLongTermToken: SECRET.legacy } }));
  assert.equal(response.status, 200);
  assert.equal(Object.hasOwn(h.credentials(), "idToken"), false);
  assert.equal(Object.hasOwn(h.credentials(), "otpLongTermToken"), false);
  h.assertSafe(await response.json());
});

test("Credential reset removes both token formats and next sync requests SMS", async () => {
  const h = harness({ credentials: { ...baseCredentials(), idToken: SECRET.old, otpLongTermToken: SECRET.legacy } });
  const route = h.load(path.join(ROOT, "src/app/api/integrations/[provider]/route.ts"));
  const response = await route.PATCH(request({ resetTwoFactorToken: true }, "PATCH"), params());
  assert.equal(response.status, 200);
  assert.equal(Object.hasOwn(h.credentials(), "idToken"), false);
  assert.equal(Object.hasOwn(h.credentials(), "otpLongTermToken"), false);
  assert.equal(h.credentialsApi.listBankCredentials(999)[0].hasTwoFactorToken, false);
  const summary = await h.sync();
  assert.equal(providerResult(summary).ok, true);
  expectOtp(h, 1);
  h.assertSafe([summary, await response.json()]);
});

test("Setup test reports pending without scraping or sending SMS", async () => {
  const h = harness();
  const route = h.load(path.join(ROOT, "src/app/api/setup/bank/test/route.ts"));
  const response = await route.POST(request({ provider: "oneZero" }));
  const body = await response.json();
  assert.equal(body.status, "pending");
  assert.equal(Object.hasOwn(body, "success"), false);
  assert.equal(body.message, "Credentials saved. Authentication pending. Run Sync & Categorize from the dashboard to verify the SMS code.");
  assert.equal(h.requests.length, 0);
  assert.equal(h.genericCalls(), 0);
  h.assertSafe(body);
});

test("Setup test reports failed when credentials are absent", async () => {
  const h = harness({ credentials: null });
  const route = h.load(path.join(ROOT, "src/app/api/setup/bank/test/route.ts"));
  const response = await route.POST(request({ provider: "oneZero" }));
  const body = await response.json();
  assert.equal(response.status, 400);
  assert.equal(body.status, "failed");
  assert.equal(Object.hasOwn(body, "success"), false);
  assert.equal(h.genericCalls(), 0);
  h.assertSafe(body);
});

for (const success of [true, false]) test(`Setup test preserves other-provider ${success ? "verified" : "failed"} semantics`, async () => {
  const h = harness();
  h.credentialsApi.saveBankCredentials(999, "hapoalim", { userCode: "fixture-user", password: SECRET.password });
  h.setGeneric(success ? { success: true, accounts: [{ accountNumber: "fixture-account", transactions: [] }] } : { success: false, accounts: [], errorMessage: "Fixture connection failure" });
  const route = h.load(path.join(ROOT, "src/app/api/setup/bank/test/route.ts"));
  const response = await route.POST(request({ provider: "hapoalim" }));
  const body = await response.json();
  assert.equal(body.status, success ? "verified" : "failed");
  assert.equal(Object.hasOwn(body, "success"), false);
  if (success) assert.equal(body.accountsFound, 1);
  assert.equal(h.genericCalls(), 1);
  assert.equal(h.requests.length, 0);
  h.assertSafe(body);
});

test("Legacy-only transport failure retains credentials without persisting an identity", async () => {
  const h = harness({ credentials: { ...baseCredentials(), otpLongTermToken: SECRET.legacy },
    respond: (endpoint) => endpoint === "/v1/devices/token" ? json(`<html>${SECRET.body}</html>`, 403, "text/html") : undefined });
  const summary = await h.sync();
  assert.equal(providerResult(summary).ok, false);
  assert.equal(h.credentials().otpLongTermToken === SECRET.legacy, true);
  assert.equal(Object.hasOwn(h.credentials(), "idToken"), false);
  assert.equal(h.requests.length, 1);
  expectOtp(h, 0);
  h.assertSafe(summary);
});

test("Certificate transport uses UTF-8 byte length for non-ASCII login data", async () => {
  const h = harness({ credentials: { ...baseCredentials(), email: "בדיקה@example.invalid" } });
  const summary = await h.sync();
  assert.equal(providerResult(summary).ok, true);
  assert.equal(h.count("/v1/getIdToken"), 1);
  h.assertSafe(summary);
});
