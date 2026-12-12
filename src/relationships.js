// Read the model graph, including dependencies with no physical street route.
export function relationshipNeighbors(roads, id) {
  const neighbors = new Map();
  for (const edge of roads) {
    if (edge.a !== id && edge.b !== id) continue;
    const other = edge.a === id ? edge.b : edge.a;
    if (other === id) continue;
    const entry = neighbors.get(other) || {incoming: 0, outgoing: 0};
    if (edge.b === id) entry.incoming += edge.weight;
    if (edge.a === id) entry.outgoing += edge.weight;
    neighbors.set(other, entry);
  }
  return neighbors;
}

export function relationshipRole(entry) {
  return entry.incoming && entry.outgoing ? 'both' : entry.incoming ? 'incoming' : 'outgoing';
}

const indexes = new WeakMap();
const append = (map, key, item) => {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(item);
};

export function relationshipIndex(model) {
  if (indexes.has(model)) return indexes.get(model);
  const buildings = new Map(), files = new Map(), districts = new Map(), incident = new Map();
  for (const building of model.buildings) {
    buildings.set(building.id, building);
    append(files, building.file, building);
    append(districts, building.district, building);
  }
  for (const edge of model.roads) {
    append(incident, edge.a, edge);
    if (edge.b !== edge.a) append(incident, edge.b, edge);
  }
  const index = {buildings, files, districts, incident};
  indexes.set(model, index);
  return index;
}

export function relationshipView(model, building, view, group = false) {
  const {buildings, files, districts, incident} = relationshipIndex(model);
  const isInclude = building.language === 'c' || building.language === 'cpp';
  const fileBuilding = file => files.get(file)?.find(b => b.kind === 'module') || files.get(file)?.[0];
  const focus = view === 'files' ? fileBuilding(building.file) : building;
  const moduleView = view === 'dependencies' && building.kind === 'module';
  const scoped = group ? districts.get(building.district) : view === 'files' || moduleView ? files.get(building.file) : [focus];
  const ids = new Set(scoped.map(b => b.id)), edges = [], nodes = new Map([[focus.id, focus]]);
  const all = new Set(scoped.flatMap(b => incident.get(b.id) || []));
  for (const edge of all) {
    if (view === 'files' && (isInclude ? edge.kind !== 'include' : edge.kind !== 'import')) continue;
    if (view === 'dependencies' && edge.kind === 'include') continue;
    const map = id => {
      if (ids.has(id)) return focus.id;
      let node = buildings.get(id);
      if (view === 'files') node = fileBuilding(node.file);
      if (group && node.district !== focus.district) {
        const key = `district:${node.district}`;
        if (!nodes.has(key)) nodes.set(key, {id:key, name:node.district, choices:new Map()});
        nodes.get(key).choices.set(node.id, node);
        return key;
      }
      nodes.set(node.id, node);
      return node.id;
    };
    const a = map(edge.a), b = map(edge.b);
    if ((group || moduleView) && a === b && edge.a !== edge.b) continue;
    edges.push({...edge, a, b});
  }
  return {focus, edges, nodes};
}

export function callIndex(model) {
  const index = relationshipIndex(model);
  if (index.calls) return index.calls;
  const from = new Map(), to = new Map();
  const key = endpoint => JSON.stringify([endpoint.building, endpoint.member]);
  for (const call of model.calls || []) {
    append(from, key(call.from), call);
    if (call.to) append(to, key(call.to), call);
  }
  index.calls = {
    from: endpoint => from.get(key(endpoint)) || [],
    to: endpoint => to.get(key(endpoint)) || [],
  };
  return index.calls;
}
