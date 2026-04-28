# genenote-js

A browser port of [Lion Kimbro's genenote](https://github.com/LionKimbro/genenote) — a visual notebook for tracking resources that participate in processes of creative variation — with [plastron](https://github.com/rheophile10/plastron) wired in to coordinate folder-to-folder execution.

In short: **genenote gives you the canvas and the on-disk folder layout; plastron makes those folders compute together.**

Each materialized node on the canvas is a folder on disk with a small structure (`node.json`, `data.json`, `notes.txt`, `attachments/`). In this version, `data.json` is read as a **plastron segment** — a `Record<key, DehydratedCel>`. When cels in one segment reference cels in another via `inputMap`, an edge is automatically drawn between the two segment-nodes. Press **▶ Play** and plastron walks the dependency graph, recomputing everything downstream.

## What the app does

- **Open Project Folder** — picks any folder via the [File System Access API](https://developer.mozilla.org/en-US/docs/Web/API/File_System_Access_API). A `.genenote/` subdirectory is created inside it; everything (nodes, segments, links, attachments) lives there as plain JSON / text / files. Re-open the folder later and the app reconnects.
- **Reserved plastron segments** (`config`, `indexes`, `state`, `input`) are materialized as nodes too, with their cels visible in the editor and notes describing what each one is for. They start hidden by default — toggle **Show hidden** in the titlebar to reveal them.
- **Per-segment hide checkbox** in the detail pane to filter individual segments from the canvas.
- **Cel editor** in the detail pane — for the selected segment, every cel is listed with its key + value. Editable cels (no lambda, no formula, not readOnly) get a real input. Function cels (e.g. the `input_*` and `state_*` methods) show as `[function]`.
- **Cross-segment edges** are derived from cel `inputMap` references and persisted to `links.json` on every play.
- **Drag-drop attachments** — drop files onto the app and they're copied into the selected segment's `attachments/` folder.

## Demo segments

A first-time project gets two example segments illustrating the pattern:

- **`weather`** — `weather_temperature` (number) and `weather_condition` (string).
- **`clothing`** — `clothing_suggestion`, a lambda that reads both weather cels and returns a clothing recommendation.

Edit the temperature, hit ▶ Play, and watch `clothing_suggestion` recompute downstream. An edge from `weather` → `clothing` appears automatically because `clothing_suggestion`'s `inputMap` references both weather cels.

## Browser support

Requires a Chromium-based browser (Chrome, Edge, Brave, Arc) for the File System Access API. Firefox and Safari don't expose `showDirectoryPicker` and aren't supported in this version.

## Local development

```bash
npm install
npm run dev          # vite dev server with HMR on http://localhost:5175
npm run build        # produces dist/index.html — single self-contained file
npm test             # playwright tests, headed, against dist/
```

The build output is **one HTML file** (`dist/index.html` ≈ 140 KB) thanks to [`vite-plugin-singlefile`](https://github.com/richardtallent/vite-plugin-singlefile). You can open it directly with `file://` after the build, or host it anywhere static.

## Repo layout assumption

`package.json` references plastron as `file:../../plastron/plastron`, so this repo expects to live alongside its parent at:

```
projects/
  lion/genenote-js/   (this repo)
  plastron/plastron/  (the plastron source)
```

The GitHub Pages deploy workflow (`.github/workflows/deploy.yml`) reproduces that layout in CI by checking out both repos. By default it pulls plastron from `<your-org>/plastron` — override via repo variables `PLASTRON_REPO` and `PLASTRON_REF` if it lives elsewhere.

## Acknowledgements

- The data model, canvas behaviour (organism-pattern interaction, marquee, edge drag, materialization workflow) is a faithful port of [LionKimbro/genenote](https://github.com/LionKimbro/genenote). Credit for the original design and Tk implementation goes to [@LionKimbro](https://github.com/LionKimbro).
- Reactive cel/segment execution comes from [plastron](https://github.com/rheophile10/plastron).
