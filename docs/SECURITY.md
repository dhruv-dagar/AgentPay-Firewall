# Security Notes

## Threat model

AgentPay Firewall assumes that both model output and browser input can be incorrect or malicious.

### Protected boundary

The critical authorization boundary is the server-side firewall immediately before Razorpay execution.

### Controls demonstrated

- Database-backed owner sessions and role-scoped, revocable agent keys
- Owner checks on reads and writes, including history pagination
- Absolute per-transaction cap
- Category-level autonomous allowances
- Explicit human-review gate
- Risk threshold
- Trusted-merchant checks
- Server-side policy recompilation
- Server-side transaction re-evaluation
- Block-before-provider behavior
- Server-written decision records and individual receipt lookup
- Decision-integrity test against a forged frontend `ALLOW`
- Baseline browser security headers

### Important invariant

A browser request cannot directly select the firewall decision. The Razorpay route evaluates the transaction independently and only proceeds for a server-side `ALLOW`, or a server-side `REVIEW` accompanied by an approval signal.

The server derives the owner from a session or active agent key. Owners can submit policies, prior spend and a boolean approval. Agents use the stored policy, start with zero prior spend and cannot approve a review. All callers still supply transaction details and risk scores. There is no cumulative ledger. A signed-in owner can send `humanApproved: true` on a new request. That signal is reusable and is not bound to an earlier review.

## Credential and receipt access

- Better Auth manages password hashing and database sessions. Browser writes require the configured origin. Use HTTPS outside loopback and keep the auth secret stable and private.
- A bearer key grants the agent's privileges to anyone who holds it. Use a separate key per integration. Avoid logging cookies, authorization headers or issuance responses. Revoke a lost key. Revocation affects subsequent authentication checks and cannot recall an in-flight provider request.
- A receipt requires its owner or original agent. Legacy rows remain unassigned. History and agent management are owner-only. PostgreSQL has no automatic retention policy yet. Guest previews run locally.
- Registration is open without email verification. Use synthetic data and isolated test credentials. Anyone who can register can request test orders against the configured sandbox. Avoid enabling shared provider credentials on a public instance. Configure trusted proxy headers and shared rate limiting before scaling out.

## AI trust boundary

The LLM is treated as an untrusted policy-interpreter component. Its structured output is sanitized and the payment route does not consume the browser's interpreted policy as an authorization decision; it recompiles the original policy text through the deterministic compiler before execution.

If the local LLM is unavailable or returns malformed output, the deterministic interpreter remains available.

## Demonstrated integrity scenario

The application intentionally submits a forged frontend `ALLOW` for a transaction that violates the server-side policy. The server independently evaluates it as `BLOCK`, and the execution path does not call Razorpay.

This demonstrates decision integrity at the application boundary. It is not a complete penetration test.

## What this prototype does not claim

This project is not a production security certification, fraud model, or complete penetration test. Its simulation data is synthetic, its database records can be modified by a privileged operator, approval is not bound to a specific immutable intent, and its policy language is intentionally constrained.

## Production hardening roadmap

1. Add email verification, recovery, agent key expiry and account-level quotas.
2. Bind approval to an exact transaction/policy hash.
3. Persist policy versions and make every authorization decision version-addressable.
4. Store audit records in tamper-evident durable storage.
5. Add idempotency keys and replay protection around payment execution.
6. Make budget accounting atomic and persistent.
7. Add rate limits, abuse detection, CSRF strategy where applicable, and operational alerting.
8. Add automated API, integration, fuzzing, and adversarial security tests.
9. Use managed secret storage and rotation for payment credentials.
