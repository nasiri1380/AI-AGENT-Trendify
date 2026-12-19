# Security policy and operational checklist

## Supported security boundary

The Telegram webhook accepts updates only when `WEBHOOK_SECRET` is configured with at least 16 characters and the incoming `X-Telegram-Bot-Api-Secret-Token` matches it. Missing configuration fails closed with HTTP 503; an incorrect token receives HTTP 403. The secret must be configured as a Cloudflare Worker secret and must match the value supplied to Telegram's `setWebhook` call.

The Worker also checks the configured `OWNER_ID` before processing messages and callback queries. This is an application-level authorization check; it does not replace webhook authentication.

## Required production configuration

- `TELEGRAM_TOKEN`: Cloudflare Secret; rotate immediately if it may have been exposed.
- `WEBHOOK_SECRET`: Cloudflare Secret, at least 16 characters; use a random value from a cryptographically secure generator.
- `OWNER_ID`: exact numeric Telegram user/chat identifier for the owner.
- `VAULT_KEY`: Cloudflare Secret; preserve it securely because changing it can make previously encrypted service credentials unreadable.
- Keep service API tokens least-privileged and separate by service.
- Keep production credentials out of GitHub, issue comments, CI variables, logs, and test fixtures.

## Deployment and verification

1. Run `npm test` and `node --check ai.js`.
2. Deploy to a staging Worker first when available.
3. Verify that a POST without `WEBHOOK_SECRET` returns 503 and a wrong secret returns 403.
4. Verify a valid Telegram webhook update from the owner in a controlled test.
5. Confirm Cloudflare Logs and Traces do not include credentials, full authorization headers, or sensitive user content.
6. Confirm the production Worker is running the commit intended for release.

## Remaining security review items

This file is not a claim that the whole application has passed a penetration test. The following require further dedicated review and runtime validation before describing the system as fully hardened:

- URL fetching and redirect handling in web-reading tools (SSRF / private-network access).
- Telegram Mini App `initData` validation, freshness, and replay handling.
- D1 authorization and ownership checks for pending approvals and scheduled jobs.
- Executor container isolation, resource limits, file handling, and network isolation.
- Secret redaction in errors, logs, model prompts, and provider responses.
- Rate limits and abuse controls for webhook, dashboard, and expensive AI operations.
- Backup restore integrity and recovery drills.

## Regression coverage added in this branch

The automated test suite currently covers the public health response, fail-closed behavior when the webhook secret is absent, rejection of an incorrect webhook secret, and rejection of unauthenticated dashboard API requests before D1 initialization. These are focused regression tests, not complete integration or penetration coverage.
