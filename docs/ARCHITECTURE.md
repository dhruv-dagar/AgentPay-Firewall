# AgentPay Firewall — Architecture

## Trust boundaries

```mermaid
flowchart TD
  Browser[Browser session] --> Guard[Authenticate and check role]
  Agent[Agent key] --> Guard
  Guard -->|Denied| Stop[Stop before dispatch]
  Guard -->|Owner| Input[Policy ID and expected version]
  Guard -->|Agent| Pinned[Agent policy assignment]
  Input --> Engine[Validate and evaluate active version]
  Pinned --> Engine
  Engine --> Record[Save scoped decision]
  Record -->|Preview or denial| Receipt[Private receipt]
  Record -->|Eligible test order with pending attempt| Provider[Razorpay Test Mode]
  Provider --> Outcome[Record outcome]
  Outcome --> Receipt
```

The guest demo runs the compiler and simulator locally. The diagram shows the authenticated preview and test order APIs. See the [policy API guide](STAGE_3.md) for the other endpoints.

## Authorization invariant

The payment provider must only be reached after an independent server-side evaluation produces `ALLOW`, or produces `REVIEW` plus explicit human approval.

The frontend does not provide authoritative authorization. The LLM does not provide authoritative authorization.

## Request lifecycle

1. A caller submits a payment intent. The server resolves the session or key, checks permissions and derives owner and agent IDs.
2. The server locks the active agent assignment for shared reading, or checks an owner's policy selection.
3. It takes a shared lock on the policy, checks the requested version when applicable, then loads the stored rules and validates them with Zod. Compilation happens at publication.
4. Transaction attributes are evaluated against the policy.
5. The firewall returns `ALLOW`, `REVIEW`, or `BLOCK` with checks and reasons.
6. `BLOCK` ends the request without calling Razorpay.
7. `REVIEW` stops an agent order. Only an owner can submit a new request with an approval signal.
8. The order route independently resolves and evaluates the active rules. A version change after preview requires the owner to review the new rules.
9. Each preview and order recheck stores a separate decision linked to its exact version. A request ready for Razorpay also creates a pending attempt in the same local database transaction.
10. After commit, the server calls Razorpay Test Mode and saves the outcome. The owner or initiating agent can retrieve the receipt by UUID.

## Failure handling

- Stale version on publication, owner preview or order → HTTP 409.
- Missing/invalid request data → HTTP 400.
- Policy violation → `BLOCK` or `REVIEW`; payment provider is not called until authorized.
- Missing Razorpay credentials → execution stops safely.
- Database failure before dispatch → HTTP 503 with no provider call.
- Lost provider response → UNKNOWN. An interrupted final write can leave a PENDING attempt. A confirmed order ID is returned to the caller even if local finalization fails.
- LLM unavailable or malformed → deterministic policy interpretation remains available.

## Prototype limitations

The [decision store](STAGE_1.md) requires PostgreSQL for every authenticated preview and order. The guest demo saves no receipts. Owners can submit approval flags and prior spend. Agent requests start with zero prior spend. Transaction-bound approvals, atomic budget accounting, retry protection and tamper evidence remain future work.


## Publication and migration

[Policy management](STAGE_3.md) separates a stable policy ID from the immutable version ID stored with a decision. An owner publishes by conditionally incrementing the current version and inserting the next revision in the same database transaction. Existing agents follow the active version. Their old decisions always refer to the version used at evaluation. A restore copies an earlier snapshot into a new revision.

The Stage 3 migration converts existing agents one at a time and preserves their keys. Older decisions keep the original JSON. Signed-in drafts and the public demo can run local previews without creating a database record.
