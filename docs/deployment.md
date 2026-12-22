# Running and deploying

## Run it locally

```bash
cp .env.example .env        # then set SIMULATOR_API_KEY, e.g. openssl rand -hex 16
docker compose up --build
curl http://localhost:8081/api/health
```

Web is on http://localhost:8081, the backend on :3000 and the simulator on :8000. nginx (`web/nginx.conf`) forwards `/api/` to the backend.

## The simulator

It's the course's WiFi2BLE simulator, built from a pinned commit (see `simulator/Dockerfile`).

- Desks are saved only on a clean stop. A crash or `docker kill` resets them.
- `--no-user-simulation` in `docker-compose.yml` stops it from moving desks on its own.
- The API key is part of the URL and shows up in its logs, so never expose port 8000.

## The VM

An Azure VM (B2ats_v2, 1 GB RAM and 2 GB swap, Ubuntu, France Central) runs the same compose file. IP 4.233.89.145, website https://spg3.nfejes.me.

- Only port 80 (web) and 22 (SSH, key only) are open.
- The images are built on the GitHub runner, because the VM doesn't have enough memory.
- `~/group3/` on the VM has the compose files and its own `.env`.
- Natanael owns it (Azure for Students) and deletes it after the exam.

We didn't use Render or Cloud Run because their free tiers sleep when idle, which means slow first requests and reset desks.

## Deploying

Every push to `main` that passes CI deploys by itself with `scripts/deploy.sh`. Changes to only `*.md` or `docs/` don't start CI.

- By hand: run the workflow on `main` in the Actions tab, or `VM=azureuser@<ip> KEY=~/.ssh/<your key> scripts/deploy.sh`.
- Rollback: revert the commit on `main` through a PR.
- A deploy restarts everything, so the site is down for about 20 s.
- It also clones the simulator from source.coderefinery.org. If that site is down the deploy fails, so rerun it later.

The deploy job needs three secrets in the GitHub environment `production`: `VM_HOST`, `VM_SSH_KEY` and `VM_KNOWN_HOSTS` (output of `ssh-keyscan -t ed25519 <ip>`). The SSH user has root through Docker, so changes to `.github/` or `scripts/` need a review.

CI runs three jobs on every PR:

- web: lint and build
- backend: `npm test` with a temporary Postgres
- stack: starts everything in Docker and sends real requests to it

## Adding a secret

1. Add it to the `api` service in `docker-compose.yml`.
2. Put a dummy value in the `stack` job in `ci.yml`, or CI fails.
3. Add it to `.env.example` without the real value.
4. Ask the VM owner to add the real one to `~/group3/.env` before the PR is merged.

## Rebuilding the VM

1. Create it in one of the allowed regions (norwayeast, polandcentral, switzerlandnorth, italynorth, francecentral). Use the "previous experience" wizard and "no infrastructure redundancy", otherwise the regions and the B-series are hidden.
2. Install Docker, add 2 GB swap and open port 80.
3. Create `~/group3/.env` with a new `SIMULATOR_API_KEY`.
4. Add the deploy key to `~/.ssh/authorized_keys` and set the three GitHub secrets again.

## Known risks

- The desk endpoints the Pico uses have no login, so anyone with the address can move a desk. They only control simulated desks. Real desks would need a login for the Pico first.
- The website works over HTTPS, but plain HTTP still works too and the Pico uses it. A login over HTTP is not encrypted.
- Anyone with an SSH key on the VM, or who can merge to `main`, effectively has root on it.
- nginx allows 10 API requests per second per IP, then answers 429. If that happens in a demo on shared Wi-Fi, raise it in `web/nginx.conf`.
- Only Google login should be on in Supabase, because every new login creates an account.
