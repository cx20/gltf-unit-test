# Engine visual comparison tool

Automated visual regression check for the glTF unit tests. It renders each
model from the [glTF-Asset-Generator](https://github.com/KhronosGroup/glTF-Asset-Generator)
manifest in two engines, screenshots each, computes a per-pixel diff, and writes
an HTML report sorted worst-first — so instead of eyeballing all ~200 models you
only review the handful that actually differ.

## Setup

```sh
cd tools/compare
npm install        # also runs `playwright install chromium`
```

## Usage

```sh
# Smoke test: a couple of folders, Babylon.js vs Babylon-Lite (defaults)
npm run compare -- --folders Accessor_Sparse,Animation_Node

# Full run, all folders
npm run compare

# Compare any two registered engines
npm run compare -- --engineA Three.js --engineB Babylon.js

# Cap the number of models (quick check)
npm run compare -- --limit 10
```

Open the generated `tools/compare/output/report.html` in a browser. Rows are
sorted by difference; anything ≥ 2% is highlighted in red.

### Flags

| Flag | Default | Meaning |
| --- | --- | --- |
| `--folders` | all | Comma-separated folder names to include |
| `--engineA` | `Babylon.js` | Baseline engine |
| `--engineB` | `Babylon-Lite` | Candidate engine |
| `--wait` | `3000` | ms to wait after load before screenshot |
| `--size` | `512` | Square viewport size in px |
| `--threshold` | `0.1` | pixelmatch color threshold (0..1) |
| `--limit` | all | Max number of models to process |
| `--out` | `./output` | Output directory |

## Caveats

- **Animations & non-determinism.** Animated models are captured at a fixed time
  after load, and WebGL anti-aliasing introduces tiny per-frame noise. Small
  diff percentages are expected; focus on the rows flagged red.
- **Render timing.** If an engine is slow to load an asset, increase `--wait`.
- **Engine list.** `ENGINE_PATHS` in `compare.js` mirrors a subset of the
  engines in `../../index.js`; add entries there to compare other engines.
