# Install & deploy

This repository deploys the FreeLLMAPI API server and browser dashboard together.
It does not package native desktop or mobile applications.

## Docker Compose

Requirements: Docker Engine, Docker Compose, and OpenSSL.

```bash
git clone https://github.com/durgashaktifilmsbhojpuri-droid/Llm.git
cd Llm
ENCRYPTION_KEY="$(openssl rand -hex 32)"
printf "ENCRYPTION_KEY=%s\nPORT=3001\n" "$ENCRYPTION_KEY" > .env
docker compose up -d --build
docker compose logs -f freellmapi
```

Open `http://localhost:3001` to create the first dashboard account. When the
service is exposed beyond localhost, the first-run setup code is printed in
the server log.

The Compose file binds to `127.0.0.1` by default. To allow access from another
machine on a trusted network, set `HOST_BIND=0.0.0.0` in `.env`. For public
hosting, place the service behind an HTTPS reverse proxy; set `TRUST_PROXY=1`
when there is one trusted proxy hop, and set `ALLOWED_HOSTS` to the service's
public hostname.

## Production data and secrets

The SQLite database is stored in the Compose volume mounted at
`/app/server/data`. Use a persistent volume/disk on your host and keep it when
recreating or updating the container. `ENCRYPTION_KEY` must also remain stable:
provider credentials in the database are encrypted with it and become
unreadable if it changes.

On platforms that persist only a specific directory, set `FREEAPI_DB_PATH` to
a database file under that mounted directory. For ephemeral disks, configure
an encrypted database backup; see [Docker operations](../../../docker/README.md)
and [backup configuration](../deployment/02-updates-and-backup.md).

Do not commit `.env` or any provider credentials to Git.

## Local development

Requirements: Node.js `>=20.18.0 <25.0.0` and npm 10+.

```bash
npm install
ENCRYPTION_KEY="$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')"
printf "ENCRYPTION_KEY=%s\nPORT=3001\n" "$ENCRYPTION_KEY" > .env
npm run dev
```

The backend runs on port `3001` and the Vite dashboard on port `5173`; Vite
proxies `/api` and `/v1` requests to the backend. For production, `npm run
build` builds both workspaces and `node server/dist/index.js` serves the
dashboard and API together on port `3001`.

## More deployment details

- [Docker deployment](../deployment/01-docker.md)
- [Environment variables](../env/01-variables.md)
- [API reference](../api/01-rest-api.md)
