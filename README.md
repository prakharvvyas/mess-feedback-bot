# Kota VPRP Mess Feedback Bot

Use the other repo "mess-feedback-cron" for it to trigger automatically at sharp "scheduled time" this one is good for manual run only automation doesn't run properly always use this repo for manual trigger

Automatically submits daily mess feedback via GitHub Actions.

## Setup (2 Minutes)
1. Click **Use this template** → **Create a new repository** and set it to **Private**.
2. Go to **Settings → Secrets and variables → Actions → New repository secret** and add:
   - `PORTAL_STUDENT_ID` — your Student ID
   - `PORTAL_PASSWORD` — your portal password
3. Open the **Actions** tab and click **Enable workflows** if prompted.
4. *(Optional)* Edit `DAILY_RATINGS` at the top of `bot.js` to customize stars (1–5) for each meal and day, or update `MESS_LAT` / `MESS_LNG` if you use a different mess location.
5. Test it anytime under **Actions → Daily Mess Feedback → Run workflow**.
