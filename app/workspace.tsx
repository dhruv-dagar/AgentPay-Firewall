"use client";
import { useState, useEffect, useRef, type FormEvent, type ReactNode } from "react";
import { ShieldCheck, KeyRound, Bot, History as Clock, ArrowRight, Copy } from "lucide-react";
import { api, reason } from "./client";
import { Policies, PolicyOptions, type SavedPolicy } from "./policies";
import "./identity.css";

type User = { name: string; email: string; ownerId: string };
type Agent = {
  id: string;
  name: string;
  role: "EVALUATOR" | "TEST_OPERATOR";
  keyHint: string;
  policy: Pick<SavedPolicy, "name" | "id" | "currentVersion">;
  revokedAt: string | null;
};
type Row = {
  id: string;
  merchant: string | null;
  amountPaise: string | null;
  source: string;
  createdAt: string;
  verdict: string;
  agent: { name: string } | null;
  policyVersion: { number: number; policy: { name: string } } | null;
  attempt: { status: string } | null;
};
const tabs = ["Firewall", "Policies", "Agents", "History"] as const;
function brand() {
  return (
    <div className="logo">
      <ShieldCheck aria-hidden="true" size={23} /> Agent<span>Pay</span> Firewall
    </div>
  );
}

export function Workspace({
  initialPolicy,
  children,
}: {
  initialPolicy: string;
  children: (
    demo: boolean,
    expire: () => void,
    selectedId: string,
    manage: () => void,
  ) => ReactNode;
}) {
  const [user, setUser] = useState<User | null>(),
    [demo, setDemo] = useState(false);
  const [tab, setTab] = useState<(typeof tabs)[number]>("Firewall");
  const [error, setError] = useState("");
  const changes = useRef<BroadcastChannel | null>(null);
  const [selectedId, setSelectedId] = useState("");
  function reset() {
    setSelectedId("");
    setUser(null);
    setDemo(false);
    setTab("Firewall");
    setError("");
  }
  useEffect(() => {
    let alive = true;
    const expire = () => {
      if (alive) reset();
    };
    window.addEventListener("session-ended", expire);
    fetch("/api/me", { cache: "no-store" })
      .then(async (r) => {
        const account = r.ok ? (await r.json()).user : null;
        if (alive) setUser(account);
      })
      .catch(expire);
    if (typeof BroadcastChannel !== "undefined") {
      changes.current = new BroadcastChannel("agentpay-session");
      changes.current.onmessage = expire;
    }
    return () => {
      alive = false;
      changes.current?.close();
      changes.current = null;
      window.removeEventListener("session-ended", expire);
    };
  }, []);
  function notify() {
    changes.current?.postMessage("changed");
  }
  async function signOut() {
    try {
      if (user) {
        await api("auth/sign-out", {});
        notify();
      }
      reset();
    } catch (e) {
      setError(reason(e));
    }
  }
  if (user === undefined)
    return (
      <main className="wrap" role="status">
        Opening AgentPay…
      </main>
    );
  if (!user && !demo)
    return (
      <Login
        explore={() => setDemo(true)}
        done={(u) => {
          notify();
          setUser(u);
        }}
      />
    );
  return (
    <div key={user?.ownerId || "demo"}>
      <header className="accountBar">
        {brand()}
        {user && (
          <nav aria-label="Workspace">
            {tabs.map((name) => (
              <button
                key={name}
                aria-current={tab === name ? "page" : undefined}
                onClick={() => setTab(name)}
              >
                {name}
              </button>
            ))}
          </nav>
        )}
        <div className="accountEnd">
          <span title={user?.email}>{user?.name || "Local demo"}</span>
          <button className="plain" onClick={signOut}>
            {demo ? "Sign in" : "Sign out"}
          </button>
        </div>
      </header>
      {error && (
        <p className="wrap issue" role="alert">
          {error}
        </p>
      )}
      {tab === "Firewall" ? (
        children(demo, reset, selectedId, () => setTab("Policies"))
      ) : tab === "Policies" ? (
        <Policies
          initialPolicy={initialPolicy}
          onUse={(id) => {
            setSelectedId(id);
            setTab("Firewall");
          }}
        />
      ) : tab === "Agents" ? (
        <Agents initialPolicy={initialPolicy} />
      ) : (
        <History />
      )}
    </div>
  );
}

function Login({ explore, done }: { explore: () => void; done: (user: User) => void }) {
  const [create, setCreate] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api(
        create ? "auth/sign-up/email" : "auth/sign-in/email",
        Object.fromEntries(new FormData(event.currentTarget)),
      );
      done((await api("me")).user);
    } catch (e) {
      setError(reason(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="entrance">
      <section>
        {brand()}
        <h1>
          Give agents limits.
          <br />
          <span>Keep control.</span>
        </h1>
        <p>
          Set spending rules for each agent and see why a payment was allowed, flagged for review or
          blocked.
        </p>
        <div className="sample" aria-label="Sample payment decisions">
          {[
            ["FreshMart", "₹1,280", "ALLOW"],
            ["TechHub", "₹1,800", "REVIEW"],
            ["TechHub", "₹12,999", "BLOCK"],
          ].map(([name, value, status]) => (
            <div key={status}>
              <span>{name}</span>
              <strong>{value}</strong>
              <b className={"pill " + status}>{status}</b>
            </div>
          ))}
        </div>
      </section>
      <form className="card identity" onSubmit={submit}>
        <div className="eyebrow">OWNER WORKSPACE</div>
        <h2>{create ? "Create account" : "Sign in"}</h2>
        {create && (
          <label>
            Name
            <input name="name" required maxLength={64} autoComplete="name" />
          </label>
        )}
        <label>
          Email
          <input type="email" name="email" required maxLength={254} autoComplete="email" />
        </label>
        <label>
          Password
          <input
            type="password"
            name="password"
            autoComplete={create ? "new-password" : "current-password"}
            required
            minLength={create ? 12 : 1}
            maxLength={128}
          />
        </label>
        {create && <small>Use at least 12 characters.</small>}
        {error && (
          <p role="alert" className="issue">
            {error}
          </p>
        )}
        <button disabled={busy} className="primary full">
          {busy ? "Please wait…" : create ? "Create account" : "Sign in"} <ArrowRight size={16} />
        </button>
        <button
          type="button"
          disabled={busy}
          className="plain full"
          onClick={() => {
            setError("");
            setCreate(!create);
          }}
        >
          {create ? "Already registered? Sign in" : "Create account"}
        </button>
        <button type="button" disabled={busy} className="explore" onClick={explore}>
          Explore demo without signing in →
        </button>
      </form>
    </main>
  );
}

function Agents({ initialPolicy }: { initialPolicy: string }) {
  const [agents, setAgents] = useState<Agent[]>(),
    [key, setKey] = useState(""),
    [error, setError] = useState("");
  const [busy, setBusy] = useState(false),
    [copied, setCopied] = useState(false);
  const [policies, setPolicies] = useState<SavedPolicy[]>([]);
  const [existing, setExisting] = useState("");
  async function refresh() {
    const [agents, policies] = await Promise.all([api("agents"), api("policies")]);
    setAgents(agents.agents);
    setPolicies(policies.policies);
  }
  useEffect(() => {
    refresh().catch((e) => setError(reason(e)));
  }, []);
  async function save(body: object, form?: HTMLFormElement) {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      const data = await api("agents", body, form ? "POST" : "PATCH");
      setKey(data.key || "");
      setCopied(false);
      form?.reset();
      if (form) setExisting("");
      window.scrollTo(0, 0);
      await refresh();
    } catch (e) {
      setError(reason(e));
    } finally {
      setBusy(false);
    }
  }
  function modify(agent: Agent, action: "rotate" | "revoke") {
    if (
      confirm(
        action === "rotate"
          ? "Replace this agent’s key? The old key will stop working."
          : "Revoke this agent permanently? Its history will remain available.",
      )
    )
      save({ id: agent.id, action });
  }
  return (
    <main className="wrap identity">
      <div className="eyebrow">ACCESS CONTROL</div>
      <h1>Agents</h1>
      {error && (
        <p role="alert" className="issue">
          {error}
        </p>
      )}
      {key && (
        <section className="card reveal" role="status">
          <b>
            <KeyRound size={16} /> Save this key now
          </b>
          <p>It appears only once. Keep it private and out of source control.</p>
          <code>{key}</code>
          <button
            className="plain"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(key);
                setCopied(true);
              } catch {
                setError("Select the key and copy it manually.");
              }
            }}
          >
            <Copy size={14} /> {copied ? "Copied" : "Copy key"}
          </button>
          <button className="plain" onClick={() => setKey("")}>
            Dismiss
          </button>
        </section>
      )}
      <div className="agentLayout">
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            save(Object.fromEntries(new FormData(e.currentTarget)), e.currentTarget);
          }}
        >
          <h2>Register agent</h2>
          <label>
            Agent name
            <input name="name" required maxLength={64} placeholder="Grocery assistant" />
          </label>
          <label>
            Role
            <select name="role">
              <option value="EVALUATOR">Evaluator · preview only</option>
              <option value="TEST_OPERATOR">Test operator · preview and test orders</option>
            </select>
          </label>
          <label>
            Spending policy
            <select
              value={existing}
              onChange={(e) => setExisting(e.target.value)}
              name={existing ? "policyId" : undefined}
            >
              <option value="">Create a dedicated policy</option>
              <PolicyOptions policies={policies} />
            </select>
          </label>
          {!existing && (
            <label>
              Policy text
              <textarea name="policyText" required maxLength={2000} defaultValue={initialPolicy} />
            </label>
          )}
          <small>
            Agents follow the latest published version. Neither role can approve a review. Monthly
            spend starts at zero for each request in this demo.
          </small>
          <button className="primary full" disabled={busy || !!key}>
            Generate key
          </button>
        </form>
        <section>
          <h2>Registered agents</h2>
          {!agents ? (
            <p>Loading agents…</p>
          ) : !agents.length ? (
            <div className="card">
              <Bot />
              <p>No agents yet. Register your first agent to get an API key.</p>
            </div>
          ) : (
            agents.map((agent) => (
              <article className="card agent" key={agent.id}>
                <b>{agent.name}</b>
                <span className={"pill " + (agent.revokedAt ? "BLOCK" : "ALLOW")}>
                  {agent.revokedAt ? "REVOKED" : "ACTIVE"}
                </span>
                <p>
                  {agent.role === "EVALUATOR" ? "Evaluator" : "Test operator"} · ••••{agent.keyHint}
                </p>
                <p className="boundPolicy">
                  {agent.policy?.name} · v{agent.policy?.currentVersion}
                </p>
                {!agent.revokedAt && policies.length > 1 && (
                  <details>
                    <summary>Change policy</summary>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const policyId = new FormData(e.currentTarget).get("policyId");
                        if (
                          policyId !== agent.policy.id &&
                          confirm("Apply this policy to future requests from " + agent.name + "?")
                        )
                          save({ id: agent.id, action: "assign", policyId });
                      }}
                    >
                      <label>
                        Assign policy
                        <select
                          key={agent.policy.id}
                          name="policyId"
                          defaultValue={agent.policy.id}
                        >
                          <PolicyOptions policies={policies} />
                        </select>
                      </label>
                      <button className="plain" disabled={busy || !!key}>
                        Apply policy
                      </button>
                    </form>
                  </details>
                )}
                {!agent.revokedAt && (
                  <>
                    <button
                      className="plain"
                      disabled={busy || !!key}
                      onClick={() => modify(agent, "rotate")}
                    >
                      Rotate key
                    </button>
                    <button
                      className="plain danger"
                      disabled={busy || !!key}
                      onClick={() => modify(agent, "revoke")}
                    >
                      Revoke
                    </button>
                  </>
                )}
              </article>
            ))
          )}
        </section>
      </div>
    </main>
  );
}

function History() {
  const [rows, setRows] = useState<Row[]>([]),
    [cursor, setCursor] = useState<string | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(true);
  async function load(after?: string) {
    setBusy(true);
    setError("");
    try {
      const data = await api("history" + (after ? "?cursor=" + encodeURIComponent(after) : ""));
      setRows((prev) => (after ? [...prev, ...data.records] : data.records));
      setCursor(data.nextCursor);
    } catch (e) {
      setError(reason(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    load();
  }, []);
  return (
    <main className="wrap identity">
      <div className="eyebrow">DECISION LOG</div>
      <h1>History</h1>
      <p>
        Previews and test order requests from your account and agents. An order is not a payment.
      </p>
      {error && (
        <p role="alert" className="issue">
          {error}
        </p>
      )}
      <section className="card">
        {!rows.length && !busy && !error && (
          <>
            <Clock />
            <p>No decisions yet. Evaluate a payment to save your first receipt.</p>
          </>
        )}
        {rows.map((row) => (
          <article key={row.id} className="record">
            <div>
              <b>{row.merchant || "Unknown merchant"}</b>
              <small>{new Date(row.createdAt).toLocaleString()}</small>
              <small className="boundPolicy">
                {row.policyVersion
                  ? row.policyVersion.policy.name + " · v" + row.policyVersion.number
                  : "Legacy snapshot"}
              </small>
            </div>
            <div>
              {row.agent ? "Agent · " + row.agent.name : "Owner"}
              <small>
                {row.source}
                {row.attempt ? " · " + row.attempt.status : ""}
              </small>
            </div>
            <strong>
              {row.amountPaise === null
                ? "—"
                : (Number(row.amountPaise) / 100).toLocaleString("en-IN", {
                    style: "currency",
                    currency: "INR",
                  })}
            </strong>
            <span className={"pill " + row.verdict}>{row.verdict}</span>
            <a href={"/api/audit?id=" + row.id} target="_blank" rel="noreferrer">
              Receipt ↗
            </a>
          </article>
        ))}
        {busy ? (
          <p>Loading history…</p>
        ) : (
          (cursor || error) && (
            <button className="plain" onClick={() => load(cursor || undefined)}>
              {error ? "Retry" : "Load more"}
            </button>
          )
        )}
      </section>
    </main>
  );
}
