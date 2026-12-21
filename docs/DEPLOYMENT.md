# Deployment guide — GitHub → Supabase → Vercel → Android

Time needed: about 30–45 minutes. Everything used here has a free tier.

```
Phone / laptop browser ─┐
Android app (WebView) ──┼──►  Vercel  (public/ static files + /api serverless function)
                        │          │  service-role key + DATABASE_URL (server only)
                        │          ▼
                        └──►  Supabase  (Auth · PostgreSQL with RLS · Storage)
GitHub ── source code + GitHub Actions + Releases (buildforce.apk)
```

---

## 1. GitHub

1. Create a new repository on GitHub (private is fine), e.g. `yourcompany/buildforce`.
2. Push this project:

```bash
git remote add origin https://github.com/yourcompany/buildforce.git
```

```bash
git push -u origin main
```

`.gitignore` already excludes `.env*` secrets, `node_modules`, the Android signing key and `dist/`.

---

## 2. Supabase

1. Go to <https://supabase.com> → **New project**. Pick a region close to the Philippines
   (e.g. *Southeast Asia (Singapore)*). Save the **database password**.
2. **Create the database schema** — either:
   - Dashboard → **SQL Editor** → New query → paste the whole of `supabase/schema.sql` → **Run**, or
   - locally, after step 4 below: `npm run db:setup`.

   This creates all tables (`profiles`, `employees`, `attendance`, `projects`, `project_assignments`, `payroll`,
   `payroll_items`, `payroll_adjustments`, `cash_advances`, `leave_requests`, `announcements`, `activity_logs`,
   `company_settings`, `app_versions`, plus `positions`, `work_schedules`, `holidays`, `scan_logs`,
   `cash_advance_payments`), constraints, triggers, **RLS policies**, the two **storage buckets**
   (`employee-photos` private, `company-assets` public) and default settings. Running it again is safe.
3. **Auth settings** — Dashboard → Authentication → Sign In / Providers → Email:
   - keep **Email** enabled;
   - turn **off** "Allow new users to sign up" (accounts are created only by the owner/admins through the app);
   - "Confirm email" can stay as is — the server creates users already confirmed.
4. **Collect the keys** (Dashboard → Project Settings):

| Variable | Where |
|---|---|
| `SUPABASE_URL` | Project Settings → API → Project URL |
| `SUPABASE_ANON_KEY` | API Keys → `anon` / publishable key |
| `SUPABASE_SERVICE_ROLE_KEY` | API Keys → `service_role` / secret key — **server only** |
| `SUPABASE_JWT_SECRET` | Only for older projects using the legacy HS256 JWT secret; leave empty otherwise |
| `DATABASE_URL` | **Connect** button → *Transaction pooler* (port **6543**) — replace `[YOUR-PASSWORD]` |

5. If you created the tables with the SQL Editor, nothing else is needed here: the owner account is created on the
   website on the first visit (section 3). To use the command line instead, put these values in `.env.local` on your
   computer (copy `.env.example`):

```bash
npm install
```

```bash
npm run db:setup
```

```bash
npm run create-owner -- --username owner --password "YourStrongPassword" --name "Owner Name"
```

Optional, to try the system with sample data first: `npm run db:seed`. Remove it all before going live with
`npm run db:seed -- --wipe` (this deletes **all** company data and login accounts), then open the site to create the owner account again.

---

## 3. Vercel

1. <https://vercel.com> → **Add New → Project** → import the GitHub repository.
2. Framework preset: **Other**. Leave build command and output directory empty — `vercel.json` already sets
   `outputDirectory: public` and the `/api` function.
3. **Environment Variables** (Production, and Preview if you use it) — copy from `.env.example`:

```
SUPABASE_URL
SUPABASE_ANON_KEY
SUPABASE_SERVICE_ROLE_KEY
SUPABASE_JWT_SECRET        (only if needed)
DATABASE_URL
AUTH_EMAIL_DOMAIN          accounts.buildforce.local  (never change after accounts exist)
GITHUB_TOKEN               (optional; only for a private APK repository or rate limits)
CORS_ORIGINS               (optional)
SETUP_CODE                 (optional; a code you must type on the first-time setup page)
```

4. **Deploy**. Open `https://<your-project>.vercel.app`, check `https://<your-project>.vercel.app/api/health`
   returns `{"ok":true,…}`, then log in as the owner.
5. Optional: Project → Settings → **Domains** → add your own domain (HTTPS is automatic).

Every push to `main` redeploys automatically.

### Create the owner account (first visit)

While the system has no Super Admin yet, the website opens a **Create owner account** page instead of the
login page: enter the company name, your name, a username and a password. You are signed in right away, and the
page never appears again. Do this right after deploying — or set `SETUP_CODE` in Vercel so nobody else can.
(The command `npm run create-owner` still works as an alternative.)

### First-time setup inside the app (as owner)

1. **Settings → Company** — name, address, contact, logo, payroll period.
2. **Settings → Attendance** — shift time, grace period, scan cooldown, overtime rules.
3. **Settings → Payroll** — overtime rate, holiday premiums, standard deductions.
4. **Attendance → Schedules / Holidays** — add your shifts and this year's holidays.
5. **Workers** — add employees (each gets an ID code automatically), create worker logins if wanted.
6. **Settings → QR & Barcode** — print ID cards.
7. **Settings → Accounts & Security** — create admin accounts.

---

## 4. Android app (APK) via GitHub Releases

Full details in **[APK_INSTALL.md](APK_INSTALL.md)**. Short version:

1. Build once locally with `npm run android:apk` (creates the signing key), or set up the GitHub Actions secrets.
2. Push a tag that matches `package.json` → `version`, e.g. `v1.0.0`. The **Android release** workflow builds and
   signs the APK and attaches `buildforce.apk` to a GitHub Release.
3. In the web app: **Settings → Mobile App / APK** → set **GitHub repository** to `yourcompany/buildforce` → Save →
   **Check for updates**. The download button, QR code, version, size and date now come from the release.
   - If the repository is **private**, phones cannot download from it. Either make a separate public repository
     just for releases, or upload the APK somewhere public and fill in **Custom download URL**.
4. Workers open **Get the Android App** (or scan the QR code), download, and install. On first launch the app asks for the system
   address (`https://<your-project>.vercel.app`) — pre-fill it at build time with
   `BUILDFORCE_URL=https://… npm run android:apk`, or the repository variable `BUILDFORCE_URL` in GitHub Actions.

> The web application cannot silently install an Android APK. The user must download it and approve the
> installation through Android's installer.

---

## Backups

- **In the app:** Settings → Backup & Restore → Download backup (JSON of all company data). Super Admin only.
- **Supabase:** paid plans have daily backups; on the free plan download the in-app backup regularly.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `/api/health` says database error | Check `DATABASE_URL` (transaction pooler, port 6543, password without brackets). |
| Login says "Invalid login" for the owner | Run `create-owner` against the same Supabase project; check `AUTH_EMAIL_DOMAIN` is identical locally and on Vercel. |
| 401 on every API call after login | Project uses legacy JWT secret → set `SUPABASE_JWT_SECRET`. |
| Camera does not start | The page must be HTTPS (Vercel is) or `localhost`; allow camera permission. |
| "Check for updates" fails | Repository name must be `owner/repo`; a private repo needs `GITHUB_TOKEN` on Vercel. |
| PDFs/Excel time out | Very large reports: narrow the date range (function limit is 30 s). |
