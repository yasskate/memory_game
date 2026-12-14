// Release decisions for .github/workflows/release.yml (ADR-0016). Everything here fails closed:
// missing or ambiguous information is an error, never a pass. No dependencies, and nothing in
// this file reads or prints secrets.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

export const REQUIRED_CHECKS = ["verify", "server-integration", "docker"];

// Paths that decide whether the deployed web (Vercel, root apps/web, workspace install) changed.
export const WEB_PATHS = [
  "apps/web",
  "packages/game",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.base.json",
  ".tool-versions",
];

export const STAGING = {
  api: "https://api.staging.memo-clash.eyasser-batas.dev",
  web: "https://staging.memo-clash.eyasser-batas.dev",
};

const SEMVER_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const FULL_SHA = /^[0-9a-f]{40}$/;

export class ReleaseError extends Error {}

export function assertTag(tag) {
  if (typeof tag !== "string" || !SEMVER_TAG.test(tag)) {
    throw new ReleaseError(`"${String(tag).slice(0, 40)}" is not a strict vX.Y.Z tag`);
  }
  return tag;
}

export function isFullSha(value) {
  return typeof value === "string" && FULL_SHA.test(value);
}

export function git(args, { cwd, allowFailure = false } = {}) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (error) {
    if (allowFailure) return null;
    throw new ReleaseError(`git ${args[0]} failed: ${String(error.stderr ?? error.message).trim()}`);
  }
}

export function gitSucceeds(args, options = {}) {
  try {
    execFileSync("git", args, { cwd: options.cwd, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** The server watch paths, read from .railway/railway.ts so there is a single list. */
export function parseWatchPaths(source) {
  const match = /const\s+WATCH_PATHS\s*=\s*\[([\s\S]*?)\]\s*;/.exec(source);
  if (!match) throw new ReleaseError("WATCH_PATHS not found in .railway/railway.ts");
  const globs = [...match[1].replace(/\/\/.*$/gm, "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  if (globs.length === 0) throw new ReleaseError("WATCH_PATHS is empty");
  return globs;
}

/** `dir/**` becomes the pathspec `dir`; anything with another glob character is rejected. */
export function toPathspecs(globs) {
  return globs.map((glob) => {
    const path = glob.endsWith("/**") ? glob.slice(0, -3) : glob;
    if (/[*?[\]{}!]/.test(path)) throw new ReleaseError(`unsupported watch path "${glob}"`);
    return path;
  });
}

export function serverPaths(railwayFile = ".railway/railway.ts") {
  return toPathspecs(parseWatchPaths(readFileSync(railwayFile, "utf8")));
}

/**
 * CI for a commit on main means the latest `ci.yml` push run on main for that exact SHA, completed and
 * successful, and each required job of that run successful. A skipped job fails: CI's own change
 * detection (ci.yml) keeps the three jobs running and ends them green, so a skipped job means a
 * broken or foreign run, and we fail closed.
 */
export function evaluateCi(runs, jobs, sha, workflowId, required = REQUIRED_CHECKS) {
  const candidates = runs.filter((run) => run.workflow_id === workflowId && run.event === "push" && run.head_branch === "main" && run.head_sha === sha);
  if (candidates.length === 0) return ["CI (ci.yml) has not run on main for this commit"];
  const run = candidates.reduce((a, b) => (b.id > a.id ? b : a));
  if (run.status !== "completed") return [`CI run is ${run.status}`];
  if (run.conclusion !== "success") return [`CI run concluded ${run.conclusion}`];
  const problems = [];
  for (const name of required) {
    const matching = jobs.filter((job) => job.name === name);
    if (matching.length === 0) problems.push(`CI job "${name}" is missing`);
    else if (!matching.every((job) => job.status === "completed" && job.conclusion === "success")) {
      const job = matching.find((j) => j.conclusion !== "success") ?? matching[0];
      problems.push(`CI job "${name}" is ${job.status === "completed" ? job.conclusion : job.status}`);
    }
  }
  return problems;
}

async function githubGet(path, { token, fetchImpl }) {
  const response = await fetchImpl(`https://api.github.com${path}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
  });
  if (!response.ok) throw new ReleaseError(`GitHub API answered ${response.status}`);
  return response.json();
}

export async function checkCi(sha, { repo, token, fetchImpl = fetch }) {
  const auth = { token, fetchImpl };
  // Identify the workflow by id: run.path may carry a ref suffix such as "@main".
  const workflow = await githubGet(`/repos/${repo}/actions/workflows/ci.yml`, auth);
  if (!Number.isInteger(workflow.id)) throw new ReleaseError("could not identify the CI workflow");
  const runsBody = await githubGet(`/repos/${repo}/actions/workflows/ci.yml/runs?head_sha=${sha}&event=push&branch=main&per_page=100`, auth);
  const runs = runsBody.workflow_runs ?? [];
  const candidates = runs.filter((run) => run.workflow_id === workflow.id && run.event === "push" && run.head_branch === "main" && run.head_sha === sha);
  let jobs = [];
  if (candidates.length > 0) {
    const latest = candidates.reduce((a, b) => (b.id > a.id ? b : a));
    jobs = (await githubGet(`/repos/${repo}/actions/runs/${latest.id}/jobs?filter=latest&per_page=100`, auth)).jobs ?? [];
  }
  return evaluateCi(runs, jobs, sha, workflow.id);
}

/** What `refs/heads/production` really is after a push, from `git ls-remote` output (null: query failed). */
export function classifyProduction({ remote, target, old }) {
  if (remote === null || remote === undefined) {
    return { state: "unknown", advice: "Could not read production from the remote. Check the branch on GitHub, then re-run only if production is at the old SHA or at the tag." };
  }
  if (remote === target) return { state: "moved", advice: "production is at the tag commit. Do not repeat the promotion: re-run the workflow to finish the release (the move becomes a no-op)." };
  if (remote === old) return { state: "unchanged", advice: "production was not moved. It is safe to re-run the workflow." };
  return { state: "unexpected", advice: "production is at a SHA that is neither the old one nor the tag commit; someone moved it meanwhile. Inspect it before any re-run." };
}

export function parseLsRemote(output, ref) {
  const line = output.split("\n").find((l) => l.endsWith(`\t${ref}`));
  const sha = line?.split("\t")[0] ?? "";
  if (sha !== "" && !isFullSha(sha)) throw new ReleaseError("unreadable ls-remote output");
  return sha;
}

/** The commit a remote tag points to: the peeled ref for annotated tags, else the lightweight ref. */
export function remoteTagCommit(output, tag) {
  return parseLsRemote(output, `refs/tags/${tag}^{}`) || parseLsRemote(output, `refs/tags/${tag}`);
}

/**
 * Decide how to move `production`.
 * - mode "promote" (tag push): production must be missing or an ancestor of the tag commit.
 * - mode "rollback" (manual dispatch): the tag commit must be strictly behind production.
 * Returns { action: "noop" | "create" | "fast-forward" | "rollback", old } or throws.
 */
export function decideMove({ mode, target, production, targetIsAncestorOfProduction, productionIsAncestorOfTarget }) {
  if (mode !== "promote" && mode !== "rollback") throw new ReleaseError(`unknown mode "${mode}"`);
  if (production === target) return { action: "noop", old: production };
  if (mode === "promote") {
    if (production === null) return { action: "create", old: "" };
    if (!productionIsAncestorOfTarget) {
      throw new ReleaseError("production is not an ancestor of the tag commit (not a fast-forward); to go back to an older tag, run the workflow manually");
    }
    return { action: "fast-forward", old: production };
  }
  if (production === null) throw new ReleaseError("production does not exist, there is nothing to roll back");
  if (!targetIsAncestorOfProduction) {
    throw new ReleaseError("the tag commit is not an earlier commit of production; to publish a newer tag, push the tag");
  }
  return { action: "rollback", old: production };
}

export function planMove({ mode, target, cwd }) {
  if (!isFullSha(target)) throw new ReleaseError("target is not a full commit SHA");
  const production = git(["rev-parse", "--verify", "--quiet", "refs/remotes/origin/production^{commit}"], { cwd, allowFailure: true });
  return decideMove({
    mode,
    target,
    production,
    targetIsAncestorOfProduction: production !== null && gitSucceeds(["merge-base", "--is-ancestor", target, production], { cwd }),
    productionIsAncestorOfTarget: production !== null && gitSucceeds(["merge-base", "--is-ancestor", production, target], { cwd }),
  });
}

async function readText(url, fetchImpl, attempts, delayMs) {
  let last = "no attempt";
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetchImpl(url, { headers: { "Cache-Control": "no-cache" }, signal: AbortSignal.timeout(20_000) });
      if (response.ok) return await response.text();
      last = `status ${response.status}`;
    } catch (error) {
      last = error.name;
    }
    if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  throw new ReleaseError(`${url} is not answering (${last})`);
}

function versionFrom(text, label) {
  let version;
  try {
    version = JSON.parse(text).version;
  } catch {
    throw new ReleaseError(`${label} did not answer valid JSON`);
  }
  if (!isFullSha(version)) throw new ReleaseError(`${label} does not report a commit SHA (reported "${String(version).slice(0, 12)}")`);
  return version;
}

/**
 * Staging must serve content equal to the tag in the server and web paths (ADR-0016, plan adjustment 4):
 * the deployed commits may differ from the tag commit only in files that do not affect each deployment.
 */
export async function checkStaging({ target, cwd, fetchImpl = fetch, attempts = 6, delayMs = 10_000, railwayFile }) {
  const [healthText, versionText] = await Promise.all([
    readText(`${STAGING.api}/health`, fetchImpl, attempts, delayMs), // staging may be asleep: retry
    readText(`${STAGING.web}/version.json`, fetchImpl, attempts, delayMs),
  ]);
  let health;
  try {
    health = JSON.parse(healthText);
  } catch {
    throw new ReleaseError("staging /health did not answer valid JSON");
  }
  if (health.status !== "ok") throw new ReleaseError(`staging /health is not healthy (status "${String(health.status).slice(0, 20)}")`);
  const deployed = { server: versionFrom(healthText, "staging /health"), web: versionFrom(versionText, "staging version.json") };
  const paths = { server: serverPaths(railwayFile), web: WEB_PATHS };
  const problems = [];
  for (const part of ["server", "web"]) {
    if (!gitSucceeds(["cat-file", "-e", `${deployed[part]}^{commit}`], { cwd })) {
      problems.push(`staging ${part} runs ${deployed[part].slice(0, 12)}, which is not in this repository`);
    } else if (!gitSucceeds(["diff", "--quiet", deployed[part], target, "--", ...paths[part]], { cwd })) {
      problems.push(`staging ${part} (${deployed[part].slice(0, 12)}) differs from the tag in its watched paths`);
    }
  }
  if (problems.length > 0) throw new ReleaseError(problems.join("; "));
  return deployed;
}

/**
 * The job summary (markdown) from what the steps reported. `state` is the real remote state of
 * production (moved | unchanged | unexpected | unknown | "" when it was not queried).
 */
/**
 * Whether the staging equivalence check must run. Rollbacks go to a commit that was already live. A noop
 * promotion still checks staging unless the Release already exists, because then nothing is left to do.
 */
export function stagingCheckNeeded({ mode, action, releaseExists }) {
  if (mode !== "promote") return false;
  if (action === "noop" && releaseExists) return false;
  return true;
}

/**
 * What the Release step does. A Release is created only when this run's staging check ran and passed;
 * if the check was skipped because the Release existed and it is gone now, the run must be repeated.
 */
export function releaseAction({ stagingOutcome, releaseExistsNow }) {
  if (releaseExistsNow) return "skip-existing";
  return stagingOutcome === "success" ? "create" : "fail-rerun";
}

export function summarize({ mode, tag, sha, old = "", action = "", state = "", moveOutcome = "", releaseOutcome = "", stagingOutcome = "", jobStatus }) {
  const short = (value) => (value ? value.slice(0, 12) : "none");
  const lines = [`## ${mode} ${tag}`];
  const releaseFailed = mode === "promote" && (releaseOutcome === "failure" || releaseOutcome === "cancelled");
  if (jobStatus === "success") {
    if (action === "noop") lines.push(`This run did not move production: it was already at ${short(sha)}.`);
    else lines.push(`production moved (${action}) from ${short(old)} to ${short(sha)}.`);
    if (mode === "rollback") lines.push("", "Additive database migrations are not reverted by a rollback (ADR-0006): the older server must tolerate the current schema.");
    return lines.join("\n");
  }
  if (action === "" || (action !== "noop" && moveOutcome !== "success" && moveOutcome !== "failure" && moveOutcome !== "cancelled")) {
    lines.push("**Failed BEFORE moving production**; this run did not touch it. Fix the cause shown in the failed step and re-run.");
    return lines.join("\n");
  }
  const where = {
    moved: `production IS at ${short(sha)}${action === "noop" ? "" : ` (was ${short(old)})`}.`,
    unchanged: `production was NOT moved (still ${short(old)}). It is safe to re-run.`,
    unexpected: `production is at an unexpected SHA (neither ${short(old)} nor ${short(sha)}). Someone moved it; inspect it before any re-run.`,
  }[state] ?? "production state is UNKNOWN (the remote could not be read). Check the branch on GitHub before re-running.";
  lines.push(`**Failed after the checks.** ${action === "noop" ? "This run did not try to move production." : "This run tried to move production."}`, where);
  if (state === "moved" && mode === "rollback") {
    lines.push("A rollback creates no Release. Confirm that the branch reached the target and check the Railway and Vercel deploys of production.");
  } else if (state === "moved" && action === "noop" && stagingOutcome === "failure") {
    lines.push("Staging no longer matches the tag, so the check failed closed. production is already at the tag. Do not create the Release by hand: re-run the workflow once staging serves content equivalent to the tag (wait for it to wake, or let it redeploy).");
  } else if (state === "moved") {
    if (releaseFailed) lines.push("GitHub Release: UNKNOWN. Check GitHub Releases: the response may have been lost after GitHub created it.");
    else if (mode === "promote") lines.push("GitHub Release: was not reached by this run.");
    lines.push("Do not repeat the promotion. Re-run this workflow: the move is a no-op and the release step skips creation if the Release exists.");
  }
  return lines.join("\n");
}
