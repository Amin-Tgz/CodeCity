import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {register} from 'node:module';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {performance} from 'node:perf_hooks';

const [baseline, ...reports] = process.argv.slice(2);
if (!baseline || !reports.length) {
  throw Error('Usage: node scripts/benchmark-selection.mjs BASELINE_CHECKOUT CITY_JSON [CITY_JSON ...]');
}

// Use the browser import map's local Three.js module in each checkout.
const loader = `export function resolve(name, context, next) {
  return next(name === 'three' ? new URL('../vendor/three.module.js', context.parentURL).href : name, context);
}`;
register('data:text/javascript,' + encodeURIComponent(loader));

// The benchmark measures the CPU selection path. No frame or canvas is drawn.
const noop = () => {};
const context = {arcTo: noop, beginPath: noop, closePath: noop, fill: noop, fillRect: noop, moveTo: noop,
  createLinearGradient: () => ({addColorStop: noop})};
globalThis.document = {createElement: () => ({getContext: () => context}), getElementById: () => null};
globalThis.window = Object.assign(new EventTarget(), {matchMedia: () => ({matches: true})});

async function loadCheckout(root) {
  const load = file => import(pathToFileURL(path.resolve(root, file)).href);
  const [{City}, {Scene}, {StreetNetwork}] = await Promise.all([
    load('src/city.js'), load('vendor/three.module.js'), load('src/streets.js')
  ]);
  StreetNetwork.prototype.build = noop;
  return {City, Scene};
}

function appearance(city) {
  const hash = createHash('sha256');
  hash.update(JSON.stringify([city.focusId, [...city.related], city.streetMode]));
  for (const {materials} of city.byBuilding.values()) {
    hash.update(JSON.stringify(materials.map(m => [m.emissive.getHex(), m.emissiveIntensity, m.opacity])));
  }
  if (city.instances) {
    for (const attribute of ['instanceOpacity', 'instanceGlow']) {
      const {array} = city.instances.geometry.getAttribute(attribute);
      hash.update(Buffer.from(array.buffer, array.byteOffset, array.byteLength));
    }
  }
  return hash.digest('hex');
}

function exercise(city, ids) {
  const select = i => city.select(city.byBuilding.get(ids[i % ids.length]).body);
  const batchSize = 128;
  for (let i = 0; i < 32; i++) select(i);
  const timings = [];
  for (let batch = 0; batch < 7; batch++) {
    const start = performance.now();
    for (let i = 0; i < batchSize; i++) select(batch * batchSize + i);
    timings.push((performance.now() - start) / batchSize);
  }
  const snapshots = [];
  for (const mode of ['selected', 'off', 'all']) {
    city.setStreetMode(mode);
    for (const i of [1, 73, 127]) {
      select(i);
      snapshots.push(appearance(city));
    }
    city.select(null);
    snapshots.push(appearance(city));
  }
  return {median: timings.sort((a,b) => a-b)[3], snapshots};
}

const checkouts = await Promise.all([loadCheckout(baseline), loadCheckout('.')]);
for (const report of reports) {
  const model = JSON.parse(await readFile(report, 'utf8'));
  const connected = [...new Set(model.roads.filter(road => road.kind !== 'include').flatMap(road => [road.a, road.b]))];
  assert(connected.length > 1, 'The model must have dependency edges');
  // Sample the whole graph in a stable order, then use the same clicks in each build.
  const sampleSize = Math.min(256, connected.length);
  const ids = Array.from({length: sampleSize}, (_, i) => connected[Math.floor(i * connected.length / sampleSize)]);
  const results = [];
  for (const {City, Scene} of checkouts) {
    const city = new City(model, new Scene(), {graphView: 'dependencies'});
    try { results.push(exercise(city, ids)); }
    finally { city.dispose(); }
  }
  const [before, after] = results;
  assert.deepEqual(after.snapshots, before.snapshots, `Selection appearance changed for ${report}`);
  console.log(JSON.stringify({report, buildings: model.buildings.length, roads: model.roads.length,
    beforeMs: before.median, afterMs: after.median,
    reductionPercent: (1 - after.median / before.median) * 100, matchingSnapshots: before.snapshots.length}));
}
