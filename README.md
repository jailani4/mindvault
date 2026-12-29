# MindVault

A private memory app for phone and laptop. Speak, paste or upload, and it sorts the news into topics. Each topic shows the latest news first and keeps older news below it.

## How it decides what is latest
The app orders news by the day it is from, never by the day it was uploaded:
1. the date you typed, or "it is new today"
2. a clear date in the text, picture or recording
3. the day of a live recording
4. the date in the file name (`Screenshot_20261210...`, `IMG-20261210-WA0003`)
5. a guess, which you are asked to check

News without a date never replaces dated news. A future date (a deadline or expiry) is never taken as the date of the news. The rules are in `core.js`.

## Where the data is
- On the device: notes in the browser, recordings and original files in the browser's file store.
- With sync on: the text of the notes in the owner's own Firebase project, readable by the owner's Google account only (`firestore.rules`). Recordings are not synced.
- This repository holds only the empty app.

## Turn on sync
1. Create a Firebase project (free Spark plan), turn on Google sign-in and Firestore.
2. Paste `firestore.rules` in the console with the owner's email address.
3. Add the site's address under Authentication, Settings, Authorized domains.
4. Put the web app config in `firebase-config.js`.

`sync.js` is built from `src/sync.js`:
`npx esbuild src/sync.js --bundle --minify --format=iife --target=es2020 --define:MV_TEST=false --outfile=sync.js`
