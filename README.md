# MindVault V1

A simple, installable mobile-first web app (PWA) for **Samsung Galaxy Z Fold 7** and **laptops** that turns voice notes, meeting recordings, screenshots, and pasted chats/emails into **always-current, categorized memory**.

## Features
- **Flexible Office & Personal Spaces** (plus a `To Sort` inbox) — add, rename, remove, or edit AI category keywords anytime in **Edit**.
- **Voice Thoughts & Meeting Summaries** — one-tap recording with local playback stored in IndexedDB.
- **Screenshot, Audio & File Upload** — upload WhatsApp screenshots, PDFs, `.txt` / `.md` notes, or recorded audio files.
- **Context-Aware Chronological Versioning** — compares the actual **event date** and status progression of new vs old info. Uploading an **older screenshot** later will **never overwrite** a newer approved update; it tucks the older item cleanly into **History**.
- **Ask My Memory** — answers from **Current** versions only by default (or compares Current vs Older when you ask about history/changes).
- **Free Backup & Portability** — export/import `.json` backups (store in your own Google Drive for free sync across Fold 7, home laptop, and office laptop) or export a `.md` brief.

## Deploy Free on GitHub Pages
1. Push this folder to a new GitHub repository.
2. In GitHub: **Settings → Pages → Source: Deploy from branch (`main` / `/ (root)`)**.
3. Open the published HTTPS URL on your **Samsung Fold 7** (Chrome or Samsung Internet) → tap **Add to Home screen**.
4. Open **Settings** inside MindVault and paste your free [Google AI Studio API key](https://aistudio.google.com/apikey).
