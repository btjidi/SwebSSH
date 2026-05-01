# Local-First Deploy Workflow

This repository is configured for local development and direct deploy push to the server.

## Current Setup

- Local branch: `main`
- Server repo path: `/path/to/your/server/repo`
- Deploy remote example: `deploy` -> `ssh://user@example.com/path/to/your/server/repo`
- Server git config: `receive.denyCurrentBranch=updateInstead`

## Daily Workflow

1. Edit code locally.
2. Commit locally:
   - `git add .`
   - `git commit -m "your message"`
3. Deploy to server:
   - `git push deploy main`

## If Push Is Rejected (history diverged)

Run:

- `git fetch deploy main`
- `git checkout -B main FETCH_HEAD`

Then push again:

- `git push deploy main`

## Run Services On Server (Docker)

- Start/refresh services: `cd /path/to/your/server/repo && docker compose up -d --build`
- Check status: `cd /path/to/your/server/repo && docker compose ps`
- View logs: `cd /path/to/your/server/repo && docker compose logs -f frontend backend`
- Stop services: `cd /path/to/your/server/repo && docker compose down`
- Delete and rebuild containers: `cd /path/to/your/server/repo && docker compose down --remove-orphans && docker compose up -d --build --force-recreate && docker compose ps`
- Delete old host data cache and rebuild with empty in-container data: `cd /path/to/your/server/repo && rm -rf ./data/* && docker compose up -d --build --force-recreate && docker compose ps`

