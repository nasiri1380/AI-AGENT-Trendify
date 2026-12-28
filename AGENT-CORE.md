# GHAEM Superbrain

## Owner controls

- /brain opens a personal view of the calendar, exams saved separately, next reminders, active goals and recent work. Also available from the tasks panel. Personal view is hidden in project mode.
- /brain tools shows the workflow catalogue by access level. Availability is based on configuration, not a live service probe. /brain stats reports 30-day outcomes and explicit feedback.
- /versions ID shows up to five recent versions of a corrected memory. Encrypted revisions start with this release for workflow and dashboard edits. They are deleted after 30 days or on deletion of the parent record. Copies in prior conversation or backups are independent.
- /flow shows durable work. Use the existing approval buttons to accept precise write parameters. Rate completed tasks to update strategy scores.
- Ask in Persian to register a goal with deadline and weekly minutes. Confirm the goal, then request study sessions using the saved goal. Progress uses completed linked events in the last seven days. Existing opt-in morning summaries include under-target goals without a next session. Goal records persist past the 24-hour workflow timeout. No private message is sent to another person.

## Superbrain deployment and acceptance

src/brain.js adds owner state, candidate ranking, policy, a critic, evidence checks, goal tracking and feedback. The existing specialized handlers are kept for exact commands, short requests, media and calendar actions. Mixed requests are recognized by hints and can also be proposed by the general model. Interpretation is heuristic. The planner can return up to three candidate plans. They are checked for valid capabilities, dependencies and identified objectives. Risk, writes, number of requests, depth and previous outcome data affect selection. Urgent or eco requests skip solicitation of extra candidates. A single valid plan is sufficient. No chain of thought is stored. The critic runs on deep or sensitive durable work and can use the same provider when alternatives are unavailable.

The dashboard and workflows use additive D1 migrations. brain_outcomes contains bounded metadata and ratings, not conversation text. brain_revisions holds encrypted snapshots. No new keys required. Keep VAULT_KEY stable. Roll back to version 126 only after draining or pausing new work, since older releases cannot execute new tool names. Do not remove the added tables during rollback without a separate data review.

### Validation scope

Baseline 126 passed 196 tests. The new suite adds 12 tests including a ten-phrase route/obligation fixture. Compare using Node 24 and the commands below. Two synthetic Qwen planner probes exercised exam availability with changes forbidden and a three-month learning goal. Probes were generation-only. No owner data was supplied and no actions were run. Passing deterministic fixtures does not establish 98% natural-language accuracy or lower provider bills. Full external delivery, optional endpoints and rare multi-region interruption behavior remain outside this test suite. Autonomous source editing still requires the existing reviewed patch path. Code self-release is not enabled. The pre-existing 400 saved fact limit remains.


## Running and checking

Use Node 24, Git and a Cloudflare account with Workers, D1 and optional Workers AI. The runtime has no third-party JS dependencies.

```sh
git clone https://github.com/nasiri1380/AI-AGENT-Trendify.git
cd AI-AGENT-Trendify
node build.mjs
node --check --input-type=module < AIUPDATE.js
node --test tests/*.mjs
cmp ai.js AIUPDATE.js && cmp ai.js 'ai (7).js'
```

For a new instance create a separate Worker and D1 database. Bind D1 as DB, Workers AI as AI and use AIUPDATE.js as the ES module. Use a recent compatibility date. Set OWNER_ID to your private Telegram chat ID as a string, TIMEZONE to Asia/Tehran and AI_VISION to 1 if enabled. Configure TELEGRAM_TOKEN, WEBHOOK_SECRET and a stable random VAULT_KEY of at least 32 bytes as Worker secrets. Never commit secrets. Set one working model binding/key. Set minute cron `* * * * *` and maintenance cron `0 2 * * *`. Deploy in the Workers editor and register the HTTPS endpoint with Telegram using the same secret.

```sh
curl -fsS -X POST "https://api.telegram.org/bot${TELEGRAM_TOKEN}/setWebhook" \
  --data-urlencode "url=${WORKER_URL}" --data-urlencode "secret_token=${WEBHOOK_SECRET}"
curl -fsS "${WORKER_URL}"
```

Use a dedicated staging bot and DB for integration testing. Verify /start, /budget and /flow. Restore the previous Worker version for rollback. Migrations are additive. Pause or cancel pending workflows before a rollback. Keep the same vault key. Existing installations do not need to register the webhook again.

## Request and execution contracts

- src/webhook.js verifies Telegram and owner, deduplicates updates and drives cron. src/replies.js preserves the selected reply as untrusted context. src/workspace.js serializes text delivery. Explicit commands and specialized calendar, media and search handlers are retained.
- src/agent.js answers directly, requests tools, or hands a validated plan to src/workflow.js. Small turns omit the full catalogue. The model can ask for list_tools. No model is asked to reason for every cron tick.
- src/registry.js implements registerStep(name,description,fields,permission,execute). Reads return text or serializable data. A write returns D1 statements, an internal SQL postcondition, bindings and a receipt. Only trusted application code defines statements. Each step records ok, data or error, attempts, duration and time. The model cannot provide executable code, approval or SQL in a plan.
- Tools include clock, web_search, read_url, history, agenda, tasks, reminders, memory, remember, correct, forget, remind, reschedule, cancel_reminder, schedule, exams, availability, research and read_file. Existing direct tools retain separate checks for browser actions, connected HTTP services, file delivery/editing, planner, delegation, sandbox execution, deployment and patch proposals. These external side effects are not replayed by the workflow engine. No financial transaction tool.
- src/providers.js and src/gateway.js normalize content, native single calls, errors, SSE deltas and token reports. Default tool transport uses JSON in text. Capability flags are read from catalogs or operator configuration. Unknown capabilities are not a guarantee of support. src/budget.js reserves before calls. src/jobs.js still handles older long-form and team jobs.

Example model output for a compound request

```json
{"tool":"workflow","goal":"Compare the requested options then schedule a follow-up","steps":[{"id":"a","tool":"web_search","args":{"query":"requested product"}},{"id":"b","tool":"clock","args":{}},{"id":"c","tool":"remind","args":{"title":"Review comparison","at":"2030-01-03T10:00:00+03:30"},"after":["a","b"]}]}
```

Use actual future timestamps and the user's timezone. A step requiring unknown arguments is added by a later model review. A failed prerequisite blocks its dependents. Up to two independent reads run together. A minute tick can advance up to three due groups with separate leases in one shared budget. Limit 6 steps per plan, 12 overall, 5 reviews, 12 active workflows, 24 hours of execution. A read may retry once. Interrupted leases expire after 90 seconds. Blocked writes need a fresh owner decision. Approval expires in 30 minutes. Use /flow, /flow ID, /flow pause ID, /flow resume ID, /flow cancel ID and /flow answer ID TEXT. Reply directly to a clarification from the bot to continue. Cancellation fences future commits but does not undo committed changes. Delivery retries may duplicate a Telegram notice on ambiguous network failure.

## Persistence, observability and privacy

D1 migrations run on the next authorized setup or cron. flows holds owner, timestamps, state, revision, lease, delivery flag and AES-GCM-encrypted request, plan, steps, evidence, questions and bounded event log. flow_receipts protects local mutations across crashes in the same D1 batch. Completed, cancelled and failed workflows and their receipts are retained for 30 days. Logs contain IDs, counts, timing and outcome codes. Active workflow checkpoints are local to D1, not part of portable memory backups.

memories and fact_meta hold typed facts, optional normalized unique slot, source step, confidence (1–100, model supplied), and expiry. Corrections compare old content. Deletion invalidates metadata and vectors. Existing facts may have no provenance. Messages and archives supply episodes, planner events and reminders supply time and tasks, and project notes hold scoped knowledge. Semantic recall uses Workers AI when enabled plus lexical ranking. Expiring a fact does not erase the conversation in which it was mentioned. Slot conflicts do not detect all semantic contradictions.

## Model policy and optional settings

Keep existing routing or configure AI_ROUTES as a JSON string. Example `{"default":["qwen"],"research":["gemini"],"analysis":["anthropic","qwen"]}`. An explicit list is ordered and only those routes may receive the request. Existing routes are deepseek (KAYA_API_KEY, optional KAYA_MODEL / KAYA_API_URL), qwen (AI binding, AI_PRIMARY_MODEL), groq, bynara and xkiro (corresponding uppercase _API_KEY secrets). The Telegram picker handles these five. Set AI_STRICT_MODEL=1 to restrict manual choices to the selected route. Explicit per-provider lists override this restriction. Without a policy the established fallback order remains in effect.

Additional routes openai, anthropic, gemini, ollama and compatible use uppercase prefix plus _API_KEY and _MODEL. Ollama and compatible also need _URL pointing to a public authenticated HTTPS chat/completions endpoint. Localhost is inaccessible from Workers. Gemini and Ollama use OpenAI compatibility. _VISION=1, _CONTEXT and _STREAM=1 are opt-in. Anthropic uses native Messages without streaming. SSE is assembled before delivery. No provider receives test traffic merely by specifying its name.

Optional AI_DAILY_MICRO_USD and AI_MICRO_USD_PER_1K control estimated model cost. Supply integer microdollars per 1,000 input/output tokens keyed by exact route/model, for example `{"qwen/your-model":[10,20]}` with your own verified prices. Missing rates block priced calls when enabled. Reservations are adjusted for reported usage. This is not a provider billing guarantee. Web, image and voice calls have separate quotas. TAVILY_API_KEY enables Tavily. GITHUB_TOKEN, EXEC_URL and EXEC_TOKEN are optional for development features.

## V2 goal handling

src/core.js defines goal hints, completion checks and protected Telegram reply handling. Single-purpose commands, exam lookups, relative reminders and specialized handlers remain available. Compound requests use a compact AI planner before dispatch. Current owner inputs are separated from untrusted context. Private project, exam and file context is pinned. Plans carry mandatory evidence for recognized goals, for example both public sources and a reminder receipt. Missing steps can be requested on review. Confirmed writes are recorded in the same D1 batch as their receipt. External queries derived from private context require preview. Source claims undergo an additional model check, potentially by the same provider. A source URL alone cannot guarantee correctness.

Reports reuse the local Persian PDF font. The report is checked for document structure and sent with a durable reservation. Ambiguous document delivery falls back to text. A stale UI action cannot authorize a different revision. Expired approvals or unavailable credentials may require a new request. Daily proactive summaries include upcoming exams only under existing opt-in settings. Outcome metrics supplement model transport metrics after three goal samples. There is no unrestricted self-modification. Existing /develop and /fix approval and PR gates remain in place.

## Comparison and verification checkpoint

The baseline passed 175 local tests. Three mixed prompts previously routed to calendar or research now enter combined planning. Greeting and direct exam countdown kept their original routes. Two synthetic Workers AI requests tested clarification and planning with no owner data. They are not an end-to-end live benchmark. An independent PDF parser opened a three-page synthetic report. No claim is made that every prompt is faster or cheaper. Model/API limits, provider costs and Telegram delivery remain external dependencies.


- [x] Local Node 24 suite, bundle parity and syntax. Regression coverage includes greeting, quoted compound turn, parallel reads, approval, stale state, rollback, crash after commit, retries, cancellation, conflict, expiration, clarification, replanning, SSE, routing and cost rejection.
- [x] Retain existing model-independent history and calendar, direct tools and legacy task queue.
- [ ] Live owner conversation with a real Telegram update and an approved reminder. Automated tests use isolated SQLite, synthetic Telegram responses and stub providers. No user reminders are created by the release.
- [ ] Validate optional endpoints against operator credentials and real billing before enabling them. Model compliance, retrieved facts and external delivery cannot be guaranteed by schema validation.

## Integrated upgrade from Worker 127

The V128–V143 roadmap is bundled into one release. Cloudflare numbers versions independently. No schema migration is required. Roll back by redeploying the previous Worker version. This does not undo user data changes or external deliveries.

- New requests use the current task field only on continuation. Graph results prioritize exact terms, remove duplicates and expand one additional hop. Restoring relations checks the owner and edge structure.
- Deep queries outside economy mode read up to four distinct hosts. Scoped browsing ranks related links. Numeric claims must cite the numbers in the quote. Shopping checks supported currency and scale patterns, and requests a second review even with one source. This cannot guarantee current availability or factual accuracy.
- Telegram PDF delivery sets the correct MIME and caption. Text extraction uses the Workers AI binding with a 15 second wait and the existing file size cap. Encrypted or scanned PDFs may need page images. Generated images are checked for recognized signatures and size.
- Repeated route failures extend the cooling preference. The reviewer prefers a different available route, respecting configured model restrictions. A single configured model may review itself. Proposed source edits must be disjoint, bounded and based on the original. Existing approval and pull request controls remain.
- The personal panel links to goals, stats and tools. Existing opt-in morning summaries include upcoming deadlines within three days and overdue active goals. No schedule is enabled automatically.
- Optional MCP supports one trusted HTTPS Streamable HTTP endpoint with JSON responses, protocol 2025-06-18. Set MCP_URL, MCP_READ_TOOLS (comma-separated names) and optionally MCP_TOKEN as a secret. Only allow independently verified, read-only tools. Server annotations alone cannot guarantee behavior. The owner can list tools with /mcp or send /mcp lookup {"query":"example"}. Only explicit arguments are transmitted. No automatic retries, SSE, pagination or delegated writes. Results are returned to the owner without entering the model prompt.
- Run node build.mjs, node --check ai.js and node --test tests/*.mjs. All 218 tests use isolated or mocked dependencies. Production Telegram, billing, MCP and document conversion require separate live verification.
