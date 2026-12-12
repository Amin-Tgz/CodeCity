const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {performance} = require('node:perf_hooks');

async function main() {
  const [baseline, destination, ...projects] = process.argv.slice(2);
  if (!baseline || !destination || !projects.length) {
    throw Error('Usage: node scripts/benchmark-scan-compare.cjs BASELINE_CHECKOUT REPORT_DIR PROJECT_FOLDER [PROJECT_FOLDER ...]');
  }
  const projectsByName = projects.map(root => path.basename(path.resolve(root)));
  assert.equal(new Set(projectsByName).size, projects.length, 'Project folders must have distinct names');
  const variants = {
    before: require(path.resolve(baseline, 'server/analysis.cjs')).runAnalysis,
    after: require('../server/analysis.cjs').runAnalysis,
  };
  await fs.mkdir(destination, {recursive: true});
  for (const project of projects) {
    const root = path.resolve(project);
    const name = path.basename(root);
    const rows = [];
    for (const [run, order] of [[1, ['before', 'after']], [2, ['after', 'before']], [3, ['before', 'after']]]) {
      for (const variant of order) {
        const start = performance.now();
        const model = await variants[variant]('scan', root);
        const ms = performance.now() - start;
        const {scan, ...meta} = model.meta;
        const json = JSON.stringify({...model, meta});
        if (run === 1 && variant === 'after') await fs.writeFile(path.join(destination, name + '.json'), json);
        const row = {run, variant, ms, scan, totals: model.meta.totals, calls: model.calls?.length,
          hash: createHash('sha256').update(json).digest('hex')};
        rows.push(row);
        console.log(JSON.stringify({project: name, ...row}));
      }
    }
    await fs.writeFile(path.join(destination, name + '-scan.json'), JSON.stringify(rows, null, 2));
    assert.equal(new Set(rows.map(row => row.hash)).size, 1, `Scan output changed for ${name}`);
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
