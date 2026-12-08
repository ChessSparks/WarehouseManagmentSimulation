import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { signTexture, floorTextTexture } from './labels.js';
import { shelfPlaces, ITEM } from './floorworkers.js';
import { RACK_DIM } from './amr.js';
import { buildFigure } from './operator.js';

/**
 * The automated high-bay warehouse (AS/RS) beside the rack hall, sharing its +Z wall (or its -Z wall). It runs on
 * its own (not connected to the rest of the simulation). Its racks are in
 * line with the rack hall's racks, with one stacker crane per aisle (twin mast, lift carriage
 * with telescopic forks).
 *
 * Front (-X end, toward the production hall): the layout of adjustments.png, static (for show,
 * nothing moves there; the same either side of the rack hall, mirrored). Three separate box
 * conveyors (with boxes on them): C along the production hall's wall, B down the whole -X wall and
 * a little on into the production hall (through an opening in the wall), A down the middle with 4 desk racks each side; between them and A an operator
 * pushing a trolley on each side. 3 work tables with seated operators between B and the pallet
 * places, a parked forklift, 8 pallet places beyond A's end toward the outer wall, 6 carton racks
 * at the C end beside the desk racks with an operator pushing a trolley beside them. The hall is a
 * little narrower than the rack hall, with as many aisles as fit.
 *
 * Back (+X end): the store is filled automatically from a truck at its dock door, with no
 * forklift: the trailer's moving floor pushes its pallets out one by one onto a dock conveyor that
 * slopes down from the trailer's floor to the inbound conveyor; that runs along the racks' ends and
 * turns each pallet off into an aisle's infeed, where its crane stores it. An emptied truck drives
 * off and comes back full. With nothing to store, the cranes rearrange pallets in their aisle.
 *
 * Stored pallets are drawn instanced (one draw per material for the whole store); only the
 * pallets on the move are real models.
 */
const RD = 1.0; // rack depth (a pallet 1.0 deep across the beams)
const AW = 1.7; // crane aisle
const GAP = 0.25; // between back-to-back racks
const CH = 0.65; // pallet conveyor height (the crane's lift carriage reaches down to it)
const BH = 0.75; // box conveyor height (at the front; as station.conveyorHeight)
const BW = 0.7; // and width
const PLACE_OFF = 2.385; // pallet place ↔ the lane between the two columns
const CARTONS = 6;
const TRUCKLOAD = 10; // pallets in a trailer
const T_PITCH = 1.3; // their spacing along it

/**
 * The layout of the AS/RS hall (layout.js uses it for the walls, asrs.js for everything else).
 * rackX0 / rackX1: where the rack hall's racks start and end, so the AS/RS racks line up with them;
 * shared: which of its walls it shares with the rack hall ('maxZ' when it is on the rack hall's -Z
 * side, 'minZ' on its +Z side). Everything is laid out from the outer wall toward the shared one.
 */
export function asrsGeometry({ x0, x1, xProd = x1, z0, z1, rackX0, rackX1, aisles, levels = 7, shared = 'maxZ' }) {
  const u = shared === 'maxZ' ? 1 : -1; // from the outer wall toward the shared wall
  const zOut = u > 0 ? z0 : z1, zSh = u > 0 ? z1 : z0;
  // as many aisles as fit the hall's width (a 1.5 m gangway at each wall)
  aisles ??= Math.max(1, Math.floor((z1 - z0 - 3 + GAP) / (2 * RD + AW + GAP)));
  const levelY = Array.from({ length: levels }, (_, l) => 0.6 + 1.0 * l); // beam tops
  const block = aisles * (2 * RD + AW) + (aisles - 1) * GAP;
  const m = (z1 - z0 - block) / 2;
  const aisleZ = Array.from({ length: aisles }, (_, k) => z0 + m + RD + AW / 2 + k * (2 * RD + AW + GAP));
  const lineOff = AW / 2 + RD / 2;
  const nBays = Math.round((rackX1 - rackX0) / 1.45);
  const xB = x0 + 0.6; // conveyor B, on the -X wall
  const xA = xB + 6.6; // conveyor A, down the middle
  const f = -u; // the front's layout: from conveyor C on the shared wall toward the outer wall
  const zC = zSh + 0.6 * f; // conveyor C, along the wall shared with the production hall
  const lane = xA + 1.19; // between the two columns of pallet places
  const pdX2 = rackX1 + 0.95; // the cranes' drop-off point at the back
  const xI = pdX2 + 2.6; // the inbound conveyor, along the racks' back ends
  return {
    x0, x1, z0, z1, u, f, zOut, zSh, aisles, levels, levelY, aisleZ, lineOff, nBays,
    xR0: rackX0, xR1: rackX1, bay: (rackX1 - rackX0) / nBays,
    pdX: rackX0 - 0.95, xB, xA, zC, lane, pdX2, xI,
    xCEnd: xProd + 4.0, // C: along the production hall (xProd: where it ends) and a little on
    zBEnd: zOut - 0.3 * f, // B: from wall to wall
    zAEnd: zC + 10.6 * f,
    inOff: -u * lineOff, // the aisles' infeeds: on the outer wall's side of the aisle
    deskRows: [0, 1, 2, 3].map((r) => zC + (1.9 + r * 2.4) * f),
    deskX: [xA - 3.0, xA + 3.0],
    opOff: 1.55, // the operators (and their trolleys) from A, toward the desk racks
    placeX: [lane - PLACE_OFF, lane + PLACE_OFF],
    placeZ: [0, 1, 2, 3].map((r) => zOut - (3.5 + r * 2.2) * f),
    cartX: [xA + 5.2, xA + 7.0], // the 6 carton racks at C's end
    cartZ: [0, 1, 2].map((r) => zC + (2.0 + r * 2.0) * f),
    // 3 work tables between B and the pallet places, an operator sitting at each
    tableX: xB + 2.4,
    tableZ: [0, 1, 2].map((r) => zOut - (3.5 + r * 2.2) * f),
    dockZ: [zSh - 2.6 * u], // the dock door (one truck), near the shared wall
    // the dock conveyor: from just behind the trailer's rear (environment.js backs it up to
    // x1 - 0.6), at its floor's height, sloping down to the inbound conveyor
    dockX: [x1 - 1.25, x1 - 4.5],
    trailerFloor: 1.25,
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
   * geo: asrsGeometry(); models: { pallet, deskRack, cartRack, trolley, forklift, conveyor }; docks: the truck at the dock door
   * (environment.js).
   */
  constructor({ scene, geo, models, docks, renderer, fill = 0.55 }) {
    this.g = geo;
    this.scene = scene;
    this.renderer = renderer;
    this.palletModel = models.pallet;
    this.conveyorModel = models.conveyor; // the box conveyors' segments (as elsewhere)
    this.root = new THREE.Group();
    this.root.name = 'AS/RS';
    scene.add(this.root);
    this.stats = { stored: 0, stored2: 0, moved: 0, unloaded: 0, trucks: 0 };
    this.time = 0;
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
    this._buildDesks(models.deskRack, models.trolley);
    this._buildPlaces();
    this._buildCartRacks(models.cartRack);
    this._pusher(models.trolley, { vest: 0x2fa84f, shirt: 0x6b4a2d, helmet: 0xff7a00 }, geo.cartX[1] + 1.5, geo.cartZ[0], geo.f > 0 ? 0 : Math.PI);
    this._buildTables();
    this._buildForklift(models.forklift);
    this._buildSigns();
    this._initDocks(docks);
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
      const r0 = g.pdX - 1.9, r1 = g.pdX2 + 1.9;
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

  /**
   * A box conveyor from a to b (along the floor), like those in the rack hall and the production
   * hall: tiled 2 m segments of their model (local +Z along the flow), stretched a little to fit.
   */
  _belt(a, b) {
    const model = this.conveyorModel;
    if (!model) return;
    const d = new THREE.Vector3().subVectors(b, a);
    const L = d.length();
    const n = Math.max(1, Math.round(L / 2));
    const g = new THREE.Group();
    g.position.set(a.x, 0, a.z);
    g.rotation.y = Math.atan2(d.x, d.z);
    g.scale.z = L / (2 * n);
    for (let i = 0; i < n; i++) {
      const seg = model.clone();
      seg.position.z = i * 2;
      g.add(seg);
    }
    this.root.add(g);
  }

  /** A conveyor sloping from a down to b (along X or Z): frame, rollers and legs to the floor. */
  _slopeVis(a, b, width) {
    const d = new THREE.Vector3().subVectors(b, a);
    const L = d.length();
    const g = new THREE.Group();
    g.position.copy(a).add(b).multiplyScalar(0.5);
    g.rotation.y = Math.atan2(d.x, d.z) - Math.PI / 2; // local +X along a → b
    const pitch = Math.atan2(-d.y, Math.hypot(d.x, d.z));
    const bed = new THREE.Group();
    bed.rotation.z = -pitch;
    g.add(bed);
    const box = (w, h, dd, x, y, z, m, parent) => {
      const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, dd), m);
      o.position.set(x, y, z);
      o.castShadow = true;
      parent.add(o);
    };
    for (const s of [-1, 1]) box(L, 0.12, 0.05, 0, -0.06, s * (width / 2), this.mats.frame, bed);
    const rg = [];
    for (let t = -L / 2; t <= L / 2; t += 0.14) {
      rg.push(new THREE.CylinderGeometry(0.03, 0.03, width - 0.06, 8).rotateX(Math.PI / 2).translate(t, -0.03, 0));
    }
    const rm = new THREE.Mesh(mergeGeometries(rg), this.mats.roller);
    rm.receiveShadow = true;
    bed.add(rm);
    for (let t = -L / 2 + 0.2; t <= L / 2; t += 1.4) {
      const top = g.position.y + Math.tan(pitch) * -t - 0.1;
      for (const s of [-1, 1]) box(0.06, top, 0.06, t, -g.position.y + top / 2, s * (width / 2), this.mats.dark, g);
    }
    this.root.add(g);
  }

  /** A straight conveyor's looks from a to b (centres of its ends), width w. */
  _seg(a, b, w, frame, rollers, legs) {
    const d = new THREE.Vector3().subVectors(b, a).normalize().multiplyScalar(0.6 - w / 2);
    this._convVis(a.clone().add(d), b.clone().sub(d), w, frame, rollers, legs);
  }

  _buildConveyors() {
    const g = this.g;
    const V = (x, z) => new THREE.Vector3(x, CH, z);
    const frame = [], rollers = [], legs = [];
    const zi = (az) => az + g.inOff;
    // the front (static, for boxes): C along the production hall's wall, B down the -X wall and A
    // down the middle; three separate conveyors, with a gap between them (B runs on a little into
    // the production hall, through an opening in the wall)
    const B = (x, z) => new THREE.Vector3(x, BH, z);
    const cIn = g.zC + (BW / 2) * g.f; // C's inner edge
    const GAP_C = 1.2;
    this.boxLines = [
      [B(g.xB + BW / 2 + GAP_C, g.zC), B(g.xCEnd, g.zC)],
      [B(g.xB, g.zSh - 3.0 * g.f), B(g.xB, g.zBEnd)], // B: on into the production hall, past C's start
      [B(g.xA, cIn + GAP_C * g.f), B(g.xA, g.zAEnd)],
    ];
    for (const [a, b] of this.boxLines) this._belt(a, b);
    // the back: the inbound conveyor from the forklift along the racks' ends, an infeed per aisle
    this.backC = g.aisleZ.map((az) => {
      this._seg(V(g.xI, zi(az)), V(g.pdX2 - 0.6, zi(az)), 1.05, frame, rollers, legs);
      return new Conveyor([V(g.xI, zi(az)), V(g.pdX2, zi(az))], { yaws: [0] });
    });
    const zD = g.dockZ[0];
    const ip = [
      new THREE.Vector3(g.dockX[0], g.trailerFloor, zD), V(g.dockX[1], zD), V(g.xI, zD), V(g.xI, zi(g.u > 0 ? g.aisleZ[0] : g.aisleZ[g.aisles - 1])), // to the furthest aisle
    ];
    this.inbound = new Conveyor(ip, { yaws: [Math.PI / 2, Math.PI / 2, 0] });
    this._slopeVis(ip[0], ip[1], 1.05);
    this._seg(ip[1], ip[2], 1.05, frame, rollers, legs);
    this._seg(ip[2], ip[3], 1.3, frame, rollers, legs);
    this.backS = g.aisleZ.map((az) => this.inbound.sOf(V(g.xI, zi(az))));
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
    this._floorText('B', g.xB + 1.1, (g.zC + g.zBEnd) / 2, 2.4, -Math.PI / 2);
    const read = g.f > 0 ? 0 : Math.PI; // read from inside
    this._floorText('C', g.xA + 9, g.zC + g.f, 2.4, read);
    this._floorText('A', g.xA, g.zAEnd + 0.9 * g.f, 2.4, read);
    this._floorText('INBOUND', g.xI - 1.2, (g.dockZ[0] + g.zOut) / 2, 3.0, Math.PI / 2);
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
      root.position.set(g.pdX2, 0, az);
      this.root.add(root);
      return { k, root, car, tines, mids, beacon, x: g.pdX2, y: CH + 0.18, fork: 0, seq: new Seq(), load: null, state: 'Idle', jobs: 0, rest: 100 + k * 150 };
    });
  }

  /** 8 desk racks, 4 each side of A, their shelves toward it, with items on them. */
  _buildDesks(model, trolley) {
    const g = this.g;
    const places = model ? shelfPlaces(model) : [];
    const fill = new THREE.MeshBasicMaterial({ color: 0x8fb7ff, transparent: true, opacity: 0.3, depthWrite: false });
    const edge = new THREE.MeshBasicMaterial({ color: 0x4f7fd6 });
    const itemGeo = new THREE.BoxGeometry(...ITEM);
    let n = 0;
    for (const z of g.deskRows) {
      g.deskX.forEach((x, side) => {
        const face = side === 0 ? 1 : -1; // toward A
        this._floorRect(x, z, 1.3, 1.35, fill, edge);
        this._floorText(`DESK ${++n}`, x - face * 0.95, z, 1.1, Math.PI / 2, '#8fb7ff');
        if (!model) return;
        const obj = model.clone();
        obj.position.set(x, 0, z);
        obj.rotation.y = -face * (Math.PI / 2); // -π/2: shelves toward +X
        this.root.add(obj);
        for (const pl of places) {
          if (Math.random() < 0.35) continue;
          const item = new THREE.Mesh(itemGeo, this.cardMat);
          item.castShadow = true;
          item.position.copy(pl.pos);
          item.rotation.set(pl.rx, 0, pl.rz);
          obj.add(item);
        }
      });
    }
    // an operator on each side, between the desk racks and A, pushing a trolley of cartons
    const colors = [
      { vest: 0xff7a00, shirt: 0x2d4f8a, helmet: 0xffffff },
      { vest: 0xd8ff1f, shirt: 0x6b2d2d, helmet: 0x1e6fff },
    ];
    const yaw = g.f > 0 ? 0 : Math.PI; // along A, away from C
    g.deskX.forEach((x, side) => {
      const face = side === 0 ? 1 : -1;
      this._pusher(trolley, colors[side], g.xA - face * g.opOff, g.deskRows[1], yaw);
    });
  }

  /**
   * An operator pushing a trolley of cartons (both standing still): the operator at (x, z) facing
   * yaw, hands on the handle, the trolley ahead.
   */
  _pusher(trolley, colors, x, z, yaw) {
    const op = buildFigure(colors);
    op.root.position.set(x, 0, z);
    op.root.rotation.y = yaw;
    op.hips.position.y = 0.91;
    op.hips.rotation.x = 0.12; // leaning into it
    op.legs.forEach(({ hip, knee }, i) => {
      hip.rotation.x = i ? 0.15 : -0.4; // mid-stride
      knee.rotation.x = i ? 0.05 : 0.35;
    });
    op.arms.forEach(({ sh, fore }, i) => {
      sh.rotation.x = -1.05;
      sh.rotation.z = (i ? 1 : -1) * 0.05;
      fore.rotation.x = -0.35;
    });
    this.root.add(op.root);
    if (!trolley) return;
    const t = trolley.clone();
    const ahead = 0.95; // operator → trolley centre (its handle, local -Z, toward the operator)
    t.position.set(x + Math.sin(yaw) * ahead, 0, z + Math.cos(yaw) * ahead);
    t.rotation.y = yaw;
    this.root.add(t);
    const carton = this.cartonSlots[0]?.model;
    if (!carton) return;
    for (const y of [0.26, 0.86]) {
      for (const dz of [-0.25, 0.25]) {
        const c = carton.clone();
        c.position.set(0, y, dz);
        c.quaternion.identity();
        t.add(c);
      }
    }
  }

  /** The 8 pallet places beyond A's end, each with a pallet (some cartons already taken). */
  _buildPlaces() {
    const g = this.g;
    const fill = new THREE.MeshBasicMaterial({ color: 0x5fc46a, transparent: true, opacity: 0.35, depthWrite: false });
    const edge = new THREE.MeshBasicMaterial({ color: 0x2f9a3e });
    let n = 0;
    g.placeX.forEach((x, col) => {
      g.placeZ.forEach((z) => {
        this._floorRect(x, z, 1.3, 1.5, fill, edge);
        this._floorText(`P${++n}`, x + (col ? 1.05 : -1.05), z, 0.9, Math.PI / 2, '#2f9a3e');
        const p = this._makePallet(2 + Math.floor(Math.random() * 5));
        p.position.set(x, 0, z);
        p.rotation.set(0, Math.PI / 2, 0);
        this.root.attach(p);
      });
    });
    // and boxes standing on the box conveyors
    const carton = this.cartonSlots[0]?.model;
    if (carton) {
      for (const [a, b] of this.boxLines) {
        const d = new THREE.Vector3().subVectors(b, a);
        const L = d.length();
        d.normalize();
        for (let s = 1.2; s < L - 0.6; s += 1.5 + Math.random() * 1.6) {
          const c = carton.clone();
          c.position.copy(a).addScaledVector(d, s);
          c.rotation.set(0, Math.atan2(d.x, d.z), 0);
          this.root.add(c);
        }
      }
    }
  }


  /** 3 work tables between B and the pallet places, with an operator sitting at each, facing B. */
  _buildTables() {
    const g = this.g;
    const top = new THREE.MeshStandardMaterial({ color: 0xd8c3a0, roughness: 0.7 });
    const steel = this.mats.frame;
    const seat = new THREE.MeshStandardMaterial({ color: 0x2b3a55, roughness: 0.6 });
    const add = (w, h, d, x, y, z, m, parent) => {
      const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
      o.position.set(x, y, z);
      o.castShadow = true;
      o.receiveShadow = true;
      parent.add(o);
      return o;
    };
    const colors = [
      { vest: 0x2fa84f, shirt: 0x34495e, helmet: 0xffffff },
      { vest: 0xff7a00, shirt: 0x5a3d7a, helmet: 0xffd21f },
      { vest: 0xd8ff1f, shirt: 0x2d4f8a, helmet: 0x1e6fff },
    ];
    const carton = this.cartonSlots[0]?.model;
    g.tableZ.forEach((z, i) => {
      // the table: local +Z toward the operator (who sits on its +X side, facing -X, toward B)
      const t = new THREE.Group();
      t.position.set(g.tableX, 0, z);
      t.rotation.y = Math.PI / 2;
      this.root.add(t);
      add(1.6, 0.04, 0.8, 0, 0.76, 0, top, t);
      for (const sx of [-0.75, 0.75]) for (const sz of [-0.35, 0.35]) add(0.05, 0.74, 0.05, sx, 0.37, sz, steel, t);
      if (carton) {
        const c = carton.clone();
        c.position.set(-0.45, 0.78, -0.1);
        c.quaternion.identity();
        t.add(c);
      }
      // the chair
      add(0.46, 0.05, 0.46, 0, 0.47, 0.75, seat, t);
      add(0.46, 0.45, 0.05, 0, 0.72, 0.98, seat, t);
      add(0.05, 0.45, 0.05, 0, 0.23, 0.75, steel, t);
      // the operator, sitting: thighs forward, shins down, hands on the table
      const op = buildFigure(colors[i % colors.length]);
      op.root.position.set(0, 0, 0.72);
      op.root.rotation.y = Math.PI; // facing the table (local -Z)
      op.hips.position.y = 0.55;
      op.legs.forEach(({ hip, knee }) => {
        hip.rotation.x = -Math.PI / 2;
        knee.rotation.x = Math.PI / 2;
      });
      op.arms.forEach(({ sh, fore }, k) => {
        sh.rotation.x = -0.75 - k * 0.15;
        sh.rotation.z = (k ? 1 : -1) * 0.12;
        fore.rotation.x = -0.8;
      });
      t.add(op.root);
    });
  }

  /** A forklift parked in the lane between the pallet places, its forks down. */
  _buildForklift(model) {
    if (!model) return;
    const g = this.g;
    const f = model.clone();
    f.position.set(g.lane, 0, (g.placeZ[1] + g.placeZ[2]) / 2);
    f.rotation.y = g.f > 0 ? Math.PI : 0; // toward C
    this.root.add(f);
  }

  /** 6 carton racks at C's end, beside the desk racks, with cartons on their shelves. */
  _buildCartRacks(model) {
    const g = this.g;
    const fill = new THREE.MeshBasicMaterial({ color: 0xffd21f, transparent: true, opacity: 0.3, depthWrite: false });
    const edge = new THREE.MeshBasicMaterial({ color: 0xe0b000 });
    const size = model ? new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3()) : new THREE.Vector3(1, 1.8, 1.2);
    const carton = this.cartonSlots[0]?.model;
    for (const x of g.cartX) {
      for (const z of g.cartZ) {
        this._floorRect(x, z, size.x + 0.2, size.z + 0.2, fill, edge);
        if (!model) continue;
        const r = model.clone();
        r.position.set(x, 0, z);
        this.root.add(r);
        if (!carton) continue;
        for (const y of RACK_DIM.levels) {
          for (const sz of [-1, 1]) {
            if (Math.random() < 0.3) continue;
            const c = carton.clone();
            c.position.set(0, y, sz * RACK_DIM.slotZ);
            c.quaternion.identity();
            r.add(c);
          }
        }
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

  // ---------------------------------------------------------------- the truck
  /** The truck at the back. */
  _initDocks(docks) {
    this.docks = (docks ?? []).map((d, i) => {
      const dock = { ...d, n: i + 1, pallets: [], state: 'docked', t: 0 };
      this._fillTruck(dock);
      return dock;
    });
  }

  /** A truckload of pallets with cartons in the trailer, from its rear (local x = 0) forward. */
  _fillTruck(dock) {
    for (let i = 0; i < TRUCKLOAD; i++) {
      const p = this._makePallet();
      dock.truck.add(p);
      p.position.set(-(0.75 + i * T_PITCH), dock.floor, 0);
      p.rotation.set(0, -Math.PI / 2, 0);
      dock.pallets.push(p);
    }
  }

  /**
   * The trailer's moving floor pushes its pallets toward the rear, and the rear one out onto the
   * dock conveyor (while the store has room); an emptied truck drives off and comes back full.
   */
  _docksUpdate(dt) {
    const OUT = 0.65; // the rear pallet's centre past the trailer's rear: on the dock conveyor
    const full = this.stats.stored + this._inbound() >= this.slots.length - 6;
    for (const d of this.docks) {
      if (d.state === 'docked') {
        const front = d.pallets[0];
        if (!front) {
          d.state = 'leaving';
          d.t = 0;
          continue;
        }
        if (front.position.x < OUT) {
          const s = Math.min(OUT - front.position.x, 0.45 * dt);
          for (const p of d.pallets) p.position.x += s;
          d.moving = true;
        } else if (!full && this.inbound.canMerge(0)) {
          d.pallets.shift();
          this.scene.attach(front);
          this.inbound.add(front, 0, { dest: this._pickAisle() });
          this.stats.unloaded++;
        } else d.moving = false;
        continue;
      }
      d.t += dt;
      const k = Math.min(1, d.t / 9);
      const e = k * k * (3 - 2 * k);
      if (d.state === 'leaving') {
        d.truck.position.x = d.rearX + 28 * e;
        if (k >= 1) (d.state = 'away'), (d.t = 0), this._fillTruck(d);
      } else if (d.state === 'away') {
        if (d.t > 6) (d.state = 'arriving'), (d.t = 0);
      } else if (d.state === 'arriving') {
        d.truck.position.x = d.rearX + 28 * (1 - e);
        if (k >= 1) {
          d.state = 'docked';
          this.stats.trucks++;
        }
      }
    }
  }

  /** Pallets on their way into the store. */
  _inbound() {
    return this.inbound.count + this.backC.reduce((n, c) => n + c.count, 0);
  }

  /** The aisle a pallet coming in is stored in: the most free locations, least queued. */
  _pickAisle() {
    let best = -Infinity, k = 0;
    this.g.aisleZ.forEach((_, a) => {
      const free = this.slots.filter((s) => s.aisle === a && !s.occ && !s.res).length;
      const queued = this.backC[a].count + this.inbound.items.filter((it) => it.dest === a).length;
      const score = free - queued * 40;
      if (score > best) (best = score), (k = a);
    });
    return k;
  }

  // ---------------------------------------------------------------- cranes
  label(s) {
    return `${s.aisle + 1}-${String(s.i + 1).padStart(2, '0')}-${s.l + 1}${s.side < 0 ? 'L' : 'R'}`;
  }

  _craneIdle(c) {
    const g = this.g;
    const sp = { x: 2.8, y: 0.9 };
    const fk = { fork: 0.7 };
    const say = (t) => (c.state = t);
    const free = this.slots.filter((s) => s.aisle === c.k && !s.occ && !s.res);
    // store a pallet from the trucks, near the back
    const p = this.backC[c.k].head();
    if (p && free.length) {
      free.sort((a, b) => b.x - a.x + (a.l - b.l) * 0.3);
      const s = free[Math.floor(Math.random() * Math.min(10, free.length))];
      s.res = true;
      c.jobs++;
      c.seq.push(
        tween(c, { x: g.pdX2, y: CH + 0.06 }, sp, 'Going to the infeed', say),
        tween(c, { fork: g.inOff }, fk, 'Taking the pallet', say),
        { fn: () => { this.backC[c.k].remove(p); c.load = p; } },
        tween(c, { y: CH + 0.18 }, { y: 0.3 }),
        tween(c, { fork: 0 }, fk),
        tween(c, { x: s.x, y: s.y + 0.18 }, sp, `Storing in ${this.label(s)}`, say),
        tween(c, { fork: s.side * g.lineOff }, fk),
        tween(c, { y: s.y + 0.06 }, { y: 0.3 }),
        { fn: () => { c.load = null; s.res = false; this._show(s, true); p.removeFromParent(); this.stats.stored2++; } },
        tween(c, { fork: 0 }, fk, 'Idle', say),
      );
      return;
    }
    // nothing to store: now and then move a pallet to another location in the aisle
    if ((c.rest -= 1) > 0) return;
    c.rest = 200 + Math.floor(Math.random() * 600); // frames
    const occ = this.slots.filter((s) => s.aisle === c.k && s.occ && !s.res);
    if (!occ.length || !free.length) return;
    const s = occ[Math.floor(Math.random() * occ.length)];
    const t = free[Math.floor(Math.random() * free.length)];
    s.res = t.res = true;
    c.jobs++;
    c.seq.push(
      tween(c, { x: s.x, y: s.y + 0.06 }, sp, `Rearranging: ${this.label(s)}`, say),
      tween(c, { fork: s.side * g.lineOff }, fk),
      {
        fn: () => {
          const o = this._makePallet(s.empty ? 0 : CARTONS);
          o.position.set(s.x, s.y, s.z);
          t.empty = s.empty;
          this._show(s, false);
          c.load = o;
        },
      },
      tween(c, { y: s.y + 0.18 }, { y: 0.3 }),
      tween(c, { fork: 0 }, fk),
      tween(c, { x: t.x, y: t.y + 0.18 }, sp, `Rearranging: ${this.label(s)} → ${this.label(t)}`, say),
      tween(c, { fork: t.side * g.lineOff }, fk),
      tween(c, { y: t.y + 0.06 }, { y: 0.3 }),
      { fn: () => { const o = c.load; c.load = null; s.res = t.res = false; this._show(t, true, t.empty); o.removeFromParent(); this.stats.moved++; } },
      tween(c, { fork: 0 }, fk, 'Idle', say),
    );
  }

  // ---------------------------------------------------------------- per frame
  update(dt) {
    this.time += dt;
    // the inbound conveyor turns each pallet off into its aisle's infeed
    for (const it of [...this.inbound.items]) {
      if (it.stop == null) it.stop = this.backS[it.dest];
      if (this.inbound.atStop(it) && this.backC[it.dest].canAccept()) {
        this.inbound.remove(it.p);
        this.backC[it.dest].add(it.p);
      }
    }
    this.inbound.update(dt);
    for (const c of this.backC) c.update(dt);
    this._docksUpdate(dt);

    for (const c of this.cranes) {
      if (!c.seq.busy) this._craneIdle(c);
      c.seq.update(dt);
      c.root.position.x = c.x;
      c.car.position.y = c.y;
      for (const t of c.tines) t.position.z = c.fork;
      for (const m of c.mids) m.position.z = c.fork / 2;
      if (c.load) c.load.position.set(c.x, c.y - 0.06, this.g.aisleZ[c.k] + c.fork);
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
    const word = { leaving: 'leaving', away: 'no truck', arriving: 'arriving' };
    const trucks = this.docks.map((d) => `${d.state === 'docked' ? `${d.pallets.length} pallets` : word[d.state]}`).join(' · ');
    return `
      <div class="kv">
        <span>Stock</span><span>${st} / ${n} pallets
          <div class="bar"><i style="width:${Math.round((st / n) * 100)}%"></i></div></span>
        ${this.cranes.map((c) => `<span>SRM ${c.k + 1}</span><span>${esc(c.state)}</span>`).join('')}
        <span>Trucks</span><span>${trucks || '—'}</span>
        <span>Inbound</span><span>${this._inbound()} pallets on the conveyors</span>
        <span>Total</span><span>${this.stats.trucks} trucks · ${this.stats.unloaded} pallets unloaded · ${this.stats.stored2} stored · ${this.stats.moved} rearranged</span>
      </div>`;
  }
}
