# Application tracker

A local, browser-based dashboard for tracking job applications, companies, referrals, and applications you plan to submit.

## Run locally

From the repository root, run:

```bash
python3 application-tracker/server.py
```

Then open [http://127.0.0.1:8000](http://127.0.0.1:8000). No packages or build step are needed.

## Load the Google Sheet

The linked sheet currently requires Google sign-in, so the app does not fetch it automatically. Choose **Import sheet** and select the `.xlsx` file directly, or export the sheet as a CSV (`File → Download → Comma Separated Values (.csv)`). Excel import runs on the local server and reads the workbook's summary counts, company details, referral contacts, and pending-company list. CSV import recognizes common headers for company, role, status, date, referral, and notes; if it cannot identify a company header, it uses the first column.

The app stores data in this browser's local storage. The `+1` buttons update the totals directly; per-application status changes also adjust the totals. Use the original sheet as the source of truth if you need changes to sync back to Google Sheets.
