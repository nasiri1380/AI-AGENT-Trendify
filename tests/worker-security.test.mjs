import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
import { TextEncoder, TextDecoder } from "node:util";

const source = await readFile(new URL("../ai.js", import.meta.url), "utf8");
const moduleSource = source.replace(/^export default \{$/m, "globalThis.__worker = {");
assert.notEqual(moduleSource, source, "Worker entry point must remain an ES module default export");

let fetchCalls = [];
let fetchResponse = new Response("", { status: 302, headers: { location: "http://127.0.0.1/" } });
const mockFetch = async (...args) => { fetchCalls.push(args); return fetchResponse; };

const context = vm.createContext({
  URL, Request, Response, Headers, Blob, FormData, AbortController, fetch: mockFetch,
  TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, DataView,
  crypto: webcrypto, btoa, atob, setTimeout, clearTimeout,
  console, Intl, Date, JSON, Map, Set, Math, Number, String, Object,
  RegExp, Promise, Error, TypeError, parseInt, isNaN
});
vm.runInContext(moduleSource, context, { timeout: 5000 });
const worker = context.__worker;

const request = (body, headers = {}) => new Request("https://agent.example/", {
  method: "POST",
  headers,
  body
});
const secretHeaders = {
  "Content-Type": "application/json",
  "X-Telegram-Bot-Api-Secret-Token": "unit-test-secret"
};

test("health endpoint remains available without webhook credentials", async () => {
  const response = await worker.fetch(new Request("https://agent.example/"), {}, {});
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "Agent is running.");
});

test("webhook fails closed when WEBHOOK_SECRET is missing", async () => {
  const response = await worker.fetch(request("{}"), {}, {});
  assert.equal(response.status, 503);
});

test("webhook rejects an incorrect secret", async () => {
  const response = await worker.fetch(request("{}", {
    ...secretHeaders,
    "X-Telegram-Bot-Api-Secret-Token": "wrong-secret"
  }), { WEBHOOK_SECRET: "unit-test-secret" }, {});
  assert.equal(response.status, 403);
});

test("webhook requires JSON content type", async () => {
  const response = await worker.fetch(request("{}", {
    "X-Telegram-Bot-Api-Secret-Token": "unit-test-secret",
    "Content-Type": "text/plain"
  }), { WEBHOOK_SECRET: "unit-test-secret" }, {});
  assert.equal(response.status, 415);
});

test("webhook rejects malformed JSON", async () => {
  const response = await worker.fetch(request("{", secretHeaders), {
    WEBHOOK_SECRET: "unit-test-secret"
  }, {});
  assert.equal(response.status, 400);
});

test("webhook enforces a streaming request-body limit", async () => {
  const response = await worker.fetch(request("x".repeat(1024 * 1024 + 1), secretHeaders), {
    WEBHOOK_SECRET: "unit-test-secret"
  }, {});
  assert.equal(response.status, 413);
});

test("unauthenticated dashboard requests are rejected before touching D1", async () => {
  let databaseTouches = 0;
  const env = {
    OWNER_ID: "123456",
    DB: { prepare() { databaseTouches++; throw new Error("D1 must not be touched"); } }
  };
  const response = await worker.fetch(
    new Request("https://agent.example/api/dashboard/state"),
    env,
    {}
  );
  assert.equal(response.status, 401);
  assert.equal(databaseTouches, 0);
});

test("valid but unsupported Telegram updates are acknowledged without database access", async () => {
  const response = await worker.fetch(request(JSON.stringify({ update_id: 123 }), secretHeaders), {
    WEBHOOK_SECRET: "unit-test-secret"
  }, {});
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "OK");
});

test("read_url blocks private and metadata destinations before network access", async () => {
  fetchCalls = [];
  const result = await context.toolReadUrl("http://127.0.0.1/latest");
  assert.match(result, /آدرس عمومی/);
  assert.equal(fetchCalls.length, 0);
  assert.equal(vm.runInContext('isPrivateBrowserHost("169.254.169.254")', context), true);
  assert.equal(vm.runInContext('isPrivateBrowserHost("10.0.0.5")', context), true);
});

test("read_url does not follow redirects from public sites", async () => {
  fetchCalls = [];
  fetchResponse = new Response("", { status: 302, headers: { location: "http://127.0.0.1/" } });
  const result = await context.toolReadUrl("https://public.example/path");
  assert.match(result, /تغییرمسیر خودکار دنبال نشد/);
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0][1].redirect, "manual");
});
