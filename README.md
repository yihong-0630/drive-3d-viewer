# Drive 3D Viewer (STL / 3MF)

A private viewer for `.stl` and `.3mf` files stored in Google Drive. It works in **Chrome** (and Chromium browsers such as Edge, Brave and Arc) and in **Firefox / Zen**.

- Everything renders locally with a bundled copy of three.js r187 in `vendor/` (MIT). The extension loads no code from the internet, has no analytics, and sends your files to no server.
- The only network requests go to Google's own Drive download endpoints. They use the Google sign-in you already have in that browser.
- It doesn't use the Drive API or a Google Cloud project, and there's no OAuth setup.

## 3D thumbnails in Drive
When you open a Drive folder or a search, every STL/3MF tile shows a rendered 3D preview in place of Drive's blank box. List view gets a small icon, with a larger preview when you hover over the row. Hover over a grid preview to see its size in mm and its triangle count.

- Only tiles on or near the screen are processed, two files at a time.
- A hidden extension frame downloads each file once, renders it, and keeps only a small WebP image (about 5–30 KB) in extension storage.
- Opening a file in the viewer re-renders its thumbnail, so after you replace a file, open it once to refresh its preview.
- The toolbar popup lets you turn thumbnails on or off, set a size limit (50 MB by default), pick the preview colour, and clear the cache.

## Using it

In Google Drive, choose one of these:
- Select an STL/3MF file, then click the blue **View in 3D** button at the bottom right.
- Double-click the file. Hold Shift while double-clicking to get Drive's normal behavior instead.
- Select the file and press **Alt+3**.
- Open the file's own page (`drive.google.com/file/d/…/view`). The button shows up there too.

From the toolbar button you can also:
- paste a Drive link or a file ID
- open a local file

You can also drag and drop any STL/3MF file onto the viewer.

Viewer controls: drag to rotate, right-drag or Shift-drag to pan, scroll to zoom, double-click to set the orbit point. Press I, F, R or T for preset views, W for wireframe, G for the grid. There are also buttons to save a PNG and to download the original file.

### Supported formats
- STL in both binary and ASCII form, including per-face colors in binary files.
- 3MF from Bambu Studio, PrusaSlicer, OrcaSlicer, Cura, Fusion and others. This covers multi-file "production extension" projects, build/component transforms, units, and basematerial/colorgroup colors. If the built-in parser fails, the viewer falls back to three.js's own 3MF loader.

## Install

### Chrome / Edge / Brave
1. Go to `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose this folder.

### Firefox / Zen
Choose one:
- **Temporary install (quick test):** go to `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…** and choose `manifest.json`. It's removed when the browser restarts.
- **Permanent install:** release Firefox and Zen only install signed add-ons. Sign it as an **unlisted** add-on on addons.mozilla.org. Unlisted means it isn't published or searchable, and it's free:
  ```
  npx web-ext sign --channel=unlisted --api-key=… --api-secret=…
  ```
  Then open the `.xpi` it produces in Firefox or Zen.
  Firefox Developer Edition, Nightly and ESR can instead set `xpinstall.signatures.required` to `false` and install `dist/drive-3d-viewer-firefox.xpi` directly.

On first use in Firefox/Zen, click the toolbar icon and choose **Allow Drive access**, or use the button in the viewer. Firefox treats host permissions as opt-in.

## Build
`./build.sh` writes `dist/drive-3d-viewer-chrome.zip` and `dist/drive-3d-viewer-firefox.xpi`. Both browsers use the same manifest.

## Troubleshooting
- **"Google sent a web page instead of the file"**: you aren't signed in to Google in this browser, or you're signed in under a different account. If you use several Google accounts, open the file from that account's Drive tab so the `authuser` index is passed along. In Firefox, signing in inside a Multi-Account Container doesn't count: the extension uses the default cookie jar.
- **Drive changed its page layout and the button stopped appearing**: paste the file's link into the toolbar popup. That path doesn't depend on Drive's page structure.

## Security
Thumbnails are made automatically whenever a file scrolls into view, so a file someone shares with you can reach the parser without a click. These limits stop a hostile file from freezing or crashing anything:

- **3MF parsing limits:** the archive may unzip to at most 256 MB and 5000 entries. Sizes are checked before anything is decompressed. A model may have at most 5 million triangles and 200k component references, which stops self-referencing and exponential designs. Files that hit a limit fail fast and are cached as failed.
- **Thumbnails use only the built-in 3MF parser.** three.js's own loader, which unzips everything, is only used as a fallback in the viewer, and only after the same size check.
- **Crash and hang guard:** before rendering, a marker is saved. If the renderer dies or hangs, the file is recorded as failed and never retried. Downloads time out after 60 seconds. A thumbnail request that gets no answer in 90 seconds replaces the renderer frame.
- **Downloads only from Google:** downloads go to `drive.usercontent.google.com` and `drive.google.com` only. Redirects elsewhere and links on Google's "can't scan for viruses" page that point elsewhere are rejected. Host permissions are limited to those two sites.
- **Input handling:**
  - Requests to the thumbnail frame are validated: same extension only, well-formed file ID, `authuser` index and size.
  - Only real keyboard and mouse events trigger the viewer.
  - Alt+3 is ignored while you're typing.
  - The viewer refuses to run inside a frame.
  - Downloaded files always get an extension that matches their real format.
