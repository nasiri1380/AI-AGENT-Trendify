import test from "node:test";
import assert from "node:assert/strict";
import worker from "../ai.js";

const makeRequest = (headers = {}) => new Request("https://agent.example.workers.dev/", {
  method: "POST",
  headers: { "Content-Type": "application/json", ...headers },
  body: JSON.stringify({ update_id: 1, message: { text: "hello", chat: { id: 123 } } })
});

test("health endpoint remains available without webhook credentials", async () => {
  const response = await worker.fetch(new Request("https://agent.example.workers.dev/"), {}, {});
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "Agent is running.");
});

test("webhook fails closed when WEBHOOK_SECRET is missing", async () => {
  const response = await worker.fetch(makeRequest(), {}, {});
  assert.equal(response.status, 503);
  assert.match(await response.text(), /not configured/i);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("webhook rejects an incorrect secret before touching the database", async () => {
  const response = await worker.fetch(makeRequest({
    "X-Telegram-Bot-Api-Secret-Token": "incorrect-secret-value"
  }), { WEBHOOK_SECRET: "correct-secret-value-123" }, {});
  assert.equal(response.status, 403);
  assert.equal(await response.text(), "Forbidden");
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("non-POST probes do not enter the Telegram webhook handler", async () => {
  const response = await worker.fetch(new Request("https://agent.example.workers.dev/health", {
    method: "GET"
  }), {}, {});
  assert.equal(response.status, 200);
});

test("dashboard rejects missing Telegram Mini App initData before database access", async () => {
  const response = await worker.fetch(new Request(
    "https://agent.example.workers.dev/api/dashboard/state",
    { method: "GET" }
  ), {}, {});
  assert.equal(response.status, 401);
  assert.match(await response.text(), /نشست نامعتبر/);
});
