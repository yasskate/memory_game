// Railway infrastructure for Memo Clash (phase 3b, ADR-0006/0015/0016/0017).
// One file for both environments; `ctx.environment` selects the per-environment values.
// Preview: `railway config plan` (linked environment). Apply is a deliberate, manual step.
//
// Not declarable here, done in the dashboard (see the PR description / ops manual):
// - Custom domains: the DSL rejects registering them. Add api.staging.memo-clash.eyasser-batas.dev
//   (staging) and api.memo-clash.eyasser-batas.dev (production) on `server` in the dashboard
//   (Service > Settings > Networking), then run `railway config pull` to check for drift.
// - Postgres: adopted as is (same name, region, volume); never change it from this file.
// - HEALTHCHECK_URL on `cleanup` is a secret: preserve() keeps whatever is set in Railway.
import { defineRailway, github, postgres, preserve, project, service } from "railway/iac";

const REGION = "us-east4-eqdc4a"; // US East (Virginia), same as Postgres.
const REPO = "yasskate/memory_game";

// PR 3's release check must compare these same paths.
// Rebuild only when something the server image depends on changes.
const WATCH_PATHS = [
  "apps/server/**",
  "packages/game/**",
  "apps/web/package.json", // the Dockerfile copies it before the frozen install
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.base.json",
  ".tool-versions",
  ".dockerignore",
  ".railway/**",
];

export default defineRailway((ctx) => {
  const isProduction = ctx.isEnvironment("production");

  // Adopt the existing Postgres exactly as it is (verified with `railway config plan`: no changes).
  const Postgres = postgres("Postgres", {
    region: REGION,
    volume: { allowOnlineResize: true, region: REGION, sizeMB: 5000 },
  });
  Postgres.deploy = { multiRegionConfig: { [REGION]: { numReplicas: 1 } } };
  Postgres.networking = { privateNetworkEndpoint: "postgres" };

  // `production` branch does not exist until the release workflow creates it (PR 3).
  const source = github(REPO, {
    branch: isProduction ? "production" : "main",
    rootDirectory: "/",
    checkSuites: true, // "Wait for CI"
  });
  const build = {
    builder: "DOCKERFILE" as const,
    dockerfilePath: "apps/server/Dockerfile",
    watchPatterns: WATCH_PATHS,
  };

  const server = service("server", {
    source,
    build,
    preDeploy: "node dist/migrate.js",
    healthcheck: "/health",
    replicas: { [REGION]: 1 },
    // Staging may sleep when idle (ADR-0016). Serverless with Postgres over the private
    // network is still "a confirmar": if it does not wake correctly, set this to false.
    deploy: { sleepApplication: !isProduction },
    env: {
      DATABASE_URL: Postgres.env.DATABASE_URL,
      HOST: "0.0.0.0",
      LOG_LEVEL: "info",
      BETTER_AUTH_URL: isProduction ? "https://api.memo-clash.eyasser-batas.dev" : "https://api.staging.memo-clash.eyasser-batas.dev",
      // Set a distinct random secret per environment in the dashboard before phase 4;
      // preserve() keeps an existing value and does not create one.
      BETTER_AUTH_SECRET: preserve(),
      // Optional (`x-real-ip`), set per environment only after the staging check in docs/operations/manual.md.
      // preserve() keeps whatever is set in Railway, so a config apply never removes it.
      CLIENT_IP_HEADER: preserve(),
      // Phase 5, adjustment 1: closed means challenge routes answer 404 and every handshake is refused. Staging is
      // declared open (the final PR); nothing changes in Railway until the owner approves `railway config plan` and the
      // `CLIENT_IP_HEADER` check of docs/operations/manual.md is done. Production stays closed until the owner
      // authorizes it explicitly, through a release.
      VERSUS_ENABLED: isProduction ? "false" : "true",
      WEB_ORIGIN: isProduction ? "https://memo-clash.eyasser-batas.dev" : "https://staging.memo-clash.eyasser-batas.dev",
    },
  });

  const cleanup = service("cleanup", {
    source,
    build,
    start: "node dist/cleanup.js",
    replicas: { [REGION]: 1 },
    // NEVER: a cron run that fails is not retried; the next run is the next day (Railway sets this for crons).
    deploy: { cronSchedule: "0 9 * * *", restartPolicyType: "NEVER" }, // UTC
    env: {
      DATABASE_URL: Postgres.env.DATABASE_URL,
      LOG_LEVEL: "info",
      HEALTHCHECK_URL: preserve(), // secret, set in the dashboard
    },
  });

  // Variables are managed on server and cleanup (the file owns every key there); Postgres'
  // generated variables and Railway-provided ones are left alone.
  return project("memo-clash", {
    variables: { managed: true, ignore: ["Postgres/*", "RAILWAY_*"] },
    resources: [Postgres, server, cleanup],
  });
});
