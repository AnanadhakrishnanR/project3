fr# Project 3: Production-Style Multi-Container App with Docker

**Goal:** become strong and job ready in Docker.

**Time:** 10 days, about 2 to 3 hours a day. Take longer if you need it.

## What you will build

```
Browser -> Nginx (port 80) -> Node.js app -> PostgreSQL (data)
                                         -> Redis (cache)
```

- **Nginx:** the front door. It receives requests and passes them to the app.
- **PostgreSQL:** a database that stores notes permanently.
- **Redis:** very fast temporary storage, used for a visit counter and a cache.
- **Docker Compose:** one file that describes and starts all four containers.

Same as before: Node.js, AWS EC2, GitHub, Docker Hub, GitHub Actions.

## Final folder structure

```
project3/
  app/
    server.js
    package.json
    package-lock.json
    Dockerfile
    .dockerignore
  nginx/default.conf
  db/init.sql
  compose.yaml
  .env              (secret, never pushed)
  .env.example
  .gitignore
  .github/workflows/deploy.yml
  README.md
```

## Rules

- Type the files yourself. Do not only copy and paste.
- Run all commands on the EC2 server (through MobaXterm).
- Never push `.env`, keys or tokens.
- In `nano`: save with `Ctrl+O`, then `Enter`. Exit with `Ctrl+X`.
- In `.yaml` and `.yml` files, use spaces, never tabs.

---

## Day 1: Prepare the server

- Start EC2 and connect
- Free port 80 and add swap memory
- Check Docker Compose

In the AWS security group, allow inbound **HTTP, port 80**. Keep SSH limited to what your setup needs.

```bash
docker ps
```
Shows running containers. You need to know if Project 1 is still running.

```bash
docker update --restart=no <container_name>
docker stop <container_name>
```
Stops the old container and prevents it from starting again by itself.

```bash
free -h
df -h
```
Shows free memory and disk space.

```bash
swapon --show
```
Shows existing swap. If it prints nothing, create it:

```bash
sudo fallocate -l 1G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```
Swap uses disk as backup memory, so a small server is less likely to crash. The lines create the file, protect it, format it, switch it on, and keep it after restart.

```bash
docker compose version
```
Checks that Compose is installed. If it is missing:

```bash
sudo apt update
sudo apt install -y docker-compose-v2 docker-buildx
```
This works if Docker came from Ubuntu's `docker.io` package. If you installed from Docker's own repository, use `docker-compose-plugin docker-buildx-plugin`.

If `docker ps` says "permission denied":

```bash
sudo usermod -aG docker $USER
```
Lets your user run Docker. Log out and log in again. This gives root-level power, so only do it for trusted users.

---

## Day 2: App code and a basic image

```bash
mkdir -p ~/project3/app ~/project3/nginx ~/project3/db
cd ~/project3/app
git -C ~/project3 init -b main
```
Creates the folders and starts a Git repository.

```bash
nano server.js
```

```js
const express = require('express');
const { Pool } = require('pg');
const { createClient } = require('redis');

const app = express();
app.use(express.json());

// Database settings come from PG* environment variables
const db = new Pool({ connectionTimeoutMillis: 3000 });
db.on('error', (err) => console.error('DB error:', err.message));

const cache = createClient({
  url: process.env.REDIS_URL,
  disableOfflineQueue: true,
});
cache.on('error', (err) => console.error('Redis error:', err.message));
cache.connect().catch((err) => console.error(err.message));

app.get('/', (req, res) => res.send('Project 3 is running'));

app.get('/health', async (req, res) => {
  try {
    await db.query('SELECT 1');
    await cache.ping();
    res.json({ status: 'ok' });
  } catch (err) {
    res.status(503).json({ status: 'error', message: err.message });
  }
});

app.get('/visits', async (req, res) => {
  res.json({ visits: await cache.incr('visits') });
});

app.get('/notes', async (req, res) => {
  const saved = await cache.get('notes');
  if (saved) return res.json(JSON.parse(saved));
  const result = await db.query('SELECT id, text FROM notes ORDER BY id');
  await cache.set('notes', JSON.stringify(result.rows), { EX: 30 });
  res.json(result.rows);
});

app.post('/notes', async (req, res) => {
  const text = req.body?.text;
  if (!text) return res.status(400).json({ error: 'text is required' });
  const result = await db.query(
    'INSERT INTO notes (text) VALUES ($1) RETURNING id, text', [text]);
  await cache.del('notes');
  res.status(201).json(result.rows[0]);
});

process.on('SIGTERM', () => process.exit(0));
app.listen(3000, () => console.log('Listening on 3000'));
```

```bash
docker run --rm -u $(id -u):$(id -g) -e HOME=/tmp -v "$PWD":/app -w /app node:24-alpine npm install express pg redis
```
Uses a temporary Node container to create `package.json` and `package-lock.json`. You do not need Node installed on the server.

```bash
nano .dockerignore
```
Lists files Docker must not copy into the build.

```
node_modules
.env
npm-debug.log
Dockerfile
```

```bash
nano Dockerfile
```
Start with a simple version:

```dockerfile
FROM node:24
WORKDIR /app
COPY . .
RUN npm install
CMD ["node", "server.js"]
```

```bash
docker build -t project3-app:basic .
docker images project3-app
```
Builds the image and shows its size. **Write the size down.**

---

## Day 3: A better image

- Multi-stage build, small base image, layer caching, non-root user

Replace the Dockerfile with:

```dockerfile
# Stage 1: install only production packages
FROM node:24-alpine AS deps
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev

# Stage 2: the final image
FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package*.json server.js ./
USER node
EXPOSE 3000
CMD ["node", "server.js"]
```

```bash
docker build -t project3-app:local .
docker images project3-app
```
Builds the new image. Compare both sizes. Most of the saving comes from the small `alpine` base.

```bash
docker history project3-app:local
```
Shows each layer and its size.

```bash
docker run --rm project3-app:local whoami
```
Should print `node`, not `root`.

**Practice:** change one line in `server.js` and build again. See which steps say `CACHED`, and explain why.

---

## Day 4: Docker Compose

```bash
cd ~/project3
nano db/init.sql
```
Creates the table when the database starts for the first time.

```sql
CREATE TABLE IF NOT EXISTS notes (
  id SERIAL PRIMARY KEY,
  text TEXT NOT NULL
);
```

```bash
nano .env
```
Holds settings and passwords. Choose your own password.

```
POSTGRES_USER=appuser
POSTGRES_PASSWORD=change_me
POSTGRES_DB=appdb
```

```bash
cp .env .env.example
nano .env.example
printf '.env\nnode_modules\n*.tar\n' > .gitignore
```
`.env.example` shows others which settings are needed (keep a fake password there). `.gitignore` stops secrets from being pushed.

```bash
nano compose.yaml
```

```yaml
services:
  app:
    image: ${APP_IMAGE:-project3-app}:${APP_TAG:-local}
    build: ./app
    environment:
      PGHOST: db
      PGUSER: ${POSTGRES_USER}
      PGPASSWORD: ${POSTGRES_PASSWORD}
      PGDATABASE: ${POSTGRES_DB}
      REDIS_URL: redis://redis:6379
    ports:
      - "127.0.0.1:3000:3000"

  db:
    image: postgres:17-alpine
    environment:
      POSTGRES_USER: ${POSTGRES_USER}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
      POSTGRES_DB: ${POSTGRES_DB}
    volumes:
      - ./db/init.sql:/docker-entrypoint-initdb.d/init.sql:ro
      - pgdata:/var/lib/postgresql/data

  redis:
    image: redis:7-alpine

volumes:
  pgdata:
```

```bash
docker compose up -d --build
docker compose ps
docker compose logs app
```
Builds and starts everything in the background, shows status, then shows app logs. Early connection errors are possible. You will fix the start order on Day 6.

```bash
curl http://localhost:3000/health
curl -X POST http://localhost:3000/notes -H "Content-Type: application/json" -d '{"text":"first note"}'
curl http://localhost:3000/notes
curl http://localhost:3000/visits
```
Tests health, adds a note, reads notes, and counts a visit.

---

## Day 5: Nginx, networks and storage

```bash
nano nginx/default.conf
```

```nginx
server {
    listen 80;
    resolver 127.0.0.11 valid=10s;

    location / {
        set $app_url http://app:3000;
        proxy_pass $app_url;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
```
`app` is the service name. `127.0.0.11` is Docker's internal name server, so Nginx can find the app again after it is replaced.

In `compose.yaml`:

1. Remove the `ports` section from `app`.
2. Add this service under `services`:

```yaml
  nginx:
    image: nginx:stable-alpine
    ports:
      - "80:80"
    volumes:
      - ./nginx/default.conf:/etc/nginx/conf.d/default.conf:ro
    networks: [front]
```

3. Add `networks: [front, back]` to `app`.
4. Add `networks: [back]` to `db` and `redis`.
5. Add at the bottom of the file:

```yaml
networks:
  front:
  back:
    internal: true
```

```bash
docker compose up -d
curl http://localhost/health
```
Applies changes and tests through Nginx. Also open `http://<EC2_PUBLIC_IP>/` in your browser.

```bash
docker network ls
docker compose exec app getent hosts db
```
Lists networks and shows that the app can find `db` by name.

```bash
docker compose down
docker compose up -d
curl http://localhost/notes
```
Removes and recreates containers. Your note should still be there because of the volume.

**Remember:** `docker compose down -v` also deletes the volume and your data. `init.sql` and the database password are applied only when the volume is empty.

---

## Day 6: Reliability

Add health checks, start order, restart rules, memory limits and log limits. Replace `compose.yaml` with this final version:

```yaml
x-common: &common
  restart: unless-stopped
  logging:
    driver: json-file
    options:
      max-size: "10m"
      max-file: "3"

services:
  nginx:
    <<: *common
    image: nginx:stable-alpine
    ports:
      - "80:80"
    volumes:
      - ./nginx/default.conf:/etc/nginx/conf.d/default.conf:ro
    networks: [front]
    mem_limit: 64m
    depends_on:
      app:
        condition: service_healthy

  app:
    <<: *common
    image: ${APP_IMAGE:-project3-app}:${APP_TAG:-local}
    build: ./app
    environment:
      PGHOST: db
      PGUSER: ${POSTGRES_USER}
      PGPASSWORD: ${POSTGRES_PASSWORD}
      PGDATABASE: ${POSTGRES_DB}
      REDIS_URL: redis://redis:6379
    networks: [front, back]
    mem_limit: 200m
    depends_on:
      db:
        condition: service_healthy
      redis:
        condition: service_healthy
    healthcheck:
      test: ["CMD", "wget", "-qO-", "http://127.0.0.1:3000/health"]
      interval: 10s
      timeout: 5s
      retries: 5

  db:
    <<: *common
    image: postgres:17-alpine
    environment:
      POSTGRES_USER: ${POSTGRES_USER}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
      POSTGRES_DB: ${POSTGRES_DB}
    volumes:
      - ./db/init.sql:/docker-entrypoint-initdb.d/init.sql:ro
      - pgdata:/var/lib/postgresql/data
    networks: [back]
    mem_limit: 256m
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U $$POSTGRES_USER -d $$POSTGRES_DB"]
      interval: 10s
      timeout: 5s
      retries: 5

  redis:
    <<: *common
    image: redis:7-alpine
    networks: [back]
    mem_limit: 64m
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 10s
      timeout: 5s
      retries: 5

volumes:
  pgdata:

networks:
  front:
  back:
    internal: true
```

`x-common` is a reusable block, so you do not repeat the same settings.

```bash
docker compose config
docker compose up -d
docker compose ps
docker stats --no-stream
```
Checks the file, applies it, shows health, and shows memory use. `config` prints your password, so do not share that output.

---

## Day 7: Security and backup

```bash
docker save -o app.tar project3-app:local
docker run --rm -v "$PWD/app.tar":/app.tar:ro aquasec/trivy:0.69.3 image --input /app.tar
rm app.tar
```
Saves the image to a file, scans it for known security problems, then removes the file.

**Remember:** keep the version `0.69.3`. Some other Trivy releases, including `latest` at the time, were hit by malware in March 2026. Before using a newer one, check the official Trivy advisory. Do not give the scanner the Docker socket.

```bash
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' > ~/backup.sql
head -n 20 ~/backup.sql
```
Backs up the database to a file outside the project, then shows the first lines.

**Practice:** restore the backup into a new test database. A backup is useful only if it can be restored.

---

## Day 8: Break it and fix it

For each test, note: what you saw, which command found the cause, and the fix.

| Break | How |
|---|---|
| Database down | `docker compose stop db` |
| App down | `docker compose stop app` |
| Wrong database host | change `PGHOST` to `wrong`, then `up -d` |
| App crash | add a typo in `server.js`, then `up -d --build` |
| Low memory | set app `mem_limit: 10m`, then `up -d` |

Commands to investigate:

```bash
docker compose ps -a
docker compose logs --tail=50 app
docker inspect <container_name>
docker compose exec app sh
docker system df
```
They show status, recent logs, full container details, a shell inside the app, and Docker disk use.

Undo each break before starting the next one.

---

## Day 9: GitHub Actions deploy

Create an empty **public** repo named `project3` on GitHub.

In the repo settings, add these Actions secrets: `DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN`, `EC2_HOST`, `EC2_USER`, `EC2_SSH_KEY`.

```bash
cd ~/project3
mkdir -p .github/workflows
nano .github/workflows/deploy.yml
```

```yaml
name: Build and Deploy
on:
  push:
    branches: [main]

jobs:
  build:
    runs-on: ubuntu-latest
    env:
      IMAGE: ${{ secrets.DOCKERHUB_USERNAME }}/project3
    steps:
      - uses: actions/checkout@v5
      - name: Log in to Docker Hub
        run: echo "${{ secrets.DOCKERHUB_TOKEN }}" | docker login -u "${{ secrets.DOCKERHUB_USERNAME }}" --password-stdin
      - name: Build and push
        run: |
          docker build -t "$IMAGE:${{ github.sha }}" ./app
          docker push "$IMAGE:${{ github.sha }}"

  deploy:
    needs: build
    runs-on: ubuntu-latest
    steps:
      - name: Deploy over SSH
        env:
          KEY: ${{ secrets.EC2_SSH_KEY }}
          HOST: ${{ secrets.EC2_HOST }}
          SSH_USER: ${{ secrets.EC2_USER }}
          IMAGE: ${{ secrets.DOCKERHUB_USERNAME }}/project3
        run: |
          echo "$KEY" > key.pem
          chmod 600 key.pem
          ssh -i key.pem -o StrictHostKeyChecking=accept-new "$SSH_USER@$HOST" "
            set -e
            cd ~/project3
            git pull --ff-only origin main
            sed -i '/^APP_/d' .env
            printf '\nAPP_IMAGE=%s\nAPP_TAG=%s\n' '$IMAGE' '${{ github.sha }}' >> .env
            docker compose pull app
            docker compose up -d --no-build --wait
            docker compose restart nginx
          "
```
The first job builds and pushes the image. The second logs in to EC2 and starts the new version. `--wait` fails the deploy if the app does not become healthy.

```bash
git add .
git status
git commit -m "Add multi-container Docker setup"
git remote add origin https://github.com/AnanadhakrishnanR/project3.git
git push -u origin main
```
Check in `git status` that `.env` is **not** listed. Then commit and push. Use your Personal Access Token as the password. The token needs permission to change workflow files.

**Remember:** after stopping and starting EC2, update the `EC2_HOST` secret.

---

## Day 10: README and interview practice

Write `README.md` with:

- What the project does, with the diagram
- Tools used
- How to run it (`cp .env.example .env`, then `docker compose up -d --build`)
- Important commands, grouped by stage
- Only things you really did, with your real image sizes

Answer these aloud in your own words:

1. What is the difference between an image and a container?
2. Why use a multi-stage build?
3. How does layer caching work?
4. How do containers find each other?
5. Why can the browser not reach the database?
6. What is the difference between a volume and a bind mount?
7. What does a health check do that `depends_on` alone does not?
8. A container keeps restarting. What do you check?

## Final test

- [ ] Delete your Dockerfile copy and write it again from memory
- [ ] Write a basic Compose file without looking
- [ ] Explain every line of `compose.yaml`
- [ ] Find and fix a problem using only logs and Docker commands

**Stop the EC2 instance when you finish each day.**
