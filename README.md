# You Can Sign Everything

Windows desktop app for filling and signing PDFs.

- **Open** a PDF (button, drag-drop, or "Open with"). Every place that can take data is found and highlighted:
  real PDF form fields, blank boxes/table cells, check boxes, and blank fill-in lines (`____` or drawn rules).
  Each field gets a label from nearby text and a suggested tool (Signature / Initials / Date / Checkbox / Text).
- **Click a field** to apply its suggested tool; **right-click or double-click** for the menu (the choice also changes the field type): Add Text, Sign, Initial, Date, Checkmark, Clear, Delete field.
  Double-click an empty spot on a page to add a field there.
- Placed items: move with the ✥ handle (top-left) or by dragging, resize with the corner grip (bottom-right), delete with × or the Delete key.
- **Signatures/initials**: draw, type (cursive), pick a saved one, or **sign on your phone** via QR code.
  Everything is saved to `%APPDATA%\you-can-sign-everything\signatures\` for later use.
- **Save ▾** (save icon) → Export current PDF / Export all PDFs in project. Right-click a document or project folder in the Documents panel for the same options.
- **Enter** (or Tab) in a text box moves to the next empty text field; Shift+Enter goes back.

## Projects
- The PDF view is always the main view. **Projects** (breadcrumb 🏠) and a project's page open as popups over it; close with ×, Esc or a click outside to return to the same document.
- The app opens in the PDF view with the **Projects navigator** on the left and reopens the last document you worked on.
  Projects are listed most-recently-opened first; **+** creates a project; right-click a folder → Add PDFs….
  Drag a PDF onto another project folder to move it (progress moves with it); drop PDFs from Explorer onto a folder to add them.
- Home screen lists projects; **+ New project**, then **+ Add PDFs** (or drop them in). Files are copied into
  `%APPDATA%\you-can-sign-everything\projects\<id>\docs\` and progress auto-saves per document.
- **Auto-fill info**: text typed into a labeled field (Full Name, Phone, ...) is remembered for the project
  (common synonyms merge: Name/Full Name/Printed Name, Phone/Telephone/Cell, ...). New documents get those
  fields and Date filled on first open; the **⚡ Auto-fill** button also places the project signature/initials.
- Single-click a highlighted field = apply its suggestion (known value / text / date / check / project signature).
  Double-click (on the field or the placed item) = open the menu to pick something else.
- Exports are named `<Project> - <Doc> - signed.pdf`, carry `Project: <name>` in the PDF Subject/Keywords,
  and optionally stamp it at the bottom of each page. **Export all** creates `<Project> - Signed <date>` in a chosen folder.
- Deleting a project or document moves it to the Recycle Bin.
- **Quick sign** PDFs (opened without a project) are kept in a built-in ⚡ Quick sign collection — first card on the home screen and first folder in the Documents panel — so you can go back to them. Exports from it get no project name.

## Phone signing
QR → `https://kyleonkit.github.io/sign/#t=<topic>&k=<key>` (page lives in `N:\CodeProjects\kyle-on-kit-links\sign\`).
The phone encrypts the PNG with AES-256-GCM (key only in the URL fragment), splits it into <4 KB chunks and
posts them to `ntfy.sh/<random topic>`; the desktop polls, reassembles, decrypts and saves. The relay only sees ciphertext.

## Updates
**⚙ Settings** (top bar, or click the version number) shows the installed version and update status, with **Check for updates**, **Force update now** (download + install immediately, work saved first) and **Open update log** (`%APPDATA%\you-can-sign-everything\update.log`). Automatic checks run on start, hourly, and when you switch back to the app after 30+ minutes.

The app checks GitHub Releases (kyleonkit/you-can-sign-everything) on start and every 4 hours, downloads
new versions in the background and installs them when the app closes (or via **Restart to update** in the
breadcrumb bar). The installed version is shown at the right end of that bar.

**To release:** bump `version` in package.json, commit + push, then
```
GH_TOKEN=$(gh auth token --user kyleonkit) npm run release
```
That builds the installer and publishes it with `latest.yml` to a new GitHub release `v<version>`.

## Dev
```
npm install
npm start
npm run dist      # → dist/YouCanSignEverything-Setup.exe (installer, no publish)
```
Self-test: `GSIGN_SELFTEST=<pdf> GSIGN_OUT=<dir> electron .` writes detected fields, a screenshot and a filled PDF.
`GSIGN_SCRIPT=<js> [GSIGN_TESTPDF=<pdf>] GSIGN_USERDATA=<dir> GSIGN_EXPORT_DIR=<dir>` runs a renderer test script in an isolated profile.
`GSIGN_SELFTEST=phone` opens a phone session, writes `phone-url.txt`, waits for a phone signature.

## Android app

`android/` is the Android version: a WebView running the same `renderer/` screens, with `renderer/android-api.js` standing in for the desktop's `window.api` (projects, documents, signatures and remembered info are kept on the device in IndexedDB).

- Open PDFs from the app, or from any other app with **Open with** / **Share** → You Can Sign Everything.
- Tap a field to use the suggestion, long-press to change it; pinch to zoom; ☰ opens the navigator (long-press a document to export or move it).
- Saved and exported PDFs go to `Download/You Can Sign Everything/` and open the share sheet.
- Updates: the app checks the same GitHub release for its `.apk` and offers **Install update**.

Build (from `android/`): `gradle assembleRelease` with `JAVA_HOME` set to Android Studio's `jbr`. Signing needs `android/keystore.properties` + `ycse-release.jks` (not in git; keep a backup, every update must be signed with the same key). The version comes from `package.json`.

Release: after `npm run release`, upload `android/app/build/outputs/apk/release/app-release.apk` to the same GitHub release as `YouCanSignEverything.apk`.

