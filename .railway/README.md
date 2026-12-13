# Railway configuration

`railway.ts` declares the `server` and `cleanup` services for the `staging` and `production`
environments of the `memo-clash` project. Postgres is adopted as it is; do not change it from here.

## Setup

Run `pnpm install` from the repository root (the `railway` SDK is a root devDependency). The
Railway CLI must be 5.42.1 or newer and linked to the project.

## Preview

```bash
railway config plan --environment staging
railway config plan --environment production
```

Both must show no change or deletion for Postgres or its volume.

## Apply

Apply only manually, and only after the owner approves that exact plan. Never apply from CI.
Destructive confirmations (`--yes`, `--confirm-destructive`) are never routine.

## Manual steps (not declarable here)

- Custom domains on `server`: Service > Settings > Networking. Then run `railway config pull` to check drift.
- `HEALTHCHECK_URL` on `cleanup` in each environment.
- `BETTER_AUTH_SECRET` on `server`: a distinct random value per environment, before phase 4.
- Create the `production` branch before the first production apply or deploy.
