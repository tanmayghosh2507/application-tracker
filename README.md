# Application tracker

A local dashboard for tracking application totals, companies, referrals, and companies you plan to apply to.

## Sample

![Application tracker homepage](./homepage.png)

## Run locally

From this folder, run:

```bash
python3 server.py
```

Then open [http://127.0.0.1:8000](http://127.0.0.1:8000). No packages or build step are needed.

## Initial import

For your initial data, choose **Import sheet** and select your existing `.xlsx` file. You can also start with the empty [application-tracker-template.xlsx](./application-tracker-template.xlsx), fill in its sections, then import it. CSV imports are supported too.

The template has sections for summary counts, companies, referrals, and pending companies. Keep the headers and layout in place when filling it out.

## Saving and backups

After import, changes are saved to `data.json` in this folder. This local JSON file is the app's persistent state; it survives browser refreshes and server restarts. Updates in the app do **not** write back to the original Excel file.

The Overview page has an editable recent-applications table, and the Companies page has the full editable interview-tracking table. Edits are saved to `data.json`.

`data.json` is intentionally excluded from Git. Back it up before deleting or replacing this folder. Keep a copy named `<name>.json` (for example, `application-tracker-backup.json`); to restore the app, put that JSON file back in this folder as `data.json`.

The counter buttons are independent: adding to **Total applied**, **Rejected**, or **Process started** changes only that counter. Adding a company to **Up next** changes only the pending list.
