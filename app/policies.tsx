"use client";
import { useEffect, useState } from "react";
import { History, Plus, ArrowRight, RotateCcw } from "lucide-react";
import { api, reason } from "./client";
import { compileVersion } from "@/lib/policySchema";
import type { Policy } from "@/lib/policy";

type Version = {
  id: string;
  number: number;
  createdAt: string;
  rules: Policy;
  policyText: string;
  restoredFrom: number | null;
};
export type SavedPolicy = {
  id: string;
  name: string;
  currentVersion: number;
  agents: { id: string; name: string }[];
  versions: Version[];
};

export function PolicyOptions({ policies }: { policies: SavedPolicy[] }) {
  return policies.map((p) => (
    <option value={p.id} key={p.id}>
      {p.name} · v{p.currentVersion} · {p.id.slice(0, 6)}
    </option>
  ));
}

const inr = (amount: number) => "₹" + amount.toLocaleString("en-IN", { maximumFractionDigits: 2 });
function rows(rules: Policy): Record<string, string> {
  const fields: Record<string, string> = {
    "Transaction cap": inr(rules.globalLimit),
    "Monthly budget": inr(rules.monthlyBudget),
    "Approval above": inr(rules.approvalAbove),
  };
  for (const category of new Set([
    ...Object.keys(rules.categoryLimits),
    ...rules.blockedCategories,
  ])) {
    const value = rules.categoryLimits[category];
    fields[category[0].toUpperCase() + category.slice(1)] = rules.blockedCategories.includes(
      category,
    )
      ? "Blocked"
      : value === 0
        ? "Review"
        : inr(value);
  }
  fields["Trusted merchants"] = rules.trustedMerchants.join(", ") || "None";
  return fields;
}

function RuleChanges({ draft, base }: { draft: Policy; base?: Policy }) {
  const current = base ? rows(base) : {};
  const next = rows(draft);
  return (
    <div className="rulesCompare">
      {Array.from(new Set([...Object.keys(next), ...Object.keys(current)])).map((label) => {
        const changed = !!base && current[label] !== next[label];
        return (
          <div key={label} className={changed ? "changed" : ""}>
            <span>{label}</span>
            <b>
              {changed && (
                <>
                  <del>{current[label] ?? "Unspecified"}</del> →{" "}
                </>
              )}
              {next[label] ?? "Unspecified"}
            </b>
          </div>
        );
      })}
    </div>
  );
}

export function Policies({
  initialPolicy,
  onUse,
}: {
  initialPolicy: string;
  onUse: (id: string) => void;
}) {
  const [list, setList] = useState<SavedPolicy[]>([]),
    [selected, setSelected] = useState<SavedPolicy | null>(null);
  const [text, setText] = useState(initialPolicy),
    [name, setName] = useState("");
  const [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(true);
  const active = selected?.versions[0];
  const dirty = active ? text !== active.policyText : !!name || text !== initialPolicy;
  let draft: Policy | undefined,
    invalid = "";
  try {
    draft = active && !dirty ? active.rules : compileVersion(text);
  } catch (e) {
    invalid = reason(e);
  }
  async function load(id?: string, success = "") {
    setBusy(true);
    setError("");
    setNotice(success);
    try {
      const { policies } = await api("policies");
      setList(policies);
      const saved: SavedPolicy | null = id ? (await api("policies?id=" + id)).policy : null;
      setSelected(saved);
      setName(saved?.name ?? "");
      setText(saved?.versions[0].policyText ?? initialPolicy);
    } catch (e) {
      setError(reason(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    load();
  }, []);
  function choose(id?: string) {
    if (!dirty || confirm("Discard this unsaved draft?")) load(id);
  }
  async function publish(restoreVersion?: number) {
    if (busy) return;
    if (selected) {
      const message = restoreVersion
        ? "Restore v" + restoreVersion + " as a new version?"
        : "Publish v" + (selected.currentVersion + 1) + "?";
      if (!confirm(message + " Future requests from all linked agents will use these rules."))
        return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (selected) {
        const { version } = await api(
          "policies",
          {
            policyId: selected.id,
            expectedVersion: selected.currentVersion,
            ...(restoreVersion ? { restoreVersion } : { policyText: text }),
          },
          "PATCH",
        );
        await load(
          selected.id,
          "Published v" + version.number + (restoreVersion ? " from v" + restoreVersion : "") + ".",
        );
      } else {
        const { policy } = await api("policies", { name, policyText: text });
        await load(
          policy.id,
          "Published v1. Assign this policy to an agent or try it in Firewall.",
        );
      }
    } catch (e) {
      setError(reason(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="wrap identity policies">
      <div className="eyebrow">SPENDING RULES</div>
      <h1>Policies</h1>
      <div className="policyLayout">
        <aside>
          <button disabled={busy} className="primary" onClick={() => choose()}>
            <Plus size={16} /> New policy
          </button>
          {list.length === 0 && !busy && <p>Your saved policies will appear here.</p>}
          {list.map((item) => (
            <button
              key={item.id}
              disabled={busy}
              className="policyLink"
              aria-current={item.id === selected?.id ? "true" : undefined}
              onClick={() => choose(item.id)}
            >
              <strong>{item.name}</strong>
              <small>
                v{item.currentVersion} · {item.agents.length} active{" "}
                {item.agents.length === 1 ? "agent" : "agents"} · {item.id.slice(0, 6)}
              </small>
            </button>
          ))}
        </aside>
        <section>
          {error && (
            <div className="issue" role="alert">
              {error}{" "}
              <button className="plain" onClick={() => choose(selected?.id)}>
                Reload
              </button>
            </div>
          )}
          {notice && (
            <p className="boundPolicy" role="status">
              {notice}
            </p>
          )}
          <form
            className="card"
            onSubmit={(e) => {
              e.preventDefault();
              publish();
            }}
          >
            {selected ? (
              <>
                <span className="pill ALLOW">ACTIVE · v{selected.currentVersion}</span>
                <h2>{selected.name}</h2>
                <small>
                  {selected.agents.length
                    ? "Applied to " + selected.agents.map((a) => a.name).join(", ")
                    : "No active agents linked"}
                </small>
                <button
                  className="plain"
                  type="button"
                  disabled={busy || dirty}
                  onClick={() => onUse(selected.id)}
                >
                  Use in Firewall <ArrowRight size={14} />
                </button>
              </>
            ) : (
              <>
                <h2>New spending policy</h2>
                <label>
                  Policy name
                  <input
                    disabled={busy}
                    value={name}
                    maxLength={96}
                    required
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Grocery purchases"
                  />
                </label>
              </>
            )}
            <label>
              Policy rules
              <textarea
                disabled={busy}
                value={text}
                maxLength={2000}
                required
                onChange={(e) => {
                  setText(e.target.value);
                  setNotice("");
                }}
              />
            </label>
            <small>
              Write the full policy. Omitted limits use defaults. Review the compiled rules before
              publishing.
            </small>
            <button
              className="primary full"
              disabled={busy || !draft || !name.trim() || (!!selected && !dirty)}
            >
              {selected ? "Publish v" + (selected.currentVersion + 1) : "Publish policy"}
            </button>
          </form>
          {selected && (
            <section className="card versions">
              <h2>
                <History size={20} /> Version history
              </h2>
              {selected.versions.map((version) => (
                <details key={version.id}>
                  <summary>
                    v{version.number} {version === active ? "· Active" : ""}{" "}
                    {version.restoredFrom ? "· Restored from v" + version.restoredFrom : ""}
                    <small>{new Date(version.createdAt).toLocaleString()}</small>
                  </summary>
                  <p>{version.policyText}</p>
                  <RuleChanges
                    draft={version.rules}
                    base={version === active ? undefined : active?.rules}
                  />
                  {version !== active && (
                    <button
                      disabled={busy || dirty}
                      className="plain"
                      onClick={() => publish(version.number)}
                    >
                      <RotateCcw size={15} /> Restore v{version.number}
                    </button>
                  )}
                </details>
              ))}
            </section>
          )}
        </section>
        <section className="card previewRules">
          <div className="eyebrow">{selected && dirty ? "PROPOSED CHANGES" : "COMPILED RULES"}</div>
          <p>
            {selected && dirty
              ? "Changes from v" + selected.currentVersion + " are highlighted."
              : "Includes default limits and merchant rules."}
          </p>
          {invalid ? (
            <p className="issue" role="alert">
              {invalid}
            </p>
          ) : (
            draft && <RuleChanges draft={draft} base={active?.rules} />
          )}
        </section>
      </div>
    </main>
  );
}
