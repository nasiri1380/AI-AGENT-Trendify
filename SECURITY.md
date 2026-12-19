# Security and release status

## Implemented in the production Worker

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
```

The CI checks for syntax, identical Worker mirrors, webhook/dashboard authentication, body-size validation, private-address rejection, and redirect handling. The current Worker hardening PR passed both the security workflow and the existing Worker validation workflow.

## Cloudflare deployment status

The hardened Worker source has been deployed to `ai-agent`. The current deployment is at 100% traffic. The `AI` and `DB` bindings and the existing secret bindings were preserved. Workers Logs and Traces remain enabled, and query-string redaction is enabled.

The Telegram bot's live `getWebhookInfo`, message/callback handling, image/document handling, D1 memory operations, backup/restore, scheduled jobs, and model fallback still require end-to-end verification in Telegram. This environment has no direct Telegram chat or Bot API connector, so those checks must not be reported as completed based on source or Cloudflare configuration alone.

## Executor security boundary

The Worker requires explicit approval before code execution, but approval is not itself a sandbox. The separate Executor uses a different unprivileged UID and a seccomp filter that blocks network-related syscalls. The Executor branch adds archive preflight limits and ZIP-bomb regression tests. However, the disposable filesystem boundary is not guaranteed; do not treat this as a fully isolated sandbox or run untrusted code until filesystem isolation and container-level resource limits are independently verified.

## Remaining production verification

- Confirm Telegram `getWebhookInfo` reports the expected Worker URL and no pending delivery errors.
- Send `/start`, a normal Persian message, a callback approval, an image, and a supported document through the actual bot.
- Confirm D1 memory write/read, backup, and restore work.
- Verify both Cron schedules execute and report failures.
- Exercise primary/fallback model paths.
- Inspect Cloudflare Logs and Traces after smoke tests.
- Complete Executor image build and sandbox CI, then verify the deployed Executor host/configuration.

Preserve the current Worker deployment as the rollback target until all end-to-end checks pass.
