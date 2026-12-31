# AgentPay Firewall

> **AI interprets intent. Deterministic controls authorize money.**

**[🚀 Hosted demo (version may differ)](https://agent-pay-firewall-54xa-nine.vercel.app/) · [💻 GitHub](https://github.com/dhruv-dagar/AgentPay-Firewall)**

AgentPay Firewall is a server-side financial control plane for autonomous AI payment agents. It sits between an AI agent and a payment API, translating natural-language spending policies into enforceable controls and deciding whether each transaction is **ALLOW**, **REVIEW**, or **BLOCK** before payment execution.

[Stage 0 · Policy engine](docs/STAGE_0.md) · [Stage 1 · PostgreSQL, Prisma and interview walkthrough](docs/STAGE_1.md) · [Stage 2 · Accounts, agents and interview walkthrough](docs/STAGE_2.md) · [Stage 3 · Policy versions and interview guide](docs/STAGE_3.md)

## Why this exists

Autonomous agents can interpret user intent, but they should not receive unrestricted authority over money. A prompt injection, hallucination, compromised agent, or overly broad instruction should not be able to bypass transaction limits or approval requirements.

AgentPay Firewall deliberately separates **AI interpretation** from **financial authorization**:

```text
AI Agent
   |
   v
Natural-language spending policy
   |
   v
AI / deterministic policy interpretation
   |
   v
+----------------------------------+
|       AGENTPAY FIREWALL          |
| transaction limits               |
| category rules                   |
| merchant trust                   |
| risk controls                    |
| approval requirements            |
| budget controls                  |
+----------------+-----------------+
                 |
        +--------+--------+
        |        |        |
       ALLOW   REVIEW    BLOCK
        |        |        |
        |     Human gate  STOP
        |        |        |
        +--------+--------+
                 |
                 v
        Server-side re-check
                 |
                 v
        Razorpay Test Mode
                 |
                 v
           Audit trail
```

### Core security principle

**The AI never gets authority to move the money.**

Owners publish named spending policies. The server compiles supported rules and validates their structure with Zod. Before each saved decision it reads the active version from PostgreSQL. Agents cannot supply a policy, version, prior spend or approval. Owners select a saved policy and specify the version they reviewed. Stale requests receive HTTP 409. Risk scores still come from callers, and an owner can still submit prior spend and a boolean approval. Use synthetic data only.

## 🔗 Links

- **Live Demo:** https://agent-pay-firewall-54xa-nine.vercel.app/
- **Source Code:** https://github.com/dhruv-dagar/AgentPay-Firewall

## Key capabilities

- Email/password accounts, database sessions and private history
- Scoped agent API keys with rotation, permanent revocation and owner-managed policies
- Immutable policy revisions, change previews, conflict detection and restore as a new version
- Browser-only guest demo with local sample decisions and simulations
- Natural-language spending policy interpretation
- Deterministic server-side policy enforcement
- Three-way authorization: `ALLOW` / `REVIEW` / `BLOCK`
- Human approval gate for review-required payments
- Razorpay Test Mode Orders API integration
- Server-side re-evaluation before payment execution
- Tamper-resistance demonstration against a forged frontend `ALLOW`
- Explainable policy decisions and audit events
- Batch simulation across 120 synthetic transactions
- What-if policy analysis
- Quantitative firewall performance metrics
- Optional local Ollama integration with deterministic fallback

## Example policy

```text
Let my agent automatically spend up to ₹2,000 on groceries from trusted merchants.
Electronics require approval.
Never let autonomous spending exceed ₹5,000 per transaction and ₹25,000 per month.
```

## Decision model

### ALLOW

The transaction satisfies the configured controls and can be executed autonomously.

### REVIEW

The transaction is not automatically permitted, but it may proceed after explicit human approval.

### BLOCK

The transaction violates an absolute safety constraint. The payment provider is not called.

## Payment execution

Approved transactions are sent to Razorpay Test Mode through the Orders API. Test Mode is used intentionally: the demo creates simulated payment orders and does not move real money.

With PostgreSQL configured, the server stores the decision, compiled policy, checks, merchant, category, risk score and approval signal. An attempted order has a separate status and, on success, a provider order ID. A created order does not prove that money moved.

## Security model

The dashboard displays deterministic rules. An optional Ollama suggestion is shown separately and cannot change an order decision.

1. The LLM can help interpret natural-language policy.
2. Deterministic policy logic remains the authorization boundary.
3. The server loads and validates the active compiled snapshot and independently evaluates the order.
4. A browser-supplied decision is never sufficient to authorize a payment.
5. `REVIEW` requires an explicit human approval signal.
6. `BLOCK` prevents the Razorpay call.
7. The server saves each decision before responding or calling the provider. The browser receives a receipt ID.

### Tamper-resistance demonstration

The application includes a server-side integrity test that intentionally claims `ALLOW` for a transaction that the server evaluates as `BLOCK`.

```text
Frontend claim:  ALLOW
Server decision: BLOCK
Tampering:       DETECTED
Razorpay called: NO
```

This is a **decision-integrity demonstration**, not a claim of complete penetration testing or production security certification.

## Evaluation

The built-in simulation evaluates 120 independent synthetic transactions under the example policy. Each starts with zero prior spend. The high-risk label uses the same score threshold as the rule. The current deterministic dataset produces:

| Metric | Result |
|---|---:|
| Transactions analyzed | 120 |
| Autonomous approvals | 17 |
| Human review | 42 |
| Blocked | 61 |
| Autonomous approval rate | 14.2% |
| Human review rate | 35.0% |
| Block rate | 50.8% |
| Intervention rate | 85.8% |
| Designated high-risk transactions | 31 |
| High-risk transactions blocked | 31 |
| High-risk containment rate | 100% |
| Simulated value kept out of autonomous execution | ₹4,96,998 |

**Metric definitions:**

- **Intervention rate** = `(REVIEW + BLOCK) / total transactions`.
- **High-risk containment rate** = `designated high-risk transactions blocked / designated high-risk transactions`.
- **Protected value** means simulated transaction value kept out of autonomous execution through `REVIEW` or `BLOCK`; it is not real money saved or recovered.

These figures describe the included synthetic test policy and dataset; they are not production fraud-detection benchmarks.

## Automated tests

The 32 database-independent Node tests cover rule compilation, monetary boundaries, decision precedence, the simulation and API routes. Provider and model calls are mocked. No keys are required for the tests.

Run locally with:

```bash
npm ci
npm test
```

Twenty-six additional tests exercise policy publication, concurrent edits, rollback, real account sessions, agent permissions, private history and database constraints on migrated PostgreSQL, with mocked provider calls. Run them with `npm run test:db` using a local test database. They delete only their own records. CI uses an isolated PostgreSQL service.

## Tech stack

- **Frontend:** Next.js 16, React 19, TypeScript, CSS
- **Backend:** Next.js API routes, TypeScript
- **Storage:** PostgreSQL 17, Prisma 7 and the pg driver
- **AI:** Optional local Ollama model + deterministic policy compiler fallback
- **Payments:** Razorpay Test Mode Orders API
- **Security:** Server-side authorization, human approval gate, audit logging, integrity testing

## Project structure

```text
app/
  api/
    agents/            # registration, list, rotation and revocation
    auth/              # Better Auth registration, login and logout
    me/                # current owner
    policies/          # create, publish, restore and read version history
    history/           # account-scoped decision history
    audit/             # account or agent receipt lookup by UUID
    evaluate/          # policy + transaction evaluation
    interpret/         # AI/deterministic policy interpretation
    razorpay/order/    # server-side Razorpay Test Mode execution
    security-test/     # decision-integrity test
    simulate/          # batch simulation + metrics
    whatif/            # alternative-policy comparison
  globals.css          # application styling
  layout.tsx           # application metadata/layout
  page.tsx             # application UI
lib/
  access.ts            # role checks and credential resolution
  auth.ts              # Better Auth with Prisma
  compilePolicy.ts     # rule parsing and defaults
  database.ts          # lazy PostgreSQL client and connection pool
  decisions.ts         # decision records and provider attempts
  money.ts             # rupees to integer paise
  policy.ts            # deterministic evaluator and public exports
  policies.ts          # shared creation logic and query projections
  policySchema.ts      # Zod request and snapshot schemas
  simulation.ts        # independent synthetic scenarios
prisma/
  schema.prisma        # relational data model
  migrations/          # reviewed, repeatable SQL migrations
tests/
  database.integration.ts  # PostgreSQL routes and constraints
  policy.test.ts       # original authorization cases
  regression.test.ts   # parser, boundaries and simulation
  routes.test.ts       # anonymous access and outage handling
  schema.test.ts       # validation of rules and publication requests
  policies.integration.ts # ownership, concurrency, rollback and enforcement
  identity.integration.ts # sessions, isolation and agent lifecycle
docs/
  ARCHITECTURE.md      # system architecture and lifecycle
  SECURITY.md          # threat model and security controls
  STAGE_0.md           # decisions, trade-offs and manual verification
  STAGE_1.md           # persistence, failure modes and interview questions
  STAGE_2.md           # permissions, key lifecycle and interview questions
  STAGE_3.md           # versioning, upgrade, API and demo
```

## Running locally

### Requirements

- Node.js 24, or a compatible version listed in package.json
- npm
- Razorpay Test Mode credentials for payment execution
- Optional: Ollama for local LLM policy interpretation

### Install

```bash
npm ci
```

### PostgreSQL setup

Use Docker Compose v2 for local development, or provide an existing PostgreSQL database. If you already have a `.env` file, add the `DATABASE_URL` line from `.env.example` to it. Keep this variable in one place so that Next.js and the Prisma CLI connect to the same database.

```bash
# Bash, WSL or macOS
test -f .env || cp .env.example .env
npm run auth:setup
docker compose up -d --wait db
npm run db:migrate
npm run db:status
npm run test:db
```

For an existing database, skip the Compose commands and use its connection string. Run integration tests only on a development or test database. The local Compose password is for loopback development only. Prisma generates the client on install. If install scripts were disabled, run `npm run db:generate`.

Use **Explore demo** for local previews and simulations without an account. This mode never saves decisions or requests orders. The workspace requires PostgreSQL. Run `npm run auth:setup` once to add missing auth settings to the ignored `.env.local`. Open the exact origin in `BETTER_AUTH_URL` (default `http://localhost:3000`). For upgrades, stop the old application first. Use `npm run db:migrate` so the SQL migration and Stage 2 agent conversion both run. See the [Stage 3 upgrade and API examples](docs/STAGE_3.md).

Optional Razorpay test credentials and Ollama settings can stay in `.env.local`. Keep secrets out of Git.

### Start

```bash
npm run dev
```

Open `http://localhost:3000`.

### Production build

```bash
npm run build
npm start
```

## Recommended project walkthrough

1. Register an account, publish the example under **Policies**, then select **Use in Firewall**. Attach an evaluator to this same policy in **Agents**.
2. Run a safe grocery transaction → `ALLOW` → Razorpay Test Mode order.
3. Run an electronics transaction → `REVIEW` → human approval → Razorpay Test Mode order.
4. Run an over-limit/high-risk transaction → `BLOCK` → Razorpay is not called.
5. Run the firewall integrity test → forged frontend `ALLOW` is rejected by the server.
6. Run the 120-transaction simulation and explain the measured metrics.
7. Lower the monthly budget to ₹1,000. Repeat the grocery preview and restore v1 as v3. Check each version in **History**.

## Limitations and production roadmap

This portfolio prototype uses synthetic data and a limited policy language. PostgreSQL provides persistent decision records. Transaction-bound approval, trusted spending history, retry deduplication and tamper-evident logging remain open problems.

A production version would add persistent tamper-evident audit storage, verified email and account recovery, a broader policy language, persistent budget accounting, replay/idempotency controls, comprehensive automated security testing, observability, rate limiting, and production-grade secret management.

## License

This project is provided as an educational portfolio and research prototype.
