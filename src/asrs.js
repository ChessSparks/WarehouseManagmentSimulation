import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { signTexture, floorTextTexture } from './labels.js';
import { shelfPlaces, ITEM } from './floorworkers.js';

/**
 * The automated high-bay warehouse (AS/RS) beside the rack hall, sharing its -Z wall. It runs on
 * its own (not connected to the rest of the simulation). Its racks are in line with the rack
 * hall's racks; everything else is at their -X end (toward the production hall), laid out as in
 * adjustments.png (top view, the racks to the left):
 *
 *   cranes        one stacker crane per aisle (twin mast, lift carriage with telescopic forks); it
 *                 puts pallets out on its aisle's outfeed and stores pallets from its infeed
 *   B, C, A       one conveyor loop: the outfeeds join B along the racks' ends, which runs on via
 *                 C (along the outer wall) to A, down the middle
 *   desk racks    8 desk racks, 4 each side of A: A stops each pallet at the four rows of them,
 *                 and a carton off it is unpacked onto each desk rack's shelves; the items there
 *                 are used up over time
 *   AGV           a driverless forklift takes the pallet off A's end to one of 6 pallet places
 *                 (two columns below A); when they are all taken, the one there longest goes back
 *                 onto B's start, turns off into a free aisle's infeed and is stored
 *   trolleys      6 hand trolleys parked by the wall
 *
 * Stored pallets are drawn instanced (one draw per material for the whole store); only the
 * pallets on the move are real models.
 */
const RD = 1.0; // rack depth (a pallet 1.0 deep across the beams)
const AW = 1.7; // crane aisle
const GAP = 0.25; // between back-to-back racks
const CH = 0.65; // conveyor height (the crane's lift carriage reaches down to it)
const FORK_CENTER = 1.385; // forklift origin → fork centre (as in layout.js)
const IN = 1.0; // how far the AGV creeps in under a pallet
const CARTONS = 6;
const PER_CARTON = 3; // items unpacked from a carton onto a desk rack

/**
 * The layout of the AS/RS hall (layout.js uses it for the walls, asrs.js for everything else).
 * rackX0 / rackX1: where the rack hall's racks start and end, so the AS/RS racks line up with them.
 */
export function asrsGeometry({ x0, x1, z0, z1, rackX0, rackX1, aisles = 4, levels = 7 }) {
  const levelY = Array.from({ length: levels }, (_, l) => 0.6 + 1.0 * l); // beam tops
  const block = aisles * (2 * RD + AW) + (aisles - 1) * GAP;
  const m = (z1 - z0 - block) / 2;
  const aisleZ = Array.from({ length: aisles }, (_, k) => z0 + m + RD + AW / 2 + k * (2 * RD + AW + GAP));
  const lineOff = AW / 2 + RD / 2;
  const nBays = Math.round((rackX1 - rackX0) / 1.45);
  const pdX = rackX0 - 0.95; // the cranes' pick-up / drop-off point on the aisle conveyors
  const xB = pdX - 2.6; // conveyor B, along the racks' ends
  const xA = xB - 4.85; // conveyor A, down the middle
  const zTop = z0 + 0.9; // conveyor C, along the outer wall
  const deskRows = [0, 1, 2, 3].map((r) => zTop + 1.6 + r * 1.7);
  const lane = xA - 1.19; // the AGV's lane, between the two columns of pallet places
  return {
    x0, x1, z0, z1, aisles, levels, levelY, aisleZ, lineOff, nBays,
    xR0: rackX0, xR1: rackX1, bay: (rackX1 - rackX0) / nBays,
    pdX, xB, xA, zTop, lane, deskRows,
    zAEnd: zTop + 8.2,
    zStub: z1 - 1.0, // B's start, where the AGV puts pallets on (from -X)
    stubX: xB - 1.6,
    deskX: [xA + 2.4, xA - 2.4],
    placeX: [lane + FORK_CENTER + IN, lane - FORK_CENTER - IN],
    placeZ: [0, 1, 2].map((r) => z1 - 3.5 - r * 2.2),
    trolleyX: [xA - 4.85, xA - 5.85],
    rackH: levelY[levels - 1] + 1.1,
  };
}

const ease = (k) => k * k * (3 - 2 * k);
/** The angle nearest `from` that points the same way as `to`. */
const near = (from, to) => from + Math.atan2(Math.sin(to - from), Math.cos(to - from));

/** A queue of timed steps: { start?, dur, apply(k) }, { fn }, { until }. */
class Seq {
  constructor() {
    this.q = [];
    this.cur = null;
    this.t = 0;
  }
  push(...steps) {
    this.q.push(...steps);
  }
  get busy() {
    return !!this.cur || this.q.length > 0;
  }
  update(dt) {
    for (let guard = 0; guard < 50; guard++) {
      if (!this.cur) {
        this.cur = this.q.shift();
        if (!this.cur) return;
        this.t = 0;
        this.cur.start?.();
      }
      const s = this.cur;
      if (s.fn) {
        s.fn();
        this.cur = null;
        continue;
      }
      if (s.until) {
        if (!s.until()) return;
        this.cur = null;
        continue;
      }
      this.t += dt;
      const k = s.dur > 0 ? Math.min(1, this.t / s.dur) : 1;
      s.apply(s.linear ? k : ease(k));
      if (k < 1) return;
      this.cur = null;
      dt = 0;
    }
  }
}

/**
 * Tween some numeric fields of obj to the targets, at the given speeds (per s), all together.
 * `to` may be a function (evaluated when the step starts). A 'yaw' target turns the short way.
 */
const tween = (obj, to, speeds, label, onLabel, linear = false) => {
  const step = {
    linear,
    start() {
      step.to = typeof to === 'function' ? to() : { ...to };
      if ('yaw' in step.to) step.to.yaw = near(obj.yaw, step.to.yaw);
      step.from = {};
      let d = 0;
      for (const k in step.to) {
        step.from[k] = obj[k];
        d = Math.max(d, Math.abs(step.to[k] - obj[k]) / speeds[k]);
      }
      step.dur = d > 1e-4 ? (linear ? d : d * 1.35 + 0.25) : 0;
      if (label) onLabel(label);
    },
    apply(k) {
      for (const key in step.to) obj[key] = step.from[key] + (step.to[key] - step.from[key]) * k;
    },
  };
  return step;
};
const wait = (dur) => ({ dur, apply() {} });
/** Move getObj() (a child of the scene) to target() over dur s, in a low arc. */
const flyTo = (getObj, target, dur, arc = 0.25) => {
  const step = {
    dur,
    start() {
      step.o = getObj();
      step.a = step.o?.position.clone();
      step.b = step.o && target();
    },
    apply(k) {
      if (!step.o) return;
      step.o.position.lerpVectors(step.a, step.b, k);
      step.o.position.y += Math.sin(k * Math.PI) * arc;
    },
  };
  return step;
};

/**
 * A roller conveyor along a polyline (3D points: pallet bottom centres). Pallets queue up at its
 * end or at their stop (it.stop, a distance along it); pallets can join and leave on the way.
 * yaws: the pallets' heading on each segment (they turn round at the corners). Gates: transfers
 * where two conveyors cross ({ s, H, cross }, cross shared by both): a pallet goes into the
 * crossing only when it is free and there is room for it beyond, so none ever stops in it.
 */
class Conveyor {
  constructor(points, { speed = 0.45, pitch = 1.45, yaws = null } = {}) {
    this.pts = points;
    this.speed = speed;
    this.pitch = pitch;
    this.yaws = yaws;
    this.gates = [];
    this.len = [];
    this.L = 0;
    for (let i = 1; i < points.length; i++) {
      const l = points[i].distanceTo(points[i - 1]);
      this.len.push(l);
      this.L += l;
    }
    this.items = []; // front (furthest along) first
  }
  at(s, out) {
    for (let i = 0; i < this.len.length; i++) {
      if (s <= this.len[i] || i === this.len.length - 1) return out.lerpVectors(this.pts[i], this.pts[i + 1], Math.min(1, s / this.len[i]));
      s -= this.len[i];
    }
    return out.copy(this.pts[0]);
  }
  yawAt(s) {
    const B = 0.6;
    const n = this.len.length;
    let acc = 0;
    for (let i = 0; i < n; i++) {
      const end = acc + this.len[i];
      if (s <= end || i === n - 1) {
        const y = this.yaws[i];
        if (i > 0 && s - acc < B) return THREE.MathUtils.lerp(this.yaws[i - 1], y, 0.5 + (s - acc) / (2 * B));
        if (i < n - 1 && end - s < B) return THREE.MathUtils.lerp(y, this.yaws[i + 1], 0.5 - (end - s) / (2 * B));
        return y;
      }
      acc = end;
    }
    return this.yaws[n - 1];
  }
  /** Distance along the conveyor of the point nearest p. */
  sOf(p) {
    let best = Infinity, bs = 0, acc = 0;
    const q = new THREE.Vector3(), ab = new THREE.Vector3();
    for (let i = 0; i < this.len.length; i++) {
      const a = this.pts[i], b = this.pts[i + 1];
      ab.subVectors(b, a);
      const t = THREE.MathUtils.clamp(q.subVectors(p, a).dot(ab) / (this.len[i] ** 2), 0, 1);
      const d = q.lerpVectors(a, b, t).distanceTo(p);
      if (d < best) (best = d), (bs = acc + t * this.len[i]);
      acc += this.len[i];
    }
    return bs;
  }
  add(p, s = 0, data = {}) {
    const it = { p, s, stop: null, ...data };
    this.items.push(it);
    this.items.sort((a, b) => b.s - a.s);
    this.at(s, p.position);
    if (this.yaws) p.rotation.set(0, this.yawAt(s), 0);
    return it;
  }
  canAccept() {
    const last = this.items[this.items.length - 1];
    return !last || last.s >= this.pitch;
  }
  /** Room to join at distance s (no pallet within a pitch either side). */
  canMerge(s) {
    return this.items.every((it) => Math.abs(it.s - s) >= this.pitch);
  }
  head() {
    const f = this.items[0];
    return f && f.stop == null && f.s >= this.L - 1e-3 ? f.p : null;
  }
  atStop(it) {
    return it.stop != null && it.s >= it.stop - 1e-3;
  }
  remove(p) {
    const i = this.items.findIndex((it) => it.p === p);
    if (i >= 0) this.items.splice(i, 1);
  }
  get count() {
    return this.items.length;
  }
  update(dt) {
    let lim = this.L;
    for (const it of this.items) {
      const end = Math.min(lim, it.stop ?? this.L);
      let next = Math.max(it.s, Math.min(end, it.s + this.speed * dt));
      for (const g of this.gates) {
        const a = g.s - g.H, b = g.s + g.H;
        if (it.s <= a + 1e-6 && next > a + 1e-6) {
          const free = !g.cross.owner || g.cross.owner === it;
          if (free && end >= b) g.cross.owner = it;
          else next = Math.max(it.s, Math.min(next, a));
        }
        if (g.cross.owner === it && next >= b) g.cross.owner = null;
      }
      it.s = next;
      lim = it.s - this.pitch;
      this.at(it.s, it.p.position);
      if (this.yaws) it.p.rotation.set(0, this.yawAt(it.s), 0);
    }
  }
}

export class AutomatedWarehouse {
  /**
   * geo: asrsGeometry(); models: { pallet, deskRack, trolley }; agv: a Forklift (driverless) for
   * the pallet places.
   */
  constructor({ scene, geo, models, agv, renderer, fill = 0.55 }) {
    this.g = geo;
    this.scene = scene;
    this.renderer = renderer;
    this.palletModel = models.pallet;
    this.root = new THREE.Group();
    this.root.name = 'AS/RS';
    scene.add(this.root);
    this.stats = { stored: 0, out: 0, cartons: 0, items: 0, used: 0, toPlaces: 0, backIn: 0 };
    this.mats = {
      upright: new THREE.MeshStandardMaterial({ color: 0x1f4e9c, roughness: 0.5, metalness: 0.4 }),
      beam: new THREE.MeshStandardMaterial({ color: 0xf06a00, roughness: 0.5, metalness: 0.3 }),
      rail: new THREE.MeshStandardMaterial({ color: 0x6e757d, roughness: 0.35, metalness: 0.85 }),
      frame: new THREE.MeshStandardMaterial({ color: 0x3f454d, roughness: 0.5, metalness: 0.5 }),
      roller: new THREE.MeshStandardMaterial({ color: 0xc3c8cd, roughness: 0.3, metalness: 0.85 }),
      crane: new THREE.MeshStandardMaterial({ color: 0xe9ebee, roughness: 0.45, metalness: 0.3 }),
      accent: new THREE.MeshStandardMaterial({ color: 0x0c7cc9, roughness: 0.4, metalness: 0.3 }),
      dark: new THREE.MeshStandardMaterial({ color: 0x24282d, roughness: 0.6, metalness: 0.4 }),
      yellow: new THREE.MeshStandardMaterial({ color: 0xf2c200, roughness: 0.45, metalness: 0.1 }),
      beacon: new THREE.MeshStandardMaterial({ color: 0xb35a00, emissive: 0xff5a00, emissiveIntensity: 0.0 }),
      beaconOn: new THREE.MeshStandardMaterial({ color: 0xff7a00, emissive: 0xff5a00, emissiveIntensity: 2.5 }),
    };
    // the cartons of a pallet (names and places on its "Load")
    this.cartonSlots = (models.pallet.getObjectByName('Load')?.children ?? []).map((c) => ({
      name: c.name, pos: c.position.clone(), quat: c.quaternion.clone(), model: c,
    }));
    this._buildRacks();
    this._buildStore(fill);
    this._buildConveyors();
    this._buildCranes();
    this._buildDesks(models.deskRack);
    this._buildPlaces();
    this._buildTrolleys(models.trolley);
    this._buildSigns();
    this._initAgv(agv);
    this.beaconT = 0;
  }

  // ---------------------------------------------------------------- building
  /** Merge boxes [w, h, d, x, y, z] into one mesh. */
  _boxes(list, material, shadow = false) {
    if (!list.length) return null;
    const geos = list.map(([w, h, d, x, y, z]) => new THREE.BoxGeometry(w, h, d).translate(x, y, z));
    const m = new THREE.Mesh(mergeGeometries(geos), material);
    m.castShadow = shadow;
    m.receiveShadow = true;
    this.root.add(m);
    return m;
  }

  _floorText(text, x, z, w = 1.2, rot = 0, color = '#ffd21f') {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(w, w / 4),
      new THREE.MeshBasicMaterial({ map: floorTextTexture(text, this.renderer, color), transparent: true, depthWrite: false }),
    );
    m.rotation.set(-Math.PI / 2, 0, rot);
    m.position.set(x, 0.012, z);
    this.root.add(m);
    return m;
  }

  /** A painted rectangle (w along X, d along Z) on the floor. */
  _floorRect(x, z, w, d, fill, edge) {
    const sq = new THREE.Mesh(new THREE.PlaneGeometry(w, d), fill);
    sq.rotation.x = -Math.PI / 2;
    sq.position.set(x, 0.008, z);
    this.root.add(sq);
    for (const [bw, bd, dx, dz] of [[w, 0.06, 0, d / 2], [w, 0.06, 0, -d / 2], [0.06, d, w / 2, 0], [0.06, d, -w / 2, 0]]) {
      const b = new THREE.Mesh(new THREE.PlaneGeometry(bw, bd), edge);
      b.rotation.x = -Math.PI / 2;
      b.position.set(x + dx, 0.01, z + dz);
      this.root.add(b);
    }
  }

  _buildRacks() {
    const g = this.g;
    const up = [], beams = [], rails = [], ties = [];
    const H = g.rackH;
    const lenX = g.xR1 - g.xR0;
    g.aisleZ.forEach((az) => {
      for (const side of [-1, 1]) {
        const lz = az + side * g.lineOff;
        for (let i = 0; i <= g.nBays; i++) {
          const x = g.xR0 + i * g.bay;
          for (const f of [-1, 1]) up.push([0.09, H, 0.09, x, H / 2, lz + f * (RD / 2 - 0.045)]);
          for (let y = 0.2; y < H; y += 1.5) up.push([0.04, 0.04, RD - 0.09, x, y, lz]); // frame bracing
        }
        for (const y of g.levelY) for (const f of [-1, 1]) beams.push([lenX, 0.11, 0.05, (g.xR0 + g.xR1) / 2, y - 0.055, lz + f * (RD / 2 - 0.025)]);
      }
      // floor rail and top guide rail for the crane, top ties across the aisle every 4 bays
      const r0 = g.pdX - 1.9, r1 = g.xR1 + 1.4;
      rails.push([r1 - r0, 0.12, 0.1, (r0 + r1) / 2, 0.06, az]);
      rails.push([lenX, 0.1, 0.08, (g.xR0 + g.xR1) / 2, H - 0.05, az]);
      for (let i = 0; i <= g.nBays; i += 4) ties.push([0.1, 0.1, AW + 2 * RD, g.xR0 + i * g.bay, H + 0.02, az]);
    });
    this._boxes(up, this.mats.upright);
    this._boxes(beams, this.mats.beam);
    this._boxes(rails, this.mats.rail);
    this._boxes(ties, this.mats.upright);
  }

  /** The rack locations and the stored pallets (instanced; an empty pallet is the wood only). */
  _buildStore(fill) {
    const g = this.g;
    const mat = {};
    this.palletModel.traverse((o) => {
      if (o.isMesh) for (const m of [o.material].flat()) mat[m.name] = m;
    });
    const wood = mat.PalletWood ?? new THREE.MeshStandardMaterial({ color: 0x8a5a2b, roughness: 0.9 });
    const card = (this.cardMat = mat.Cardboard ?? new THREE.MeshStandardMaterial({ color: 0xa0723a, roughness: 0.85 }));
    const bx = (w, h, d, x, y, z) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
    const woodGeo = [bx(1.2, 0.022, 1.0, 0, 0.133, 0)];
    for (const x of [-0.55, 0, 0.55]) woodGeo.push(bx(0.1, 0.122, 1.0, x, 0.061, 0));
    const cardGeo = [];
    for (const ix of [-1, 0, 1]) for (const iz of [-1, 1]) cardGeo.push(bx(0.38, 0.4, 0.48, ix * 0.4, 0.144 + 0.2, iz * 0.25));
    this.slots = [];
    g.aisleZ.forEach((az, k) => {
      for (const side of [-1, 1]) {
        for (let i = 0; i < g.nBays; i++) {
          for (let l = 0; l < g.levels; l++) {
            this.slots.push({
              aisle: k, side, i, l,
              x: g.xR0 + (i + 0.5) * g.bay, y: g.levelY[l], z: az + side * g.lineOff,
              occ: true, empty: false, res: false, idx: this.slots.length,
            });
          }
        }
      }
    });
    this.stats.stored = this.slots.length;
    this.inst = [];
    for (const [m, geos] of [[wood, woodGeo], [card, cardGeo]]) {
      const im = new THREE.InstancedMesh(mergeGeometries(geos), m, this.slots.length);
      im.receiveShadow = true;
      im.castShadow = false;
      im.frustumCulled = false;
      this.root.add(im);
      this.inst.push(im);
    }
    this._m = new THREE.Matrix4();
    this._zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (const s of this.slots) this._show(s, Math.random() < fill);
  }

  _show(s, on, empty = false) {
    if (s.occ !== on) this.stats.stored += on ? 1 : -1;
    s.occ = on;
    s.empty = on && empty;
    this._m.makeTranslation(s.x, s.y, s.z);
    this.inst[0].setMatrixAt(s.idx, on ? this._m : this._zero);
    this.inst[1].setMatrixAt(s.idx, on && !empty ? this._m : this._zero);
    for (const im of this.inst) im.instanceMatrix.needsUpdate = true;
  }

  /** A pallet model in the scene with n cartons on it. */
  _makePallet(n = CARTONS) {
    const p = this.palletModel.clone();
    p.rotation.set(0, 0, 0);
    const load = p.getObjectByName('Load');
    if (load) load.children.slice(n).forEach((c) => load.remove(c));
    this.scene.add(p);
    return p;
  }

  _cartons(p) {
    return p?.getObjectByName('Load')?.children ?? [];
  }

  /** A straight roller conveyor between two points (pallet bottom centres, same height). */
  _convVis(a, b, width, frame, rollers, legs) {
    const d = new THREE.Vector3().subVectors(b, a);
    const L = d.length();
    const alongX = Math.abs(d.x) > Math.abs(d.z);
    const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2;
    const ext = L + 1.2;
    const y = a.y;
    for (const s of [-1, 1]) {
      if (alongX) frame.push([ext, 0.12, 0.05, mx, y - 0.06, mz + s * (width / 2)]);
      else frame.push([0.05, 0.12, ext, mx + s * (width / 2), y - 0.06, mz]);
    }
    const n = Math.floor(ext / 0.14);
    for (let i = 0; i <= n; i++) {
      const t = -ext / 2 + (i * ext) / n;
      rollers.push(alongX ? [mx + t, y - 0.03, mz, width - 0.06, true] : [mx, y - 0.03, mz + t, width - 0.06, false]);
    }
    for (let t = -ext / 2 + 0.2; t <= ext / 2; t += 1.4) {
      for (const s of [-1, 1]) {
        if (alongX) legs.push([0.06, y - 0.1, 0.06, mx + t, (y - 0.1) / 2, mz + s * (width / 2)]);
        else legs.push([0.06, y - 0.1, 0.06, mx + s * (width / 2), (y - 0.1) / 2, mz + t]);
      }
    }
  }

  _buildConveyors() {
    const g = this.g;
    const V = (x, z) => new THREE.Vector3(x, CH, z);
    const frame = [], rollers = [], legs = [];
    // each aisle: infeed (from B to the crane) and outfeed (from the crane to B)
    this.inC = [];
    this.outC = [];
    g.aisleZ.forEach((az) => {
      const zi = az - g.lineOff, zo = az + g.lineOff;
      this.inC.push(new Conveyor([V(g.xB, zi), V(g.pdX, zi)], { yaws: [0] }));
      this.outC.push(new Conveyor([V(g.pdX, zo), V(g.xB, zo)], { yaws: [0] }));
      this._convVis(V(g.xB + 0.6, zi), V(g.pdX, zi), 1.05, frame, rollers, legs);
      this._convVis(V(g.pdX, zo), V(g.xB + 0.6, zo), 1.05, frame, rollers, legs);
    });
    // the loop: in from the AGV at B's start, B along the racks' ends, C across, A down the middle
    const pts = [V(g.stubX, g.zStub), V(g.xB, g.zStub), V(g.xB, g.zTop), V(g.xA, g.zTop), V(g.xA, g.zAEnd)];
    this.loop = new Conveyor(pts, { yaws: [Math.PI / 2, 0, 0, 0] });
    this._convVis(pts[0], V(g.xB - 0.6, g.zStub), 1.05, frame, rollers, legs); // in
    this._convVis(V(g.xB, g.zStub - 0.05), V(g.xB, g.zTop + 0.05), 1.3, frame, rollers, legs); // B
    this._convVis(V(g.xB - 0.6, g.zTop), V(g.xA + 0.6, g.zTop), 1.05, frame, rollers, legs); // C
    this._convVis(V(g.xA, g.zTop + 0.05), pts[4], 1.3, frame, rollers, legs); // A
    this.mergeS = g.aisleZ.map((az) => this.loop.sOf(V(g.xB, az + g.lineOff)));
    this.divertS = g.aisleZ.map((az) => this.loop.sOf(V(g.xB, az - g.lineOff)));
    this.rowS = g.deskRows.map((z) => this.loop.sOf(V(g.xA, z)));
    this._boxes(frame, this.mats.frame);
    this._boxes(legs, this.mats.dark);
    const geos = rollers.map(([x, y, z, len, alongX]) => {
      const c = new THREE.CylinderGeometry(0.03, 0.03, len, 8);
      if (alongX) c.rotateX(Math.PI / 2);
      else c.rotateZ(Math.PI / 2);
      return c.translate(x, y, z);
    });
    const rm = new THREE.Mesh(mergeGeometries(geos), this.mats.roller);
    rm.receiveShadow = true;
    this.root.add(rm);
    // the conveyors' names painted on the floor, as on the plan
    this._floorText('B', g.xB - 1.1, (g.zStub + g.zTop) / 2 + 2.0, 2.4, Math.PI / 2);
    this._floorText('C', (g.xB + g.xA) / 2, g.zTop + 1.0, 2.4);
    this._floorText('A', g.xA, g.zAEnd + 0.9, 2.4);
  }

  _buildCranes() {
    const g = this.g;
    const M = this.mats;
    const mastH = g.rackH - 0.15;
    this.cranes = g.aisleZ.map((az, k) => {
      const root = new THREE.Group();
      const add = (w, h, d, x, y, z, m, parent = root) => {
        const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
        o.position.set(x, y, z);
        o.castShadow = true;
        parent.add(o);
        return o;
      };
      add(3.4, 0.26, 0.62, 0, 0.2, 0, M.crane); // bottom carriage (low: the lift carriage comes down past it)
      add(3.42, 0.05, 0.64, 0, 0.35, 0, M.accent);
      for (const sx of [-1.45, 1.45]) add(0.36, 0.3, 0.5, sx, 0.15, 0, M.dark); // wheel blocks
      for (const sx of [-0.88, 0.88]) add(0.22, mastH - 0.35, 0.42, sx, 0.35 + (mastH - 0.35) / 2, 0, M.crane); // masts
      add(2.0, 0.26, 0.44, 0, mastH, 0, M.crane); // top frame
      add(0.5, 0.12, 0.3, 0, mastH + 0.15, 0, M.dark); // top guide rollers
      add(0.55, 1.7, 0.58, 1.35, 0.37 + 0.85, 0, M.accent); // switch cabinet (toward the racks)
      add(0.3, 0.3, 0.3, -1.45, 0.5, 0, M.dark); // drive
      const beacon = add(0.14, 0.14, 0.14, 0, mastH + 0.3, 0, M.beacon);
      // lift carriage between the masts with the telescopic forks
      const car = new THREE.Group();
      root.add(car);
      add(1.5, 0.12, 0.95, 0, -0.2, 0, M.dark, car); // platform
      for (const sx of [-0.72, 0.72]) add(0.1, 0.7, 0.4, sx, 0.15, 0, M.crane, car); // guides on the masts
      const tines = [], mids = [];
      for (const sx of [-0.35, 0.35]) {
        add(0.2, 0.06, 0.9, sx, -0.11, 0, M.rail, car); // fixed stage
        mids.push(add(0.17, 0.05, 0.9, sx, -0.07, 0, M.rail, car));
        tines.push(add(0.14, 0.05, 0.95, sx, -0.03, 0, M.frame, car));
      }
      root.position.set(g.pdX, 0, az);
      this.root.add(root);
      return { k, root, car, tines, mids, beacon, x: g.pdX, y: CH + 0.18, fork: 0, seq: new Seq(), load: null, state: 'Idle', jobs: 0, outs: 0 };
    });
  }

  /** 8 desk racks, 4 each side of A, their shelves toward it; where items go on them. */
  _buildDesks(model) {
    const g = this.g;
    const placesLocal = model ? shelfPlaces(model) : [];
    const fill = new THREE.MeshBasicMaterial({ color: 0x8fb7ff, transparent: true, opacity: 0.3, depthWrite: false });
    const edge = new THREE.MeshBasicMaterial({ color: 0x4f7fd6 });
    this.itemGeo = new THREE.BoxGeometry(...ITEM);
    this.desks = [];
    this.rows = g.deskRows.map((z, r) => {
      const row = { r, z, seq: new Seq(), busy: false, desks: [] };
      g.deskX.forEach((x, side) => {
        const face = side === 0 ? -1 : 1; // toward A
        this._floorRect(x, z, 1.3, 1.35, fill, edge);
        const n = this.desks.length + 1;
        this._floorText(`DESK ${n}`, x - face * 0.95, z, 1.1, Math.PI / 2, '#8fb7ff');
        let obj = null;
        if (model) {
          obj = model.clone();
          obj.position.set(x, 0, z);
          obj.rotation.y = -face * (Math.PI / 2); // -π/2: shelves toward +X
          this.root.add(obj);
          obj.updateMatrixWorld(true);
        }
        const d = { n, x, z, face, obj, places: placesLocal, items: placesLocal.map(() => null), useT: 0 };
        this.desks.push(d);
        row.desks.push(d);
      });
      return row;
    });
  }

  _deskFree(d) {
    return d.items.filter((x) => !x).length;
  }

  /** The 6 pallet places, in two columns either side of the AGV's lane below A. */
  _buildPlaces() {
    const g = this.g;
    const fill = new THREE.MeshBasicMaterial({ color: 0x5fc46a, transparent: true, opacity: 0.35, depthWrite: false });
    const edge = new THREE.MeshBasicMaterial({ color: 0x2f9a3e });
    this.locs = [];
    g.placeX.forEach((x, col) => {
      g.placeZ.forEach((z) => {
        const name = `P${this.locs.length + 1}`;
        this._floorRect(x, z, 1.3, 1.5, fill, edge);
        this._floorText(name, x + (col ? -1.05 : 1.05), z, 0.9, Math.PI / 2, '#2f9a3e');
        // the AGV faces +X to the first column, -X to the second, from its lane
        this.locs.push({ name, x, z, col, yaw: col ? -Math.PI / 2 : Math.PI / 2, pose: new THREE.Vector3(g.lane, 0, z), pallet: null, res: false, t: 0 });
      });
    });
    this._floorText('AGV', g.lane, g.placeZ[1] - 1.1, 1.2, Math.PI / 2);
  }

  /** 6 hand trolleys parked by the -X wall. */
  _buildTrolleys(model) {
    const g = this.g;
    const fill = new THREE.MeshBasicMaterial({ color: 0xffd21f, transparent: true, opacity: 0.3, depthWrite: false });
    const edge = new THREE.MeshBasicMaterial({ color: 0xe0b000 });
    for (const x of g.trolleyX) {
      for (const z of g.deskRows.slice(0, 3)) {
        this._floorRect(x, z, 0.75, 1.3, fill, edge);
        if (!model) continue;
        const t = model.clone();
        t.position.set(x, 0, z);
        this.root.add(t);
      }
    }
  }

  _buildSigns() {
    const g = this.g;
    const r = this.renderer;
    const look = { bg: '#0c3f73', accent: '#5cc8ff' };
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(6.4, 1.6),
      new THREE.MeshBasicMaterial({ map: signTexture('AUTOMATED HIGH-BAY', `AS/RS · ${this.slots.length} PALLET LOCATIONS · ${g.aisles} CRANES`, r, look) }),
    );
    sign.position.set(g.x0 + 0.08, 6.6, (g.z0 + g.z1) / 2);
    sign.rotation.y = Math.PI / 2;
    this.root.add(sign);
    g.aisleZ.forEach((az, k) => {
      const s = new THREE.Mesh(
        new THREE.PlaneGeometry(1.5, 0.75),
        new THREE.MeshBasicMaterial({ map: signTexture(`AISLE ${k + 1}`, `SRM ${k + 1}`, r, look), side: THREE.DoubleSide }),
      );
      s.position.set(g.xR0 - 0.06, g.rackH - 0.6, az);
      s.rotation.y = -Math.PI / 2;
      this.root.add(s);
    });
  }

  // ---------------------------------------------------------------- the AGV
  _initAgv(f) {
    this.agv = f;
    const g = this.g;
    // first pallets: on all places but one, some cartons already taken
    this.time = 0;
    this.locs.forEach((l, i) => {
      if (i !== 2) this._putLoc(l, this._makePallet(2 + Math.floor(Math.random() * 5)));
    });
    if (!f) return;
    this.agvPark = new THREE.Vector3(g.lane, 0, g.placeZ[1]);
    f.place(this.agvPark, Math.PI, null);
    f.setLift(f.opts.travelHeight);
    f.state = 'Waiting';
    this.scene.add(f.root);
    this.agvParked = true;
  }

  _putLoc(loc, p) {
    p.position.set(loc.x, 0, loc.z);
    p.rotation.set(0, loc.yaw, 0);
    loc.pallet = p;
    loc.t = this.time;
  }

  /** Take a pallet (its bottom at y) facing yaw, from where the AGV stands at pose. */
  _agvPick(pose, yaw, y, onAttach, status) {
    return [
      { type: 'drive', points: [pose.clone()], status },
      { type: 'turn', yaw },
      { type: 'lift', h: y + 0.03 },
      { type: 'move', dist: IN },
      { type: 'call', fn: onAttach },
      { type: 'lift', h: y + 0.15 },
      { type: 'move', dist: -IN },
      { type: 'lift', h: 0.3 }, // carried low (it is lifted to the conveyor's height to put it on)
    ];
  }

  _agvDrop(pose, yaw, y, onDetach, status) {
    return [
      { type: 'drive', points: [pose.clone()], status },
      { type: 'turn', yaw },
      { type: 'lift', h: y + 0.15 },
      { type: 'move', dist: IN },
      { type: 'lift', h: y + 0.03 },
      { type: 'call', fn: onDetach },
      { type: 'move', dist: -IN },
      { type: 'lift', h: this.agv.opts.travelHeight },
    ];
  }

  /** Steps that take the carried pallet p round to B's start and put it on (back into the store). */
  _agvToB(p) {
    const g = this.g;
    return [
      { type: 'until', test: () => this.loop.canMerge(0), status: 'Waiting for room on conveyor B' },
      { type: 'drive', points: [new THREE.Vector3(g.lane, 0, g.zStub)], status: 'To conveyor B' },
      ...this._agvDrop(new THREE.Vector3(g.stubX - FORK_CENTER - IN, 0, g.zStub), Math.PI / 2, CH, () => {
        this.scene.attach(p);
        this.loop.add(p, 0, { dest: this._pickAisle() });
        this.stats.backIn++;
      }, 'Putting it on conveyor B'),
    ];
  }

  _agvIdle() {
    const g = this.g;
    const f = this.agv;
    const head = this.loop.head();
    const aPose = new THREE.Vector3(g.xA, 0, g.zAEnd + FORK_CENTER + IN);
    const room = this.loop.canMerge(0) && this.stats.stored + this._inbound() < this.slots.length - 4;
    if (head) {
      const p = head;
      const takeOff = (label) => this._agvPick(aPose, Math.PI, CH, () => { this.loop.remove(p); f.carriage.attach(p); }, label);
      const empty = !this._cartons(p).length;
      const to = !empty && this.locs.find((l) => !l.pallet && !l.res);
      if (to) {
        // 1) the pallet at A's end to a free place
        to.res = true;
        f.enqueue([
          ...takeOff('Taking a pallet off A'),
          ...this._agvDrop(to.pose, to.yaw, 0, () => { this.scene.attach(p); to.pallet = p; to.res = false; to.t = this.time; this.stats.toPlaces++; }, `To pallet place ${to.name}`),
        ]);
        this.agvParked = false;
        return;
      }
      if (room && empty) {
        // 2) an emptied pallet straight back into the store
        f.enqueue([...takeOff('Taking the empty pallet off A'), ...this._agvToB(p)]);
        this.agvParked = false;
        return;
      }
      const old = this.locs.filter((l) => l.pallet && !l.res).sort((a, b) => a.t - b.t)[0];
      if (room && old) {
        // 3) all places taken: the pallet there longest back into the store, to make room
        old.res = true;
        const q = old.pallet;
        f.enqueue([
          ...this._agvPick(old.pose, old.yaw, 0, () => { f.carriage.attach(q); old.pallet = null; old.res = false; }, `Taking ${old.name} back into the store`),
          ...this._agvToB(q),
        ]);
        this.agvParked = false;
        return;
      }
    }
    if (!this.agvParked) {
      this.agvParked = true;
      f.enqueue([
        { type: 'drive', points: [this.agvPark.clone()], status: 'Waiting' },
        { type: 'turn', yaw: Math.PI },
      ]);
    }
  }

  /** Pallets on their way into the store. */
  _inbound() {
    return this.loop.items.filter((it) => typeof it.dest === 'number').length + this.inC.reduce((n, c) => n + c.count, 0);
  }

  /** The aisle a pallet going back is stored in: the most free locations, least queued. */
  _pickAisle() {
    let best = -Infinity, k = 0;
    this.g.aisleZ.forEach((_, a) => {
      const free = this.slots.filter((s) => s.aisle === a && !s.occ && !s.res).length;
      const queued = this.inC[a].count + this.loop.items.filter((it) => it.dest === a).length;
      const score = free - queued * 40;
      if (score > best) (best = score), (k = a);
    });
    return k;
  }

  // ---------------------------------------------------------------- cranes
  label(s) {
    return `${s.aisle + 1}-${String(s.i + 1).padStart(2, '0')}-${s.l + 1}${s.side < 0 ? 'L' : 'R'}`;
  }

  /** Pallets out of the store on their way along the loop (being retrieved, on it, at A's end). */
  _outbound() {
    return (
      this.cranes.reduce((n, c) => n + (c.retrieving ? 1 : 0), 0) +
      this.outC.reduce((n, c) => n + c.count, 0) +
      this.loop.items.filter((it) => typeof it.dest !== 'number').length
    );
  }

  _craneIdle(c) {
    const g = this.g;
    const sp = { x: 2.8, y: 0.9 };
    const fk = { fork: 0.7 };
    const say = (t) => (c.state = t);
    const p = this.inC[c.k].head();
    if (p) {
      // store: one of the free locations nearest the front end
      const free = this.slots.filter((s) => s.aisle === c.k && !s.occ && !s.res);
      if (!free.length) return;
      free.sort((a, b) => a.x - b.x + (a.l - b.l) * 0.3);
      const s = free[Math.floor(Math.random() * Math.min(10, free.length))];
      s.res = true;
      c.jobs++;
      c.seq.push(
        tween(c, { x: g.pdX, y: CH + 0.06 }, sp, 'Going to the infeed', say),
        tween(c, { fork: -g.lineOff }, fk, 'Taking the pallet', say),
        { fn: () => { this.inC[c.k].remove(p); c.load = p; } },
        tween(c, { y: CH + 0.18 }, { y: 0.3 }),
        tween(c, { fork: 0 }, fk),
        tween(c, { x: s.x, y: s.y + 0.18 }, sp, `Storing in ${this.label(s)}`, say),
        tween(c, { fork: s.side * g.lineOff }, fk),
        tween(c, { y: s.y + 0.06 }, { y: 0.3 }),
        { fn: () => { c.load = null; s.res = false; this._show(s, true, this._cartons(p).length === 0); p.removeFromParent(); } },
        tween(c, { fork: 0 }, fk, 'Idle', say),
      );
      return;
    }
    // retrieve a pallet with cartons for the desk racks, spread over the aisles
    if (this._outbound() >= 4) return;
    if (this.outC[c.k].count >= 1) return;
    if (c.outs > Math.min(...this.cranes.map((q) => q.outs))) return;
    const occ = this.slots.filter((s) => s.aisle === c.k && s.occ && !s.empty && !s.res);
    if (!occ.length) return;
    const s = occ[Math.floor(Math.random() * occ.length)];
    s.res = true;
    c.retrieving = true;
    c.jobs++;
    c.outs++;
    c.seq.push(
      tween(c, { x: s.x, y: s.y + 0.06 }, sp, `Retrieving ${this.label(s)}`, say),
      tween(c, { fork: s.side * g.lineOff }, fk),
      {
        fn: () => {
          const q = this._makePallet();
          q.position.set(s.x, s.y, s.z);
          this._show(s, false);
          c.load = q;
        },
      },
      tween(c, { y: s.y + 0.18 }, { y: 0.3 }),
      tween(c, { fork: 0 }, fk),
      tween(c, { x: g.pdX, y: CH + 0.18 }, sp, 'To the outfeed', say),
      { until: () => this.outC[c.k].canAccept() },
      tween(c, { fork: g.lineOff }, fk),
      tween(c, { y: CH + 0.06 }, { y: 0.3 }),
      { fn: () => { const q = c.load; c.load = null; this.outC[c.k].add(q); s.res = false; c.retrieving = false; this.stats.out++; } },
      tween(c, { fork: 0 }, fk, 'Idle', say),
    );
  }

  // ---------------------------------------------------------------- the loop and the desk racks
  _loopUpdate(dt) {
    const L = this.loop;
    // outfeeds join B where there is room
    this.outC.forEach((c, k) => {
      const p = c.head();
      if (p && L.canMerge(this.mergeS[k])) {
        c.remove(p);
        L.add(p, this.mergeS[k], { dest: 'desks', stop: this.rowS[0], row: 0 });
      }
    });
    // pallets going back in turn off into their aisle's infeed
    for (const it of [...L.items]) {
      if (typeof it.dest !== 'number') continue;
      if (it.stop == null) it.stop = this.divertS[it.dest];
      if (L.atStop(it) && this.inC[it.dest].canAccept()) {
        L.remove(it.p);
        this.inC[it.dest].add(it.p);
      }
    }
    // at a row of desk racks: a carton for each one with room, unpacked onto its shelves
    for (const it of L.items) {
      if (it.dest !== 'desks' || !L.atStop(it) || it.busy) continue;
      const row = this.rows[it.row];
      if (row.busy) continue;
      it.busy = row.busy = true;
      const cs = this._cartons(it.p).slice();
      for (const d of row.desks) {
        if (!cs.length || this._deskFree(d) < PER_CARTON || Math.random() > 0.85) continue;
        const c = cs.pop();
        const spots = [];
        for (let k = 0; k < d.items.length && spots.length < PER_CARTON; k++) if (!d.items[k]) spots.push(k);
        spots.forEach((k) => (d.items[k] = 'res'));
        row.seq.push(
          { fn: () => this.scene.attach(c) },
          flyTo(() => c, () => new THREE.Vector3(d.x + d.face * 0.85, 1.0, d.z), 1.0, 0.35),
        );
        for (const k of spots) {
          const pl = d.places[k];
          let item = null;
          row.seq.push(
            {
              fn: () => {
                item = new THREE.Mesh(this.itemGeo, this.cardMat);
                item.castShadow = true;
                c.getWorldPosition(item.position);
                item.position.y += 0.3;
                this.scene.add(item);
              },
            },
            flyTo(() => item, () => d.obj.localToWorld(pl.pos.clone()), 0.45, 0.1),
            {
              fn: () => {
                d.obj.attach(item);
                item.position.copy(pl.pos);
                item.rotation.set(pl.rx, 0, pl.rz);
                d.items[k] = item;
                this.stats.items++;
              },
            },
          );
        }
        row.seq.push({ fn: () => { c.removeFromParent(); this.stats.cartons++; } }); // the empty carton goes
      }
      row.seq.push(wait(0.6), {
        fn: () => {
          it.busy = row.busy = false;
          it.row++;
          it.stop = it.row < this.rows.length ? this.rowS[it.row] : null;
          if (it.stop == null) it.dest = 'done';
        },
      });
    }
    for (const row of this.rows) row.seq.update(dt);
    L.update(dt);
  }

  // ---------------------------------------------------------------- per frame
  update(dt) {
    this.time += dt;
    for (const c of this.inC) c.update(dt);
    for (const c of this.outC) c.update(dt);
    this._loopUpdate(dt);

    for (const c of this.cranes) {
      if (!c.seq.busy) this._craneIdle(c);
      c.seq.update(dt);
      c.root.position.x = c.x;
      c.car.position.y = c.y;
      for (const t of c.tines) t.position.z = c.fork;
      for (const m of c.mids) m.position.z = c.fork / 2;
      if (c.load) c.load.position.set(c.x, c.y - 0.06, this.g.aisleZ[c.k] + c.fork);
    }
    if (this.agv) {
      this.agv.update(dt);
      if (!this.agv.busy) this._agvIdle();
    }
    // the desk racks' items are used up (picked for orders) one by one
    for (const d of this.desks) {
      const full = d.items.filter((x) => x && x !== 'res');
      if (!full.length) continue;
      if ((d.useT += dt) < 15 + (d.n % 4) * 2.5) continue;
      d.useT = 0;
      const k = d.items.indexOf(full[Math.floor(Math.random() * full.length)]);
      d.items[k].removeFromParent();
      d.items[k] = null;
      this.stats.used++;
    }

    // crane beacons flash while they move
    this.beaconT += dt;
    this.mats.beaconOn.emissiveIntensity = Math.sin(this.beaconT * 9) > 0 ? 2.5 : 0.3;
    for (const c of this.cranes) c.beacon.material = c.state === 'Idle' ? this.mats.beacon : this.mats.beaconOn;
  }

  /** The HUD's status block. */
  statusHTML() {
    const esc = (t) => String(t).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
    const n = this.slots.length;
    const st = this.stats.stored;
    const empty = this.slots.filter((s) => s.empty).length;
    const used = this.locs.filter((l) => l.pallet).length;
    const items = this.desks.reduce((k, d) => k + d.items.filter((x) => x && x !== 'res').length, 0);
    const cap = this.desks.reduce((k, d) => k + d.items.length, 0);
    return `
      <div class="kv">
        <span>Stock</span><span>${st} / ${n} pallets (${empty} empty)
          <div class="bar"><i style="width:${Math.round((st / n) * 100)}%"></i></div></span>
        ${this.cranes.map((c) => `<span>SRM ${c.k + 1}</span><span>${esc(c.state)}</span>`).join('')}
        <span>B · C · A</span><span>${this.loop.count} pallets on the conveyors</span>
        <span>Desk racks</span><span>${items} / ${cap} items on the shelves</span>
        <span>AGV</span><span>${esc(this.agv?.state ?? '—')}</span>
        <span>Places</span><span>${used} / ${this.locs.length} with a pallet</span>
        <span>Total</span><span>${this.stats.out} pallets out · ${this.stats.cartons} cartons unpacked · ${this.stats.used} items used · ${this.stats.toPlaces} pallets to the places · ${this.stats.backIn} back in</span>
      </div>`;
  }
}
