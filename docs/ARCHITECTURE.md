# AgentPay Firewall — Architecture

## Trust boundaries

```mermaid
flowchart TD
  Browser[Browser session] --> Guard[Authenticate and check role]
  Agent[Agent key] --> Guard
  Guard -->|Denied| Stop[Stop before dispatch]
  Guard -->|Owner| Input[Owner policy]
  Guard -->|Agent| Pinned[Stored agent policy]
  Input --> Engine[Compile and evaluate]
  Pinned --> Engine
  Engine --> Record[Save scoped decision]
  Record -->|Preview or denial| Receipt[Private receipt]
  Record -->|Eligible test order with pending attempt| Provider[Razorpay Test Mode]
  Provider --> Outcome[Record outcome]
  Outcome --> Receipt
```

The guest demo runs the compiler and simulator locally. The diagram shows the authenticated preview and test order APIs. See the [role matrix](STAGE_2.md) for the other endpoints.

## Authorization invariant

The payment provider must only be reached after an independent server-side evaluation produces `ALLOW`, or produces `REVIEW` plus explicit human approval.

The frontend does not provide authoritative authorization. The LLM does not provide authoritative authorization.

## Request lifecycle

1. A caller submits a payment intent. The server resolves the session or key, checks permissions and derives owner and agent IDs.
2. Natural-language policy is interpreted into structured controls.
3. The server compiles the policy using the deterministic policy engine.
4. Transaction attributes are evaluated against the policy.
5. The firewall returns `ALLOW`, `REVIEW`, or `BLOCK` with checks and reasons.
6. `BLOCK` ends the request without calling Razorpay.
7. `REVIEW` stops an agent order. Only an owner can submit a new request with an approval signal.
8. The Razorpay route independently recompiles and evaluates the policy.
9. Each preview and order recheck stores a separate decision. A request ready for Razorpay also creates a pending attempt in the same local database transaction.
10. After commit, the server calls Razorpay Test Mode and saves the outcome. The owner or initiating agent can retrieve the receipt by UUID.

## Failure handling

- Missing/invalid request data → HTTP 400.
- Policy violation → `BLOCK` or `REVIEW`; payment provider is not called until authorized.
- Missing Razorpay credentials → execution stops safely.
- Database failure before dispatch → HTTP 503 with no provider call.
- Lost provider response → UNKNOWN. An interrupted final write can leave a PENDING attempt. A confirmed order ID is returned to the caller even if local finalization fails.
- LLM unavailable or malformed → deterministic policy interpretation remains available.

## Prototype limitations

The [decision store](STAGE_1.md) requires PostgreSQL for every authenticated preview and order. The guest demo saves no receipts. Owners can submit approval flags and prior spend. Agent requests start with zero prior spend. Policy versioning, transaction-bound approvals, atomic budget accounting, retry protection and tamper evidence remain future work.
