# Jim brief: run every Vercel function in Sydney (`syd1`), ready for the Hobby plan

**Mode: bug-fix / product mode** (CLAUDE.md "Bug-fix lane"). This brief authorises changes to
`vercel.json`, `api/health.js` (comments only), `qa/vercel-health-region-gate.mjs` (and its
registration in `qa/run-all.mjs`), and `docs/go-live-ops.md`. Lane lock: not required, because no
city adapter is touched.

**tim-review: yes.** This moves every rider's API traffic to Sydney, so riders and agencies outside
Australia will see slower boards. Tim decides after seeing the measurements. Don't merge.

## Why

Tim is moving Vercel from Pro (US$20 a month) to the free Hobby plan. Hobby allows functions in a
**single region** only (vercel.com/docs/functions/configuring-functions/region, "Hobby: Single
region"). Today:

- The project default region is `iad1` (Washington, D.C.), read from the Vercel API on 26 Dec 2026.
- `vercel.json` pins only `api/health.js` to `syd1`, because Canberra's GTFS host serves a Cloudflare
  challenge (403) to US servers (`docs/jim-brief-canberra-refresh-region.md`).

So production uses two regions, which Hobby doesn't allow. The refresh must stay in Sydney, so the
whole project moves to `syd1`.

## What to change

1. `vercel.json`: add a top-level `"regions": ["syd1"]`. Remove the now-redundant `regions` from
   `functions["api/health.js"]`, and keep its `maxDuration` and any other keys.
2. `qa/vercel-health-region-gate.mjs` asserts today that there is **no** top-level `regions` key.
   Rewrite it to assert the new rule: top-level `regions` deep-equals `["syd1"]`, no function block
   sets a different region, and the Canberra refresh host check it already does stays. Keep it
   offline.
3. `api/health.js` header comment and `docs/go-live-ops.md`: say the whole project runs in `syd1` and
   why (Hobby single region, plus Canberra's block on US servers).

## Evidence you must collect on the PR's preview deployment

Vercel builds a preview for the PR automatically. Previews are not protected, so they can be called
without signing in.

1. **Region proof.** Call `/api/ready` and `/api/health` on the preview, and record the
   `X-Vercel-Id` header. It must show `syd1` as the function region (the last region before the
   request ID), not `iad1`.
2. **Sweep against the preview.** Dispatch the "Production sweep" workflow with its `base` input set
   to the preview URL:
   `gh api -X POST repos/tdrevans-aus/next-train-app/actions/workflows/prod-sweep.yml/dispatches -f ref=master -f 'inputs[base]=<preview url>'`.
   Read the run's log, and paste its summary line and any non-`ok`, non-`skipped` city into the PR.
   Note which cities were skipped as outside service hours.
3. **Latency, before and after.** This session's network may not reach the preview host. If a request
   is refused by the proxy, say so in the PR and leave this step for Mark, who will have the host
   allowed. If you can reach it, measure `/api/board` warm (median of 5) and once cold, on production
   (`iad1`) and on the preview (`syd1`) from the same client, for: Perth, Sydney Central, Melbourne
   Flinders Street, London (a TfL hub), København H, Stockholm C, Dublin Connolly, Wien, Praha, and
   one US city in service hours. Report a table.

## Acceptance criteria

- `node qa/vercel-health-region-gate.mjs` passes, and goes red if the top-level `regions` key is
  removed or a function is pinned elsewhere (mutation check, reported in the PR).
- `node qa/run-all.mjs --smoke` passes. If `honest-empty-state` fails, re-run it on its own once
  (known flake). The Adelaide and Boston dogfood gates can't reach their hosts from this session, so
  report them as pre-existing if they fail.
- The preview's `X-Vercel-Id` shows `syd1`, and the preview sweep has no `error` or `empty` city that
  production doesn't also have.
- The PR description has the evidence above, plus a short "Risks" section: slower responses for
  riders outside Australia, and any upstream that behaves differently from Sydney.
- Keep `qa/prod-sweep-state.json` unchanged.

## How to run

Start a new branch `jim/vercel-project-region-syd1` from `origin/master`. Commit, push, and open one
PR against `master` (via `gh api`, REST only) that links this brief and is labelled with nothing.
Wait for the preview to build before step 2. Poll the GitHub deployments or statuses API a few times
with short sleeps, then stop. Leave no background sleep, poll loops or dev servers running when you
finish.
