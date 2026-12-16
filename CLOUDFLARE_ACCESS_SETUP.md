# Cloudflare Access SSO & Signed Apps Script Proxy Setup

This document describes the operational configuration required to enforce Cloudflare Access Zero Trust SSO on the **Recipe** Cloudflare Pages site and retire the previously exposed Google Apps Script webhook URL.

---

## 1. Configure Cloudflare Access Applications (Zero Trust Dashboard)

In **Cloudflare Zero Trust -> Access -> Applications -> Add an application -> Self-hosted**, create two applications on your Recipe Pages domain (e.g. `recipes.emadafandi.com` or `<project>.pages.dev`):

### Application A: General Staff Portal (Stations & Inspection Submission)
- **Application domain**: `recipes.emadafandi.com` (path: `/*`)
- **Session duration**: e.g., `12 hours` (or `24 hours` for shift tablets)
- **Policies**:
  1. **Allow Staff (Email OTP / IdP)**: Include verified staff emails or domain (`@emadafandi.com`).
  2. **Allow Branch Kiosk Tablets (Service Auth)**: Create a **Service Token** (`CF-Access-Client-Id` / `CF-Access-Client-Secret`) or enroll branch tablets via WARP / mTLS so bar tablets authenticate seamlessly without shared PINs.
- **Copy the Application Audience (`AUD`) tag** for `CF_ACCESS_AUD`.

### Application B: Manager Dashboard & Audit Log Reads
- **Application domain**: `recipes.emadafandi.com`
- **Protected paths**:
  - `/manager-dashboard/*`
  - `/api/inspections` (for manager audit reads; or restrict `GET /api/inspections` via `CF_ACCESS_MANAGER_AUD`)
- **Policy**:
  - **Allow Managers Only**: Include only the `Managers` Access Group / manager email addresses.
- **Copy the Manager Application Audience (`AUD`) tag** for `CF_ACCESS_MANAGER_AUD` (and include both AUDs in `CF_ACCESS_AUD` if managers also submit inspections).

---

## 2. Retire the Leaked Google Apps Script Deployment & Configure Shared Secret

1. Open the Google Apps Script project attached to the Emad Afandi inspection spreadsheet.
2. Replace the script code with the updated `google_sheets_sync_script.gs` from this repository.
3. Generate a high-entropy random secret (at least 32 bytes hex/base64), e.g.:
   ```bash
   openssl rand -hex 32
   ```
4. In Apps Script, open **Project Settings -> Script Properties -> Add script property**:
   - **Property**: `API_SHARED_SECRET`
   - **Value**: `<your-generated-secret>`
5. **Retire the leaked URL**:
   - Open **Deploy -> Manage deployments**.
   - Select the old deployment (whose URL was previously committed in client JS) and click **Archive** to permanently disable it.
6. **Create a new deployment**:
   - Click **Deploy -> New deployment -> Web app**.
   - Execute as: **Me**
   - Who has access: **Anyone** (authentication is now enforced by `API_SHARED_SECRET` inside `doPost` and `doGet`, and the URL is kept strictly server-side).
   - Copy the **new Web app URL** (`https://script.google.com/macros/s/<NEW_ID>/exec`).

---

## 3. Configure Cloudflare Pages Environment Secrets

In **Cloudflare Dashboard -> Workers & Pages -> Recipe -> Settings -> Environment variables** (set as **Encrypted Secrets** for Production and Preview):

| Variable | Value |
| --- | --- |
| `CF_ACCESS_TEAM_DOMAIN` | Your Zero Trust team domain, e.g. `emad-afandi.cloudflareaccess.com` |
| `CF_ACCESS_AUD` | Comma-separated Cloudflare Access Application Audience (AUD) tag(s) allowed to call `POST /api/inspections` |
| `CF_ACCESS_MANAGER_AUD` | *(Optional, recommended)* Manager-only Application Audience (AUD) tag required for `GET /api/inspections` |
| `GOOGLE_APPS_SCRIPT_URL` | The **new** Apps Script Web App exec URL from Step 2 |
| `APPS_SCRIPT_SHARED_SECRET` | The exact same secret stored in Apps Script `API_SHARED_SECRET` |

---

## 4. Architecture & Request Flow

1. **Station Tablets (`1-espresso-station/`, `2-traditional-station/`, `3-backbar-station/`)**:
   - Cloudflare Access authenticates the user/tablet at the edge before serving any HTML/JS/JSON assets.
   - Submitting a shift hygiene checklist sends `POST /api/inspections` (same-origin).
   - `functions/api/inspections.ts` cryptographically verifies `Cf-Access-Jwt-Assertion` (RS256 signature via `https://<CF_ACCESS_TEAM_DOMAIN>/cdn-cgi/access/certs`, `iss`, `aud`, `exp`, `nbf`), attaches `APPS_SCRIPT_SHARED_SECRET`, and forwards the payload to `GOOGLE_APPS_SCRIPT_URL`.
2. **Manager Dashboard (`/manager-dashboard/`)**:
   - Protected by the stricter Cloudflare Access Manager policy.
   - Loads inspection logs via `GET /api/inspections`, which verifies the manager's `Cf-Access-Jwt-Assertion` before querying Apps Script with `APPS_SCRIPT_SHARED_SECRET`.
3. **Direct Calls to Apps Script**:
   - Any direct `doPost` or `doGet` request without a matching `API_SHARED_SECRET` is rejected immediately with `{ "status": "error", "code": 401, "message": "Unauthorized..." }` before `SpreadsheetApp` is accessed.
