# Deploying the Online Judge — free, $0/month

The whole stack, hosted for free:

| Piece | Free host | Why |
|---|---|---|
| Web (React build) | **Cloudflare Pages** | static files + free HTTPS on `*.pages.dev` |
| API + worker + Redis | **Oracle Cloud Always-Free VM** | root + Docker daemon to run the sandbox |
| Free HTTPS for the API | **DuckDNS + Caddy** | free hostname + auto Let's Encrypt cert |
| Database | **MongoDB Atlas M0** | already in use |
| Auth | **Clerk free tier** | dev keys, add the deployed origins |

**Why a VM (not serverless):** the worker runs untrusted code by spawning Docker
containers and passes an absolute host path for its seccomp profile. That needs a
real host with a Docker daemon — no PaaS/serverless can do it. The worker therefore
runs as a **host process** (via pm2), exactly as it does on the dev laptop; only
Redis + Caddy run as containers.

Files in this folder:
- `docker-compose.yml` — Redis + Caddy
- `Caddyfile` — HTTPS reverse proxy for the API
- `pm2.config.cjs` — runs the API + worker on the host
- `server.env.example` — production env for `server/.env`
- `.env.example` — the API domain for compose/Caddy

---

## Order of operations

Do these in order. Each step is checkable before moving on.

### 1. Create the Oracle Always-Free VM
- Sign up at cloud.oracle.com (needs a card for identity check — **not charged**).
- Create a **Compute Instance**:
  - Image: **Ubuntu 22.04**
  - Shape: pick the one badged **Always Free-eligible**.
    - Ideal: **VM.Standard.A1.Flex** (Ampere/ARM) at 2 OCPU / 12 GB — but it's often
      out of free capacity. If it's not listed, don't fight it.
    - Reliable fallback: **VM.Standard.E2.1.Micro** (x86/AMD, 1 OCPU / **1 GB RAM**).
      Do NOT pick E3.Flex — it has no free badge and will charge you.
  - **Download the SSH private key** when prompted — you need it to log in.
- Note the instance's **public IP**.
- SSH in:  `ssh -i <your-key> ubuntu@<PUBLIC_IP>`

> **On the 1 GB E2.1.Micro:** it works for a demo but is RAM-tight. Two required
> tweaks (already reflected below): add swap (step 3a) and set
> `WORKER_CONCURRENCY=1` in `server/.env`. It's x86, so the image is plain amd64 —
> ignore any ARM notes.

### 3a. Add swap (ONLY on the 1 GB E2.1.Micro — skip on ARM)
```bash
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
free -h   # confirm 2.0Gi swap
```

### 2. Open ports 80 + 443 (two places — Oracle traps beginners here)
- **Oracle console → VCN → your subnet → Security List →** add Ingress rules:
  `0.0.0.0/0` TCP **80** and TCP **443**.
- **On the VM** (Oracle's Ubuntu image has restrictive iptables):
  ```bash
  sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
  sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
  sudo netfilter-persistent save
  ```

### 3. Install Docker + Node + pm2, get the code
```bash
# Docker
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker ubuntu && newgrp docker
# Node 20 + pm2
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs
sudo npm i -g pm2
# Code
git clone <your-repo-url> onlineJudge && cd onlineJudge
npm install
```

### 4. Build the sandbox image (ARM) + start Redis/Caddy
```bash
# The gcc base is multi-arch, so this builds a native arm64 image.
npm run -w @oj/server build:image:cpp
# Redis + Caddy
cp deploy/.env.example deploy/.env      # then edit OJ_API_DOMAIN (step 5)
```
(Start compose in step 6, after DNS points at the box.)

### 5. Free HTTPS hostname — DuckDNS
- Go to duckdns.org, sign in, create a subdomain e.g. `myjudge`.
- Set its IP to the VM's public IP. Your API domain is now `myjudge.duckdns.org`.
- Put it in `deploy/.env`:  `OJ_API_DOMAIN=myjudge.duckdns.org`

### 6. Configure + start the backend
```bash
cp deploy/server.env.example server/.env   # then fill in Mongo + Clerk (see file)
docker compose -f deploy/docker-compose.yml up -d     # Redis + Caddy (auto-TLS)
pm2 start deploy/pm2.config.cjs && pm2 save && pm2 startup   # API + worker
pm2 status            # both online?
curl https://myjudge.duckdns.org/health   # -> {"status":"ok","mongo":true,"redis":true}
```
Seed the problems once:  `npm run -w @oj/server seed`

### 7. Atlas + Clerk for production
- **Atlas → Network Access →** add the VM's public IP (or `0.0.0.0/0` for a demo).
- **Clerk dashboard → your instance →** add allowed origins: the Pages URL (step 8)
  and `https://myjudge.duckdns.org`.

### 8. Deploy the web to Cloudflare Pages
Build locally with the API base baked in, then upload `web/dist`:
```bash
# on your laptop, from the repo root:
VITE_API_BASE=https://myjudge.duckdns.org npm run -w @oj/web build
```
- Cloudflare dashboard → **Workers & Pages → Create → Pages → Upload assets**.
- Upload the **`web/dist`** folder. You get `https://<name>.pages.dev`.
- Set the two build-time env vars there too (for future git-connected builds):
  `VITE_API_BASE` and `VITE_CLERK_PUBLISHABLE_KEY`.
- Go back to Clerk (step 7) and make sure the `*.pages.dev` origin is allowed.

### 9. Smoke test
Open the `*.pages.dev` URL → sign in → open a problem → Run → Submit → live verdict.

---

## Tuning / notes
- `WORKER_CONCURRENCY` in `server/.env`: **1 on the E2.1.Micro (1 GB)**; 2-4 on the ARM box.
- E2.1.Micro is x86 (amd64); the ARM box is arm64. Either way the gcc base is multi-arch,
  so `build:image:cpp` builds a native image with no change.
- On the 1 GB box, swap (step 3a) is mandatory or the OOM killer will hit your Node procs.
- **Known gaps for a public demo** (fine for now, worth closing later): no API rate
  limiting; CORS is open; the status/SSE endpoints aren't ownership-checked.
- Redis is bound to localhost only and holds no durable data — safe to lose.
