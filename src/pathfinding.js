import * as THREE from 'three';

/**
 * The forklift may only travel along the edges of this graph: the
 * predetermined lanes painted on the warehouse floor.
 */
export class Graph {
  constructor() {
    this.nodes = new Map();
  }

  addNode(id, x, z, meta = {}) {
    this.nodes.set(id, { id, pos: new THREE.Vector3(x, 0, z), edges: new Set(), ...meta });
    return id;
  }

  addEdge(a, b) {
    this.nodes.get(a).edges.add(b);
    this.nodes.get(b).edges.add(a);
  }

  get(id) {
    return this.nodes.get(id);
  }

  /** Unique [posA, posB] pairs, for drawing the lanes. */
  segments() {
    const out = [];
    for (const n of this.nodes.values()) {
      for (const m of n.edges) if (n.id < m) out.push([n.pos, this.nodes.get(m).pos]);
    }
    return out;
  }

  /** Dijkstra shortest path; returns node ids or null. */
  shortestPath(start, goal) {
    if (start === goal) return [start];
    const dist = new Map([[start, 0]]);
    const prev = new Map();
    const open = new Set([start]);
    while (open.size) {
      let cur = null;
      for (const id of open) if (cur === null || dist.get(id) < dist.get(cur)) cur = id;
      open.delete(cur);
      if (cur === goal) break;
      const p = this.nodes.get(cur).pos;
      for (const nb of this.nodes.get(cur).edges) {
        const d = dist.get(cur) + p.distanceTo(this.nodes.get(nb).pos);
        if (d < (dist.get(nb) ?? Infinity)) {
          dist.set(nb, d);
          prev.set(nb, cur);
          open.add(nb);
        }
      }
    }
    if (!prev.has(goal)) return null;
    const path = [goal];
    while (path[0] !== start) path.unshift(prev.get(path[0]));
    return path;
  }

  /** Path as positions, with collinear waypoints removed (so the forklift doesn't stop at each bay). */
  route(start, goal) {
    const ids = this.shortestPath(start, goal);
    if (!ids) return null;
    return simplify(ids.map((id) => this.nodes.get(id).pos.clone()));
  }
}

export function simplify(pts) {
  if (pts.length < 3) return pts;
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out[out.length - 1], b = pts[i], c = pts[i + 1];
    const cross = (b.x - a.x) * (c.z - b.z) - (b.z - a.z) * (c.x - b.x);
    if (Math.abs(cross) > 1e-6) out.push(b);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/** Flat ribbon mesh along line segments (floor paint / route highlight). */
export function ribbonGeometry(segments, width, y) {
  const pos = [];
  const idx = [];
  for (const [a, b] of segments) {
    const dx = b.x - a.x, dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) continue;
    const ux = dx / len, uz = dz / len;
    const nx = -uz * width / 2, nz = ux * width / 2;
    const ax = a.x - ux * width / 2, az = a.z - uz * width / 2;
    const bx = b.x + ux * width / 2, bz = b.z + uz * width / 2;
    const i = pos.length / 3;
    pos.push(ax + nx, y, az + nz, ax - nx, y, az - nz, bx - nx, y, bz - nz, bx + nx, y, bz + nz);
    idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
