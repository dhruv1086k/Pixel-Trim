# PixelTrim

PixelTrim is a Windows desktop image optimizer (dark UI) for web projects. It scans image folders recursively, keeps folder paths visible, supports per-image and bulk quality/format choices, and can save `.min` copies or mirror the project into an optimized output folder.

## Run locally

Install Node.js 20 or later, then run:

```powershell
npm install
npm start
```

The app uses Electron for the desktop interface and Sharp for local image processing. To build a Windows installer, run `npm run dist`.

The command-line optimizer can process a folder once or keep watching it:

```powershell
npm run pixeltrim -- .\public --preset balanced --webp --variants 480,768,1280
npm run pixeltrim -- .\public --preset balanced --webp --watch
```

## Current MVP

- Add individual images, multiple images, or folders recursively.
- Review image previews, paths, dimensions, formats, and estimated savings.
- Choose quality, output format, and original-file handling per image or in bulk.
- Save `.min` copies, mirror folder structure under `pixeltrim-optimized`, or choose a separate destination.
- Write to a temporary file and verify it before saving; move originals to the Windows Recycle Bin only when selected.
- Avoid silent output collisions by asking whether to auto-number or skip.
- Save a project preset locally, including quality, format, original handling, and output destination.
- Compare the actual original and encoded output at matching preview dimensions.
- Review exact quoted image-path matches in HTML, CSS, JavaScript, and common templates before updating references.
- Browse local run history and undo a run. Generated outputs move to the Recycle Bin; originals selected for removal are restored from a local undo copy.
- Skip repeat work with a content and settings hash cache; verify cached outputs before reusing them.
- Flag oversized images and optionally resize them with a selected maximum width.
- Find exact and visually similar duplicates without deleting any image automatically.
- Generate responsive WebP variants and copy ready-to-paste `srcset` markup.
- Watch a folder in the desktop app to automatically optimize new images with saved project settings.
- Run the same optimizer from the command line, including a watch mode.

## Notes

- Reference updates are exact path matches in supported text files and always show a diff before writing.
- Undo copies for originals selected for removal are stored under Electron's local application data folder.
- Duplicate matching uses exact SHA-256 hashes and a small-image perceptual hash; close matches should be reviewed before removing files.
