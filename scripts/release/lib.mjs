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

/** Every required check must have a completed, successful GitHub Actions run (latest run wins). */
export function evaluateChecks(checkRuns, required = REQUIRED_CHECKS) {
  const problems = [];
  for (const name of required) {
    const runs = checkRuns.filter((run) => run.name === name && run.app?.slug === "github-actions");
    if (runs.length === 0) {
      problems.push(`check "${name}" has not run`);
      continue;
    }
    const latest = runs.reduce((a, b) => (b.id > a.id ? b : a));
    if (latest.status !== "completed") problems.push(`check "${name}" is ${latest.status}`);
    else if (latest.conclusion !== "success") problems.push(`check "${name}" concluded ${latest.conclusion}`);
  }
  return problems;
}

export async function fetchCheckRuns(sha, { repo, token, fetchImpl = fetch }) {
  const runs = [];
  for (let page = 1; page <= 10; page += 1) {
    const response = await fetchImpl(`https://api.github.com/repos/${repo}/commits/${sha}/check-runs?per_page=100&page=${page}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
    });
    if (!response.ok) throw new ReleaseError(`checks API answered ${response.status}`);
    const body = await response.json();
    runs.push(...body.check_runs);
    if (runs.length >= body.total_count) return runs;
  }
  throw new ReleaseError("too many check runs to read");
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
