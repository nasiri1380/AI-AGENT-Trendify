# Security and release checklist

## Implemented in the Worker source

- Telegram webhook requests fail closed when `WEBHOOK_SECRET` is missing.
- The Telegram secret header is compared without an early character-by-character exit.
- Webhook requests must use `POST` and `application/json`.
- Webhook bodies are streamed and capped at 1 MiB before JSON parsing.
- Malformed JSON and invalid top-level payloads are rejected before D1 is initialized.
- Callback payloads are checked for the required message, sender, and bounded callback data fields.
- Dashboard HTML uses a per-response nonce, a restrictive Content Security Policy, `no-store`, `nosniff`, and a one-hour Telegram Web App init-data age limit.
- Dashboard API validates Telegram Web App HMAC, rejects duplicate init-data fields and invalid timestamps/user IDs, checks the owner ID, and only then initializes or queries D1.
- Stored service credentials use AES-GCM encryption; never log or commit secret values.
- The direct URL reader validates schemes, rejects credentials/private and metadata-style hosts, restricts ports, and refuses redirects to prevent redirect-based SSRF.

## Automated checks

Run:

```sh
node --check ai.js
node --check AIUPDATE.js
node --check "ai (7).js"
cmp -s ai.js AIUPDATE.js
cmp -s ai.js "ai (7).js"
node --test tests/worker-security.test.mjs

The tests also verify private-address rejection and that public-page redirects are not followed.
```

## Required production verification (not safely inferable from static code)

- Confirm Telegram `getWebhookInfo` reports the expected Worker URL and no pending delivery errors.
- Send `/start`, a normal Persian message, a callback approval, an image, and a supported document through the actual bot.
- Confirm the D1 schema initializes and that memory write/read, backup, and restore work.
- Verify both Cron schedules execute and report failures.
- Exercise the model primary/fallback paths with `/model test`.
- Inspect Cloudflare Logs and Traces after the smoke tests.

## Executor security boundary

The Worker requires an explicit approval before code execution, but that approval is not a sandbox. The separate Executor deployment must be reviewed independently. Do not run untrusted code until its runtime has an isolated disposable filesystem, strict CPU/memory/process limits, network egress disabled by default, and per-run cleanup. Verify the deployed Executor implementation and host configuration before treating Phase 2 as fully closed.

## Release policy

Do not deploy this branch directly to production until CI passes and the Telegram/D1/Executor smoke tests above have been completed. Preserve the current production deployment as the rollback target.
