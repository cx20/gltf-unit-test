#!/usr/bin/env node
/*
 * Visual comparison tool for the glTF unit tests.
 *
 * Renders each model from the glTF-Asset-Generator manifest in two engines,
 * captures a screenshot of each, computes a per-pixel diff and writes an HTML
 * report sorted by difference so only the suspicious pairs need a human look.
 *
 * Usage:
 *   node compare.js                                   # all folders, Babylon.js vs Babylon-Lite
 *   node compare.js --folders Accessor_Sparse,Animation_Node
 *   node compare.js --engineA Babylon.js --engineB Babylon-Lite --wait 3000
 *   node compare.js --limit 10                        # cap number of models (smoke test)
 *
 * Flags:
 *   --folders   Comma-separated folder names to include (default: all).
 *   --engineA   Name of the baseline engine (default: Babylon.js).
 *   --engineB   Name of the candidate engine (default: Babylon-Lite).
 *   --wait      Milliseconds to wait after load before the screenshot (default: 3000).
 *   --size      Square viewport size in pixels (default: 512).
 *   --threshold pixelmatch color threshold 0..1 (default: 0.1).
 *   --limit     Max number of models to process (default: all).
 *   --out       Output directory (default: ./output).
 *   --headless  Run headless. NOTE: WebGPU-based engines (e.g. Babylon-Lite)
 *               do NOT render in headless Chromium, so this defaults to headed.
 *   --keep-gui  Keep the on-page dat.GUI control panel (hidden by default).
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const { chromium } = require('playwright');
const { PNG } = require('pngjs');
const pixelmatch = require('pixelmatch');

// Keep these in sync with ../../index.js
const ASSET_GENERATOR_JSON =
  'https://raw.githubusercontent.com/KhronosGroup/glTF-Asset-Generator/master/Output/Positive/Manifest.json';
const ASSET_GENERATOR_RAW_BASE_URL =
  'https://raw.githubusercontent.com/KhronosGroup/glTF-Asset-Generator';
const ENGINE_BASE_URL = 'https://cx20.github.io/gltf-test';

const ENGINE_PATHS = {
  'Three.js': '/examples/threejs/index.html',
  'Babylon.js': '/examples/babylonjs/index.html',
  'Babylon-Lite': '/examples/babylon-lite/index.html',
  'Filament': '/examples/filament/index.html',
  'PlayCanvas': '/examples/playcanvas/index.html',
  'Cesium': '/examples/cesium/index.html',
  'Khronos_glTF_Viewer': '/examples/khronos-gltf-rv/index.html',
};

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    }
  }
  return args;
}

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    https
      .get(url, (res) => {
        if (res.statusCode !== 200) {
          reject(new Error(`GET ${url} -> HTTP ${res.statusCode}`));
          res.resume();
          return;
        }
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch (e) {
            reject(e);
          }
        });
      })
      .on('error', reject);
  });
}

function modelUrl(enginePath, folder, fileName) {
  const raw =
    ASSET_GENERATOR_RAW_BASE_URL +
    '/master/Output/Positive/' +
    folder +
    '/' +
    fileName;
  return ENGINE_BASE_URL + enginePath + '?url=' + raw + '&scale=3.0';
}

async function shoot(page, url, wait, size, outPath, hideGui) {
  await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});
  // Give the engine time to load the asset and render at least one frame.
  await page.waitForTimeout(wait);
  if (hideGui) {
    // The gltf-test pages overlay a dat.GUI control panel; hide it so it does
    // not occlude the model or pollute the diff.
    await page.addStyleTag({ content: '.dg, .dg.ac { display: none !important; }' }).catch(() => {});
  }
  await page.screenshot({ path: outPath, clip: { x: 0, y: 0, width: size, height: size } });
}

function readPng(p) {
  return PNG.sync.read(fs.readFileSync(p));
}

async function main() {
  const args = parseArgs(process.argv);
  const engineAName = args.engineA || 'Babylon.js';
  const engineBName = args.engineB || 'Babylon-Lite';
  const wait = parseInt(args.wait || '3000', 10);
  const size = parseInt(args.size || '512', 10);
  const threshold = parseFloat(args.threshold || '0.1');
  const limit = args.limit ? parseInt(args.limit, 10) : Infinity;
  const headless = args.headless === true || args.headless === 'true';
  const hideGui = !(args['keep-gui'] === true || args['keep-gui'] === 'true');
  const outDir = path.resolve(args.out || path.join(__dirname, 'output'));
  const folderFilter = args.folders
    ? String(args.folders).split(',').map((s) => s.trim())
    : null;

  const pathA = ENGINE_PATHS[engineAName];
  const pathB = ENGINE_PATHS[engineBName];
  if (!pathA || !pathB) {
    console.error(
      `Unknown engine name. Known: ${Object.keys(ENGINE_PATHS).join(', ')}`
    );
    process.exit(1);
  }

  console.log(`Fetching manifest: ${ASSET_GENERATOR_JSON}`);
  const manifest = await fetchJson(ASSET_GENERATOR_JSON);

  // Flatten manifest into a list of { folder, fileName }.
  let models = [];
  for (const dataSet of manifest) {
    if (folderFilter && !folderFilter.includes(dataSet.folder)) continue;
    if (dataSet.folder === 'Compatibility') continue; // negative tests, skip
    for (const m of dataSet.models) {
      models.push({ folder: dataSet.folder, fileName: m.fileName });
    }
  }
  models = models.slice(0, limit);

  if (models.length === 0) {
    console.error('No models matched the filter.');
    process.exit(1);
  }

  const dirA = path.join(outDir, 'a');
  const dirB = path.join(outDir, 'b');
  const dirDiff = path.join(outDir, 'diff');
  [outDir, dirA, dirB, dirDiff].forEach((d) => fs.mkdirSync(d, { recursive: true }));

  console.log(
    `Comparing ${models.length} models: ${engineAName} vs ${engineBName} ` +
      `(viewport ${size}x${size}, wait ${wait}ms)`
  );

  if (headless) {
    console.warn(
      'WARNING: --headless set. WebGPU engines (e.g. Babylon-Lite) will not ' +
        'render in headless Chromium and will appear blank.'
    );
  }
  const browser = await chromium.launch({
    headless,
    args: ['--enable-unsafe-webgpu'],
  });
  const ctx = await browser.newContext({
    viewport: { width: size, height: size },
    deviceScaleFactor: 1,
  });
  const page = await ctx.newPage();

  const results = [];
  let i = 0;
  for (const model of models) {
    i++;
    const key = `${model.folder}__${model.fileName}`.replace(/[^\w.-]/g, '_');
    const fileA = path.join(dirA, key + '.png');
    const fileB = path.join(dirB, key + '.png');
    const fileDiff = path.join(dirDiff, key + '.png');

    process.stdout.write(`[${i}/${models.length}] ${model.folder}/${model.fileName} ... `);
    try {
      await shoot(page, modelUrl(pathA, model.folder, model.fileName), wait, size, fileA, hideGui);
      await shoot(page, modelUrl(pathB, model.folder, model.fileName), wait, size, fileB, hideGui);

      const imgA = readPng(fileA);
      const imgB = readPng(fileB);
      const { width, height } = imgA;
      const diff = new PNG({ width, height });
      const numDiff = pixelmatch(imgA.data, imgB.data, diff.data, width, height, {
        threshold,
      });
      fs.writeFileSync(fileDiff, PNG.sync.write(diff));
      const ratio = numDiff / (width * height);
      results.push({ ...model, key, ratio, numDiff });
      console.log(`${(ratio * 100).toFixed(2)}% diff`);
    } catch (e) {
      results.push({ ...model, key, ratio: -1, error: String(e) });
      console.log(`ERROR: ${e.message}`);
    }
  }

  await browser.close();

  // Sort worst-first so the suspicious pairs surface at the top.
  results.sort((x, y) => y.ratio - x.ratio);

  writeReport(outDir, engineAName, engineBName, results, { wait, size, threshold });

  const flagged = results.filter((r) => r.ratio >= 0.02).length;
  const errored = results.filter((r) => r.ratio < 0).length;
  console.log('');
  console.log(`Done. ${results.length} compared, ${flagged} over 2% diff, ${errored} errored.`);
  console.log(`Report: ${path.join(outDir, 'report.html')}`);
}

function writeReport(outDir, engineAName, engineBName, results, opts) {
  const rows = results
    .map((r) => {
      const errCell = r.error ? `<div class="err">${escapeHtml(r.error)}</div>` : '';
      const pct = r.ratio < 0 ? 'ERROR' : (r.ratio * 100).toFixed(2) + '%';
      const cls = r.ratio < 0 ? 'error' : r.ratio >= 0.02 ? 'flag' : 'ok';
      return `
      <tr class="${cls}">
        <td class="meta">
          <div class="model">${escapeHtml(r.folder)}<br>${escapeHtml(r.fileName)}</div>
          <div class="pct">${pct}</div>
          ${errCell}
        </td>
        <td><img loading="lazy" src="a/${r.key}.png"></td>
        <td><img loading="lazy" src="b/${r.key}.png"></td>
        <td><img loading="lazy" src="diff/${r.key}.png"></td>
      </tr>`;
    })
    .join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(engineAName)} vs ${escapeHtml(engineBName)} — visual diff</title>
<style>
  body { font-family: sans-serif; margin: 16px; background: #fafafa; }
  h1 { font-size: 18px; }
  .opts { color: #666; font-size: 13px; margin-bottom: 12px; }
  table { border-collapse: collapse; }
  th, td { border: 1px solid #ccc; padding: 6px; vertical-align: top; text-align: center; }
  th { background: #eee; position: sticky; top: 0; }
  img { width: 256px; height: 256px; image-rendering: pixelated; background:
        repeating-conic-gradient(#eee 0% 25%, #fff 0% 50%) 50% / 16px 16px; }
  .meta { text-align: left; width: 180px; }
  .model { font-size: 12px; word-break: break-all; }
  .pct { font-weight: bold; font-size: 14px; margin-top: 4px; }
  tr.flag .pct { color: #c00; }
  tr.error { background: #fff3f3; }
  .err { color: #c00; font-size: 11px; margin-top: 4px; }
</style>
</head>
<body>
<h1>${escapeHtml(engineAName)} vs ${escapeHtml(engineBName)} — visual diff (sorted worst-first)</h1>
<div class="opts">viewport ${opts.size}×${opts.size} · wait ${opts.wait}ms · pixelmatch threshold ${opts.threshold} · rows highlighted red are ≥ 2% different</div>
<table>
  <thead><tr><th>Model / diff %</th><th>${escapeHtml(engineAName)}</th><th>${escapeHtml(engineBName)}</th><th>Diff</th></tr></thead>
  <tbody>
${rows}
  </tbody>
</table>
</body>
</html>`;

  fs.writeFileSync(path.join(outDir, 'report.html'), html);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
