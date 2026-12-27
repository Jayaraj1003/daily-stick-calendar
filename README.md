# DayStick — 365-Day Continuous Sticker Calendar (Web + PWA + Android)

Daily sticker savings calendar where **Month 2 continues at Day 32, 33…** all the way to **Day 365** (or **366** in leap years). Each day's value follows the progression `1, 1+1, 1+1+1, 1+1+1+1…`, totaling **₹66,795** (or **₹67,161** in leap years) at default unit `1`.

## 1. Run Locally (Web + PWA)

```powershell
npm run serve
```

Open `http://127.0.0.1:4173`.

## 2. Install as a Mobile App (PWA — Android & iOS)

Deploy the `www/` folder to any HTTPS host (Netlify, Cloudflare Pages, Vercel, or GitHub Pages), then:

- **Android (Chrome/Edge):** Tap **Install** in the header (or `⋮ → Install app / Add to Home screen`).
- **iPhone/iPad (Safari):** Tap **Share → Add to Home Screen**.

Includes offline support via `sw.js`, custom app icons (`icons/`), portrait standalone mode, mobile bottom navigation bar, haptic feedback, long-press for sticker details, and app shortcuts (**Amount**, **Month**, **1–365 Board**).

## 3. Build a Native Android APK (Capacitor)

The native Android Gradle project lives in `android/`.

### Option A — Local Build (Android Studio)
1. Install **Android Studio** (includes Android SDK & JDK 21).
2. Whenever you edit `index.html`, `styles.css`, or `app.js`, sync the web bundle:
   ```powershell
   npm run cap:sync
   ```
3. Open the Android project in Android Studio:
   ```powershell
   npm run cap:open
   ```
4. Click **Build → Build Bundle(s) / APK(s) → Build APK(s)** (or run `cd android; .\gradlew.bat assembleDebug`).
5. Transfer `android/app/build/outputs/apk/debug/app-debug.apk` to your phone and install.

### Option B — Cloud APK Build (No Android Studio needed)
Push this folder to a GitHub repository. The included workflow `.github/workflows/android-apk.yml` automatically builds `DayStick-debug-apk` so you can download and install the `.apk` from the **Actions** tab.

## Project Structure

- `index.html`, `styles.css`, `app.js` — Main app source
- `manifest.webmanifest`, `sw.js`, `icons/` — PWA manifest, Service Worker & PNG icons
- `www/` — Synced bundle copied into Capacitor (`npm run build:web`)
- `android/` — Native Capacitor Android Studio project (`npm run cap:sync`)
- `scripts/generate-icons.mjs` — Zero-dependency PNG icon generator
- `scripts/copy-web.mjs` — Copies web + PWA files into `www/`
