# Kilo free-model check: a model that lists $0 but isn't marked free

Read-only report for 1.68 (item 4). **No behaviour was changed**: the owner decides.
Every result below comes from fake `kilo models` / `kilo run --format json` text
fed to the real functions in `bin/kilo-free.mjs` (`isFreeModel`, `pickFreeModel`,
`kiloArgs`, `costCheck`) and `kiloPaidVerdict` in `bin/constance-agents.mjs`. No
real `kilo` was run and no real home folder was read.

## How the check decides today

`isFreeModel(id, entry)` calls a model free only when:

1. the id is `kilo-auto/free`, or ends in `/free` or `:free` — unless the entry
   reports a positive cost, which vetoes it; or
2. the entry reports `cost.input === 0` **and** `cost.output === 0` **and** is
   tagged free: `free: true`, or a `tag`/`tags`/`labels` value of `"free"`.

Anything else is "not free". Unknown is never free.

## What happens to a $0 model that isn't marked free

Fake `kilo models --verbose` entry (cost 0/0, no free marker):

```json
{ "id": "acme/coder-lite", "cost": { "input": 0, "output": 0 } }
```

| Step | Result |
| --- | --- |
| `isFreeModel` with that entry | **false** (cost is 0/0 but no free tag) |
| same entry with `"isFree": false` | false |
| same entry with `"isFree": true` | **false** — `isFree` (Kilo's own field) is not read; only `free: true` or a `"free"` tag count |
| same entry with `"free": true` | true |
| plain `kilo models` line `acme/coder-lite` (live list, no prices) | not free (no entry, id has no free marker) |
| `pickFreeModel` | skips it, falls back to `kilo/kilo-auto/free` |
| `kiloArgs("…", that model)` | throws `kilo model "acme/coder-lite" is not a known free model` (launch refused) |
| a run whose JSON stream reports `providerID: "acme", modelID: "coder-lite", cost: 0` | `costCheck` → `non-free model acme/coder-lite`; `kiloPaidVerdict` fails the job: "kilo used a paid model or reported cost > 0: non-free model acme/coder-lite" |

So a $0-but-unmarked model is treated exactly like a paid one: never picked,
refused at launch, and a run that lands on it fails the free-model check even
though it reported cost 0.

### Why this matters now

Kilo's auto router `kilo/kilo-auto/free` rotates through server-chosen free
models (docs/agents-freebuff-kilo.md lists `reflection/beam-free` among them).
`reflection/beam-free` ends in `-free`, not `/free` or `:free`, so
`isFreeModel("reflection/beam-free")` is **false**, and a run whose event
stream names that resolved model fails the check with
`non-free model reflection/beam-free` while costing nothing. This is a likely
cause of "every Kilo job fails the free-model check" (the owner's pause on Kilo).
It was not confirmed against a real Kilo log in this step.

## Option A — keep the strict rule (fail closed)

Leave `isFreeModel` as it is. A $0 model counts only when its id or a free tag
says so.

- Pro: nothing that might bill ever passes; a cost field that is 0 today can
  become positive tomorrow, and `cost: 0` in a stream may simply be unreported.
- Con: Kilo jobs keep failing whenever the auto router resolves to a free model
  whose id doesn't match (`beam-free`), and Kilo's own `isFree: true` is
  ignored. The 1.68 fail-streak pause then parks Kilo after 3 such jobs, so the
  cost is lost Kilo capacity, not money.

## Option B — trust Kilo's own free marker and $0 cost together

Count a model as free when Kilo itself marks it (`isFree: true` in
`kilo models --verbose`) **and** both costs are reported as exactly 0; keep the
positive-cost veto. In the post-run `costCheck`, accept a resolved model whose
verbose entry passes that rule (or that `kilo-auto/free`'s current
`autoRouting.models` names), and keep failing any run that reports cost > 0.

- Pro: the auto router's free models (`beam-free` and future ones) stop failing
  jobs; Kilo's own data decides, which follows CLAUDE.md's "honest data" rule.
- Con: needs the verbose list cached by the collector (today `kilo models` is
  stored as bare ids); trusts a server-side flag that could be wrong for a short
  time. Any real spend would still be caught by the cost > 0 check afterwards.

A $0 entry with **no** `isFree: true` stays not free under both options.

## Recommendation

**Option B**, done narrowly: read `isFree: true` plus a reported 0/0 cost (never
either one alone), keep the positive-cost veto and the post-run cost > 0 failure,
and leave unmarked $0 models not free. It fixes the false failures without
letting through anything that reports a cost. Until the owner decides, Kilo
stays on Option A (unchanged) and its owner pause / fail-streak pause stands.
