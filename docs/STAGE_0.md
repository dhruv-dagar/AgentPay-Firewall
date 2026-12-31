# Stage 0 | Explaining a payment decision

> Historical walkthrough. For current setup, session requirements and receipt access see [Stage 3](STAGE_3.md).

## The 45-second answer

> I built a demo that checks payment requests against spending rules before creating a Razorpay test order. I found two bugs that the original tests missed. The example policy used the same amounts as the defaults, so even a broken parser appeared to work. The evaluator also skipped the monthly check whenever previous spending was zero. I wrote tests with different amounts, separated parsing from evaluation, and made every purchase pass a remaining-budget check in integer paise. The order endpoint repeats the evaluation. I used a mock provider to verify that blocked requests never reached it in the tested cases. The next challenge is storing trusted policies and spending history on the server.

## Explain one payment from start to finish

Keep the **Safe groceries** sample selected. FreshMart is a trusted merchant, the amount is ₹1,280, and the risk score is 12. The demo assumes zero prior spend when the field is omitted. Change one rule at a time.

| Policy text to paste | Decision | What determines the result |
|---|---|---|
| ₹2,000 on groceries. ₹9,000 per month. | ALLOW | The purchase fits both limits. |
| ₹750 on groceries. ₹9,000 per month. | REVIEW | The amount is ₹530 above the autonomous grocery allowance. A person may approve it. |
| ₹750 on groceries. ₹1,000 per month. | BLOCK | The purchase exceeds the remaining monthly budget by ₹280. Approval cannot override this. |
| ₹1,280 on groceries. ₹1,280 per month. | ALLOW | Both limits are inclusive. Equality is permitted. |

In the third case, the compiler produces a ₹750 category limit and a ₹1,000 monthly budget. The evaluator compares 128,000 paise with 100,000 remaining paise. It records the category review and the budget failure. The failure takes precedence. The order route returns HTTP 403 before contacting the provider, even if the request contains an approval flag.

### Trace the code

1. [The compiler](../lib/compilePolicy.ts) copies the defaults, associates each amount with nearby rule words and applies category instructions. A category allowance of zero means every positive purchase requires review. An explicit block is stored separately.
2. [Money conversion](../lib/money.ts) accepts non-negative numeric rupee values representable in whole, safe integer paise. Transaction amounts must also be positive. For example, ₹0.001 is rejected instead of rounded into a different payment.
3. [The evaluator](../lib/policy.ts) validates inputs and collects rule results. Any failed rule gives `BLOCK`. Otherwise, any review rule gives `REVIEW`. The remaining requests receive `ALLOW`. The same checks generate the explanations.
4. [The preview route](../app/api/evaluate/route.ts) reports the decision. [The order route](../app/api/razorpay/order/route.ts) compiles and evaluates again before checking the demo approval flag and test credentials. Its provider call creates a test order. It does not capture a payment.
5. [The dashboard](../app/page.tsx) displays the enforced rules, keeps an optional model suggestion separate, and clears results when the policy changes. The browser requests a separate in-memory audit write. This write can fail independently.

## Design choices and trade-offs

| Interview question | Reasoning |
|---|---|
| Why separate compilation from evaluation? | Compilation answers “what are the rules?” Evaluation answers “does this purchase fit?” A parser test can directly inspect the resulting limit. The simulator can compile once and evaluate 120 independent requests. |
| Why use a small parser instead of asking an LLM to approve payments? | Explicit rules give repeatable decisions and inspectable reasons. An LLM can suggest an interpretation, but its output may differ between runs. The trade-off is limited language coverage. |
| Why use paise instead of floating-point rupee arithmetic? | In JavaScript, 0.1 + 0.2 can be slightly larger than 0.3. A ₹0.20 purchase should exactly fit a ₹0.30 budget after ₹0.10 spent. In paise the comparison is 20 > 30 − 10, which is false. Subtracting first also avoids adding two large integers. |
| Why collect checks instead of returning on the first review? | A later budget failure must override a category review. Collecting checks also explains both outcomes. Invalid input can stop early because the remaining checks need valid numbers. |
| Why repeat evaluation before creating the order? | A preview is informational. Repeating the check makes the order independent of a claimed decision. The demo still accepts client-supplied policy text, risk and spending data. Their origin remains a separate trust problem. |
| Why keep Node's test runner? | The project already uses it. It supports assertions and mock functions, so adding another framework would introduce setup without improving coverage of these rules. Mocking the provider measures call counts without credentials. A real provider integration test remains separate. |
| Why not add a database immediately? | The zero-spend bug occurs even with perfect storage. A pure evaluator makes the rule testable first. Persistent storage and concurrency control address a different failure mode. |

## Questions worth rehearsing

**How did the old tests miss this?** The old parser looked for an amount after a category word. The example said “₹2,000 on groceries”, so it could quietly keep the ₹2,000 default. Changing that amount to ₹750 and checking the compiled field exposed the bug. Checking only the final decision can also hide a parser error if another rule blocks the same purchase.

**What if two requests arrive at once?** With ₹1,000 remaining, two ₹700 requests can each pass the same snapshot. Together they exceed the budget by ₹400. A later stage should reserve funds atomically in the database before provider execution, then reconcile success, failure and retries. Stage 0 only evaluates a supplied snapshot.

**Is approval authenticated?** No. A review requires the literal boolean `true`, so the string `"false"` cannot count as approval. A boolean does not identify a person. A future design needs an authenticated approver, a specific transaction and policy version, expiry and one-time use.

**What does 31 out of 31 mean?** The synthetic generator produced 31 cases with risk scores of at least 80. That same threshold is a hard rule. Blocking all 31 verifies rule enforcement on the fixture. It says nothing about real-world fraud prediction. The 120 transactions are independent scenarios, each starting at zero spend.

**How expensive is it?** With the current fixed category vocabulary, the compiler scans the text for amounts and category instructions. Each evaluation checks a fixed set of rules plus linear searches through the merchant and blocked-category lists. For large lists, precomputed sets could reduce lookup cost. No latency benchmark was run.

## Supported examples and limits

- Try `Groceries up to Rs. 1.5k`, `₹750 on groceries`, `Global limit INR 3100`, `₹5,000 per transaction`, `Monthly budget ₹9,000`, `Approval above ₹1,200`, `Electronics require approval` and `Block travel`.
- Use one clear rule per sentence. Unmatched numeric amounts produce a validation error. Unrecognized words can still be ignored, and omitted fields use defaults. Repeated numeric assignments use the last recognized value. Check the compiled rules before evaluating.
- A recognized category above its allowance, an unknown category, an explicit approval request or an untrusted merchant above ₹1,000 triggers review unless a hard rule fails. A score of 80 or above, an explicit category block, a cap violation or a monthly overrun blocks the transaction.
- Unknown categories now require review. This conservative default reduces automatic approvals when the vocabulary is incomplete. It can also send legitimate new categories to human review.

## Reproduce the checks

Use Node 20.6 or later with npm. From a checkout of the repository run

```bash
git fetch origin
git switch stage-0/policy-correctness
npm ci
npm test
npm run build
npm start
```

Open [the local dashboard](http://localhost:3000). No API keys or model are needed for these checks.

1. Under the example policy, choose **Interpret policy**. Electronics should show **HUMAN APPROVAL**. Choose **Electronics for review** and evaluate, then try **Expensive electronics**. Expect review followed by a block.
2. Try the four grocery examples above. Read the monthly and category rows together. Changing the policy should clear previous results.
3. Reload the default policy and run the simulation. Expect 17 allowed, 42 reviewed and 61 blocked. Adjust the what-if slider and check that the original results stay unchanged.
4. Enter `Monthly budget ₹1.001`. Expect a validation message. No test order is needed.

The [original cases](../tests/policy.test.ts), [regressions](../tests/regression.test.ts) and [route tests](../tests/routes.test.ts) run together with `npm test`. The automated suite has 30 cases. The dashboard walkthrough is separate.
