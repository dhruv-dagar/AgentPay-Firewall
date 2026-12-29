# Stage 1 | Keeping a decision after a restart

> Historical walkthrough. For current setup, session requirements and receipt access see [Stage 2](STAGE_2.md).

## The one-minute interview answer

> The first version kept up to 100 events in application memory. Restarting the server erased them, and the browser supplied the events. I moved the writes into the server routes and used PostgreSQL with Prisma to store the rules and decision for each request. A separate order attempt exists only when a provider call is about to happen. I save the decision and pending attempt together, commit, then call Razorpay Test Mode. If the response is lost, the system marks the result unknown. I tested the database constraints, simulated provider failures and confirmed a receipt survived a restart. I still need authenticated identities, a trusted spending ledger and retry deduplication.

## Walk through a ₹1,280.25 purchase

Imagine a trusted grocery merchant, a risk score of 10 and a ₹750 grocery allowance. The transaction exceeds that allowance and is below the default ₹5,000 absolute cap.

| Action | Server verdict | Decision record | Order attempt |
|---|---|---|---|
| Evaluate in the dashboard | REVIEW | Preview A | None |
| Submit to the order API without approval | REVIEW | Order recheck B | None |
| Submit with the demo approval signal and configured test credentials | REVIEW | Order recheck C | PENDING, then CREATED on a valid response |
| Repeat with a ₹1,000 monthly budget and zero prior spend | BLOCK | Order recheck D | None |

The database stores 128025 paise for each valid amount. Row C still says REVIEW. This preserves the fact that a human signal was required. A successful order creation answers a different question from the firewall verdict. The demo approval flag cannot establish who approved it.

A, B, C and D are separate requests. Each gets a new UUID. The demo does not yet group them into a single authenticated payment intent. A preview never consumes budget.

## Data model

| Column or constraint | Purpose |
|---|---|
| `DecisionRecord.id` | A random UUID identifies one server evaluation. |
| `source` and `verdict` | PostgreSQL enums distinguish PREVIEW from ORDER, and ALLOW from REVIEW and BLOCK. |
| `amountPaise` and `priorSpendPaise` | BIGINT preserves integer amounts. Invalid inputs on blocked requests can be null. Zero prior spend is valid and distinct from missing or invalid data. |
| `policy` and `checks` | JSONB preserves the compiled rules and explanations as evaluated. Raw request objects, free-form policy text and provider credentials are excluded. |
| `OrderAttempt.decisionId` | Both a primary key and a foreign key. Each decision can have zero or one attempt. The foreign key prevents orphan attempts. The application enforces which verdicts permit an attempt. |
| `OrderAttempt.providerOrderId` | Unique when present. A SQL check requires it for CREATED and forbids it in other states. |
| `(source, createdAt DESC)` and `(status, updatedAt)` | Support recent decisions by source and finding old pending attempts. Each extra index costs storage and write work. Receipt lookup uses the primary key. |

See the [Prisma schema](../prisma/schema.prisma), [SQL migration](../prisma/migrations/20261226060000_decision_storage/migration.sql), [storage code](../lib/decisions.ts) and [order handler](../app/api/razorpay/order/route.ts).

## Why these choices?

**Why PostgreSQL over a document database?** The decision and attempt have a clear relationship. Foreign keys, unique constraints and transactions express the rules directly. JSONB still lets the explanation vary by rule. A document database could embed attempts, but querying attempt status and enforcing relationships across records would need a different model.

**Why Prisma over handwritten SQL?** Generated types catch many field and relation mistakes at compile time. Versioned migrations describe what changed and can be applied to a fresh database. We still use SQL for checks that Prisma's schema cannot express. The trade-off is a client-generation step and a dependency on the ORM. Inspect generated queries and query plans before making performance claims.

**Why keep policy snapshots?** If the default allowance changes, the recorded rules still explain a past decision. Snapshots duplicate data. A later policy-version table can assign stable identities and ownership to policies.

**Why a shared connection pool?** Opening a connection per request is expensive. Prisma uses a pg adapter with a maximum of five connections per Node process. The client is lazy and reused during development reloads. Ten processes could still consume up to fifty connections. Choose production limits using the database connection budget.

**Why keep HTTP outside the SQL transaction?** PostgreSQL can roll back its own writes. It cannot cancel an order already created by an external provider. Holding a connection while waiting for the provider also reduces capacity. The application commits the two local records first and updates the attempt in a separate operation.

## Failure cases an interviewer may ask about

| Situation | Behavior |
|---|---|
| Configured database unavailable before dispatch | The route returns HTTP 503 and makes no provider call. |
| Provider confirms a valid test order | The attempt becomes CREATED. This is an order ID, not a payment capture. |
| Provider returns a definite client error | The attempt becomes REJECTED. |
| Timeout, lost response, server error or inconsistent success payload | The attempt becomes UNKNOWN when the final write succeeds. The caller should verify the outcome before trying again. |
| Provider creates an order but the final local write fails | The caller receives the order ID and `outcomeSaved: false`. The database may still show PENDING. |
| Process dies after the pending write | PENDING alone cannot tell us whether the provider was contacted. Reconciliation is future work. |

**Does a unique order ID prevent duplicate charges?** No. Two submissions can each create a decision with a new UUID and a different provider order ID. Request-level idempotency requires a stable key across retries, a stored result and coordination of concurrent requests.

**Does storing prior spending fix concurrent overspending?** No. Prior spending is still a caller-supplied snapshot. If two ₹700 purchases each see ₹1,000 available, both can pass. A future ledger should reserve funds atomically and reconcile the provider outcome. Summing previews or created orders would give the wrong balance.

## Reproduce it locally

Use a development checkout, Node 24, npm and Docker Compose v2. PostgreSQL 17 on a local installation also works. Keep your existing environment files. If `.env` exists, add the `DATABASE_URL` entry from [the example](../.env.example) without replacing other settings. Check that `.env.local` does not override it.

```bash
git fetch origin
git switch stage-1/postgres-prisma
npm ci
test -f .env || cp .env.example .env
docker compose up -d --wait db
npm run db:migrate
npm run db:status
npm test
npm run test:db
npm run dev
```

The commands use Bash, WSL or macOS. The Compose database listens on 127.0.0.1 port 5433. For an existing PostgreSQL instance, set the URL in `.env` and skip the copy and Compose steps. Run tests only against a development database. The integration tests mock the payment provider and remove their own rows.

1. Open [the dashboard](http://localhost:3000), select Safe groceries and evaluate. Check for **Saved in PostgreSQL**.
2. Open **View decision receipt** in a new tab and keep the URL. The response includes the UUID, source, verdict, timestamp, storage mode and attempt status.
3. Stop Next.js with Ctrl+C. Run `docker compose restart db`, wait for `docker compose ps` to show a healthy database and run `npm run dev` again. Reload the receipt URL. Its ID, creation time and verdict should match.
4. Run `npm run db:studio` in a second terminal to inspect the stored amount and policy. A preview has no attempt. No Razorpay or Ollama keys are needed.
5. To stop the local database while retaining its named volume, run `docker compose stop db`.

### API changes and limitations

- The preview and order routes return a `receipt` after a recorded decision. Invalid requests that cannot be compiled can return HTTP 400 before a decision exists.
- `GET /api/audit?id=<uuid>` returns a single limited receipt. The previous global event list and browser-submitted audit writes have been removed. A POST to this route returns 405.
- Anyone with a receipt link can read that limited metadata. Authentication and owner-scoped history are pending. Use synthetic inputs only.
- When `DATABASE_URL` is absent, the app keeps up to 100 temporary receipts per process. Separate instances and process restarts can lose these. A configured database failure never triggers this fallback.
- The records are mutable by database administrators. Retention rules, tamper evidence and authenticated approval remain future work.

## Dependency review after the database integration

The original lockfile produced 11 npm audit findings even though all functional tests passed. These checks answer different questions. A passing test verifies the behavior we exercised. An audit compares installed versions against known advisories. An audit finding alone does not establish that the vulnerable code path is reachable in this deployment.

We upgraded Next.js to 16.5.3 together with React and React DOM 19.3.1, refreshed the React types, and kept the Prisma CLI, client and PostgreSQL adapter aligned at 7.10.1. This removed the critical Next.js finding. Four high-severity package entries remained because npm also reports parent packages that depend on affected versions.

Two scoped npm overrides address those remaining entries.

| Dependency path | Pinned version upstream | Version used here |
|---|---|---|
| prisma → @prisma/config → effect | 3.20.0 | 3.22.6 |
| prisma → mysql2 | 3.24.4 | 3.26.1 |

The Prisma CLI depends on mysql2 even in this PostgreSQL project. It does not change the application's database. The overrides affect only the listed package relationships. They carry a compatibility cost because the Prisma release pinned different versions. Revisit them on the next Prisma upgrade. Remove them when the upstream versions pass the audit and integration tests without overrides.

To reproduce the check, run `npm ci`, `npm audit`, `npm audit --omit=dev` and `npm ls effect mysql2 postcss source-map-js`. Follow with both test suites, a production build and the receipt restart check above. The lockfile pins the tested dependency tree. Audit results can change as new advisories are published.
