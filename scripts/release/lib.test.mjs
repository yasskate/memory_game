// Run with `node --test scripts/release/` (no dependencies).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { WEB_PATHS, assertTag, checkCi, checkStaging, classifyProduction, decideMove, evaluateCi, parseLsRemote, parseWatchPaths, planMove, releaseAction, remoteTagCommit, serverPaths, stagingCheckNeeded, summarize, toPathspecs } from "./lib.mjs";

const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const A = "a".repeat(40);
const B = "b".repeat(40);

test("tags: only strict vX.Y.Z", () => {
  for (const ok of ["v0.1.0", "v1.20.3", "v10.0.0"]) assert.equal(assertTag(ok), ok);
  for (const bad of ["0.1.0", "v1.2", "v1.2.3-rc.1", "v1.2.3+b", "v01.2.3", "v1.2.3\n", "v1.2.3 ", " v1.2.3", "V1.2.3", "v1.2.x", "", undefined, "refs/tags/v1.2.3", "v1.2.3;rm"]) {
    assert.throws(() => assertTag(bad), /strict vX\.Y\.Z/, String(bad));
  }
});

test("watch paths are read from .railway/railway.ts and become pathspecs", () => {
  const specs = serverPaths(new URL("../../.railway/railway.ts", import.meta.url).pathname);
  assert.ok(specs.includes("apps/server") && specs.includes("packages/game") && specs.includes("pnpm-lock.yaml"));
  assert.ok(specs.every((spec) => !spec.includes("*")));
  assert.deepEqual(toPathspecs(["a/**", "b.json"]), ["a", "b.json"]);
  assert.throws(() => toPathspecs(["a/*.ts"]), /unsupported/);
  assert.throws(() => parseWatchPaths("const OTHER = [];"), /not found/);
  assert.throws(() => parseWatchPaths("const WATCH_PATHS = [ // none\n];"), /empty/);
  assert.deepEqual(parseWatchPaths('const WATCH_PATHS = [\n "a/**", // why\n "b",\n];'), ["a/**", "b"]);
});

const S = "d".repeat(40);
const WF = 449090581;
const ciRun = (o = {}) => ({ id: 1, workflow_id: WF, path: ".github/workflows/ci.yml", name: "CI", event: "push", head_branch: "main", head_sha: S, status: "completed", conclusion: "success", ...o });
const job = (name, conclusion = "success", status = "completed") => ({ name, conclusion, status });
const greenJobs = ["verify", "server-integration", "docker"].map((n) => job(n));

test("CI: green run with all jobs passes", () => assert.deepEqual(evaluateCi([ciRun()], greenJobs, S, WF), []));
test("CI: foreign workflow with the same names, wrong commit, branch or event do not count", () => {
  for (const other of [{ workflow_id: 1, path: ".github/workflows/ci.yml" }, { workflow_id: 2, path: ".github/workflows/evil.yml" }, { head_sha: "e".repeat(40) }, { head_branch: "feature" }, { event: "pull_request" }]) {
    assert.match(evaluateCi([ciRun(other)], greenJobs, S, WF)[0], /has not run/);
  }
  assert.match(evaluateCi([], [], S, WF)[0], /has not run/);
});
test("CI: a path with a ref suffix is still accepted through the workflow id", () => {
  assert.deepEqual(evaluateCi([ciRun({ path: ".github/workflows/ci.yml@main" })], greenJobs, S, WF), []);
});
test("CI: pending, failed and cancelled runs fail", () => {
  assert.match(evaluateCi([ciRun({ status: "in_progress", conclusion: null })], greenJobs, S, WF)[0], /in_progress/);
  assert.match(evaluateCi([ciRun({ conclusion: "failure" })], greenJobs, S, WF)[0], /failure/);
  assert.match(evaluateCi([ciRun({ conclusion: "cancelled" })], greenJobs, S, WF)[0], /cancelled/);
});
test("CI: missing, skipped, failed or pending jobs fail", () => {
  assert.match(evaluateCi([ciRun()], greenJobs.slice(1), S, WF)[0], /"verify" is missing/);
  assert.match(evaluateCi([ciRun()], [job("verify", "skipped"), ...greenJobs.slice(1)], S, WF)[0], /"verify" is skipped/);
  assert.match(evaluateCi([ciRun()], [job("docker", "failure"), ...greenJobs.slice(0, 2)], S, WF)[0], /"docker" is failure/);
  assert.match(evaluateCi([ciRun()], [job("docker", null, "in_progress"), ...greenJobs.slice(0, 2)], S, WF)[0], /in_progress/);
});
test("CI: on a rerun the latest run wins", () => {
  assert.deepEqual(evaluateCi([ciRun({ id: 1, conclusion: "failure" }), ciRun({ id: 2 })], greenJobs, S, WF), []);
  assert.match(evaluateCi([ciRun({ id: 1 }), ciRun({ id: 2, conclusion: "failure" })], greenJobs, S, WF)[0], /failure/);
});
test("CI: checkCi reads the workflow runs and the jobs of the latest run", async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    if (url.endsWith("/workflows/ci.yml")) return { ok: true, status: 200, json: async () => ({ id: WF, path: ".github/workflows/ci.yml" }) };
    const body = url.includes("/jobs") ? { jobs: greenJobs } : { workflow_runs: [ciRun({ id: 1, conclusion: "failure" }), ciRun({ id: 7 })] };
    return { ok: true, status: 200, json: async () => body };
  };
  assert.deepEqual(await checkCi(S, { repo: "o/r", token: "t", fetchImpl }), []);
  assert.match(urls[0], /actions\/workflows\/ci\.yml$/);
  urls.shift();
  assert.match(urls[0], /actions\/workflows\/ci\.yml\/runs\?head_sha=d+&event=push&branch=main/);
  assert.match(urls[1], /actions\/runs\/7\/jobs/);
  await assert.rejects(checkCi(S, { repo: "o/r", token: "t", fetchImpl: async () => ({ ok: false, status: 500 }) }), /500/);
});

test("production state after a push comes from the remote", () => {
  assert.equal(classifyProduction({ remote: A, target: A, old: B }).state, "moved");
  assert.equal(classifyProduction({ remote: B, target: A, old: B }).state, "unchanged");
  assert.equal(classifyProduction({ remote: "", target: A, old: "" }).state, "unchanged"); // branch still missing
  assert.equal(classifyProduction({ remote: "c".repeat(40), target: A, old: B }).state, "unexpected");
  assert.equal(classifyProduction({ remote: "", target: A, old: B }).state, "unexpected"); // deleted meanwhile
  assert.equal(classifyProduction({ remote: null, target: A, old: B }).state, "unknown");
  for (const state of [{ remote: A }, { remote: B }, { remote: "c".repeat(40) }, { remote: null }]) {
    assert.ok(classifyProduction({ target: A, old: B, ...state }).advice.length > 20);
  }
});

test("remote tag resolution prefers the peeled commit", () => {
  const annotated = `${B}\trefs/tags/v1.0.0\n${A}\trefs/tags/v1.0.0^{}\n`;
  assert.equal(remoteTagCommit(annotated, "v1.0.0"), A);
  assert.equal(remoteTagCommit(`${B}\trefs/tags/v1.0.0\n`, "v1.0.0"), B);
  assert.equal(remoteTagCommit("", "v1.0.0"), "");
  assert.equal(parseLsRemote(`${A}\trefs/heads/production-old\n`, "refs/heads/production"), "");
  assert.throws(() => parseLsRemote("garbage\trefs/heads/production\n", "refs/heads/production"), /unreadable/);
});

test("move decisions", () => {
  const base = { target: A, targetIsAncestorOfProduction: false, productionIsAncestorOfTarget: false };
  assert.deepEqual(decideMove({ ...base, mode: "promote", production: A }), { action: "noop", old: A });
  assert.deepEqual(decideMove({ ...base, mode: "promote", production: null }), { action: "create", old: "" });
  assert.deepEqual(decideMove({ ...base, mode: "promote", production: B, productionIsAncestorOfTarget: true }), { action: "fast-forward", old: B });
  assert.throws(() => decideMove({ ...base, mode: "promote", production: B }), /fast-forward/);
  assert.throws(() => decideMove({ ...base, mode: "promote", production: B, targetIsAncestorOfProduction: true }), /fast-forward/);
  assert.deepEqual(decideMove({ ...base, mode: "rollback", production: B, targetIsAncestorOfProduction: true }), { action: "rollback", old: B });
  assert.deepEqual(decideMove({ ...base, mode: "rollback", production: A }), { action: "noop", old: A });
  assert.throws(() => decideMove({ ...base, mode: "rollback", production: B, productionIsAncestorOfTarget: true }), /earlier commit/);
  assert.throws(() => decideMove({ ...base, mode: "rollback", production: null }), /nothing to roll back/);
  assert.throws(() => decideMove({ ...base, mode: "other", production: B }), /unknown mode/);
});

// A throwaway repository: c1 <- c2 <- c3 on main, with origin/production pointing at c2.
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "release-test-"));
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "t@example.com");
  sh(dir, "config", "user.name", "t");
  sh(dir, "config", "commit.gpgsign", "false");
  const commit = (message, files) => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    sh(dir, "add", "-A");
    sh(dir, "commit", "-q", "-m", message);
    return sh(dir, "rev-parse", "HEAD");
  };
  mkdirSync(join(dir, ".railway"));
  writeFileSync(join(dir, ".railway/railway.ts"), 'const WATCH_PATHS = [\n  "apps/server/**",\n  "package.json",\n];\n');
  const c1 = commit("c1", { "apps/server/a.ts": "1", "apps/web/a.ts": "1", "package.json": "{}", "README.md": "1" });
  const c2 = commit("c2", { "apps/server/a.ts": "2" });
  const c3 = commit("c3", { "apps/web/a.ts": "2" });
  const docs = commit("docs only", { "README.md": "2" });
  return { dir, c1, c2, c3, docs };
}

test("planMove against real git history", () => {
  const { dir, c1, c2, c3 } = fixture();
  assert.deepEqual(planMove({ mode: "promote", target: c3, cwd: dir }), { action: "create", old: "" });
  sh(dir, "update-ref", "refs/remotes/origin/production", c2);
  assert.deepEqual(planMove({ mode: "promote", target: c3, cwd: dir }), { action: "fast-forward", old: c2 });
  assert.deepEqual(planMove({ mode: "promote", target: c2, cwd: dir }), { action: "noop", old: c2 });
  assert.throws(() => planMove({ mode: "promote", target: c1, cwd: dir }), /fast-forward/);
  assert.deepEqual(planMove({ mode: "rollback", target: c1, cwd: dir }), { action: "rollback", old: c2 });
  assert.throws(() => planMove({ mode: "rollback", target: c3, cwd: dir }), /earlier commit/);
  // Diverged production (a commit that is not in main's line): neither mode may move it.
  sh(dir, "checkout", "-q", "-b", "side", c1);
  writeFileSync(join(dir, "side.txt"), "x");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "side");
  sh(dir, "update-ref", "refs/remotes/origin/production", sh(dir, "rev-parse", "HEAD"));
  assert.throws(() => planMove({ mode: "promote", target: c3, cwd: dir }), /fast-forward/);
  assert.throws(() => planMove({ mode: "rollback", target: c2, cwd: dir }), /earlier commit/);
  assert.throws(() => planMove({ mode: "promote", target: "main", cwd: dir }), /full commit SHA/);
});

const reply = (map) => async (url) => {
  const value = map[new URL(url).origin + new URL(url).pathname];
  if (value instanceof Error) throw value;
  if (value === undefined) return { ok: false, status: 404, text: async () => "" };
  return { ok: value.status === undefined, status: value.status ?? 200, text: async () => value.body };
};
const stagingReply = (server, web, health = "ok") => ({
  "https://api.staging.memo-clash.eyasser-batas.dev/health": { body: JSON.stringify({ status: health, version: server }) },
  "https://staging.memo-clash.eyasser-batas.dev/version.json": { body: JSON.stringify({ version: web }) },
});
const staging = (fixtureValues, target, replies, extra = {}) =>
  checkStaging({ target, cwd: fixtureValues.dir, railwayFile: join(fixtureValues.dir, ".railway/railway.ts"), fetchImpl: reply(replies), attempts: 1, delayMs: 0, ...extra });

test("staging: identical commit and docs-only difference pass", async () => {
  const f = fixture();
  await staging(f, f.docs, stagingReply(f.docs, f.docs));
  const deployed = await staging(f, f.docs, stagingReply(f.c3, f.c3)); // c3 -> docs: README only
  assert.deepEqual(deployed, { server: f.c3, web: f.c3 });
});

test("staging: relevant differences, old deploys, and bad answers fail closed", async () => {
  const f = fixture();
  await assert.rejects(staging(f, f.docs, stagingReply(f.c1, f.docs)), /server .* differs/); // c1 -> docs changes apps/server
  await assert.rejects(staging(f, f.docs, stagingReply(f.docs, f.c2)), /web .* differs/); // c2 -> docs changes apps/web
  await assert.rejects(staging(f, f.docs, stagingReply("c".repeat(40), f.docs)), /not in this repository/);
  await assert.rejects(staging(f, f.docs, stagingReply("dev", f.docs)), /does not report a commit SHA/);
  await assert.rejects(staging(f, f.docs, stagingReply(f.docs, "dev")), /does not report a commit SHA/);
  await assert.rejects(staging(f, f.docs, stagingReply(f.docs, f.docs, "unavailable")), /not healthy/);
  await assert.rejects(staging(f, f.docs, {}), /not answering/);
  await assert.rejects(staging(f, f.docs, { ...stagingReply(f.docs, f.docs), "https://api.staging.memo-clash.eyasser-batas.dev/health": { status: 503, body: "" } }), /status 503/);
  await assert.rejects(staging(f, f.docs, { ...stagingReply(f.docs, f.docs), "https://staging.memo-clash.eyasser-batas.dev/version.json": new Error("x") }), /not answering/);
  await assert.rejects(staging(f, f.docs, { ...stagingReply(f.docs, f.docs), "https://staging.memo-clash.eyasser-batas.dev/version.json": { body: "<html>" } }), /valid JSON/);
});

test("staging: a sleeping server is retried", async () => {
  const f = fixture();
  let calls = 0;
  const flaky = async (url) => {
    if (url.includes("api.staging") && calls++ === 0) return { ok: false, status: 502, text: async () => "" };
    return reply(stagingReply(f.docs, f.docs))(url);
  };
  await checkStaging({ target: f.docs, cwd: f.dir, railwayFile: join(f.dir, ".railway/railway.ts"), fetchImpl: flaky, attempts: 3, delayMs: 1 });
  assert.equal(calls, 2);
});

test("web paths cover the workspace inputs", () => {
  assert.ok(WEB_PATHS.includes("apps/web") && WEB_PATHS.includes("packages/game") && WEB_PATHS.includes("pnpm-lock.yaml"));
});

test("summary: success, noop and failure before the move", () => {
  const base = { mode: "promote", tag: "v1.0.0", sha: A, old: B };
  assert.match(summarize({ ...base, action: "fast-forward", jobStatus: "success" }), /moved \(fast-forward\)/);
  assert.match(summarize({ ...base, action: "noop", jobStatus: "success" }), /did not move production: it was already/);
  assert.match(summarize({ ...base, jobStatus: "failure" }), /BEFORE moving/);
  assert.match(summarize({ ...base, action: "fast-forward", moveOutcome: "skipped", jobStatus: "failure" }), /BEFORE moving/);
  assert.match(summarize({ mode: "rollback", tag: "v1.0.0", sha: A, old: B, action: "rollback", jobStatus: "success" }), /migrations are not reverted/);
});
test("summary: a re-run with noop followed by a Release failure", () => {
  const out = summarize({ mode: "promote", tag: "v1.0.0", sha: A, old: A, action: "noop", state: "moved", moveOutcome: "skipped", releaseOutcome: "failure", jobStatus: "failure" });
  assert.match(out, /did not try to move production/);
  assert.match(out, /production IS at aaaaaaaaaaaa\./);
  assert.match(out, /Release: UNKNOWN/);
  assert.match(out, /Do not repeat the promotion/);
});
test("summary: lost response after the Release was created", () => {
  const out = summarize({ mode: "promote", tag: "v1.0.0", sha: A, old: B, action: "fast-forward", state: "moved", moveOutcome: "success", releaseOutcome: "failure", jobStatus: "failure" });
  assert.match(out, /tried to move production/);
  assert.match(out, /was bbbbbbbbbbbb/);
  assert.match(out, /Release: UNKNOWN. Check GitHub Releases/);
  assert.doesNotMatch(out, /not created/);
});
test("summary: failed push is reported from the real remote state", () => {
  const f = (state) => summarize({ mode: "promote", tag: "v1.0.0", sha: A, old: B, action: "fast-forward", state, moveOutcome: "failure", jobStatus: "failure" });
  assert.match(f("unchanged"), /NOT moved .*safe to re-run/);
  assert.match(f("unexpected"), /unexpected SHA/);
  assert.match(f("unknown"), /UNKNOWN/);
  assert.match(f(""), /UNKNOWN/);
  assert.match(f("moved"), /not reached by this run/);
});

test("staging check decision", () => {
  assert.equal(stagingCheckNeeded({ mode: "promote", action: "fast-forward", releaseExists: false }), true);
  assert.equal(stagingCheckNeeded({ mode: "promote", action: "create", releaseExists: false }), true);
  assert.equal(stagingCheckNeeded({ mode: "promote", action: "noop", releaseExists: false }), true); // Release still to create
  assert.equal(stagingCheckNeeded({ mode: "promote", action: "noop", releaseExists: true }), false); // nothing left to do
  assert.equal(stagingCheckNeeded({ mode: "rollback", action: "rollback", releaseExists: false }), false);
});

test("noop promotion without a Release fails on unhealthy or different staging", async () => {
  const f = fixture();
  assert.equal(stagingCheckNeeded({ mode: "promote", action: "noop", releaseExists: false }), true);
  await assert.rejects(staging(f, f.docs, stagingReply(f.docs, f.docs, "unavailable")), /not healthy/);
  await assert.rejects(staging(f, f.docs, stagingReply(f.c1, f.docs)), /differs/);
});

test("summary: noop recovery with drifted staging points to a manual release", () => {
  const out = summarize({ mode: "promote", tag: "v1.0.0", sha: A, old: A, action: "noop", state: "moved", moveOutcome: "skipped", stagingOutcome: "failure", jobStatus: "failure" });
  assert.match(out, /production IS at/);
  assert.match(out, /Do not create the Release by hand/);
  assert.match(out, /re-run the workflow once staging/);
  assert.doesNotMatch(out, /gh release create/);
  assert.doesNotMatch(out, /Re-run this workflow/);
});

test("summary: rollback recovery never mentions a Release step", () => {
  const out = summarize({ mode: "rollback", tag: "v1.0.0", sha: A, old: B, action: "rollback", state: "moved", moveOutcome: "failure", jobStatus: "failure" });
  assert.match(out, /Railway and Vercel/);
  assert.doesNotMatch(out, /finish|Release step|release is/i);
});

test("release action: only after a passed staging check", () => {
  assert.equal(releaseAction({ stagingOutcome: "success", releaseExistsNow: false }), "create");
  assert.equal(releaseAction({ stagingOutcome: "success", releaseExistsNow: true }), "skip-existing");
  assert.equal(releaseAction({ stagingOutcome: "skipped", releaseExistsNow: true }), "skip-existing");
  assert.equal(releaseAction({ stagingOutcome: "", releaseExistsNow: true }), "skip-existing");
  // Staging was skipped because the Release existed, which was deleted before this step: do not create.
  assert.equal(releaseAction({ stagingOutcome: "skipped", releaseExistsNow: false }), "fail-rerun");
  assert.equal(releaseAction({ stagingOutcome: "failure", releaseExistsNow: false }), "fail-rerun");
  assert.equal(releaseAction({ stagingOutcome: undefined, releaseExistsNow: false }), "fail-rerun");
});
