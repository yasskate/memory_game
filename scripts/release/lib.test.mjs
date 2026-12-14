// Run with `node --test scripts/release/` (no dependencies).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { WEB_PATHS, assertTag, checkStaging, decideMove, evaluateChecks, parseWatchPaths, planMove, serverPaths, toPathspecs } from "./lib.mjs";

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

const run = (name, conclusion = "success", status = "completed", id = 1, slug = "github-actions") => ({ name, conclusion, status, id, app: { slug } });
const allGreen = ["verify", "server-integration", "docker"].map((name) => run(name));

test("CI: all green passes", () => assert.deepEqual(evaluateChecks(allGreen), []));
test("CI: failed, pending, missing, cancelled and foreign checks fail", () => {
  assert.match(evaluateChecks([run("verify", "failure"), ...allGreen.slice(1)])[0], /concluded failure/);
  assert.match(evaluateChecks([run("verify", null, "in_progress"), ...allGreen.slice(1)])[0], /in_progress/);
  assert.match(evaluateChecks(allGreen.slice(1))[0], /"verify" has not run/);
  assert.match(evaluateChecks([run("verify", "cancelled"), ...allGreen.slice(1)])[0], /cancelled/);
  assert.match(evaluateChecks([run("verify", "success", "completed", 1, "other-app"), ...allGreen.slice(1)])[0], /has not run/);
  assert.deepEqual(evaluateChecks([]).length, 3);
});
test("CI: the latest run of a check wins", () => {
  assert.deepEqual(evaluateChecks([run("verify", "failure", "completed", 1), run("verify", "success", "completed", 2), ...allGreen.slice(1)]), []);
  assert.equal(evaluateChecks([run("verify", "success", "completed", 1), run("verify", "failure", "completed", 2), ...allGreen.slice(1)]).length, 1);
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
