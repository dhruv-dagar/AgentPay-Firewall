# Stage 3 · Policy management, structured validation and versioning

## A 45-second interview answer

> In Stage 2, changing an agent's spending rules meant replacing the agent. In Stage 3, I gave each policy a stable identity and stored each revision separately in PostgreSQL. Several agents can share a policy. On every request, the server loads the current revision, validates the stored rules with Zod and saves the exact version with the decision. I tested two editors publishing at the same time. Only one update succeeded. I also tested lowering a budget and restoring the previous rules. The result changed from allow to block and back to allow, while all three receipts still explained what happened.

## The example to remember

An owner sets a monthly budget for a grocery agent. A FreshMart request is ₹1,280 with risk score 12. Each request starts with zero prior spending.

| Action | Active version | Budget | Verdict | Reason |
|---|---|---:|---|---|
| Publish | v1 | ₹2,000 | ALLOW | The request fits the budget and grocery allowance |
| Lower the budget | v2 | ₹1,000 | BLOCK | The request exceeds the budget by ₹280 |
| Restore v1 | v3 | ₹2,000 | ALLOW | v3 copies v1's rules and records its origin |

The agent's ID and key stay the same. The receipt from v2 still points to v2. A rollback that overwrote v2 would remove the explanation for that denial.

## Upgrade from Stage 2 in WSL

Stop the old Next.js process first. Use a local development database. Preserve your existing `.env`, `.env.local` and Compose volume. Back up valuable data before migrating.

```bash
cd ~/AgentPay-Firewall
git fetch origin
git switch stage-3/policy-versioning
npm ci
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

A new checkout also needs `test -f .env || cp .env.example .env` before setup. The expected host database port is 5433. Open [localhost:3000](http://localhost:3000) using the configured auth origin.

- Expect three migrations and no pending migration. On a Stage 2 database the first run prints the number of converted agents. A rerun should report zero.
- Run the full `npm run db:migrate` command. It runs Prisma's SQL deployment followed by [the conversion script](../scripts/migrate-policies.ts). SQL alone leaves the legacy agents waiting for conversion.
- Expect 32 database-independent tests and 26 PostgreSQL integration tests. The tests use synthetic accounts and mock provider calls. Real payment keys are unnecessary.
- Stage 2 applications cannot write new unversioned decisions after migration. A rollback to Stage 2 code alone would leave the old writer incompatible. Restoring a spending policy in the UI is a separate operation.

## Five-minute manual demo

1. Sign in. Existing agents should have individual policies named after them. Earlier decisions show **Legacy snapshot**. The migration cannot prove which historical revision they came from.
2. In **Policies**, create **Grocery spending** with `Monthly budget ₹2,000. Electronics require approval.` Inspect the compiled rules, including the defaults, and click **Publish policy**.
3. Choose **Use in Firewall**, then **Safe groceries** and **Evaluate payment request**. Open the receipt and find `policyVersion.number`. It should be 1.
4. In **Agents**, register an evaluator and choose **Grocery spending** in the policy selector. Existing agents can use **Change policy** when multiple policies exist. To test the agent from WSL, use the terminal example below.
5. Reopen **Policies** and choose **Grocery spending**. Change only ₹2,000 to ₹1,000. Inspect the highlighted change, confirm the affected agents and publish v2. Repeat the same request and expect a block.
6. Expand v1 in **Version history** and choose **Restore v1**. Confirm that v3 shows its source. Repeat the request and open **History**. The original receipts still show their original versions.
7. Open the same policy in two tabs. Change the budget in each. Publish in tab A, then publish in tab B. Tab B should show a conflict. Copy any edits you want to retain before reloading the current version.
8. For an invalid-input check try `Monthly budget ₹1.001`. Publication should be disabled. A different account should see none of the first account's policies.

### Optional agent request

Keep the key private. In a second Bash terminal, enter the key at the hidden prompt. This sends it through curl's header input without writing the key into the command line.

```bash
read -rsp "Agent key: " AGENT_KEY
echo
evaluate_groceries() {
  printf 'Authorization: Bearer %s\n' "$AGENT_KEY" | \
    curl -sS -H @- -H 'Content-Type: application/json' \
    http://localhost:3000/api/evaluate \
    --data '{"transaction":{"merchant":"FreshMart","category":"groceries","amount":1280,"riskScore":12}}' \
    | node -e 'const r=JSON.parse(require("fs").readFileSync(0,"utf8")); console.log(r.error || [r.decision,r.receipt.policyVersion.number])'
}
evaluate_groceries
```

Run `evaluate_groceries` again after publishing and after restoring. When finished run `unset AGENT_KEY` and `unset -f evaluate_groceries`. A successful evaluation can return HTTP 200 and a BLOCK verdict. The server successfully evaluated a transaction and denied permission to proceed.

## How it works

### 1. Store the policy separately from each revision

| Record | Responsibility |
|---|---|
| SpendingPolicy | Stable policy ID, owner, name and current version number |
| PolicyVersion | Unique revision ID, policy ID, owner, revision number, original text, validated JSON rules, schema version, timestamp and optional restore source |
| Agent | Links to the stable policy and follows its active version |
| DecisionRecord | Links to the exact revision and retains a copy of the evaluated rules and checks |

A **policy version** changes when an owner edits a limit. A **schema version** changes when the program needs a different data format. All three versions in the grocery example use schema 1.

The [Prisma schema](../prisma/schema.prisma) uses composite foreign keys so an agent cannot point to another owner's policy and a decision cannot point to another owner's revision. The [SQL migration](../prisma/migrations/20261231090000_policy_versions/migration.sql) prevents updates and individual revision deletion. It permits cascading cleanup of an entire unreferenced policy. No policy deletion endpoint is exposed.

### 2. Validate at publication and execution

TypeScript checks code while developing. HTTP requests and JSON read from the database arrive at runtime. [Zod schemas](../lib/policySchema.ts) check the shape and values of both. The server accepts only supported publication fields. It compiles the text itself, checks non-negative INR amounts to paise precision and rejects malformed or unsupported snapshots. A database failure or unreadable rules stop execution before a provider call.

The parser handles a constrained set of phrases. A publication needs at least one recognized rule. Other prose can be ignored. Each publication replaces the full policy, so omitted limits use defaults. Users should inspect the compiled rules, particularly when deleting a sentence. An Ollama suggestion has no authority to publish rules or authorize an order.

### 3. Prevent lost updates

[The policy route](../app/api/policies/route.ts) uses optimistic concurrency control. The owner sends the version they saw. In one transaction the server updates the policy only where the owner, policy ID and current version all match, then inserts a new revision. The unique pair of policy ID and version number is a second safeguard. A failed insertion rolls back the increment.

```mermaid
sequenceDiagram
    participant A as Editor A
    participant DB as PostgreSQL
    participant B as Editor B
    A->>DB: Read v1
    B->>DB: Read v1
    A->>DB: Update if current is 1
    DB-->>A: Commit v2
    B->>DB: Update if current is 1
    DB-->>B: No matching row
    Note over B: HTTP 409, reload and reconcile
```

A preliminary read alone leaves a race between reading and writing. The conditional update settles that race. Editors do not hold database locks while people type.

### 4. Resolve and record each decision

Both [preview](../app/api/evaluate/route.ts) and [test order](../app/api/razorpay/order/route.ts) call [decide](../lib/decisions.ts). It takes short PostgreSQL shared row locks on the applicable agent assignment and policy while checking the active version and saving the decision. Several readers can proceed together. A conflicting policy edit or reassignment waits until that transaction finishes.

The order path independently checks the active version. If an owner previewed v1 and another tab published v2, a v1 order receives 409 before provider execution. The database transaction ends before external HTTP. A later change cannot cancel an already authorized request.

## API changes for Stage 2 clients

All writes using a browser session require the configured origin. The policies endpoints require the owner session. The examples use illustrative IDs.

| Request | Required fields or result |
|---|---|
| GET /api/policies | Owner's policies with latest revision and active agent names |
| GET /api/policies?id=UUID | All revisions for that owner and policy, newest first |
| POST /api/policies | name and policyText create v1 |
| PATCH /api/policies | policyId, expectedVersion and exactly one of policyText or restoreVersion |
| POST /api/agents | name, optional role and either policyId or policyText for a dedicated policy |
| PATCH /api/agents | id, action set to assign and policyId. Rotation and revocation still work |
| POST /api/evaluate and /api/razorpay/order | Owner sends transaction, policyId and expectedVersion. An agent sends transaction with its bearer key |
| GET /api/history and /api/audit?id=UUID | Include version metadata. Historical unversioned receipts have a null policyVersion |

The owner evaluation and order endpoints reject inline policy text. The editor, interpretation and simulation tools still accept draft text. Local draft previews do not create receipts or submit orders.

## Interview follow-ups

**Why keep both a version reference and a JSON copy?** The reference groups decisions by revision. The copy lets an investigator inspect exactly which rules the evaluator consumed without reconstructing them from text. This costs storage. Stored snapshots alone do not reproduce every future evaluator build.

**Why use PostgreSQL and Prisma together?** Prisma handles typed queries and ordinary transactions. SQL provides row locks and a trigger for invariants that the generated client alone cannot enforce. That introduces PostgreSQL-specific code to test and maintain.

**Why let agents follow the current version?** One policy update can tighten limits for every linked agent immediately on subsequent requests. An accidental edit also affects all of them. The UI shows affected agents, provides a rule comparison and supports restoring prior rules. Pinning individual versions would allow gradual rollout but would require tracking which agents still use an old limit.

**What is still missing?** An owner approval is still a reusable boolean. Stage 4 should bind it to a specific transaction and policy version. Agent requests start with zero prior monthly spend. Two independent ₹700 orders could both pass a ₹1,000 budget. Atomic reservation, retry protection, independent risk data and tamper-evident logs remain separate work. This is a sandbox for test orders.

## Evidence and résumé wording

See [validation tests](../tests/schema.test.ts) and [database integration tests](../tests/policies.integration.ts) for malformed snapshots, two simultaneous editors, owner isolation, stale orders, reassignment and restoration.

> Implemented versioned spending policies in TypeScript and PostgreSQL with Zod validation, optimistic concurrency control, and per-decision revision tracking. Verified policy rollback and account isolation in a 58-test suite.
