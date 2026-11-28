# PEP Brands — Purchase Order Approval Tool

| Field | Details |
| :--- | :--- |
| **Admission Number** | `23JE0268` |
| **Full Name** | Sivuku Charan |
| **Repository** | https://github.com/CharanSivuku/23JE0268_mCaffeine_FDE |
| **Live URL** | https://pep-brands-fde.vercel.app |

A small internal tool that replaces the inbox-and-spreadsheet PO process: creators upload a PO PDF (or type it in), the tool reads and checks it, and an approver who did not create it approves or rejects it. Every rule is enforced by the server, every decision is recorded, and the original PDF is kept in private storage.

## Test accounts

| Username | Email | Roles | Why it exists |
|---|---|---|---|
| `creator1` | creator1@pepbrands.example | Creator | Raises POs |
| `creator2` | creator2@pepbrands.example | Creator | Shows creators can't see each other's POs |
| `approver1` | approver1@pepbrands.example | Approver | Decides POs |
| `lead1` | lead1@pepbrands.example | Creator + Approver | Shows nobody can approve their own PO |

Password for all four: **`Pep-PRBjZ9KK`**. Log in with either the username or the email.

## What works

| Part | Status |
|---|---|
| Core A: login, roles, approval workflow, action history | Done |
| Core B: Vercel deployment, MongoDB Atlas, Supabase Storage, `/health` (also at `/api/health`), friendly errors, JSON logs, secrets in env vars | Done |
| Part 1 L1: header fields and checks from digital PDFs | Done, all 3 digital samples |
| Part 1 L2: line items from digital PDFs | Done, samples 1–3 |
| Optional OCR (`sample_4_garbled.pdf`) | Done; falls back to manual entry when unreliable |

No sample data is pre-loaded. POs are created through the app, from a PDF or by hand.

## Tech stack

- **Frontend:** React 19 + Vite 8. No UI or router library (a small hash router), plain CSS.
- **Backend:** Node.js 26 + Express 5, running as one Vercel serverless function (`api/index.js`).
- **Database:** MongoDB Atlas through Mongoose 9.
- **Files:** Supabase Storage (private bucket), called through its REST API (no SDK).
- **Auth:** `bcrypt` (cost 12) and a JWT (HS256) in an HTTP-only cookie, via `jsonwebtoken`.
- **PDF reading:** `unpdf`, a serverless build of pdf.js.
- **OCR:** `tesseract.js` (WebAssembly) with the bundled English model `@tesseract.js-data/eng`.

These are all the runtime dependencies. No starter template was used.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI["React app (Vite build)"]
  end
  subgraph Vercel
    CDN["Static hosting<br/>(client/dist)"]
    FN["Express API<br/>serverless function<br/>api/index.js"]
  end
  DB[("MongoDB Atlas<br/>users · POs · line items<br/>action history · extraction cache")]
  ST[("Supabase Storage<br/>private bucket po-pdfs")]

  UI -- "HTML/JS" --> CDN
  UI -- "/api/* + HTTP-only session cookie" --> FN
  FN -- "Mongoose (pooled connection reused across invocations)" --> DB
  FN -- "service key: sign upload/read URLs,<br/>download + verify, move" --> ST
  UI -- "PUT file to one-time signed upload URL<br/>(bypasses Vercel 4.5 MB body limit)" --> ST
  UI -- "GET original PDF via 60 s signed URL" --> ST
```

### Request journey: uploading a PO PDF

1. The browser calls `POST /api/pdf-intake/upload-url`. The API checks the session and the Creator role, the declared type (`application/pdf`) and size (5 MB or less). It returns a one-time upload URL for a key it generates itself: `pending/u/<userId>/<uuid>.pdf`. The user's filename never becomes part of the key.
2. The browser uploads the file straight to the private Supabase bucket, which also enforces the 5 MB limit and PDF-only. It goes direct because Vercel functions refuse request bodies over 4.5 MB.
3. The browser calls `POST /api/pdf-intake/extract`. The API downloads the stored bytes and checks the real size, the `%PDF-` signature and the stored MIME type; anything that fails is deleted. It then extracts the fields (text layer, then OCR if needed) and returns them to fill the form.
4. When the PO is saved, the API attaches the file. It checks again, moves it to `pos/<poId>/<uuid>.pdf` and, in one MongoDB transaction, stores the file details and an `ATTACH_PDF` history entry.
5. "Open original PDF" calls `GET /api/purchase-orders/:id/pdf`. After the same view check as the PO page, the API returns a signed link that expires after 60 seconds.

## PO workflow and permissions

```mermaid
stateDiagram-v2
  [*] --> DRAFT: creator creates
  DRAFT --> SUBMITTED: creator submits (all checks pass)
  SUBMITTED --> APPROVED: approver who is NOT the creator
  SUBMITTED --> REJECTED: approver who is NOT the creator (reason required)
  REJECTED --> SUBMITTED: creator edits and resubmits the same PO
  APPROVED --> [*]
```

Each request runs the checks in a fixed order, and the first one that fails decides the status code:

| Order | Rule | Response |
|---|---|---|
| — | No valid session | **401**. Protected by default: every `/api` route except health and login needs a session. |
| 1 | User lacks the role (e.g. an approver creating a PO, a creator approving one) | **403** |
| 2 | PO not visible to the user: another creator's PO, or someone's DRAFT | **404**. We chose 404 so a creator can't even confirm another creator's PO id exists. |
| 3 | Visible but not theirs to change: an approver editing a PO, or self-approval | **403** |
| 4 | Wrong status: editing SUBMITTED or APPROVED, approving twice, approving a REJECTED PO | **409** |
| — | Invalid input, rejection without a reason, checks failing on submit | **400** |

**Where each check lives:**

| Check | File |
|---|---|
| 401: session cookie, token signature, expiry and token version | `server/middleware/auth.js` (`requireAuth`, mounted for all of `/api` except health and login in `server/routes/index.js`) |
| Per-PO view, edit, submit and decide rules | `server/services/poPermissions.service.js` (`assertCanView`, `assertCanModify`, `assertCanDecide`). These are called by `po.service.js` for PO actions and by `pdf.service.js` for PDF attach and download. |
| Role checks for lists and creation | `server/services/po.service.js` (`listPurchaseOrders`, `createPurchaseOrder`); for PDF intake, `server/services/pdf.service.js` |
| Atomic status changes | The conditional `findOneAndUpdate` filters in `server/services/po.service.js` |
| Cross-site requests | `server/middleware/sameOrigin.js` |

- **Who sees what:**
  - Creators see only their own POs.
  - Approvers see every PO that has left DRAFT, from all creators, and never edit PO contents.
  - lead1's own POs appear in the approval queue tagged "You", with the approve and reject buttons hidden. The server refuses them anyway.
- **Atomic decisions:** approve and reject use a conditional update (`status: SUBMITTED` and `createdBy ≠ approver`) inside a MongoDB transaction together with the history entry. Six simultaneous approval requests produce exactly one 200 and five 409s, which is tested.
- **Edits and submits:** both are conditional on the PO still being in the state that was read. Request bodies are field-whitelisted, so sending `status`, `createdBy` or totals has no effect.
- **Action history:** one entry per create, submit, resubmit, approve, reject and PDF attachment, recording who, their roles, the status before and after, the remark and the server time. It is append-only: model hooks block every update and delete path, and the API has no edit route. The approval remark is optional; the rejection reason is required.
- **CSRF protection:** a SameSite=Lax cookie, plus a check that refuses state-changing requests whose `Origin` names another site. Logging out increments the user's `tokenVersion`, so an old token stops working immediately.

## Reading and checking POs

**L1 (header fields):**
- **Fields:** PO number, date, vendor and total, found next to a recognised label:
  - PO number: `PO Number`, `P.O. #`, `Order No.`, `Purchase Order No.`.
  - Date: `PO Date`, `Order Date`.
  - Vendor: `Vendor`, `Supplier`.
  - Total: `PO Total`, `Grand Total` and similar; "Sub Total" is ignored.
- **Where the value can be:** after the label, in the next cell, or in the cell below (boxed layouts).
- **Dates:** `15-11-2026`, `15/11/2026`, `15.11.2026`, `15 Nov 2026`, all read day first and stored as ISO `YYYY-MM-DD`.
- **Money:** `₹1,24,500.00`, `Rs. 124500`, `INR 1,24,500`, `124,500`, `Rs 1,24,500/-`, stored as integer paise. Commas are accepted only as thousands separators, so `120,5` is rejected rather than read as 1205.

**L2 (line items):**
- **Finding the table:** a header row is recognised by its column labels (SKU/Item Code, Description/Particulars, Qty, Unit Price/Rate, Amount/Value, plus Sr.). Each column owns the horizontal zone around its header.
- **Rows:** a row with numbers is a new item, and a line in the description column directly below an item is a wrapped description. `Note:`/`Remarks:`/`Label: value` lines are skipped with a warning. A real totals row (a label plus an amount) ends the table. A header repeated on page 2 continues the table.
- **No guessing:** unreadable cells stay empty, and rows whose maths is wrong are kept as printed and flagged. More than 200 rows are reported, not truncated.

**Readability check.** Extracting some text doesn't make a PDF readable. A text layer is rejected when it has:
- fewer than 40 visible characters per page (a scan);
- less than 90% normal characters, or non-word-shaped text (garbled, like sample 4);
- no PO vocabulary;
- or no recognisable PO field.

**OCR fallback.** OCR runs only when the text layer fails:
- **Input:** the page's embedded scan image is converted to grayscale and read by tesseract.js (LSTM model, automatic page layout). It reads at most 2 pages within a 40 s budget.
- **Same path as digital PDFs:** OCR words keep their positions and go through the same layout, readability, field and table code.
- **Fallback:** mean confidence below 70%, no scan image, no recognisable fields, a timeout or an error all lead to manual entry with nothing filled. The original PDF is always kept.
- **Labelling:** the method (`text_layer` / `ocr` / `manual`) and the OCR confidence are stored and shown, and OCR values are tagged "from OCR".
- **Caching:** results are cached by file hash for 24 hours, so attaching the PDF doesn't OCR it twice.
- **Off switch:** `OCR_ENABLED=false` turns OCR off.

**Checks.** These run on the server, on every edit, again on submit, and live in the form:
1. PO number, date, vendor and total are present.
2. Quantity and unit price are positive. A row with a missing or invalid value can't be saved, even as a draft. The form highlights the exact cell and the API refuses it with 400.
3. Line maths: quantity × unit price = line total, within ₹1.
4. PO maths: the sum of line totals equals the PO total, within ₹1, and the error states the difference (e.g. "a difference of ₹18,000.00" for sample 2). A PO with no lines shows "Line items not checked".
5. Duplicates: a unique index on a normalised PO number (uppercase, no spaces), across every status and creator. The message says the number exists, without naming the owner.

**Results on the samples:**

| Sample | Method | Result |
|---|---|---|
| sample_1_digital | text layer | PO-2026-001 · 2026-11-15 · ABC Industries · ₹2,54,200; 5 lines (wrapped description joined) summing to ₹2,54,200 |
| sample_2_mismatch | text layer | PO-2026-003 · INR 1,42,500 printed vs ₹1,24,500 from lines: mismatch of ₹18,000, submit blocked |
| sample_3_resent | text layer | PO-2026-001 again: once sample 1 is saved, the form flags "already exists" and saving is refused (409) |
| sample_4_garbled | OCR (93% confidence) | PO-2026-005 · 2026-11-22 · Green Leaf Naturals · Rs. 1,91,400; 4 lines summing to the Grand Total |

## Key design decisions

- **Money as integer paise and dates as ISO strings:** no floating-point totals and no time-zone shifts.
- **Serverless-safe:** no local files, no long-running server. The MongoDB connection is cached on `globalThis` so warm invocations reuse it. Files go to Supabase. MongoDB indexes are created by the seed script, not on every cold start.
- **Direct-to-storage uploads with verification on the server:** this works around Vercel's 4.5 MB request-body limit without trusting the browser.
- **Server-side caching of extraction results by content hash:** OCR runs once per file. Results are keyed by content, so a client can't inject them.
- **Logs:** one JSON line per event with an ISO timestamp, visible in Vercel's log viewer. Users never see a stack trace.

## Environment variables

See `.env.example`, which lists names only.

| Variable | Purpose |
|---|---|
| `MONGODB_URI`, `MONGODB_DB_NAME` | Atlas connection string and database (`pep_brands_fde`; tests use `pep_brands_fde_test`) |
| `JWT_SECRET` (≥ 32 chars), `JWT_EXPIRES_IN`, `BCRYPT_ROUNDS` | Sessions and password hashing |
| `SEED_PASSWORD` | Password the seed script gives the four test users |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Storage. The secret/service key is used only on the server. |
| `SUPABASE_BUCKET`, `PDF_SIGNED_URL_TTL` | Bucket name (`po-pdfs`; tests use `po-pdfs-test`) and link lifetime |
| `OCR_ENABLED`, `OCR_MAX_PAGES`, `OCR_TIMEOUT_MS` | Optional OCR switches |

## Deploying (Vercel)

1. Set the environment variables above in the Vercel project, for Production, and for Preview if needed.
2. In Atlas, allow network access from `0.0.0.0/0`, because Vercel functions have no fixed IP addresses.
3. Run `npx vercel deploy --prod`. `vercel.json` builds the client, routes `/api/*` to the function (60 s limit), and bundles the OCR engine and model files.
4. Check `GET /health` (the same handler is also at `/api/health`). It returns JSON: 200 with `"status": "ok"`, `database.status: connected` and `storage.configured: true`, or 503 with `"status": "unavailable"` when the database is unreachable.

## Run locally

Needs Node 26.

```bash
npm run install:all          # backend + frontend dependencies
cp .env.example .env         # then fill in the values
npm run seed                 # creates indexes and the four users (idempotent)
npm run storage:setup        # creates the private bucket: 5 MB limit, PDF only (idempotent)
npm run dev:api              # API on http://localhost:3001
npm run dev:client           # app on http://localhost:5173 (proxies /api)
```

For tests, also seed the test database and create the test bucket:

```bash
MONGODB_DB_NAME=pep_brands_fde_test npm run seed
SUPABASE_BUCKET=po-pdfs-test npm run storage:setup
```

## Tests

```bash
npm test
```

This starts a local API on the **test** database and the **test** bucket and runs every suite, then deletes the test data. The test scripts refuse to run against a database or bucket that isn't named `*_test` / `*-test`.

| Suite | Covers |
|---|---|
| `tests/unit.test.mjs` | Currency and date parsing, paise arithmetic, ₹1 tolerance, permission rules |
| `tests/extraction.test.mjs` | L1/L2 on the 4 samples and generated PDFs (labels, wraps, notes, multi-page, incomplete rows), OCR and its fallbacks |
| `tests/auth.e2e.mjs` | Login by username/email, failures, cookie flags, forged/expired tokens, logout revocation, CSRF |
| `tests/workflow.e2e.mjs` | 401/403/404/409, ownership, self-approval, the status flow, 6 parallel approvals, duplicates, append-only history |
| `tests/pdf.e2e.mjs` | Type and size checks, disguised files, replacement rules, signed-URL access and expiry, private bucket |
| `tests/extraction.e2e.mjs` | PDF-first creation, OCR, manual fallback, totals mismatch, incomplete rows refused through the API |
| `tests/live-smoke.mjs` | Read-only checks against the deployed app |
| `tests/live-extraction.mjs` | Upload and extraction on the deployed app: samples 1–4 including OCR, near-5 MB files, size limits |
| `tests/live-workflow.mjs` | Deployed app: creator1 → approver1 → lead1 workflow, PDF access, validation failures, OCR. Removes everything it creates. |

The live scripts write to the target environment. The header of each file states exactly what it touches and cleans up.

**Results (27–28 Nov 2026):**
- `npm test`: 253 checks, 0 failures.
- Against the live URL: `live-workflow` 45/45, `live-extraction` 18/18, `live-smoke` 16/16.

## Known limitations

- **Free tiers:** Vercel Hobby, Atlas M0 and Supabase Free.
  - **Cold starts:** the first request after the function has been idle is slower (about 1–3 s observed).
  - **Region:** Vercel functions are configured in `bom1` (Mumbai) next to MongoDB Atlas, keeping database round trips around 2–3 ms.
  - **Pausing:** Supabase free projects pause after about a week without activity and must be resumed from the dashboard.
  - **Bot protection:** Vercel's platform bot protection can challenge heavy scripted traffic; browsers pass the challenge automatically.
- **OCR:** confirmed on sample 4 and on unreadable images only. Faint, tilted or phone-photo scans and handwriting may fall below the confidence gate, and then go to manual entry. OCR reads at most 2 pages, and adds about 4–7 s per new scan on Vercel. A strongly rotated scan isn't straightened.
- **Extraction:** layout-based heuristics, not a trained model. Tables without a recognisable header row, merged cells, or values split across lines other than the description won't be read and need manual entry. Very text-heavy 5 MB PDFs take about 10 s.
- **Not implemented** (and what I would do next):
  - rate limiting on login (an in-memory counter doesn't work across serverless instances);
  - automatic cleanup of uploads that were never attached (they stay in the private bucket's `pending/` area);
  - email notifications;
  - pagination beyond 500 POs per list.
- **Next steps:**
  - login rate limiting stored in MongoDB;
  - a scheduled job to purge abandoned `pending/` uploads;
  - deskewing images before OCR, and more template variations in the parser tests;
  - an audit export of the action history.

## AI usage

Built with Claude Code (Anthropic), in one session in the Claude desktop app; the app compacted the context automatically when it grew long. The transcript is in [`ai-session/`](ai-session/). It is a **sanitized** copy of the app's export: session tokens, personal email addresses, an IP address and the local OS user name were removed. [`ai-session/README.md`](ai-session/README.md) lists exactly what was changed and why.
