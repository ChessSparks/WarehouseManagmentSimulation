import * as THREE from 'three';

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const HIP_STAND = 0.93;
const HIP_SIT = 0.5;
/** Hand trolley (blender TROLLEY_SHELVES / TROLLEY_L): 2 cartons per shelf, top shelf first. */
const TROLLEY_SLOTS = [0.84, 0.24].flatMap((y) => [new THREE.Vector3(0, y, 0.245), new THREE.Vector3(0, y, -0.245)]);
const HANDLE = 1.15; // operator → trolley centre while pushing
const PIVOT = 0.6; // operator → turning point of operator + trolley
const BELT_H = 0.75; // belt top of the conveyor segment (station.conveyorHeight)

/** Speech bubble shown above an operator, e.g. "Commissioning". */
function speechBubble(text) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 176;
  const g = c.getContext('2d');
  const r = 36, w = 496, h = 124, x = 8, y = 8;
  g.fillStyle = '#ffffff';
  g.strokeStyle = '#1e6fff';
  g.lineWidth = 8;
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.lineTo(276, y + h);
  g.lineTo(256, 168); // tail
  g.lineTo(236, y + h);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
  g.fill();
  g.stroke();
  g.fillStyle = '#14203a';
  g.font = 'bold 64px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 256, y + h / 2 + 2);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  sprite.scale.set(1.45, 0.5, 1);
  sprite.renderOrder = 20;
  return sprite;
}

let bubbleMat = null;
/** Translucent bubble-wrap material (small air cushions drawn on a canvas). */
function bubble() {
  if (bubbleMat) return bubbleMat;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(220,235,255,0.55)';
  g.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const cx = x * 16 + (y % 2 ? 8 : 0) + 4, cy = y * 16 + 8;
      const grd = g.createRadialGradient(cx - 2, cy - 2, 1, cx, cy, 7);
      grd.addColorStop(0, 'rgba(255,255,255,0.95)');
      grd.addColorStop(1, 'rgba(170,200,235,0.35)');
      g.fillStyle = grd;
      g.beginPath();
      g.arc(cx, cy, 6, 0, Math.PI * 2);
      g.fill();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 2);
  tex.colorSpace = THREE.SRGBColorSpace;
  bubbleMat = new THREE.MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.15, metalness: 0, depthWrite: false });
  return bubbleMat;
}

/**
 * Jointed worker figure (about 1.78 m), facing +Z: hips > torso / neck / head / arms,
 * hips > thighs > shins. Work clothes: a high-visibility vest with reflective stripes over a
 * shirt, trousers with reflective bands, gloves, safety boots and a safety helmet.
 * Joints (used by the animations): shoulders 0.52 above the hips, elbows 0.3 below the
 * shoulders, hands 0.28 below the elbows; hips 0.03 below, knees 0.44 below the hip joints,
 * ankles 0.44 below the knees. colors: { vest, shirt, helmet, skin?, hair?, trousers? }
 */
const figureMats = new Map();
export function buildFigure(colors) {
  const m = (color, rough = 0.7, metal = 0) => {
    const k = `${color}/${rough}/${metal}`;
    if (!figureMats.has(k)) figureMats.set(k, new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal }));
    return figureMats.get(k);
  };
  const skin = m(colors.skin ?? 0xd9a47e, 0.6), trousers = m(colors.trousers ?? 0x2a3446, 0.85), vest = m(colors.vest, 0.55);
  const shirt = m(colors.shirt, 0.8), reflect = m(0xe8ecef, 0.25, 0.35), boot = m(0x1a1b1e, 0.6), sole = m(0x101012, 0.9);
  const helmet = m(colors.helmet, 0.3), hair = m(colors.hair ?? 0x3b2a1e, 0.9), glove = m(0x4a4f57, 0.8);
  const dark = m(0x1c1c22, 0.4), belt = m(0x18191c, 0.5), buckle = m(0xb8bcc2, 0.3, 0.8);
  const mesh = (geo, mat, x, y, z, parent) => {
    const o = new THREE.Mesh(geo, mat);
    o.position.set(x, y, z);
    o.castShadow = true;
    parent.add(o);
    return o;
  };
  // a lathe (round) body part from [radius, height] points, flattened front to back
  const lathe = (pts, mat, y, parent, depth = 0.7) => {
    const g = new THREE.LatheGeometry(pts.map(([r, h]) => new THREE.Vector2(r, h)), 24);
    const o = mesh(g, mat, 0, y, 0, parent);
    o.scale.z = depth;
    return o;
  };
  const root = new THREE.Group();
  const hips = new THREE.Group();
  root.add(hips);

  // pelvis and belt
  lathe([[0.001, -0.09], [0.13, -0.085], [0.165, -0.03], [0.17, 0.05], [0.001, 0.06]], trousers, 0, hips, 0.72);
  lathe([[0.172, 0], [0.172, 0.045]], belt, 0.035, hips, 0.73);
  mesh(new THREE.BoxGeometry(0.06, 0.04, 0.02), buckle, 0, 0.057, 0.128, hips);
  // torso: shirt, with the vest over it from the waist to the chest
  lathe([[0.15, 0], [0.16, 0.12], [0.185, 0.3], [0.19, 0.42], [0.15, 0.5], [0.06, 0.54], [0.001, 0.545]], shirt, 0.06, hips, 0.66);
  lathe([[0.158, 0], [0.168, 0.12], [0.194, 0.3], [0.198, 0.4], [0.17, 0.46], [0.1, 0.48]], vest, 0.065, hips, 0.69);
  for (const y of [0.15, 0.26]) lathe([[0.172 + y * 0.09, 0], [0.174 + y * 0.09, 0.032]], reflect, 0.065 + y, hips, 0.7);
  for (const sx of [-1, 1]) mesh(new THREE.BoxGeometry(0.03, 0.2, 0.01), reflect, sx * 0.08, 0.43, 0.125, hips).rotation.z = sx * 0.12; // braces
  // neck and head
  mesh(new THREE.CylinderGeometry(0.048, 0.055, 0.1, 14), skin, 0, 0.62, 0.005, hips);
  const head = new THREE.Group();
  head.position.set(0, 0.745, 0.012);
  hips.add(head);
  mesh(new THREE.SphereGeometry(0.098, 24, 18), skin, 0, 0, 0, head).scale.set(0.9, 1.1, 0.98);
  mesh(new THREE.SphereGeometry(0.07, 16, 12), skin, 0, -0.06, 0.025, head).scale.set(1, 0.7, 1); // jaw
  // hair: a cap tilted back so the forehead stays free, and the back of the head
  const cap = mesh(new THREE.SphereGeometry(0.101, 24, 12, 0, Math.PI * 2, 0, Math.PI * 0.42), hair, 0, 0.012, -0.008, head);
  cap.scale.set(0.93, 1.08, 1);
  cap.rotation.x = -0.45;
  mesh(new THREE.SphereGeometry(0.095, 20, 12, Math.PI * 0.6, Math.PI * 0.8, Math.PI * 0.3, Math.PI * 0.4), hair, 0, -0.005, -0.006, head).scale.set(0.94, 1.08, 1);
  mesh(new THREE.ConeGeometry(0.016, 0.04, 8).rotateX(Math.PI / 2), skin, 0, -0.012, 0.1, head); // nose
  for (const sx of [-1, 1]) {
    mesh(new THREE.SphereGeometry(0.012, 10, 8), dark, sx * 0.034, 0.016, 0.084, head); // eyes
    mesh(new THREE.BoxGeometry(0.032, 0.006, 0.01), hair, sx * 0.035, 0.042, 0.088, head).rotation.z = -sx * 0.12; // brows
    mesh(new THREE.SphereGeometry(0.022, 10, 8), skin, sx * 0.09, 0.0, 0, head).scale.set(0.45, 1, 0.8); // ears
  }
  mesh(new THREE.BoxGeometry(0.04, 0.006, 0.01), m(0x9a5a4a, 0.6), 0, -0.05, 0.088, head); // mouth
  // safety helmet with brim and ridge
  const hat = mesh(new THREE.SphereGeometry(0.118, 28, 14, 0, Math.PI * 2, 0, Math.PI / 2), helmet, 0, 0.035, -0.005, head);
  hat.scale.set(1, 0.92, 1.1);
  mesh(new THREE.CylinderGeometry(0.128, 0.13, 0.012, 28), helmet, 0, 0.037, 0.005, head).scale.set(1, 1, 1.12);
  mesh(new THREE.BoxGeometry(0.1, 0.012, 0.05), helmet, 0, 0.037, 0.125, head); // peak
  mesh(new THREE.BoxGeometry(0.022, 0.03, 0.2), helmet, 0, 0.128, 0, head).scale.set(1, 1, 1.05); // ridge

  const arms = [-1, 1].map((sx) => {
    const sh = new THREE.Group();
    sh.position.set(sx * 0.215, 0.52, 0);
    hips.add(sh);
    mesh(new THREE.SphereGeometry(0.056, 16, 12), shirt, 0, -0.01, 0, sh); // shoulder
    mesh(new THREE.CapsuleGeometry(0.052, 0.22, 6, 14), shirt, 0, -0.15, 0, sh); // upper arm (sleeve)
    const fore = new THREE.Group();
    fore.position.set(0, -0.3, 0);
    sh.add(fore);
    mesh(new THREE.SphereGeometry(0.047, 12, 10), shirt, 0, 0, 0, fore); // elbow
    mesh(new THREE.CapsuleGeometry(0.042, 0.18, 6, 12), shirt, 0, -0.11, 0, fore).scale.set(1, 1, 0.92);
    mesh(new THREE.CylinderGeometry(0.044, 0.04, 0.04, 12), glove, 0, -0.215, 0, fore); // cuff
    const hand = mesh(new THREE.SphereGeometry(0.045, 14, 10), glove, 0, -0.27, 0.005, fore);
    hand.scale.set(0.78, 1.15, 0.6);
    mesh(new THREE.CapsuleGeometry(0.014, 0.03, 4, 8), glove, sx * -0.03, -0.25, 0.022, fore).rotation.z = sx * 0.6; // thumb
    return { sh, fore };
  });
  const legs = [-1, 1].map((sx) => {
    const hip = new THREE.Group();
    hip.position.set(sx * 0.095, -0.03, 0);
    hips.add(hip);
    mesh(new THREE.CapsuleGeometry(0.075, 0.3, 6, 14), trousers, 0, -0.21, 0, hip).scale.set(1, 1, 1.05); // thigh
    const knee = new THREE.Group();
    knee.position.set(0, -0.44, 0);
    hip.add(knee);
    mesh(new THREE.SphereGeometry(0.066, 12, 10), trousers, 0, 0, 0.004, knee);
    mesh(new THREE.CapsuleGeometry(0.06, 0.28, 6, 14), trousers, 0, -0.19, 0, knee); // shin
    mesh(new THREE.CylinderGeometry(0.066, 0.066, 0.03, 16), reflect, 0, -0.27, 0, knee); // reflective band
    // safety boot: shaft, rounded toe cap and sole
    mesh(new THREE.CylinderGeometry(0.062, 0.066, 0.1, 16), boot, 0, -0.39, 0, knee);
    const toe = mesh(new THREE.SphereGeometry(0.06, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), boot, 0, -0.43, 0.06, knee);
    toe.scale.set(0.95, 0.75, 1.5);
    mesh(new THREE.BoxGeometry(0.105, 0.025, 0.21), sole, 0, -0.432, 0.035, knee);
    return { hip, knee };
  });
  return { root, hips, arms, legs };
}

/**
 * Floor reservation between the operators, so that people and their trolleys never collide.
 * The floor is a 0.25 m grid. Before an errand (a trolley trip to a rack, or taking one carton
 * to the desk rack and the conveyor) an operator reserves every cell the errand sweeps: the
 * trolley's outline along the pushing path, the circle it swings through when it turns, where
 * it is parked, and the walking paths. All cells are taken at once and given back at the end,
 * so two operators can never wait for each other. Each operator's home (trolley and standing
 * place) stays reserved for them.
 */
export class Traffic {
  static CELL = 0.25;
  constructor() {
    this.owner = new Map();
  }
  static key(i, j) {
    return `${i},${j}`;
  }
  /** Shape builders: add the cells covered by a circle, a walk or a push to `set`. */
  static circle(set, p, r) {
    const c = Traffic.CELL;
    const rr = r; // cells whose centre is covered: shapes that share a cell really come that close
    for (let i = Math.floor((p.x - rr) / c); i <= Math.floor((p.x + rr) / c); i++) {
      for (let j = Math.floor((p.z - rr) / c); j <= Math.floor((p.z + rr) / c); j++) {
        if (Math.hypot((i + 0.5) * c - p.x, (j + 0.5) * c - p.z) <= rr) set.add(Traffic.key(i, j));
      }
    }
    return set;
  }
  static walk(set, pts, r = 0.4) {
    for (let k = 1; k < pts.length; k++) {
      const a = pts[k - 1], b = pts[k];
      const n = Math.max(1, Math.ceil(a.distanceTo(b) / 0.1));
      for (let t = 0; t <= n; t++) Traffic.circle(set, a.clone().lerp(b, t / n), r);
    }
    return set;
  }
  /**
   * Operator + trolley moved through the pivot points, starting with heading yaw0 (the way the
   * operator faces). reverse: pulled (the operator walks backwards ahead of the trolley).
   */
  static push(set, pts, yaw0, yawEnd, reverse = false) {
    let heading = yaw0;
    // operator + trolley at pivot q, facing h
    const unit = (q, h) => {
      const f = new THREE.Vector3(Math.sin(h), 0, Math.cos(h));
      Traffic.circle(set, q.clone().addScaledVector(f, -PIVOT), 0.4);
      Traffic.circle(set, q.clone().addScaledVector(f, HANDLE - PIVOT - 0.25), 0.4);
      Traffic.circle(set, q.clone().addScaledVector(f, HANDLE - PIVOT + 0.25), 0.4);
    };
    // the space swept while turning about the pivot from `heading` to h
    const sweep = (p, h) => {
      const d = Math.atan2(Math.sin(h - heading), Math.cos(h - heading));
      const n = Math.max(1, Math.ceil(Math.abs(d) / 0.1));
      for (let t = 0; t <= n; t++) unit(p, heading + (d * t) / n);
    };
    for (let k = 1; k < pts.length; k++) {
      const a = pts[k - 1], b = pts[k];
      const len = a.distanceTo(b);
      if (len < 1e-3) continue;
      const f = b.clone().sub(a).divideScalar(len);
      if (reverse) f.negate(); // facing
      const h = Math.atan2(f.x, f.z);
      sweep(a, h);
      heading = h;
      const n = Math.ceil(len / 0.1);
      for (let t = 0; t <= n; t++) unit(a.clone().lerp(b, t / n), h);
    }
    sweep(pts[pts.length - 1], yawEnd);
    return set;
  }
  /** Who (other than op) holds one of the cells? */
  blocker(op, set) {
    for (const k of set) {
      const o = this.owner.get(k);
      if (o && o !== op) return o;
    }
    return null;
  }
  acquire(op, set) {
    if (this.blocker(op, set)) return false;
    for (const k of set) this.owner.set(k, op);
    return true;
  }
  release(op, set) {
    for (const k of set) if (this.owner.get(k) === op && !op.homeCells.has(k)) this.owner.delete(k);
  }
}

/**
 * The long conveyor close to the wall behind the operators' backs. Both operators put their
 * commissioned cartons on it; it carries them (accumulating) to its far end, where they are
 * taken on into production.
 */
export class WallConveyor {
  /**
   * ship: cartons at the end leave after a moment (nobody takes them). With a taker (a CTU with
   * ready / take(mesh, centre, onHooked)), the front carton waits at the end until it is taken.
   * Otherwise they stay at the end for a robot to pick (front() / remove()).
   */
  constructor(model, { start, yaw, length }, speed = 0.45, { name = 'Production conveyor', ship = true } = {}) {
    this.root = new THREE.Group();
    this.root.name = name;
    this.root.position.copy(start);
    this.root.rotation.y = yaw; // local +Z (the segments' direction) = flow direction
    for (let z = 0; z < length - 1e-6; z += 2) {
      const seg = model.clone();
      seg.position.z = z;
      this.root.add(seg);
    }
    this.length = length;
    this.speed = speed;
    this.ship = ship;
    this.taker = null;
    this.items = []; // { mesh, s, t }, s along the flow
    this.shipped = 0;
    this.end = length - 0.3;
  }
  /** Is there room to put a carton down at s? */
  free(s) {
    return !this.items.some((it) => Math.abs(it.s - s) < 0.6);
  }
  put(mesh, s) {
    this.root.attach(mesh);
    mesh.position.set(0, BELT_H, s);
    mesh.rotation.set(0, Math.PI / 2, 0);
    this.items.push({ mesh, s, t: 0 });
  }
  /** The carton waiting at the end, if any. */
  front() {
    const it = this.items.reduce((a, b) => (!a || b.s > a.s ? b : a), null);
    return it && it.s >= this.end - 1e-4 ? it : null;
  }
  remove(it) {
    const i = this.items.indexOf(it);
    if (i >= 0) this.items.splice(i, 1);
  }
  update(dt) {
    let limit = this.end;
    for (const it of this.items.sort((a, b) => b.s - a.s)) {
      it.s = Math.min(limit, it.s + this.speed * dt);
      it.mesh.position.z = it.s;
      if (it.s >= this.end - 1e-6) it.t += dt;
      limit = it.s - 0.45;
    }
    const f = this.front();
    if (f && this.taker) {
      if (!f.leaving && this.taker.ready) {
        f.leaving = true;
        this.taker.take(f.mesh, this.root.localToWorld(new THREE.Vector3(0, BELT_H, f.s)), () => {
          this.remove(f);
          this.shipped++;
        });
      }
    } else if (this.ship) {
      for (const it of this.items.filter((i) => i.t > 1.5)) {
        it.mesh.removeFromParent();
        this.remove(it);
        this.shipped++;
      }
    }
  }
}

/**
 * Production operator (OP1, OP2 on the floor plan), working standing.
 *
 * Cycle: when an incoming rack holds cartons, the operator pushes the hand trolley along the
 * walkway to it, parks it out of the AMR's lane, takes up to four cartons one by one from the
 * rack and puts them on the trolley, then pushes it back. Then the operator takes the loaded
 * trolley round all four desk racks (DESK-4 to DESK-1), parks it beside each one and gives
 * every carton a layer of bubble wrap there (workTime / 3 s each, a "Commissioning" bubble
 * shows); the other operator follows the same round. Then they pull the trolley to the long
 * conveyor at the
 * wall behind their back, put the cartons on it and push the empty trolley home.
 * The AMR has right of way in its corridor:
 * operators wait at its edge.
 *
 * Actions: walk | push (walk with the trolley) | turn | uturn (turn with the trolley) | reach |
 *          wrap | until | call
 */
export class Operator {
  constructor(place, opts, prod, amr, parent, models, belt, traffic) {
    this.name = place.name;
    this.place = place;
    this.opts = opts;
    this.prod = prod;
    this.amr = amr;
    this.parent = parent;
    const fig = buildFigure(place.name === 'OP1'
      ? { vest: 0xff7a00, shirt: 0x2d4f8a, helmet: 0xffffff }
      : { vest: 0xd8ff1f, shirt: 0x6b2d2d, helmet: 0x1e6fff });
    Object.assign(this, fig);
    this.root.name = place.name;
    this.root.position.copy(place.stand);
    this.root.rotation.y = place.yaw;
    parent.add(this.root);

    this.speech = speechBubble('Commissioning');
    this.speech.position.set(0, 2.35, 0);
    this.speech.visible = false;
    this.root.add(this.speech);

    this.trolley = new THREE.Group();
    this.trolley.name = `${place.name} trolley`;
    this.trolley.add(models.trolley.clone());
    this.trolley.position.copy(place.trolleyHome);
    parent.add(this.trolley);
    this.onTrolley = TROLLEY_SLOTS.map(() => null);

    this.belt = belt;
    // floor reservation: home = trolley at home + standing place
    this.traffic = traffic;
    const T = place.trolleyHome;
    this.homeCells = new Set();
    Traffic.circle(this.homeCells, T.clone().setZ(T.z - 0.25), 0.4);
    Traffic.circle(this.homeCells, T.clone().setZ(T.z + 0.25), 0.4);
    Traffic.circle(this.homeCells, place.stand, 0.4);
    traffic.acquire(this, this.homeCells);

    this.sit = 0;
    this.phase = 0;
    this.speedNow = 0;
    this.carry = 0;
    this.reach = 0;
    this.pushing = 0;
    this.carton = null;
    this.queue = [];
    this.current = null;
    this.ctx = {};
    this.state = 'Waiting for cartons';
    this.used = 0; // cartons commissioned
    this._pose(0);
  }

  get busy() {
    return !!this.current || this.queue.length > 0;
  }
  get trolleyLoad() {
    return this.onTrolley.filter(Boolean).length;
  }

  /**
   * The incoming rack to fetch from: the one this operator has started on, until all its
   * cartons are taken (so the cartons of one pallet stay together all the way back to their
   * rack location), else the nearest one with cartons nobody is fetching yet.
   */
  _target() {
    const free = this.prod.slots.filter(
      (s) => s.rack && !s.reserved && s.rack.load - s.rack.claims > 0 && (!s.rack.owner || s.rack.owner === this),
    );
    const mine = free.find((s) => s.rack.owner === this);
    if (mine) return mine;
    const p = this.place.trolleyHome;
    return free.sort((a, b) => a.pos.distanceTo(p) - b.pos.distanceTo(p))[0] ?? null;
  }

  _plan() {
    const onT = this.onTrolley.filter(Boolean);
    if (onT.length) return this._planCommission();
    const s = this._target();
    if (s) this._planFetch(s);
  }

  /** Push the trolley to rack slot s, load cartons, push it back home. */
  _planFetch(s) {
    const rack = s.rack;
    const k = Math.min(TROLLEY_SLOTS.length, rack.load - rack.claims);
    rack.claims += k;
    rack.owner = rack.load - rack.claims > 0 ? this : null; // cartons left: this operator comes back for them
    rack.visits = (rack.visits ?? 0) + 1;
    const pl = this.place;
    const home = pl.trolleyHome.clone().setZ(pl.trolleyHome.z - (HANDLE - PIVOT)); // pivot at home
    const wx = pl.walkways[s.walkway];
    const d = s.pos.z >= home.z ? 1 : -1;
    let parkZ = s.pos.z - 0.5 * d;
    if (d > 0) parkZ = Math.min(parkZ, this.prod.parkLimitZ);
    const park = new THREE.Vector3(wx, 0, parkZ);
    const yawD = d > 0 ? 0 : Math.PI;
    const stand = park.clone().setZ(parkZ - PIVOT * d); // behind the handle at the park
    const toRack = Math.atan2(s.pos.x - s.face.x, s.pos.z - s.face.z);
    // walking between the parked trolley and the rack: around the trolley when the rack is
    // straight ahead of it (left column)
    const via = Math.abs(s.face.x - stand.x) < 1.5 ? [new THREE.Vector3(s.face.x, 0, stand.z)] : [];
    const toFace = [...via, s.face.clone()];
    const toStand = [...via.map((v) => v.clone()), stand.clone()];
    // going back: walk round the trolley (rack side) and push it from its other end, rather
    // than swinging it round in the walkway
    const centre = park.clone().setZ(park.z + (HANDLE - PIVOT) * d);
    const far = centre.clone().setZ(centre.z + HANDLE * d); // operator at the far end
    const sx = Math.sign(s.face.x - wx) * 0.7;
    const round = [new THREE.Vector3(wx + sx, 0, stand.z), new THREE.Vector3(wx + sx, 0, far.z), far];
    const backPivot = far.clone().setZ(far.z - PIVOT * d);
    const back = [backPivot, new THREE.Vector3(wx, 0, home.z), home];
    // reserve the floor of the whole trip
    const out = [home, new THREE.Vector3(wx, 0, home.z), park];
    const cells = new Set(this.homeCells);
    Traffic.push(cells, out, pl.yaw, yawD);
    Traffic.push(cells, back, yawD + Math.PI, pl.yaw);
    Traffic.walk(cells, [stand, ...toFace]);
    Traffic.walk(cells, [stand, ...round]);
    const steps = [
      this._reserve(cells, `trolley trip to ${s.label}`),
      { type: 'call', fn: () => this._grab(), status: 'Taking the trolley' },
      { type: 'push', points: [new THREE.Vector3(wx, 0, home.z), park], status: `Pushing the trolley to ${s.label}` },
      { type: 'uturn', yaw: yawD },
      { type: 'call', fn: () => this._release() },
    ];
    for (let j = 0; j < k; j++) {
      steps.push(
        { type: 'walk', points: toFace.map((p) => p.clone()), status: `Fetching carton ${j + 1}/${k} from ${s.label}` },
        { type: 'turn', yaw: toRack },
        { type: 'reach', to: 1 },
        { type: 'call', fn: () => this._takeFromRack(rack) },
        { type: 'reach', to: 0 },
        { type: 'walk', points: toStand.map((p) => p.clone()), status: 'Putting the carton on the trolley' },
        { type: 'turn', yaw: yawD },
        { type: 'reach', to: 1 },
        { type: 'call', fn: () => this._putOnTrolley() },
        { type: 'reach', to: 0 },
      );
    }
    steps.push(
      { type: 'walk', points: round.map((p) => p.clone()), status: 'Going round to the other end of the trolley' },
      { type: 'turn', yaw: yawD + Math.PI },
      { type: 'call', fn: () => this._grab(), status: 'Pushing the trolley back' },
      {
        type: 'push', points: back.slice(1).map((p) => p.clone()), status: 'Pushing the trolley back',
        leave: () => (rack.visits = Math.max(0, rack.visits - 1)), // out of the AMR's way now
      },
      { type: 'uturn', yaw: pl.yaw },
      { type: 'call', fn: () => (this._release(), this.traffic.release(this, cells)) },
    );
    this.queue.push(...steps);
  }

  /**
   * Wait until the floor of an errand is free of the other operators, then take it (and give
   * back the floor of the previous errand, `prev`, except where the new one needs it).
   */
  _reserve(cells, what, prev = null) {
    return {
      type: 'until',
      test: () => {
        if (this.traffic.acquire(this, cells)) {
          if (prev) this.traffic.release(this, [...prev].filter((k) => !cells.has(k)));
          return true;
        }
        const o = this.traffic.blocker(this, cells);
        this.state = `Waiting for ${o?.name ?? 'the way'} to clear the way (${what})`;
        return false;
      },
    };
  }

  /**
   * Commissioning round with the loaded trolley, past all four desk racks (DeskRack): from the
   * far end (DESK-4) to the one nearest the conveyor (DESK-1). At each one the operator parks the
   * trolley right beside it and gives every carton one layer of bubble wrap (a fourth of the
   * wrapping; a "Commissioning" bubble shows), then takes the trolley on to the next. From the
   * last one the operator pulls the trolley to the conveyor behind the operators, puts the
   * cartons on the belt and pushes the empty trolley home. Both operators make the same round in
   * the same order, so the second follows the first from desk rack to desk rack.
   *
   * The floor is reserved leg by leg: the way to the first desk rack (taken at once from home),
   * the working place at a rack (held while working), the way on to the next one with its working
   * place (taken from the rack), and the way to the conveyor and home (taken from the last rack).
   * The walkway passes clear of a working operator and of the homes, so a leg can only wait for
   * someone who is moving or who works further along, never for someone waiting in turn.
   */
  _planCommission() {
    const order = [...this.place.desks].sort((a, b) => b.park.z - a.park.z); // far end first
    const first = order[0];
    this.queue.push({
      type: 'until',
      test: () => {
        const leg = this._deskLegs(first);
        if (this.traffic.acquire(this, leg.to)) {
          this.queue.push(...this._roundSteps(order));
          return true;
        }
        const o = this.traffic.blocker(this, leg.to);
        this.state = `Waiting for ${o?.name ?? 'the way'} to clear the way (to ${first.label})`;
        return false;
      },
    });
  }

  /** Floor cells of a commissioning trip to desk rack d, per leg. */
  _deskLegs(d) {
    const pl = this.place;
    const home = pl.trolleyHome.clone().setZ(pl.trolleyHome.z - (HANDLE - PIVOT)); // pivot at home
    const lane = (z) => new THREE.Vector3(pl.lane, 0, z);
    const grab = d.park.clone().setX(d.park.x + PIVOT); // operator at the handle of the parked trolley
    const beltP = lane(pl.beltPivotZ);
    // working place: the operator at the rack and the parked trolley
    const work = new Set();
    Traffic.circle(work, d.face, 0.4);
    Traffic.circle(work, d.park.clone().setX(d.park.x - (HANDLE - PIVOT - 0.25)), 0.4);
    Traffic.circle(work, d.park.clone().setX(d.park.x - (HANDLE - PIVOT + 0.25)), 0.4);
    const to = new Set([...this.homeCells, ...work]);
    Traffic.push(to, [home, lane(home.z), lane(d.park.z), d.park], pl.yaw, -Math.PI / 2);
    Traffic.walk(to, [grab, d.face]);
    // from the rack: pull the trolley out, along the walkway to the conveyor, unload, home
    const away = new Set(this.homeCells);
    Traffic.push(away, [lane(d.park.z), beltP], -Math.PI / 2, 0, true);
    Traffic.circle(away, beltP.clone().setZ(beltP.z - PIVOT), 0.4);
    Traffic.push(away, [beltP, lane(home.z), home], 0, pl.yaw);
    const back = new Set(away);
    Traffic.walk(back, [d.face, grab]);
    Traffic.push(back, [d.park, lane(d.park.z)], -Math.PI / 2, -Math.PI / 2, true);
    return { home, lane, grab, beltP, work, to, back, away };
  }

  _roundSteps(order) {
    const pl = this.place;
    const k = this.trolleyLoad;
    const n = order.length;
    const legs = order.map((d) => this._deskLegs(d));
    const { home, lane } = legs[0];
    const d0 = order[0];
    const steps = [
      { type: 'call', fn: () => this._grab(), status: `Pushing the trolley to ${d0.label}` },
      { type: 'push', points: [lane(home.z), lane(d0.park.z), d0.park.clone()], status: `Pushing the trolley to ${d0.label}` },
      { type: 'call', fn: () => this._release() },
      { type: 'walk', points: [d0.face.clone()], status: `At ${d0.label}` },
      // only the working place stays reserved
      { type: 'call', fn: () => this.traffic.release(this, [...legs[0].to].filter((key) => !legs[0].work.has(key))) },
    ];
    order.forEach((d, i) => {
      const leg = legs[i];
      const c = d.park.clone().setX(d.park.x - (HANDLE - PIVOT)); // parked trolley's centre
      const toTrolley = Math.atan2(c.x - d.face.x, c.z - d.face.z);
      for (let j = 0; j < k; j++) {
        steps.push(
          { type: 'turn', yaw: toTrolley, status: `${d.label}: taking carton ${j + 1}/${k} from the trolley` },
          { type: 'reach', to: 1 },
          { type: 'call', fn: () => this._takeFromTrolley((b) => (b.userData.stage ?? 0) === i) },
          { type: 'reach', to: 0 },
          { type: 'turn', yaw: -Math.PI / 2 },
          { type: 'wrap', t: this.opts.workTime / 3, stage: i, of: n, status: `Commissioning at ${d.label} (${i + 1}/${n}): carton ${j + 1}/${k}` },
          { type: 'turn', yaw: toTrolley, status: 'Putting it back on the trolley' },
          { type: 'reach', to: 1 },
          { type: 'call', fn: () => this._putOnTrolley() },
          { type: 'reach', to: 0 },
        );
      }
      if (i === n - 1) return;
      // on to the next desk rack: pull the trolley out, along the walkway, and in beside it
      const nx = order[i + 1];
      const nl = legs[i + 1];
      const mv = new Set(nl.work);
      Traffic.walk(mv, [d.face, leg.grab]);
      Traffic.push(mv, [d.park, lane(d.park.z)], -Math.PI / 2, -Math.PI / 2, true);
      Traffic.push(mv, [lane(d.park.z), lane(nx.park.z)], -Math.PI / 2, 0, true);
      Traffic.circle(mv, lane(nx.park.z), 1.2); // turning in toward the rack
      Traffic.push(mv, [lane(nx.park.z), nx.park], -Math.PI / 2, -Math.PI / 2);
      Traffic.walk(mv, [nl.grab, nx.face]);
      steps.push(
        this._reserve(mv, `on to ${nx.label}`, leg.work),
        { type: 'walk', points: [leg.grab.clone()], status: `Taking the trolley on to ${nx.label}` },
        { type: 'turn', yaw: -Math.PI / 2 },
        { type: 'call', fn: () => this._grab() },
        { type: 'push', reverse: true, points: [lane(d.park.z)], status: 'Pulling the trolley out' },
        { type: 'push', reverse: true, points: [lane(nx.park.z)], status: `Pulling the trolley to ${nx.label}` },
        { type: 'uturn', yaw: -Math.PI / 2 },
        { type: 'push', points: [nx.park.clone()], status: `Pushing the trolley to ${nx.label}` },
        { type: 'call', fn: () => this._release() },
        { type: 'walk', points: [nx.face.clone()], status: `At ${nx.label}` },
        { type: 'call', fn: () => this.traffic.release(this, [...mv].filter((key) => !nl.work.has(key))) },
      );
    });
    // from the last desk rack (by the conveyor) to the conveyor, and home
    const d = order[n - 1];
    const { grab, beltP, work, back, away } = legs[n - 1];
    steps.push(
      this._reserve(back, 'to the conveyor', work),
      { type: 'walk', points: [grab.clone()], status: 'Taking the trolley to the conveyor' },
      { type: 'turn', yaw: -Math.PI / 2 },
      { type: 'call', fn: () => this._grab() },
      { type: 'push', reverse: true, points: [lane(d.park.z)], status: 'Pulling the trolley out' },
      { type: 'call', fn: () => this.traffic.release(this, [...back].filter((key) => !away.has(key))) },
      { type: 'push', reverse: true, points: [beltP.clone()], status: 'Pulling the trolley to the conveyor' },
      { type: 'uturn', yaw: pl.yaw },
      { type: 'call', fn: () => this._release() },
    );
    for (let j = 0; j < k; j++) {
      steps.push(
        { type: 'reach', to: 1, status: `Unloading the trolley onto the conveyor (${j + 1}/${k})` },
        { type: 'call', fn: () => this._takeFromTrolley() },
        { type: 'reach', to: 0 },
        { type: 'turn', yaw: pl.yaw + Math.PI },
        { type: 'until', test: () => this.belt.free(pl.beltS), status: 'Waiting for a gap on the conveyor' },
        { type: 'reach', to: 1 },
        { type: 'call', fn: () => this._putOnConveyor() },
        { type: 'reach', to: 0 },
        { type: 'turn', yaw: pl.yaw },
      );
    }
    steps.push(
      { type: 'call', fn: () => this._grab(), status: 'Pushing the empty trolley back' },
      { type: 'push', points: [lane(home.z), home], status: 'Pushing the empty trolley back' },
      { type: 'uturn', yaw: pl.yaw },
      { type: 'call', fn: () => (this._release(), this.traffic.release(this, away)) },
    );
    return steps;
  }

  // ------------------------------------------------------------------ handling
  /** Take hold of the trolley in front, by whichever of its two handles is nearer. */
  _grab() {
    this.root.attach(this.trolley);
    const rel = wrap(this.trolley.rotation.y);
    this.trolley.position.set(0, 0, HANDLE);
    this.trolley.rotation.set(0, Math.abs(rel) > Math.PI / 2 ? Math.PI : 0, 0);
    this.pushing = 1;
  }
  _release() {
    this.parent.attach(this.trolley);
    this.pushing = 0;
  }
  _hold(box) {
    this.carton = box;
    this.root.attach(box);
    box.position.set(0, 0.78, 0.4);
    box.rotation.set(0, Math.PI / 2, 0);
    this.carry = 1;
  }
  _takeFromRack(rack) {
    rack.claims = Math.max(0, rack.claims - 1);
    let k = -1;
    rack.cartons.forEach((c, i) => c && (k < 0 || rack.slots[i].y > rack.slots[k].y) && (k = i));
    if (k < 0) return;
    const box = rack.cartons[k];
    rack.cartons[k] = null;
    this._hold(box);
  }
  _putOnTrolley() {
    if (!this.carton) return;
    const i = this.onTrolley.findIndex((c) => !c);
    this.trolley.attach(this.carton);
    this.carton.position.copy(TROLLEY_SLOTS[i]);
    this.carton.rotation.set(0, 0, 0);
    this.onTrolley[i] = this.carton;
    this.carton = null;
    this.carry = 0;
  }
  _takeFromTrolley(want = () => true) {
    const i = this.onTrolley.findIndex((c) => c && want(c));
    if (i < 0) return;
    const box = this.onTrolley[i];
    this.onTrolley[i] = null;
    this._hold(box);
  }
  _putOnConveyor() {
    if (!this.carton) return;
    this.belt.put(this.carton, this.place.beltS);
    this.carton = null;
    this.carry = 0;
    this.used++;
  }

  // ------------------------------------------------------------------ simulation
  update(dt) {
    if (!this.busy) this._plan();
    this.speedNow = 0;
    for (let guard = 0; guard < 6; guard++) {
      if (!this.current) {
        this.current = this.queue.shift() || null;
        if (!this.current) {
          this.state = 'Waiting for cartons';
          break;
        }
      }
      if (this.current.status) this.state = this.current.status;
      if (!this._step(this.current, dt)) break;
      this.current = null;
    }
    this._pose(dt);
  }

  /**
   * Traffic rule: stepping (or pushing the trolley) into the AMR's corridor only while the AMR
   * is not working within 3.5 m. Inside the corridor the operator keeps going (the AMR waits).
   */
  _blocked(p) {
    const inC = this.prod.inCorridor;
    if (!inC(p) || inC(this.root.position)) return false;
    const a = this.amr.root.position;
    return this.amr.working && Math.hypot(p.x - a.x, p.z - a.z) < 3.5;
  }

  _fwd(yaw = this.root.rotation.y) {
    return new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
  }

  _step(a, dt) {
    const o = this.opts;
    const pos = this.root.position;
    switch (a.type) {
      case 'reach': {
        const d = a.to - this.reach;
        const max = dt / 0.5;
        this.reach = Math.abs(d) <= max ? a.to : this.reach + Math.sign(d) * max;
        return this.reach === a.to;
      }
      case 'turn':
        return this._turn(a.yaw, dt);
      case 'uturn':
        return this._unitTurn(a.yaw, dt);
      case 'walk': {
        a.i ??= 0;
        const t = a.points[a.i];
        if (!t) return true;
        const dx = t.x - pos.x, dz = t.z - pos.z;
        const dist = Math.hypot(dx, dz);
        if (dist < 1e-3) {
          a.i++;
          return a.i >= a.points.length;
        }
        if (!this._turn(Math.atan2(dx, dz), dt)) return false;
        const step = Math.min(o.walkSpeed * dt, dist);
        const next = pos.clone().add(new THREE.Vector3((dx / dist) * step, 0, (dz / dist) * step));
        if (!this._blocked(next)) {
          pos.copy(next);
          this.speedNow = o.walkSpeed;
        } else this.state = 'Waiting for the AMR to pass';
        return false;
      }
      case 'push': {
        // the waypoints are for the pivot between operator and trolley
        a.i ??= 0;
        a.start ??= pos.clone();
        if (a.leave && !a.left && pos.distanceTo(a.start) > 2) (a.left = true), a.leave();
        const t = a.points[a.i];
        if (!t) {
          if (a.leave && !a.left) (a.left = true), a.leave();
          return true;
        }
        const m = pos.clone().addScaledVector(this._fwd(), PIVOT);
        const dx = t.x - m.x, dz = t.z - m.z;
        const dist = Math.hypot(dx, dz);
        if (dist < 1e-3) {
          a.i++;
          return false;
        }
        if (!this._unitTurn(a.reverse ? Math.atan2(-dx, -dz) : Math.atan2(dx, dz), dt)) return false;
        const v = o.walkSpeed * (a.reverse ? 0.55 : 0.75);
        const step = Math.min(v * dt, dist);
        const dir = new THREE.Vector3(dx / dist, 0, dz / dist);
        const next = pos.clone().addScaledVector(dir, step);
        const front = next.clone().addScaledVector(this._fwd(), HANDLE + 0.5);
        if (!this._blocked(next) && !this._blocked(front)) {
          pos.copy(next);
          this.speedNow = v;
        } else this.state = 'Waiting for the AMR to pass';
        return false;
      }
      case 'wrap': {
        // the bubble wrap grows over the carton in stages, one per desk rack
        const box = this.carton;
        if (box && !a.total) {
          if (!box.userData.wrap) {
            const g = new THREE.BoxGeometry(0.4, 0.42, 0.5);
            g.translate(0, 0.21, 0);
            const m = new THREE.Mesh(g, bubble());
            m.name = 'BubbleWrap';
            m.scale.y = 0.02;
            box.add(m);
            box.userData.wrap = m;
          }
          a.total = a.t;
        }
        a.t -= dt;
        const of = a.of ?? 1, st = a.stage ?? 0;
        if (box?.userData.wrap) {
          const f = (st + Math.min(1, 1 - a.t / a.total)) / of;
          box.userData.wrap.scale.y = Math.max(0.02, Math.min(1, f * 1.02));
        }
        this.wrapping = a.t > 0;
        this.speech.visible = this.wrapping;
        if (a.t <= 0 && box) {
          box.userData.stage = st + 1;
          box.userData.wrapped = st + 1 >= of;
        }
        return a.t <= 0;
      }
      case 'until':
        return a.test();
      case 'call':
        a.fn(this.ctx);
        return true;
      default:
        return true;
    }
  }

  _turn(target, dt) {
    const diff = wrap(target - this.root.rotation.y);
    const max = 5 * dt;
    if (Math.abs(diff) <= max) {
      this.root.rotation.y = target;
      return true;
    }
    this.root.rotation.y = wrap(this.root.rotation.y + Math.sign(diff) * max);
    return false;
  }

  /** Turn operator + trolley together about the point between them. */
  _unitTurn(target, dt) {
    if (!this.pushing) return this._turn(target, dt);
    const m = this.root.position.clone().addScaledVector(this._fwd(), PIVOT);
    const done = this._turn(target, dt * 0.45);
    this.root.position.copy(m).addScaledVector(this._fwd(), -PIVOT);
    if (!done) this.speedNow = 0.4;
    return done;
  }

  /** Blend walking (leg and arm swing), pushing, carrying, reaching and working. */
  _pose(dt) {
    this.phase += dt * this.speedNow * 5.5;
    const walk = this.speedNow > 0 ? 1 : 0;
    this.swing = (this.swing ?? 0) + (walk - (this.swing ?? 0)) * Math.min(1, dt * 8);
    const sw = Math.sin(this.phase) * 0.5 * this.swing;
    this.hips.position.y = HIP_STAND - (this.pushing ? 0.02 : 0);
    this.hips.rotation.x = this.pushing ? 0.12 : 0;
    this.legs.forEach(({ hip, knee }, i) => {
      const side = i ? 1 : -1;
      hip.rotation.x = side * sw - (this.pushing ? 0.12 : 0);
      knee.rotation.x = Math.max(0, -side * sw) * 1.2;
    });
    const t = performance.now() / 1000;
    const work = this.wrapping ? Math.sin(t * 6) * 0.15 : 0;
    this.arms.forEach(({ sh, fore }, i) => {
      const side = i ? 1 : -1;
      const hold = this.pushing ? 0 : this.carry;
      const armSwing = this.pushing || hold ? 0 : -side * sw * 0.8;
      sh.rotation.x = armSwing - hold * 0.55 - this.pushing * 1.05 - this.reach * 1.1 + side * work;
      sh.rotation.z = side * (0.08 + hold * 0.12 + this.pushing * 0.05);
      fore.rotation.x = -hold * 0.9 - this.pushing * 0.35 - this.reach * 0.3 - (this.wrapping ? 0.5 : 0);
    });
  }
}
