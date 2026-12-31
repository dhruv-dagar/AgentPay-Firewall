# Stage 2 · Accounts, agent identities and private history

> Historical walkthrough. Stage 3 changes how owners select policies and how agents receive updates. Use the [current upgrade guide](STAGE_3.md) for the latest branch.

## A 45-second interview answer

> In Stage 1 I could explain why a payment was blocked, but I couldn't prove who submitted it. In Stage 2 I gave people database sessions and agents separate, revocable keys. Each request goes through three checks. Who is calling? Can that role do this action? Does this particular record belong to them? For example, two agents can both evaluate payments, but each can only read its own receipts. Their owner can see both. I tested that using two accounts, two agents and real PostgreSQL constraints. All provider calls in the tests use mocks.

## Run it in WSL

Use Node 24 and your existing Docker Desktop integration. Keep the Stage 1 database and `.env`. Stop the old dev server before switching branches. Use a local development database with synthetic data.

```bash
cd ~/AgentPay-Firewall
git fetch origin
git switch stage-2/auth-agent-identities
npm ci
test -f .env || cp .env.example .env
npm run auth:setup
docker compose up -d --wait db
npm run db:migrate
npm run db:status
npm test
npm run test:db
npm audit
npm run build
npm run dev
```

- `auth:setup` generates a local signing secret and sets the application origin if missing. Run it again without changing the secret. Never commit or share `.env`, `.env.local`, passwords, cookies or keys.
- The local database URL in `.env.example` uses host port 5433. The migration is incremental. There should be two migrations, with none pending after deployment. No database reset is required.
- Expect 28 database-independent tests and 20 PostgreSQL tests. Six older route tests moved to the database suite because they now need real sessions. Tests use generated accounts and mock external calls. No Razorpay credentials are needed.
- Open [localhost:3000](http://localhost:3000). If Next starts on another port, use the intended port or change `BETTER_AUTH_URL` to match and restart. Switching between localhost and 127.0.0.1 changes the origin.

## Five-minute demonstration

1. Click **Explore demo** and evaluate a sample. The trail ends at `DEMO_ONLY`. No account data, server receipt or provider request is involved.
2. Choose **Sign in**, then **Create account**. Use a synthetic email and a unique password of 12–128 characters. Evaluate **Safe groceries** under the default policy. Open **History** and follow its receipt. Keep the URL for step 5.
3. In **Agents**, register an evaluator named Cart. Set its policy to `Monthly budget ₹1,000.` Copy the key before dismissing it. Use a second WSL terminal to run the following. The prompt hides the key and the command history contains only the variable name.

```bash
read -rsp "Agent key: " AGENT_KEY
echo
preview_cart() {
  printf 'Authorization: Bearer %s\n' "$AGENT_KEY" | \
    curl -sS -i -H @- -H 'Content-Type: application/json' \
    http://localhost:3000/api/evaluate \
    --data '{"transaction":{"merchant":"FreshMart","category":"groceries","amount":1280,"riskScore":12}}'
}
preview_cart
```

4. Expect HTTP 200 and a `BLOCK` verdict. The evaluation succeeded and ₹1,280 exceeds the agent's ₹1,000 budget. Refresh **History** to see Cart and the owner on separate rows. Rotate Cart's key and rerun `preview_cart` with the old key. Expect 401. Repeat the hidden prompt with the replacement key, verify success, revoke Cart and verify 401. Run `unset AGENT_KEY` and `unset -f preview_cart` afterwards.
5. Sign out and create a second account. Its history should be empty and the first owner's receipt URL should return 404. Sign back in as the first owner. The old decisions survive revocation. The second account cannot see the first owner's agents.

## What the server actually checks

| Capability | Owner session | Evaluator | Test operator |
|---|---|---|---|
| Manage keys and list account history | Own account | No | No |
| Evaluate an intent | Yes | Yes | Yes |
| Supply policy or prior spend | Yes | No | No |
| Request a Razorpay test order | Yes | No | Yes, subject to policy |
| Supply a review approval | Yes | No | No |
| Read a receipt | Own account | Own agent only | Own agent only |

`POST /api/auth/sign-up/email`, `POST /api/auth/sign-in/email` and `POST /api/auth/sign-out` are the only exposed auth flows. The server validates the origin and forwards an allowlist of fields. `GET /api/me` returns the signed-in owner. The server excludes session tokens from response JSON.

| Endpoint | Behavior |
|---|---|
| `GET /api/agents` | Owner's agents with a six-character key hint |
| `POST /api/agents` | Accepts name, policyText and optional role. Returns the agent and key once |
| `PATCH /api/agents` | Accepts id and action, either rotate or revoke |
| `POST /api/evaluate` | Saves a preview and returns the verdict and receipt |
| `POST /api/razorpay/order` | Independently evaluates and saves an order decision before any provider call |
| `GET /api/history?cursor=…` | Returns up to 20 decisions and a nextCursor. Omit the cursor for the first page |
| `GET /api/audit?id=…` | Returns a minimal receipt after an ownership check |
| `POST /api/interpret`, `/api/simulate`, `/api/whatif`, `/api/security-test` | Owner only. Guest simulations use local functions |

**Trace Cart's request through the code**

1. [Access checks](../lib/access.ts) resolve a bearer key by digest or look up an owner session. A mixed cookie and bearer request fails. A supplied ownerId, agentId or role never establishes identity.
2. The role table checks the action. Both [preview](../app/api/evaluate/route.ts) and [order](../app/api/razorpay/order/route.ts) use the same decisionInputs function. Agents cannot submit policyText, monthlySpend or humanApproved, even when false. The server loads their policy and recompiles it.
3. The [decision store](../lib/decisions.ts) writes the authenticated owner and optional agent. PostgreSQL checks the pair. A blocked decision gets a receipt without a provider attempt.
4. [History](../app/api/history/route.ts) filters by owner in SQL. A cursor must belong to that owner. Sorting by creation time and ID breaks timestamp ties. The query fetches one extra row to detect another page. Paise travel as a decimal string to preserve the database integer.
5. [Receipt lookup](../app/api/audit/route.ts) requires both the UUID and an ownership match. Agent requests add the agent ID to that filter.

## Why these choices?

| Interview question | Design and trade-off |
|---|---|
| Why Better Auth? | Its email/password flow and Prisma adapter fit the existing database. We avoided maintaining a custom password verifier and cookie protocol. The cost is an additional dependency and its account and session schema. |
| Why database sessions over self-contained JWTs? | Logging out removes the server session. The next lookup rejects a copied cookie. A self-contained token can remain valid until expiry unless we also track revocation. We accept a database lookup per request. Sessions expire after 24 hours without sliding refresh. |
| Why hash passwords and keys differently? | People choose passwords, so the installed auth library uses salted scrypt to make guesses expensive. We generate keys from 32 random bytes. An indexed SHA-256 digest lets us find a key without storing its full value. The visible suffix helps the owner recognize it. |
| Why both roles and ownership checks? | The role determines whether the caller may read a receipt. An ownership filter determines which receipt. Filtering in the UI alone would expose other users' records through the API. |
| Why store a policy on each agent? | A key holder who can pick a policy on every call could raise their own limits. Fixing the policy at registration closes that path. Changing the role or policy currently requires replacing the agent. Versioned policies come later. |
| Why revoke instead of delete? | We remove the active digest and keep the agent row, so historical decisions remain attributable. Rotation replaces the digest while preserving identity. Neither cancels requests already authorized. |
| Why keep old rows unassigned? | Stage 1 recorded no trustworthy owner. Assigning them to the first person to sign up would expose prior data. The migration uses a PostgreSQL NOT VALID check to enforce ownership on new writes without scanning or reassigning legacy rows. |
| Why a composite foreign key? | Separate foreign keys could each be valid even when the agent belongs to somebody else. The pair of agent ID and owner ID must match the same agent. A separate check prohibits an agent approval signal. |

## Debugging and interview follow-ups

- **401** means the credential is missing, expired, revoked, invalid or ambiguous.
- **403** can indicate a role restriction, origin mismatch, forbidden agent input or a denied order. Inspect the response. A policy denial includes a saved decision. Permission failures occur before evaluation.
- **404** for a receipt or active agent avoids confirming that another account owns the supplied ID.
- **503** can indicate missing auth configuration, an unavailable database or missing provider test credentials. Do not retry an uncertain provider outcome blindly.
- Read [the integration tests](../tests/identity.integration.ts) and [the migration](../prisma/migrations/20261229090000_identity/migration.sql) before an interview. A useful example is changing a decision to a different owner's ID and observing PostgreSQL reject the mismatch.

## Scope and rollout

This is a test-mode portfolio project. Registration does not verify email ownership. There is no recovery flow or MFA. Basic auth throttling is process-local and may share a bucket when no trusted client IP is available. A deployed instance needs a stable secret, its exact HTTPS origin, a migrated PostgreSQL database and a trusted proxy configuration. Keep shared Razorpay credentials disabled on public demos.

Order creation does not settle a payment. Risk scores still come from the caller. Each agent evaluation starts with zero prior spending. Two separate ₹700 requests could each pass a ₹1,000 monthly limit. A real ledger must reserve funds atomically. A signed-in owner can send a reusable approval boolean. Binding approval to an immutable transaction, policy version and one-time authorization is separate work. Idempotency and tamper-evident logging are also outstanding.

For an upgrade, stop Stage 1 writers before applying the migration. They cannot write the new required owner ID. Test on a development copy and back up valuable data before rollout. A code-only rollback to Stage 1 would leave those writers incompatible with the new check.
