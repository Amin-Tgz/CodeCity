const fs = require('node:fs/promises');
const path = require('node:path').posix;

const within = (file, dir) => dir === '.' || file === dir || file.startsWith(`${dir}/`);
const manifestName = {
  'go.mod': text => text.match(/^module\s+([^\s]+)\s*$/m)?.[1]?.replace(/^"|"$/g, ''),
  'Cargo.toml': text => text.match(/^\[package\]\s*\r?\n([^\[]*)/m)?.[1]?.match(/^name\s*=\s*["']([\w-]+)["']/m)?.[1]?.replaceAll('-', '_'),
};

function parseModuleManifests(files) {
  const manifests = {go: Object.create(null), rust: Object.create(null)};
  for (const {file, text} of files) {
    const name = path.basename(file), module = manifestName[name]?.(text);
    if (module) manifests[name === 'go.mod' ? 'go' : 'rust'][path.dirname(file)] = module;
  }
  return manifests;
}

async function readModuleManifests(root, directories) {
  const files = [];
  await Promise.all([...directories].map(async dir => {
    for (const filename of Object.keys(manifestName)) {
      try {
        const file = path.join(dir, filename), full = path.join(root.replaceAll('\\', '/'), file);
        const stat = await fs.lstat(full);
        if (!stat.isFile() || stat.size > 256_000) continue;
        files.push({file, text: await fs.readFile(full, 'utf8')});
      } catch (error) {
        if (!['ENOENT', 'EACCES', 'EPERM'].includes(error.code)) throw error;
      }
    }
  }));
  return parseModuleManifests(files);
}

function modulePaths(files, manifests = {}) {
  const modules = new Map(), scopes = new Map(), byFile = new Map(files.map(file => [file.file, file]));
  const roots = lang => Object.entries(manifests[lang] || {}).sort(([a], [b]) => b.length - a.length);
  const goRoots = roots('go'), rustRoots = roots('rust');
  const add = (lang, name, file) => {
    const key = `${lang}:${name}`;
    if (!modules.has(key)) modules.set(key, []);
    modules.get(key).push(file.file);
  };
  for (const file of files) {
    const dir = path.dirname(file.file);
    if (file.lang === 'go') {
      const [root, module] = goRoots.find(([base]) => within(dir, base)) || [];
      const packageName = file.packageName;
      const scope = `go:${dir}:${packageName}`;
      scopes.set(file.file, scope);
      if (module && packageName && !file.file.endsWith('_test.go')) add('go', [module, path.relative(root, dir)].filter(Boolean).join('/'), file);
    }
    if (file.lang === 'python') {
      const stem = file.file.replace(/\.[^.]+$/, '').replace(/(^|\/)__init__$/, '');
      add('python', stem, file);
      if (stem.startsWith('src/')) add('python', stem.slice(4), file);
    }
    if (file.lang === 'rust') {
      const [root, crate] = rustRoots.find(([base]) => within(dir, base)) || ['.', null];
      let relative = path.relative(root, file.file).replace(/\.rs$/, '');
      const base = relative.startsWith('src/') ? 'src' : '';
      if (base) relative = relative.slice(4);
      const module = relative.replace(/(^|\/)(?:main|lib|mod)$/, '');
      scopes.set(file.file, {root, crate, base, module});
      if (crate && base && relative !== 'main') add('rust', [crate, module].filter(Boolean).join('/'), file);
    }
  }
  function resolve(file, reference) {
    if (file.lang === 'go') return modules.get(`go:${reference}`) || [];
    if (file.lang === 'python') {
      const dots = reference.match(/^\.+/)?.[0].length || 0;
      const suffix = reference.slice(dots).replaceAll('.', '/');
      const from = path.join(path.dirname(file.file), '../'.repeat(Math.max(0, dots - 1)), suffix);
      const key = dots ? (from === '.' ? '' : from) : suffix;
      const matches = modules.get(`python:${key}`) || [];
      if (dots) return matches.filter(name => name.replace(/\.[^.]+$/, '').replace(/(^|\/)__init__$/, '') === key);
      return matches;
    }
    if (file.lang !== 'rust') return [];
    const {root, base, module} = scopes.get(file.file);
    const [head, ...rest] = reference.split('::');
    if (!['crate', 'self', 'super'].includes(head)) {
      const external = modules.get(`rust:${[head, ...rest].join('/')}`);
      if (external?.length) return external;
      const local = file.importBindings?.find(binding => binding.local === head && binding.ref === `self::${head}`);
      return local ? resolve(file, [local.ref, ...rest].join('::')) : [];
    }
    let start = head === 'crate' ? '' : module;
    if (head === 'super') start = path.dirname(start);
    while (rest[0] === 'super') { rest.shift(); start = path.dirname(start); }
    const stem = path.join(root, base, start, ...rest);
    const candidates = rest.length || start && start !== '.' ? [`${stem}.rs`, `${stem}/mod.rs`] : [`${stem}/lib.rs`, `${stem}/main.rs`];
    return candidates.filter(name => byFile.get(name)?.lang === 'rust');
  }
  return {resolve, packageOf: file => scopes.get(file.file)};
}

const isModuleManifest = file => Object.hasOwn(manifestName, path.basename(file));
module.exports = {readModuleManifests, parseModuleManifests, isModuleManifest, modulePaths};
