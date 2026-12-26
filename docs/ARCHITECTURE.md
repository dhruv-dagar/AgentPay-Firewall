# AgentPay Firewall — Architecture

## Trust boundaries

```text
             AI AGENT / LLM
                    |
          interprets user intent
                    v
          +-------------------+
          | Policy Interpreter |
          +---------+---------+
                    |
             structured policy
                    v
          +-------------------+
          |  AgentPay Firewall |
          |-------------------|
          | limits            |
          | category rules    |
          | merchant trust    |
          | risk thresholds   |
          | approval gates    |
          | budget controls   |
          +---------+---------+
                    |
             deterministic
              authorization
                    |
          +---------+---------+
          |         |         |
        ALLOW    REVIEW     BLOCK
          |         |         |
          |      HUMAN       STOP
          |     APPROVAL      |
          +---------+---------+
                    |
             server re-check
                    |
                    v
          Razorpay Test Mode
                    |
                    v
               Audit trail
```

## Authorization invariant

The payment provider must only be reached after an independent server-side evaluation produces `ALLOW`, or produces `REVIEW` plus explicit human approval.

The frontend does not provide authoritative authorization. The LLM does not provide authoritative authorization.

## Request lifecycle

1. User/agent submits a payment intent.
2. Natural-language policy is interpreted into structured controls.
3. The server compiles the policy using the deterministic policy engine.
4. Transaction attributes are evaluated against the policy.
5. The firewall returns `ALLOW`, `REVIEW`, or `BLOCK` with checks and reasons.
6. `BLOCK` ends the request without calling Razorpay.
7. `REVIEW` pauses until a human approval signal is supplied.
8. The Razorpay route independently recompiles and evaluates the policy.
9. Each preview and order recheck stores a separate decision. A request ready for Razorpay also creates a pending attempt in the same local database transaction.
10. After commit, the server calls Razorpay Test Mode and saves the outcome. The browser receives a receipt that it can look up by UUID.

## Failure handling

- Missing/invalid request data → HTTP 400.
- Policy violation → `BLOCK` or `REVIEW`; payment provider is not called until authorized.
- Missing Razorpay credentials → execution stops safely.
- Database failure before dispatch → HTTP 503 with no provider call.
- Lost provider response → UNKNOWN. An interrupted final write can leave a PENDING attempt. A confirmed order ID is returned to the caller even if local finalization fails.
- LLM unavailable or malformed → deterministic policy interpretation remains available.

## Prototype limitations

The [decision store](STAGE_1.md) uses PostgreSQL when configured. Without a database, the demo keeps a maximum of 100 receipts per process. Production deployment would require persistent tamper-evident logging, authenticated agent identities, policy versioning, idempotency/replay protection, persistent budget accounting, observability, and stronger security testing.
