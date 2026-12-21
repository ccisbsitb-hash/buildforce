# Android APK — build, publish, install, update

The Android app is a real, signed APK built with **Capacitor**. It opens your BuildForce web system inside a native
WebView with camera access (QR/barcode scanning), file downloads (payslips, reports save to
`Downloads/BuildForce`), the hardware back button, and an "Update available" banner.

- Package name: `com.buildforce.attendance`
- Minimum Android version: **8.0 (API 26)**
- The app version comes from `package.json` → `version` (versionCode = major×10000 + minor×100 + patch).

---

## A. Build on your computer

Requirements:

- **Node.js 24+** (the Capacitor 9 CLI needs it)
- **Java 21** (JDK)
- **Android SDK** — install Android Studio, or the command-line tools with
  `platforms;android-37` and `platform-tools`. Set `ANDROID_HOME`, e.g.
  `export ANDROID_HOME=$HOME/Android/Sdk` (macOS: `$HOME/Library/Android/sdk`).

```bash
npm install
```

```bash
BUILDFORCE_URL=https://your-project.vercel.app npm run android:apk
```

(`BUILDFORCE_URL` is optional — it pre-fills the system address on first launch.)

Output: `dist/buildforce.apk` and `dist/buildforce-<version>.apk`.

### The signing key — back it up

The first build creates `android/buildforce-release.jks` and `android/keystore.properties` (random password).
**Copy both files somewhere safe** (password manager, company drive). Android only installs an update over the old
app if it is signed with the **same key**. If the key is lost, every phone must uninstall the old app first.
Both files are in `.gitignore` — never commit them.

---

## B. Publish with GitHub Actions (recommended)

The workflow `.github/workflows/android-release.yml` builds, signs and attaches `buildforce.apk` to a GitHub Release
whenever you push a version tag.

### One-time setup

In GitHub → repository → **Settings → Secrets and variables → Actions**:

| Secret | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | the keystore as base64 (command below) |
| `ANDROID_KEYSTORE_PASSWORD` | `storePassword` from `android/keystore.properties` |
| `ANDROID_KEY_ALIAS` | `keyAlias` (default `buildforce`) |
| `ANDROID_KEY_PASSWORD` | `keyPassword` |

Optional **variable** (Variables tab): `BUILDFORCE_URL` = `https://your-project.vercel.app`.

Base64 of the keystore — Linux:

```bash
base64 -w0 android/buildforce-release.jks
```

macOS:

```bash
base64 -i android/buildforce-release.jks
```

Windows PowerShell:

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("android\buildforce-release.jks"))
```

### Release a version

1. Set the new version in `package.json`, e.g. `"version": "1.0.1"`, and commit.
2. Tag and push — the tag **must** equal `v` + the package.json version:

```bash
git tag v1.0.1
```

```bash
git push origin main --tags
```

3. Wait for **Actions → Android release** to finish. The release `v1.0.1` now contains `buildforce.apk`.

You can also upload an APK by hand: GitHub → Releases → *Draft a new release* → tag `v1.0.1` → attach
`dist/buildforce.apk` (keep the file name exactly `buildforce.apk`, or change it in Settings → Mobile App / APK).

---

## C. Connect the web system to the releases

Web app → **Settings → Mobile App / APK** (owner):

- **GitHub repository**: `yourcompany/buildforce`
- **APK file name in the release**: `buildforce.apk`
- **Custom download URL**: leave empty, unless you host the APK elsewhere (required when the repository is private
  — phones cannot download from private repositories)
- Save → **Check for updates**

The **Get the Android App** page and the Settings panel then show the version, file size, release date, a download button and a
QR code. The download link always points to `…/releases/latest/download/buildforce.apk`, so it never needs changing.
If GitHub cannot be used, add a version manually ("Add version manually") with any public `https://` APK link.

---

## D. Install on a phone

> The web application cannot silently install an Android APK. The user must download and approve installation
> through Android's installation process.

1. On the phone, open the system in Chrome → **Get the Android App**, or scan the QR code shown on the Get App page / in Settings.
2. Tap **Download APK**. If Chrome warns "This type of file can harm your device", tap **Download anyway**.
3. Open the downloaded `buildforce.apk` (notification or **Files → Downloads**).
4. If asked, allow **Install unknown apps** for Chrome / Files (Settings → Apps → Special access), then go back.
5. Tap **Install**. If Play Protect shows a warning for an unknown developer, tap **More details → Install anyway**.
6. Open **BuildForce**, enter the system address (e.g. `https://your-project.vercel.app`), tap **Connect**, log in.
7. Allow **Camera** when you first open the scanner.

To change the address later: log out → *Change system address* on the login screen.

## E. Updating the app

When a newer release exists, users of the Android app see **"Update available"** at the top of the system, and the
Get App page shows the new version. They tap it, download, and install over the old app — data is kept, because all
records live in Supabase. Most changes (new features, fixes) are in the web system and appear immediately without
any APK update; a new APK is only needed when the Android shell itself changes.
