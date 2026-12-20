# Drive 3D Viewer

A browser extension that previews `.stl` and `.3mf` files in Google Drive: 3D thumbnails right in the file grid, plus a full interactive viewer. Everything renders **locally in your browser**. No third-party viewer service, no uploads, no tracking.

Works in **Chrome** (and Edge, Brave, Arc, other Chromium browsers) and **Firefox / Zen**, from one codebase.

## Why

Google Drive has no built-in 3D preview. STL and 3MF files show up as blank or "compressed archive" icons. The usual workaround is a third-party "open with" viewer, which means giving an outside service access to your Drive and your files. This extension does the same job without any of your data leaving the browser.

## Features

### 3D thumbnails in Drive
- Every STL/3MF tile in Drive's grid view shows a rendered 3D preview instead of a blank icon.
- List view gets a small preview icon, and hovering a row pops up a larger preview.
- Hover a grid thumbnail to see the model's size (mm) and triangle count.
- Thumbnails are made only for tiles on or near the screen, two at a time, and cached as small WebP images (about 5–30 KB each). Each file is downloaded once.
- Thumbnails stay put when you click, select or scroll in Drive. They don't flicker as Drive redraws its tiles.

### Full 3D viewer
- Rotate, pan and zoom with the mouse. Double-click a point on the model to orbit around it.
- Preset views (isometric, front, right, top), wireframe mode and a toggleable build-plate grid.
- Pick the model colour. 3MF files keep their own colours.
- Shows the file name, size in mm and triangle count.
- Save a PNG screenshot, or download the original file.
- Drag and drop, or open, any local STL/3MF file. It works without Drive too.

### Format support
- **STL:** binary and ASCII, including per-face colours in binary files.
- **3MF:** files from Bambu Studio, PrusaSlicer, OrcaSlicer, Cura, Fusion and others. This includes multi-file "production extension" projects, build and component transforms, units, and basematerial/colorgroup colours.

### Privacy and safety
- All rendering uses a bundled copy of [three.js](https://threejs.org) (r187, MIT) in `vendor/`. No code is loaded from the internet.
- No analytics, no telemetry, and no servers other than Google's.
- The only network requests go to Google's own Drive download endpoints (`drive.usercontent.google.com`, `drive.google.com`). They use the Google sign-in you already have in that browser.
- No Drive API, no Google Cloud project, no OAuth app to set up.
- Hardened against hostile files: see [Security](#security).

## Setup

### Chrome / Edge / Brave / Arc
1. Download this repository: **Code → Download ZIP** and unzip it, or run:
   ```bash
   git clone https://github.com/yihong-0630/drive-3d-viewer.git
   ```
2. Open `chrome://extensions` (Edge: `edge://extensions`).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the `drive-3d-viewer` folder (the one containing `manifest.json`).
5. Optional: pin the extension from the puzzle-piece menu so its toolbar button is easy to reach.
6. Open or refresh [Google Drive](https://drive.google.com).

To update later, pull or download the new version, then click the reload icon on the extension's card in `chrome://extensions` and refresh Drive.

### Firefox / Zen
Release Firefox and Zen only keep **signed** add-ons installed across restarts. Pick one option.

**Option A: temporary install (quickest, for trying it out)**
1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and choose `manifest.json` in the repository folder.
3. The add-on stays until you restart the browser.

**Option B: permanent install (sign it yourself as unlisted)**

"Unlisted" signing is free. The add-on is signed by Mozilla but not published or searchable on addons.mozilla.org.
1. Create a free account at [addons.mozilla.org](https://addons.mozilla.org) and generate API credentials under **Tools → Manage API Keys**.
2. From the repository folder, run:
   ```bash
   npx web-ext sign --channel=unlisted --api-key=YOUR_JWT_ISSUER --api-secret=YOUR_JWT_SECRET
   ```
3. Open the `.xpi` file it creates in `web-ext-artifacts/` with Firefox or Zen and confirm the install.

Firefox Developer Edition, Nightly and ESR can skip signing instead. Set `xpinstall.signatures.required` to `false` in `about:config`, run `./build.sh`, and install `dist/drive-3d-viewer-firefox.xpi`.

**Grant Drive access (Firefox/Zen, once):** Firefox treats site access as opt-in. Click the extension's toolbar button and choose **Allow Drive access**, or use the same button that appears in the viewer. Without it, thumbnails and Drive loading can't download files.

### Build packages (optional)
```bash
./build.sh
```
This writes `dist/drive-3d-viewer-chrome.zip` and `dist/drive-3d-viewer-firefox.xpi`. Both browsers use the same `manifest.json`. No build tools or `npm install` are needed to run the extension itself.

## Usage

### Thumbnails
Open any Drive folder, search or "Recent" view. STL/3MF tiles fill in with 3D previews as they come into view. A small spinner shows while a preview is being made.

- After you replace a file in Drive with a new version, open it in the viewer once to refresh its thumbnail.
- Files larger than the size limit (50 MB by default) are skipped.

### Opening the 3D viewer from Drive
Any of these opens the selected file in a new tab:

| Action | How |
|---|---|
| Button | Select an STL/3MF file, then click the blue **View in 3D** button at the bottom right of Drive. |
| Double-click | Double-click the file. Hold **Shift** while double-clicking to get Drive's normal behaviour instead. |
| Keyboard | Select the file and press **Alt+3** (Option+3 on Mac). It's ignored while you're typing in a text field. |
| File page | On a file's own page (`drive.google.com/file/d/…/view`), the **View in 3D** button appears too. |

### Toolbar popup
Click the extension's toolbar icon to:
- **Paste a Drive link or file ID** and open it in 3D. This also works if Drive's layout changes and the button stops appearing.
- **Open a local STL/3MF** file from your computer.
- **Thumbnail settings:**
  - turn Drive previews on or off
  - set the maximum file size to preview
  - choose the preview colour (changing it re-renders the cached thumbnails)
  - clear the thumbnail cache (shows how many are stored)

### Viewer controls

| Input | Action |
|---|---|
| Left-drag | Rotate |
| Right-drag or Shift+drag | Pan |
| Scroll | Zoom |
| Double-click on model | Set orbit point |
| `I` / `F` / `R` / `T` | Isometric / front / right / top view |
| `W` | Toggle wireframe |
| `G` | Toggle grid |
| Drag a file onto the page | Open a local STL/3MF |

The toolbar at the top also has the view buttons, a model colour picker, **PNG** (save screenshot) and **Download file**.

### Multiple Google accounts
If you're signed in to several Google accounts, open the file from the Drive tab of the account that owns it. The extension passes that tab's account index (`authuser`) along with the download.

## Troubleshooting

- **"Google sent a web page instead of the file":**
  - You aren't signed in to Google in this browser, or you're signed in as a different account. See [Multiple Google accounts](#multiple-google-accounts).
  - In Firefox, a sign-in inside a Multi-Account Container doesn't count, because the extension uses the default cookie jar.
- **No thumbnails in Firefox/Zen:** grant Drive access from the toolbar popup. See [Setup](#firefox--zen).
- **Thumbnails missing after an update:** reload the extension in `chrome://extensions` (or `about:debugging`), then refresh the Drive tab.
- **A thumbnail shows nothing:** the file may be too large (raise the limit in the popup), or it hit a safety limit (see below). Opening it in the viewer shows the exact error.
- **The View in 3D button disappeared:** Drive may have changed its page layout. Paste the file's link into the toolbar popup instead. That path doesn't depend on Drive's page structure.

## Security

Thumbnails are made automatically whenever a file scrolls into view, so a file someone shares with you can reach the parser without a click. These limits stop a hostile file from freezing or crashing anything:

- **3MF parsing limits:**
  - The archive may unzip to at most 256 MB and 5,000 entries. Sizes are checked before anything is decompressed.
  - A model may have at most 5 million triangles and 200,000 component references. This stops self-referencing and exponential designs.
  - Files that hit a limit fail fast and are cached as failed.
- **Thumbnails use only the built-in 3MF parser.** three.js's own loader, which unzips everything, is used only as a fallback in the viewer, and only after the same size check.
- **Crash and hang guard:**
  - Before rendering, a marker is saved. If the renderer dies or hangs, the file is recorded as failed and never retried.
  - Downloads time out after 60 seconds.
  - A thumbnail request with no answer after 90 seconds replaces the renderer frame.
- **Downloads only from Google:** downloads go only to `drive.usercontent.google.com` and `drive.google.com`. Redirects elsewhere, and off-Google links on Google's "can't scan for viruses" page, are rejected. Host permissions are limited to those two sites.
- **Input handling:**
  - Requests to the thumbnail frame are validated: same extension only, well-formed file ID, account index and size.
  - Only real keyboard and mouse events trigger the viewer.
  - The viewer refuses to run inside a frame.
  - Downloaded files always get an extension that matches their real format.

### Permissions used

| Permission | Why |
|---|---|
| `storage`, `unlimitedStorage` | Settings and the thumbnail cache, stored locally. |
| `drive.google.com`, `drive.usercontent.google.com` | Add thumbnails and the button to Drive, and download your files with your existing sign-in. |

## How it works

- `content.js` runs on drive.google.com. It finds STL/3MF tiles and shows thumbnails with one small CSS rule per file, which survives Drive redrawing its tiles. It also adds the **View in 3D** button and shortcuts.
- `thumb.html` / `thumb.js` is a hidden extension page that downloads each file, renders it off-screen with WebGL, and caches a WebP image.
- `viewer.html` / `viewer.js` is the full viewer.
- `core.js` holds the shared download, parse and render code. `threemf.js` is the bounded 3MF parser.
- `vendor/` holds three.js, its STL/3MF loaders, OrbitControls and fflate, unmodified apart from relative import paths.

## License

[MIT](LICENSE). The bundled three.js in `vendor/` is also MIT, see [`vendor/LICENSE-three.txt`](vendor/LICENSE-three.txt).

This project is not affiliated with or endorsed by Google. Google Drive is a trademark of Google LLC.
