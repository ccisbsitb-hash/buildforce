# BuildForce — Construction Worker Attendance & Payroll

A complete attendance and payroll system for a **small construction company**:
QR code / barcode time-in & time-out, projects, payroll with payslips, cash advances, leave, reports,
announcements, activity logs, a worker self-service portal, a PWA, and an **Android APK** (Capacitor).

| Layer | Technology |
|---|---|
| Frontend | HTML, CSS, vanilla JavaScript (ES modules, no build step) — `public/` |
| Backend | Express app running as **one Vercel Serverless Function** — `api/index.js` → `server/` |
| Database | **Supabase PostgreSQL** with Row Level Security — `supabase/schema.sql` |
| Auth | **Supabase Auth** (username + password; JWT verified on every API call) |
| Files | **Supabase Storage** (`employee-photos` private, `company-assets` public) |
| Android | **Capacitor** APK, distributed through **GitHub Releases** — `android/`, `mobile/www/` |
| Scanning | Phone camera / laptop webcam (html5-qrcode + BarcodeDetector), USB & Bluetooth barcode scanners |

Money is in **Philippine Peso (₱)**; all times use **Asia/Manila**.

---

## Features

**Roles**
- **Super Admin / Owner** — everything, plus admin accounts, company settings, activity logs, backup & restore.
- **Admin** — workers, QR/barcodes, attendance, schedules, projects, payroll, cash advances, leave, reports, announcements.
- **Worker** — own dashboard, profile & ID code, attendance, payslips (download), projects, announcements, leave requests.
  Workers can never change salary, attendance or admin data (enforced by the API **and** by RLS).

**Employees** — auto ID (`CW-0001`), photo, personal & emergency info, position, employment type
(Regular / Project-based / Contractual / Temporary), status (Active / Inactive / On Leave / Resigned / Terminated),
daily wage or hourly rate, allowances, schedule, project, notes. Search, filter, archive/restore, profile print (PDF),
Excel/PDF export, login account creation, ID cards (8 per A4 page).

**QR / barcode attendance** — each worker gets a random 12-character code (no personal data) as a QR code
and a Code-128 barcode. The scanner page supports camera (front/back selection), USB and Bluetooth scanners
(keyboard wedge — works even when the input box is not focused), AUTO / TIME IN / TIME OUT modes, worker photo,
success/error sounds, a live list of who is working and who has not timed out.
Validation: no duplicate time-in, no time-out without time-in, no duplicate time-out, double-scan cooldown,
late / early-out / half-day / incomplete detection, overnight shifts, max shift length.
Admin corrections and manual entries **require a reason** and are kept in history with who changed what.

**Dashboard** — registered, present, absent, working, timed out, late, on leave, assigned workers; hours today;
unpaid salaries; 14-day attendance and payroll charts; today's attendance table.

**Attendance** — daily list (with absent workers), weekly grid, monthly summary, calendar, schedules (shifts),
holidays, scan log; Excel / CSV / PDF export and print; overtime approval.

**Projects** — sites with client, dates, status; assign & transfer workers (one active project per worker),
project attendance, labor expense estimate, workforce chart, assignment history.

**Payroll** — weekly, semi-monthly, monthly, daily or custom periods.
`Basic = Daily Wage × Paid Days Worked` (hourly: regular hours × rate),
`Net = Basic + Overtime + Allowances + Bonuses − Deductions`.
Approved OT only (configurable), holiday premiums, paid leave, per-day / per-payroll allowances, standard deductions,
optional late/undertime deductions, cash-advance installments (never below ₱0 net), manual adjustments.
Absences are **not** deducted a second time. Draft → Approved (locks attendance) → Paid.
Payment date, method (Cash / GCash / Bank Transfer / Other) and reference. Payslips (PDF), Excel/PDF register.
**Duplicate payroll for the same worker and overlapping period is impossible** (database exclusion constraint).

**Cash advances & deductions** — cash advance, loan, equipment, salary deduction, other; installment per payroll,
manual repayments, remaining balance per worker.

**Leave** — sick, vacation, emergency, unpaid; worker requests; approve with/without pay or reject with remarks;
absent-worker monitoring.

**Reports** (preview + Excel / CSV / PDF) — daily, weekly, monthly attendance; employee history; late arrivals;
absences; overtime; payroll register; salary expenses; cash advances; project labor; employee records.

**Settings** — company info & logo; attendance rules; payroll rules; QR & barcode (download, ID cards, regenerate);
**Mobile Application / APK Installation** (version, size, date, download, QR code, install steps, check for updates via
GitHub Releases API, configurable download URL); accounts & security; backup & restore.

**Activity logs** — user, action, date & time, related record, description, before/after values.

---

## Project structure

```
api/index.js                 Vercel function entry (exports the Express app)
server/
  app.js                     Express app: security headers, CORS, auth, role-gated routers, error handler
  local.js                   Local dev server (API + static files on :3000)
  lib/                       db (pg pool), auth (JWT + roles), validate, audit log, settings, supabase admin, time (Asia/Manila)
  routes/                    REST endpoints (employees, attendance, payroll, …, me = worker portal, public)
  services/                  attendance & payroll engines, reports, PDF (pdfkit), Excel (exceljs), QR/barcode, GitHub Releases
  assets/fonts/              DejaVu Sans (renders ₱ in PDFs)
public/                      Web app (static): index.html, css/, js/app.js (router), js/views/*.js, sw.js, manifest
supabase/schema.sql          Tables, constraints, indexes, triggers, RLS policies, storage buckets, default data
mobile/www/                  Android launcher (first-run "system address" screen)
android/                     Capacitor Android project (MainActivity: downloads, external links, back button)
capacitor.config.json        App id, name, user-agent version marker
scripts/                     setup-db, create-owner, seed (demo data), build-apk.sh, copy-vendor
tests/                       Unit tests (attendance hours, payroll formula)
dev/local-supabase/          Docker Compose for a local Supabase (Postgres, Auth, Storage) — development only
docs/                        DEPLOYMENT.md, APK_INSTALL.md
.github/workflows/           android-release.yml — builds the APK and attaches it to a GitHub Release on tag push
```

---

## Quick start (local development)

Requirements: Node.js 20+ and Docker (for a local Supabase), **or** a free Supabase cloud project.

```bash
npm install
```

**Option A — local Supabase in Docker**

```bash
cp dev/local-supabase/.env.example dev/local-supabase/.env
```

```bash
cp .env.local.example .env.local
```

```bash
npm run dev:supabase
```

**Option B — Supabase cloud project:** copy `.env.example` to `.env.local` and fill in your project's values
(see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#2-supabase)).

Then create the database and (optionally) demo data. The owner account can be created on the website itself:
while no Super Admin exists, the site shows a **Create owner account** page (or use `npm run create-owner`).

```bash
npm run db:setup
```

```bash
npm run create-owner -- --username owner --password "Owner@12345" --name "Company Owner"
```

```bash
npm run db:seed
```

```bash
npm start
```

Open <http://localhost:3000>. The camera scanner works on `localhost` and on any `https://` address.

### Demo accounts (created by `npm run db:seed`)

| Role | Username | Password |
|---|---|---|
| Super Admin / Owner | `owner` | `Owner@12345` |
| Admin | `admin` | `Admin@12345` |
| Worker | `juan` (also `pedro`, `ramon`, `jose`, `ana`) | `Worker@123` |

The seed adds 10 workers, 3 projects, about 3 weeks of attendance, 2 payrolls, a leave request, cash advances and
announcements. **Before going live** remove all demo data and accounts with `npm run db:seed -- --wipe`, then create
your real owner account with `npm run create-owner`.

### Tests

```bash
npm test
```

---

## Deployment

See **[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)** for GitHub → Supabase → Vercel → Android step by step, and
**[docs/APK_INSTALL.md](docs/APK_INSTALL.md)** for building, publishing and installing the APK.

## Security notes

- The Supabase **service role key** is used only by the server (Vercel environment variables). The browser receives
  only the public URL and anon key from `/api/config`.
- Every API request verifies the Supabase JWT, reloads the user's profile (role, active flag) and checks the role.
- All input is validated server-side; all SQL is parameterized.
- RLS is enabled on every table: browser roles cannot write anything; workers can read only their own rows;
  activity logs are visible to the Super Admin only.
- Employee photos are in a private bucket and served through short-lived signed URLs.
- Backup restore requires the Super Admin's password and typing `RESTORE`, and runs in one transaction.
