const projections = new WeakMap();
const fileEdges = new Set(['include', 'import']);

export function projectCityGraph(source, view) {
  if (view === 'all') return source;
  if (!projections.has(source)) projections.set(source, new Map());
  const cached = projections.get(source);
  if (cached.has(view)) return cached.get(view);

  const files = view === 'files';
  const {buildings, roads} = files ? fileGraph(source) : {
    buildings: source.buildings.map(building => ({...building})),
    roads: source.roads.filter(road => road.kind !== 'include'),
  };
  const byId = new Map(buildings.map(building => [building.id, building]));
  for (const building of buildings) building.deps = 0;
  for (const road of roads) {
    byId.get(road.a).deps += road.weight;
    byId.get(road.b).deps += road.weight;
  }
  const districts = files ? fileDistricts(source.districts, buildings) : source.districts;
  const totals = {...source.meta.totals, buildings: buildings.length, nodes: buildings.length,
    districts: districts.length, roads: roads.length, edges: roads.length};
  const projected = {...source, buildings, roads, districts, meta: {...source.meta, cityGraph: view, totals}};
  if (files) delete projected.calls;
  cached.set(view, projected);
  return projected;
}

function fileGraph(source) {
  const buildings = [], representatives = new Map(), roads = new Map(), files = new Map();
  for (const building of source.buildings) {
    const file = building.canonical_file || building.file;
    if (!files.has(file)) files.set(file, []);
    files.get(file).push(building);
  }
  for (const [file, declarations] of files) {
    const active = declarations.filter(building => building.comparison_status !== 'removed');
    const present = active.length ? active : declarations;
    const module = present.find(building => building.kind === 'module');
    const representative = module || present[0];
    const endLine = present.reduce((end, building) => Math.max(end, building.end_line || building.start_line), 1);
    const loc = module && present.length === 1 ? module.loc : endLine;
    const methods = present.reduce((sum, building) => sum + building.nom, 0);
    const attributes = present.reduce((sum, building) => sum + building.noa, 0);
    let comparison_status = representative.comparison_status;
    if (active.length && declarations.some(building => building.comparison_status)) {
      comparison_status = declarations.every(building => building.comparison_status === 'added') ? 'added' : 'changed';
    }
    const id = `file:${file}`;
    buildings.push({...representative, id, sourceBuilding: representative.id, kind: 'file', name: representative.file.split('/').at(-1), comparison_status,
      start_line: 1, end_line: endLine, loc, nom: methods, methods, noa: attributes, attributes,
      members: representative.members?.map(member => ({...member, definition: undefined})),
      metric_evidence: undefined});
    for (const declaration of declarations) representatives.set(declaration.id, id);
  }
  if (source.fileRoads) {
    return {buildings, roads: source.fileRoads.map(road => ({...road, a: `file:${road.a}`, b: `file:${road.b}`}))};
  }
  for (const road of source.roads) {
    if (!fileEdges.has(road.kind)) continue;
    const a = representatives.get(road.a), b = representatives.get(road.b);
    if (a === b) continue;
    const key = JSON.stringify([a, b, road.kind]);
    const current = roads.get(key);
    if (current) {
      current.weight += road.weight;
      current.evidence.push(...(road.evidence || []));
      if (!road.historical) delete current.historical;
    } else roads.set(key, {...road, a, b, evidence: [...(road.evidence || [])]});
  }
  return {buildings, roads: [...roads.values()]};
}

function fileDistricts(original, buildings) {
  const districts = new Map(original.map(district => [district.id, {...district, buildings: 0, loc: 0, methods: 0, subtree_buildings: 0}]));
  for (const building of buildings) {
    const district = districts.get(building.district);
    district.buildings++;
    district.loc += building.loc;
    district.methods += building.methods;
    for (let ancestor = district; ancestor; ancestor = districts.get(ancestor.parent)) ancestor.subtree_buildings++;
  }
  return [...districts.values()];
}
