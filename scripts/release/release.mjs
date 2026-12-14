#!/usr/bin/env node
// CLI used by .github/workflows/release.yml. Each command checks one thing and exits non-zero
// with a one-line reason on failure. Decisions live in lib.mjs.
import { appendFileSync } from "node:fs";
import { REQUIRED_CHECKS, ReleaseError, assertTag, checkCi, checkStaging, classifyProduction, git, gitSucceeds, isFullSha, parseLsRemote, planMove, releaseAction, remoteTagCommit, stagingCheckNeeded, summarize } from "./lib.mjs";

function output(name, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

const commands = {
  // validate-tag <tag>
  "validate-tag": ([tag]) => {
    assertTag(tag);
    console.log(`${tag} is a strict semver tag`);
  },
  // resolve <tag>: the commit the tag points to, written as output "sha"
  resolve: ([tag]) => {
    assertTag(tag);
    const sha = git(["rev-parse", "--verify", "--quiet", `refs/tags/${tag}^{commit}`], { allowFailure: true });
    if (!isFullSha(sha)) throw new ReleaseError(`tag ${tag} does not exist`);
    output("sha", sha);
    console.log(`${tag} -> ${sha}`);
  },
  // on-main <sha>: the commit is part of origin/main's history
  "on-main": ([sha]) => {
    if (!isFullSha(sha)) throw new ReleaseError("not a full commit SHA");
    if (!gitSucceeds(["merge-base", "--is-ancestor", sha, "refs/remotes/origin/main"])) throw new ReleaseError(`${sha.slice(0, 12)} is not in main's history`);
    console.log("the tag commit is in main");
  },
  // check-ci <sha>: GH_TOKEN and GITHUB_REPOSITORY from the environment
  "check-ci": async ([sha]) => {
    if (!isFullSha(sha)) throw new ReleaseError("not a full commit SHA");
    const { GH_TOKEN: token, GITHUB_REPOSITORY: repo } = process.env;
    if (!token || !repo) throw new ReleaseError("GH_TOKEN and GITHUB_REPOSITORY are required");
    const problems = await checkCi(sha, { repo, token });
    if (problems.length > 0) throw new ReleaseError(problems.join("; "));
    console.log(`CI green for ${sha.slice(0, 12)}: ${REQUIRED_CHECKS.join(", ")}`);
  },
  // plan <promote|rollback> <sha>: outputs "action" (noop|create|fast-forward|rollback) and "old"
  plan: ([mode, sha]) => {
    const move = planMove({ mode, target: sha });
    output("action", move.action);
    output("old", move.old);
    console.log(`${move.action} (production was ${move.old ? move.old.slice(0, 12) : "missing"})`);
  },
  // remote-state <target> <old>: what production really is on the remote (never fails on a query error)
  "remote-state": ([target, old = ""]) => {
    let remote = null;
    try {
      remote = parseLsRemote(git(["ls-remote", "origin", "refs/heads/production"]), "refs/heads/production");
    } catch {
      remote = null;
    }
    const { state, advice } = classifyProduction({ remote, target, old });
    output("state", state);
    console.log(`production is ${state}: ${advice}`);
  },
  // verify-remote-tag <tag> <sha>: the tag on the remote still points to the commit that was promoted
  "verify-remote-tag": ([tag, sha]) => {
    assertTag(tag);
    const current = remoteTagCommit(git(["ls-remote", "origin", `refs/tags/${tag}^{}`, `refs/tags/${tag}`]), tag);
    if (current !== sha) throw new ReleaseError(`tag ${tag} no longer points to the promoted commit ${sha.slice(0, 12)}; production was moved and no release was created`);
    console.log("the remote tag still points to the promoted commit");
  },
  // staging-needed: output "needed" from MODE, ACTION and RELEASE_EXISTS
  "staging-needed": () => {
    const needed = stagingCheckNeeded({ mode: process.env.MODE, action: process.env.ACTION, releaseExists: process.env.RELEASE_EXISTS === "true" });
    output("needed", String(needed));
    console.log(`staging check needed: ${needed}`);
  },
  // release-action: output "action" (skip-existing|create); fails when the run must be repeated
  "release-action": () => {
    const action = releaseAction({ stagingOutcome: process.env.STAGING_OUTCOME, releaseExistsNow: process.env.RELEASE_EXISTS_NOW === "true" });
    if (action === "fail-rerun") throw new ReleaseError("the Release is missing and this run did not check staging; re-run the workflow so staging is checked before creating it");
    output("action", action);
    console.log(`release action: ${action}`);
  },
  // summary: markdown for $GITHUB_STEP_SUMMARY from the environment set by the workflow
  summary: () => {
    const e = process.env;
    console.log(summarize({ mode: e.MODE, tag: e.TAG, sha: e.SHA, old: e.OLD, action: e.ACTION, state: e.STATE, moveOutcome: e.MOVE_OUTCOME, releaseOutcome: e.RELEASE_OUTCOME, stagingOutcome: e.STAGING_OUTCOME, jobStatus: e.JOB_STATUS }));
  },
  // check-staging <sha>
  "check-staging": async ([sha]) => {
    if (!isFullSha(sha)) throw new ReleaseError("not a full commit SHA");
    const deployed = await checkStaging({ target: sha });
    console.log(`staging serves equivalent content: server ${deployed.server.slice(0, 12)}, web ${deployed.web.slice(0, 12)}`);
  },
};

const [name, ...args] = process.argv.slice(2);
if (!Object.hasOwn(commands, name)) {
  console.error(`usage: release.mjs <${Object.keys(commands).join("|")}> ...`);
  process.exit(2);
}
try {
  await commands[name](args);
} catch (error) {
  console.error(`release check failed: ${error instanceof ReleaseError ? error.message : "unexpected error"}`);
  if (!(error instanceof ReleaseError)) console.error(error.name);
  process.exit(1);
}
