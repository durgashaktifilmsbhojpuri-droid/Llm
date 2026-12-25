# OpenLLM — Web Dashboard & API Server

This repository contains the OpenLLM backend, browser-based React dashboard,
CLI, and Docker deployment files. It intentionally does **not** include the
native desktop application or mobile app packages.

OpenLLM provides an OpenAI-compatible API at `/v1`, an administration
dashboard, provider routing and failover, and encrypted provider-key storage.
The dashboard and API are served together by the production server.

## Deploy with Docker

Requirements: Docker Engine and Docker Compose.

```bash
git clone https://github.com/durgashaktifilmsbhojpuri-droid/Llm.git
cd Llm
ENCRYPTION_KEY="$(openssl rand -hex 32)"
printf "ENCRYPTION_KEY=%s\nPORT=3001\n" "$ENCRYPTION_KEY" > .env
docker compose up -d --build
```

Open `http://localhost:3001` to create the dashboard account. For production,
put the service behind an HTTPS reverse proxy and use persistent storage for
`/app/server/data`. Keep the same `.env` encryption key and data volume across
restarts and upgrades. See [Docker deployment](docs/en/deployment/01-docker.md)
for networking, backups, and operations.

By default, Docker Compose binds to `127.0.0.1`. To make it reachable from
another machine, set `HOST_BIND=0.0.0.0` in `.env`; do not expose the service
directly to the public internet without HTTPS and appropriate network controls.

## Run from source

Requirements: Node.js `>=20.18.0 <25.0.0` and npm 10+.

```bash
npm install
ENCRYPTION_KEY="$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')"
printf "ENCRYPTION_KEY=%s\nPORT=3001\n" "$ENCRYPTION_KEY" > .env
npm run dev
```

In development, the API runs on port `3001` and the Vite dashboard on port
`5173`. For a production build:

```bash
npm run build
node server/dist/index.js
```

The production server serves both the dashboard and API on port `3001`.

## Key paths

- `server/` — Express API, routing, SQLite database, and migrations
- `client/` — React dashboard
- `cli/` — setup and management CLI
- `docker-compose.yml`, `Dockerfile` — production deployment
- `docs/en/` — API, deployment, configuration, and troubleshooting guides
- `deepseo/` — full copy of [every-app/open-seo](https://github.com/every-app/open-seo) (open-source SEO tool) with complete documentation in [deepseo/DOCUMENTATION.md](deepseo/DOCUMENTATION.md)

## License and upstream

This project is distributed under the MIT License; see [LICENSE](LICENSE).
This repository is a deployment-focused copy of
[tashfeenahmed/freellmapi](https://github.com/tashfeenahmed/freellmapi).
