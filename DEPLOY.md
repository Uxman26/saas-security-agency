# Deploy on Plesk with Docker

## 1. Upload the project

- **Option A:** In Plesk → **Domains** → your domain → **Git** (if available), clone the repo.
- **Option B:** Upload the project via **File Manager** or SFTP to a folder (e.g. `security`).

## 2. Set environment variables on the server

In the project root, create or edit `.env` (and keep `backend/.env` for backend-only vars if you prefer).

**Project root `.env`** (for docker-compose and frontend build):

```env
NEXT_PUBLIC_API_URL=https://api.yourdomain.com
NEXT_PUBLIC_SITE_URL=https://controlops.co.uk
NEXT_PUBLIC_GA_MEASUREMENT_ID=G-XXXXXXXXXX
```

**Frontend `.env`:**

- `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` – same publishable key (optional; backend `/stripe/config` also serves it)
- `NEXT_PUBLIC_SITE_URL` – canonical public site URL (sitemap, robots, Open Graph)
- `NEXT_PUBLIC_GA_MEASUREMENT_ID` – GA4 Measurement ID (optional; analytics loads only after cookie consent)

After deploy, submit `https://yourdomain.com/sitemap.xml` in Google Search Console and confirm `robots.txt` references that sitemap.

## 3. Run with Docker in Plesk

### Using Plesk Docker extension

1. In Plesk sidebar click **Docker**.
2. If **Docker Compose** is available: choose the project directory, use `docker-compose.yml`, set the env vars above, then start.
3. If you only have **Containers**: build and run the two images manually (see “Without compose” below).

### Using SSH

```bash
cd /path/to/security
export NEXT_PUBLIC_API_URL=https://api.yourdomain.com
docker compose up -d --build
```

Create super admin (one-time):

```bash
docker compose --profile admin run --rm create-super-admin
```

## 4. Point your domain to the app

- **Frontend:** In **Websites & Domains** → your domain → **Hosting & DNS** → set **Proxy mode** or **Redirect** to `http://127.0.0.1:3000` (or use Plesk’s reverse proxy to the frontend container).
- **Backend (API):** Create a subdomain (e.g. `api.yourdomain.com`) and proxy it to `http://127.0.0.1:8000`.

Use the same URLs in `NEXT_PUBLIC_API_URL` and `CORS_ORIGINS` so the frontend can call the API.

## 5. Ports

- Frontend: **3000**
- Backend: **8000**

Ensure these ports are not blocked and that the proxy targets match where Docker exposes them (usually `127.0.0.1:3000` and `127.0.0.1:8000`).

## 6. SMTP on Plesk (Docker)

Containers often cannot reach `mail.yourdomain.com:465` / `:587` (outbound SMTP blocked or hairpin NAT). Keep the public hostname in Super Admin → SMTP email (needed for TLS certificates). Point the container at the host mail server with:

```env
MAIL_CONNECT_HOST=host.docker.internal
MAIL_SERVER=host.docker.internal
MAIL_PORT=587
MAIL_USE_TLS=true
MAIL_USERNAME=noreply@yourdomain.com
MAIL_PASSWORD=your-mailbox-password
MAIL_FROM=noreply@yourdomain.com
```

The API retries `host.docker.internal` automatically from Docker when the public hostname fails. Super Admin UI settings still win for username/password/from.

`docker-compose.yml` already maps `host.docker.internal` to the host gateway.

**Test from the server:**

```bash
# Host (should work)
python3 -c "import socket; s=socket.create_connection(('127.0.0.1',587),5); print('host OK'); s.close()"

# Container
docker compose exec backend python -c "
import socket
for h,p in [('host.docker.internal',587),('host.docker.internal',25),('172.17.0.1',25)]:
  try:
    s=socket.create_connection((h,p),5); print(h,p,'OK'); s.close()
  except Exception as e:
    print(h,p,'FAIL',e)
"

docker compose exec backend python -c "
import smtplib
s=smtplib.SMTP('host.docker.internal',587,timeout=10)
s.starttls()
s.login('noreply@yourdomain.com','YOUR_PASSWORD')
print('SMTP OK')
s.quit()
"
```

If port 587 fails from Docker, try `MAIL_PORT=25` and `MAIL_USE_TLS=false` (Plesk Postfix often allows relay from Docker subnet without auth).

After changing `.env`: `docker compose up -d --build backend worker`

## Mobile push (FCM) and shift reminders

1. Keep the **`worker`** container running — it runs `sweep_shift_reminders` every minute (30 minutes before shift start).
2. Set Firebase Admin credentials on the backend/worker (see `backend/.env.example` `FIREBASE_*`). Without them, device tokens still register but FCM sends are skipped.
   Missed Clock-In/Out, shift reminders and other sweeps push **from the worker**, so `FIREBASE_*` must be present for the `worker` service too (it shares `backend/.env`; if you use a credentials *file* path, it must exist inside the container). On start the worker logs `worker: FCM push enabled` or an ERROR saying push is disabled; send failures are logged as `FCM send failed … code=…`.
   Undelivered missed-attendance pushes are retried every minute (up to 6 h / 10 attempts) until FCM accepts them; delivery state lives in `app_notifications.push_sent_at` / `push_attempts` (added by `migrate_db.py` and Alembic `20261221_notif_push`).
3. Staff / Controllers / Tenant Admins must open the mobile app once after login so the FCM token is posted to `POST /portal/devices/push-token` and local 4h/30m reminders are scheduled.
