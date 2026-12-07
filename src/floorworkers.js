import * as THREE from 'three';
import { buildFigure } from './operator.js';

const HIP_STAND = 0.93; // hip height of a standing figure (as in operator.js)
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const V = (x, z) => new THREE.Vector3(x, 0, z);
const FWD = (yaw) => V(Math.sin(yaw), Math.cos(yaw));

/**
 * Rules between the forklift and the people on foot in the rack warehouse (the pallet jack
 * operator and the picker with the DeskRack cart):
 *
 *  - An aisle belongs to one of them at a time. The forklift never drives into an aisle with a
 *    person in it, nor past its ends on the cross aisles (it waits before), and a person waits for an aisle the
 *    forklift or the other person is in. The forklift takes the aisle before it drives to the
 *    aisle mouth and gives it back once it has left; a person takes it at a waiting point off
 *    the forklift's lanes and gives it back once clear of the mouth.
 *  - The palletizing positions PAL-02/03 and the lane in front of them are one zone: the
 *    forklift (bringing an empty pallet) and the pallet jack operator (taking a finished pallet
 *    away) are never there at the same time.
 *  - Elsewhere the forklift stops for a person in its way (or close by while it turns on the
 *    spot), and a person stops while the forklift is moving close by.
 *
 * Nobody waits for something while standing in the other's way, so they cannot block each
 * other for good: the forklift only waits for an aisle or the zone before driving in, and a
 * person waiting for an aisle stands off the forklift's lanes.
 */
export class FloorRules {
  constructor(layout, forklift, dispatcher) {
    this.L = layout;
    this.g = layout.geo;
    this.f = forklift;
    this.d = dispatcher;
    this.people = [];
    this.aisleOwner = new Map(); // aisle letter → forklift or a person
    this.zone = null; // owner of the palletizing zone
    const pz = (layout.palSlots ?? []).map((s) => s.pos.z);
    this.zoneZ0 = pz.length ? Math.min(...pz) - 1.6 : Infinity; // the zone: lane beyond this z
    forklift.name ??= 'The forklift';
    forklift.rules = this;
    dispatcher.rules = this;
  }

  // ------------------------------------------------------------------ locks
  takeAisle(A, o) {
    const cur = this.aisleOwner.get(A);
    if (cur && cur !== o) return false;
    this.aisleOwner.set(A, o);
    return true;
  }
  freeAisle(A, o) {
    if (this.aisleOwner.get(A) === o) this.aisleOwner.delete(A);
  }
  takeZone(o) {
    if (this.zone && this.zone !== o) return false;
    if (o !== this.f) {
      // the forklift must not be standing in the zone either
      const p = this.f.position;
      if (p.z > this.zoneZ0 && p.x < this.g.xDock + 2.5) return false;
    }
    this.zone = o;
    return true;
  }
  freeZone(o) {
    if (this.zone === o) this.zone = null;
  }

  /** The forklift has finished with the zone once its palletizing task is done and it has left. */
  update() {
    const f = this.f;
    if (this.zone === f) {
      const task = this.d.active;
      const palTask = task && (task.from?.kind === 'palletizer' || task.to?.kind === 'palletizer');
      if (!palTask && f.position.z < this.zoneZ0) this.zone = null;
    }
  }

  // ------------------------------------------------------------------ geometry
  /** Aisle whose interior (between the rack rows, past the ends of the racks) holds p. */
  aisleAt(p) {
    const g = this.g;
    if (p.x < g.xFront + 1.0 || p.x > g.xBack - 1.0) return null;
    return g.aisles.find((a) => Math.abs(p.z - a.z) < g.aisleWidth / 2) ?? null;
  }
  /** Aisle whose mouth (front lane, front or back cross aisle on its centre line) is p. */
  mouthAt(p) {
    const g = this.g;
    const a = g.aisles.find((a) => Math.abs(p.z - a.z) < 0.6);
    if (!a) return null;
    if (p.x < g.xDock - 0.6 || (p.x > g.xFront + 1.0 && p.x < g.xBack - 1.0)) return null;
    return a;
  }

  // ------------------------------------------------------------------ forklift
  /** Why the forklift may not drive on toward route point t now (or null). */
  driveBlocked(f, a, t) {
    // aisles: needed for the aisle it is in, the one it heads into, or whose mouth it heads to
    // on its way in
    const need = new Set();
    const here = this.aisleAt(f.position);
    if (here) need.add(here.A);
    const into = this.aisleAt(t);
    if (into) need.add(into.A);
    const mouth = this.mouthAt(t);
    if (mouth && a.points.slice(a.i + 1).some((p) => this.aisleAt(p)?.A === mouth.A)) need.add(mouth.A);
    // the ends of an aisle on the cross aisles are where people come out: not even passing them
    // while someone is in that aisle (nor standing there)
    for (const q of [t, f.position]) {
      const m = this.mouthAt(q);
      if (m && (Math.abs(q.x - this.g.xFront) < 0.6 || Math.abs(q.x - this.g.xBack) < 0.6)) need.add(m.A);
    }
    for (const [A, o] of this.aisleOwner) if (o === f && !need.has(A)) this.aisleOwner.delete(A);
    for (const A of need) {
      if (!this.takeAisle(A, f)) return `Waiting: ${this.aisleOwner.get(A).name} is in aisle ${A}`;
    }
    // a person in the way (ahead, within the forklift's width plus a margin)
    const p = f.position;
    const dx = t.x - p.x, dz = t.z - p.z;
    const len = Math.hypot(dx, dz) || 1;
    const facing = Math.abs(wrap(Math.atan2(dx, dz) - f.yaw)) < 0.05;
    for (const w of this.people) {
      for (const q of w.points()) {
        const rx = q.x - p.x, rz = q.z - p.z;
        if (!facing) {
          if (Math.hypot(rx, rz) < 2.4) return `Waiting: ${w.name} is close by`;
          continue;
        }
        const ahead = (rx * dx + rz * dz) / len;
        const lat = Math.abs(rx * dz - rz * dx) / len;
        if (ahead > -0.4 && ahead < 3.4 && lat < 1.45) return `Waiting: ${w.name} is in the way`;
      }
    }
    return null;
  }
  turnBlocked(f) {
    for (const w of this.people) {
      for (const q of w.points()) if (Math.hypot(q.x - f.position.x, q.z - f.position.z) < 2.4) return `Waiting: ${w.name} is close by`;
    }
    return null;
  }

  // ------------------------------------------------------------------ people
  /** A person stops while the forklift is moving within reach of where they step next. */
  forkliftNear(pts) {
    const f = this.f;
    if (!f._moving) return false;
    const p = f.position;
    const tip = p.clone().addScaledVector(FWD(f.yaw), 1.6);
    return pts.some((q) => Math.min(Math.hypot(q.x - p.x, q.z - p.z), Math.hypot(q.x - tip.x, q.z - tip.z)) < 2.4);
  }
}

/**
 * A person on foot with a vehicle they push or pull (pallet jack, DeskRack cart). The vehicle's
 * reference point c is its centre (for the pallet jack: the centre of the forks, where a
 * pallet sits); `yaw` is the way its front (fork tips) points. Holding the handle, the person
 * stands `arm` behind c and walks in the direction of travel: pushing (vehicle first) or
 * pulling (person first, vehicle behind). The vehicle turns about c, the person walking round.
 *
 * Actions: go (points, lead: vehicle first) | turn (vehicle yaw) | walk (person alone) |
 *          attach | reach | lift (forks) | wait | until | call
 */
class FloorWorker {
  constructor({ rules, parent, colors, name, vehicle, arm, c, yaw, speed }) {
    this.rules = rules;
    this.name = name;
    Object.assign(this, buildFigure(colors));
    this.root.name = name;
    parent.add(this.root);
    this.veh = vehicle;
    parent.add(vehicle);
    this.arm = arm;
    this.c = c.clone();
    this.yaw = yaw;
    this.speed = speed;
    this.attached = true;
    this.facing = yaw;
    this.queue = [];
    this.current = null;
    this.state = 'Idle';
    this.phase = 0;
    this.speedNow = 0;
    this.reach = 0;
    this.carry = null;
    this._place();
    this.root.rotation.y = this.yaw;
    rules.people.push(this);
  }

  get busy() {
    return !!this.current || this.queue.length > 0;
  }
  /** Points the forklift keeps clear of. */
  points() {
    const f = FWD(this.yaw);
    return [this.root.position, this.c, this.c.clone().addScaledVector(f, 0.55), this.c.clone().addScaledVector(f, -0.55)];
  }
  _opAt(c = this.c, yaw = this.yaw) {
    return c.clone().addScaledVector(FWD(yaw), -this.arm);
  }
  _place() {
    this.veh.position.set(this.c.x, 0, this.c.z);
    this.veh.rotation.y = this.yaw;
    if (this.attached) this.root.position.copy(this._opAt());
  }

  update(dt) {
    if (!this.busy) this.plan?.();
    this.speedNow = 0;
    for (let guard = 0; guard < 8; guard++) {
      if (!this.current) {
        this.current = this.queue.shift() || null;
        if (!this.current) break;
      }
      const st = this.current.status;
      if (st) this.state = typeof st === 'function' ? st() : st;
      if (!this._step(this.current, dt)) break;
      this.current = null;
    }
    this._pose(dt);
  }

  _faceToward(target, dt, rate = 5) {
    const d = wrap(target - this.root.rotation.y);
    const m = rate * dt;
    this.root.rotation.y = Math.abs(d) <= m ? target : wrap(this.root.rotation.y + Math.sign(d) * m);
    return Math.abs(d) <= m;
  }
  _vehTurn(target, dt) {
    const d = wrap(target - this.yaw);
    const m = 1.1 * dt;
    this.yaw = Math.abs(d) <= m ? target : wrap(this.yaw + Math.sign(d) * m);
    this._place();
    // the person walks round, facing the handle
    const op = this.root.position;
    this._faceToward(Math.atan2(this.c.x - op.x, this.c.z - op.z), dt, 8);
    if (Math.abs(d) > m) this.speedNow = 0.5;
    return Math.abs(d) <= m;
  }
  _halt(why = 'Waiting: the forklift is passing') {
    this.state = why;
    return false;
  }

  _step(a, dt) {
    switch (a.type) {
      case 'go': {
        a.i ??= 0;
        const t = a.points[a.i];
        if (!t) return true;
        const dx = t.x - this.c.x, dz = t.z - this.c.z;
        const dist = Math.hypot(dx, dz);
        if (dist < 1e-3) {
          a.i++;
          return a.i >= a.points.length;
        }
        const h = Math.atan2(dx, dz);
        const vy = a.lead ? h : wrap(h + Math.PI);
        if (Math.abs(wrap(vy - this.yaw)) > 1e-3) {
          if (this.rules.forkliftNear([this.root.position, this.c])) return this._halt();
          this._vehTurn(vy, dt);
          return false;
        }
        if (!this._faceToward(h, dt)) return false;
        const v = this.speed * (a.slow ? 0.45 : 1);
        const step = Math.min(v * dt, dist);
        const nc = this.c.clone().add(V((dx / dist) * step, (dz / dist) * step));
        if (this.rules.forkliftNear([this._opAt(nc), nc])) return this._halt();
        this.c.copy(nc);
        this._place();
        this.speedNow = v;
        return false;
      }
      case 'turn':
        if (Math.abs(wrap(a.yaw - this.yaw)) > 1e-3 && this.rules.forkliftNear([this.root.position, this.c])) return this._halt();
        return this._vehTurn(a.yaw, dt);
      case 'walk': {
        a.i ??= 0;
        const t = a.points[a.i];
        if (!t) return true;
        const pos = this.root.position;
        const dx = t.x - pos.x, dz = t.z - pos.z;
        const dist = Math.hypot(dx, dz);
        if (dist < 1e-3) {
          a.i++;
          return a.i >= a.points.length;
        }
        if (!this._faceToward(Math.atan2(dx, dz), dt)) return false;
        const step = Math.min(1.1 * dt, dist);
        pos.x += (dx / dist) * step;
        pos.z += (dz / dist) * step;
        this.speedNow = 1.1;
        return false;
      }
      case 'face':
        return this._faceToward(a.yaw, dt);
      case 'detach':
        this.attached = false;
        return true;
      case 'attach': {
        // walk back to the handle first
        const op = this._opAt();
        const pos = this.root.position;
        const d = Math.hypot(op.x - pos.x, op.z - pos.z);
        if (d > 1e-3) {
          if (!this._faceToward(Math.atan2(op.x - pos.x, op.z - pos.z), dt)) return false;
          const step = Math.min(1.1 * dt, d);
          pos.x += ((op.x - pos.x) / d) * step;
          pos.z += ((op.z - pos.z) / d) * step;
          this.speedNow = 1.1;
          return false;
        }
        if (!this._faceToward(this.yaw, dt)) return false;
        this.attached = true;
        return true;
      }
      case 'reach': {
        const d = a.to - this.reach;
        const m = dt / 0.5;
        this.reach = Math.abs(d) <= m ? a.to : this.reach + Math.sign(d) * m;
        return this.reach === a.to;
      }
      case 'lift': {
        const forks = this.forks;
        const d = a.y - forks.position.y;
        const m = 0.12 * dt;
        forks.position.y = Math.abs(d) <= m ? a.y : forks.position.y + Math.sign(d) * m;
        this.pumping = Math.abs(d) > m;
        return Math.abs(d) <= m;
      }
      case 'wait':
        a.t -= dt;
        return a.t <= 0;
      case 'until':
        return a.test();
      case 'call':
        a.fn();
        return true;
      default:
        return true;
    }
  }

  /** Walking, holding the handle (pushing: both hands forward; pulling: one hand behind), reaching. */
  _pose(dt) {
    this.phase += dt * this.speedNow * 5.5;
    const walk = this.speedNow > 0 ? 1 : 0;
    this.swing = (this.swing ?? 0) + (walk - (this.swing ?? 0)) * Math.min(1, dt * 8);
    const sw = Math.sin(this.phase) * 0.5 * this.swing;
    this.legs.forEach(({ hip, knee }, i) => {
      const side = i ? 1 : -1;
      hip.rotation.x = side * sw;
      knee.rotation.x = Math.max(0, -side * sw) * 1.2;
    });
    // pushing when the person faces the vehicle, pulling when they face away from it
    const toVeh = Math.atan2(this.c.x - this.root.position.x, this.c.z - this.root.position.z);
    const pushing = this.attached && Math.abs(wrap(toVeh - this.root.rotation.y)) < Math.PI / 2;
    const pulling = this.attached && !pushing;
    const pump = this.pumping ? Math.sin(performance.now() / 120) * 0.35 : 0;
    this.arms.forEach(({ sh, fore }, i) => {
      const side = i ? 1 : -1;
      const hold = this.carry ? 1 : 0;
      if (pulling && i === 1) {
        sh.rotation.x = 0.55 + pump; // right hand behind, on the handle
        fore.rotation.x = -0.1;
      } else if (pushing) {
        sh.rotation.x = -1.0 - this.reach * 0.3 + pump;
        fore.rotation.x = -0.35;
      } else {
        sh.rotation.x = (this.swing ? -side * sw * 0.8 : 0) - hold * 0.55 - this.reach * 1.2;
        fore.rotation.x = -hold * 0.9 - this.reach * 0.3;
      }
      sh.rotation.z = side * 0.08;
    });
    this.hips.position.y = HIP_STAND; // standing, the same size as the production operators
    this.hips.rotation.x = this.reach * 0.35;
  }
}

/**
 * Hand pallet jack (manualForklift.jpeg): yellow, forks 1150 mm long and 550 mm wide over both
 * (250 mm between them), fork top 75 mm off the floor lowered and 195 mm raised, load rollers
 * under the fork tips, a sloping housing with the pump cylinder and the steering wheels behind
 * it, and a black loop handle 1250 mm high. Forks along +Z, their centre at the origin.
 */
function buildPalletJack() {
  const m = (color, rough = 0.5, metal = 0.2) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });
  const yellow = m(0xf2bf00, 0.45, 0.2), black = m(0x15171a, 0.6, 0.3), chrome = m(0xd8dde3, 0.2, 0.9);
  const rubber = m(0x1b1b1b, 0.85, 0), nylon = m(0xf2f0ea, 0.5, 0);
  const g = new THREE.Group();
  g.name = 'PalletJack';
  const add = (geo, mat, x, y, z, parent) => {
    const o = new THREE.Mesh(geo, mat);
    o.position.set(x, y, z);
    o.castShadow = true;
    o.receiveShadow = true;
    parent.add(o);
    return o;
  };
  const FL = 1.15, FW = 0.15, FX = 0.2, FT = 0.075; // fork length, width, centre x, top lowered
  const back = -FL / 2; // fork roots
  const forks = new THREE.Group(); // everything that rises when pumped
  forks.name = 'Forks';
  g.add(forks);
  for (const x of [-FX, FX]) {
    // fork: an upturned channel, rounded off at the tip
    add(new THREE.BoxGeometry(FW, 0.008, FL - 0.06), yellow, x, FT - 0.004, -0.03, forks);
    for (const sx of [-1, 1]) add(new THREE.BoxGeometry(0.008, 0.055, FL - 0.06), yellow, x + sx * (FW / 2 - 0.004), FT - 0.03, -0.03, forks);
    add(new THREE.BoxGeometry(FW - 0.02, 0.008, 0.07), yellow, x, FT - 0.016, FL / 2 - 0.035, forks).rotation.x = 0.35; // bevelled tip
    // window over the load rollers near the tip, and the rollers
    add(new THREE.BoxGeometry(0.1, 0.002, 0.2), black, x, FT + 0.001, FL / 2 - 0.2, forks);
    for (const z of [FL / 2 - 0.25, FL / 2 - 0.15]) {
      add(new THREE.CylinderGeometry(0.034, 0.034, 0.07, 16).rotateZ(Math.PI / 2), nylon, x, 0.034, z, g);
    }
  }
  // cross plate joining the forks, and the sloping housing over it
  add(new THREE.BoxGeometry(2 * FX + FW, 0.06, 0.1), yellow, 0, FT - 0.03, back - 0.03, forks);
  const prof = new THREE.Shape(); // side profile: x = -z (back of the jack at the right), y up
  prof.moveTo(-(back + 0.28), FT - 0.06);
  prof.lineTo(-(back + 0.28), FT);
  prof.lineTo(-(back - 0.02), 0.5);
  prof.lineTo(-(back - 0.12), 0.5);
  prof.lineTo(-(back - 0.12), FT - 0.06);
  prof.closePath();
  const housing = new THREE.ExtrudeGeometry(prof, { depth: 0.36, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.012, bevelSegments: 2 });
  housing.rotateY(Math.PI / 2).translate(-0.18, 0, 0);
  add(housing, yellow, 0, 0, 0, forks);
  // pump: chrome ram behind the housing, under the handle pivot
  add(new THREE.CylinderGeometry(0.05, 0.05, 0.3, 20), chrome, 0, 0.3, back - 0.19, forks);
  add(new THREE.CylinderGeometry(0.065, 0.065, 0.06, 20), black, 0, 0.47, back - 0.19, forks);
  // steering wheels (stay on the floor)
  for (const x of [-0.08, 0.08]) add(new THREE.CylinderGeometry(0.09, 0.09, 0.05, 20).rotateZ(Math.PI / 2), rubber, x, 0.09, back - 0.19, g);
  add(new THREE.BoxGeometry(0.22, 0.04, 0.12), black, 0, 0.19, back - 0.19, g);
  // black loop handle on its pivot, 1250 mm high when upright
  const tiller = new THREE.Group();
  tiller.position.set(0, 0.5, back - 0.19);
  tiller.rotation.x = -0.55; // leaning back toward the person
  forks.add(tiller);
  const bar = (x0, y0, x1, y1, r = 0.017) => {
    const len = Math.hypot(x1 - x0, y1 - y0);
    const o = add(new THREE.CylinderGeometry(r, r, len, 10), black, (x0 + x1) / 2, (y0 + y1) / 2, 0, tiller);
    o.rotation.z = -Math.atan2(x1 - x0, y1 - y0);
    return o;
  };
  for (const sx of [-1, 1]) {
    bar(sx * 0.03, 0, sx * 0.03, 0.5, 0.02); // twin shaft
    bar(sx * 0.03, 0.5, sx * 0.14, 0.62); // widening into the loop
    bar(sx * 0.14, 0.62, sx * 0.14, 0.72);
    bar(sx * 0.14, 0.72, sx * 0.08, 0.75);
  }
  bar(-0.08, 0.75, 0.08, 0.75, 0.022); // grip
  bar(-0.03, 0.42, -0.1, 0.56, 0.008); // release lever
  return { group: g, forks, forkLength: FL };
}

/**
 * Pallet jack operator in the rack warehouse: takes a finished pallet from PAL-02/03 (palletizing)
 * to a floor location (level 1) in the racks, the very location its cartons came from when
 * that was on the floor, else a free floor location near the dock. A hand pallet jack only lifts
 * the pallet off the floor, so higher levels are left to the forklift.
 *
 * Route: from the parking place next to the palletizing positions, forks first across the
 * forklift lane under the pallet, lift, pull it out, then along the front of the racks to the
 * aisle, into the aisle (pulling, the pallet behind), turn, push it into the rack location,
 * lower it and push the empty jack back.
 *
 * Orders from the UI (click the operator): move the pallet from a floor location (or a finished
 * pallet on PAL-02/03) to a free floor location; orders go before the automatic work.
 */
export class PalletJackOperator extends FloorWorker {
  constructor({ rules, parent, line, layout, log }) {
    const jack = buildPalletJack();
    const g = layout.geo;
    const palZ = layout.palSlots.map((s) => s.pos.z);
    // between the forklift's front lane and the front cross aisle, clear of a forklift waiting on
    // the front lane with its forks toward an aisle
    const lane = g.xDock + 3.85;
    const home = V(lane, Math.max(...palZ)); // parked in line with PAL-02, forks toward it
    super({
      rules, parent, colors: { vest: 0xff3b8d, shirt: 0x2d2d2d, helmet: 0xffd21f }, name: 'Pallet jack operator',
      vehicle: jack.group, arm: jack.forkLength / 2 + 0.95, c: home, yaw: -Math.PI / 2, speed: 0.85,
    });
    this.forks = jack.forks;
    this.forkY = this.forks.position.y;
    this.L = layout;
    this.g = g;
    this.line = line;
    this.lane = lane;
    this.home = home;
    this.log = log || (() => {});
    this.moved = 0;
    this.orders = []; // { from, to } given in the UI
    this.pending = false; // waiting to begin an automatic job, or walking back: an order goes first
    this.state = 'Waiting for a finished pallet';
  }

  /** Floor location for the finished pallet at P: its origin when that is a free floor location. */
  _target(P) {
    const o = P.group ? this.L.slotByLabel.get(P.group) : null;
    if (o && o.level === 1 && !o.pallet && !o.reserved) return o;
    if (o?.awaitReturn) o.awaitReturn = null; // cannot go back there: free the hold
    const free = this.L.rackSlots.filter((s) => s.level === 1 && !s.pallet && !s.reserved && !s.awaitReturn);
    const from = V(this.g.xFront, P.pos.z);
    return free.sort((a, b) => a.pos.distanceTo(from) - b.pos.distanceTo(from))[0] ?? null;
  }

  // ------------------------------------------------------------------ orders (from the UI form)
  /** Why `s` cannot be the source of an order (null: it can). */
  fromError(s) {
    if (!s) return 'Choose a location';
    if (s.reserved) return `${s.label} is busy`;
    if (s.kind === 'palletizer') return s.pallet && this.line?.pal?.isDone(s) ? null : `${s.label} has no finished pallet`;
    if (s.kind !== 'rack' || s.level !== 1) return `${s.label}: the pallet jack only works on the floor (level 1 locations, PAL-02/03)`;
    return s.pallet ? null : `${s.label} has no pallet`;
  }
  /** Why `s` cannot be the destination of an order from `from` (null: it can). */
  toError(s, from) {
    if (!s) return 'Choose a location';
    if (s === from) return 'Source and destination are the same';
    if (s.kind !== 'rack' || s.level !== 1) return `${s.label}: the pallet jack only puts pallets on floor locations (level 1)`;
    if (s.pallet) return `${s.label} is not empty`;
    if (s.reserved) return `${s.label} is busy`;
    if (s.awaitReturn && !(from?.kind === 'palletizer' && from.group === s.label)) return `${s.label} is kept free for its returning pallet`;
    return null;
  }
  /** Queue a move from → to; returns an error message or null. */
  order(from, to) {
    const err = this.fromError(from) ?? this.toError(to, from);
    if (err) return err;
    this.orders.push({ from, to });
    this.log(`Pallet jack order: ${from.label} → ${to.label}`);
    // start at once: drop an automatic job not begun yet, or the walk back to the parking place
    if (this.pending) {
      this.queue.length = 0;
      this.current = null;
      this.pending = false;
    }
    return null;
  }

  plan() {
    // orders first, then finished pallets from the palletizing positions
    while (this.orders.length) {
      const o = this.orders[0];
      const err = this.fromError(o.from) ?? this.toError(o.to, o.from);
      if (!err) return this._start(o.from, o.to, () => this.orders.shift());
      this.orders.shift();
      this.log(`Pallet jack order ${o.from.label} → ${o.to.label} dropped: ${err}`);
    }
    const pal = this.line?.pal;
    if (!pal) return;
    const P = this.L.palSlots.find((s) => pal.isDone(s) && !s.reserved);
    if (!P) return void (this.state = 'Waiting for a finished pallet');
    const to = this._target(P);
    if (!to) return void (this.state = 'Waiting: no free floor location');
    this._start(P, to);
  }

  /** Take the zone (palletizing source) and the aisles at once, from the parking place, then go. */
  _start(from, to, onStart = () => {}) {
    const aisleOf = (s) => this.g.aisles.find((a) => a.A === s.aisle);
    const aisles = [...new Set([from, to].filter((s) => s.kind === 'rack').map((s) => s.aisle))];
    const zone = from.kind === 'palletizer';
    const takeAisles = () => {
      const got = [];
      for (const A of aisles) {
        if (this.rules.takeAisle(A, this)) got.push(A);
        else {
          for (const B of got) this.rules.freeAisle(B, this);
          return A;
        }
      }
      return null;
    };
    if (!zone) {
      // an order between floor locations: set off at once, the locations reserved, and wait for
      // the aisles (taken together) at a waiting point before the source aisle, off the
      // forklift's lanes
      from.reserved = to.reserved = true;
      onStart();
      const zs = aisleOf(from).z;
      this.queue.push(
        { type: 'go', lead: true, points: [V(this.lane, zs + 3.3)], status: `Going to ${from.label} with the pallet jack` },
        {
          type: 'until',
          test: () => {
            const busy = takeAisles();
            return busy ? this._halt(`Waiting: aisle ${busy} is busy`) : true;
          },
        },
        ...this._trip(from, to, aisleOf(to), aisles),
      );
      return;
    }
    this.pending = true; // an order may still take its place
    this.queue.push({
      type: 'until',
      test: () => {
        if (from.reserved || !from.pallet || to.reserved || to.pallet) return (this.queue.length = 0), true; // taken meanwhile: plan again
        if (!this.rules.takeZone(this)) return this._halt('Waiting: the forklift is at the palletizing positions');
        const busy = takeAisles();
        if (busy) {
          this.rules.freeZone(this);
          return this._halt(`Waiting: aisle ${busy} is busy`);
        }
        this.pending = false;
        from.reserved = to.reserved = true;
        onStart();
        this.queue.push(...this._trip(from, to, aisleOf(to), aisles));
        return true;
      },
    });
  }

  _trip(from, to, aisle, aisles) {
    const lane = this.lane, zc = aisle.z;
    const towardRack = (s) => (s.pos.z < (this.g.aisles.find((a) => a.A === s.aisle).z) ? Math.PI : 0); // forks toward the rack row
    let pallet = null, sku = null;
    const label = `${from.label} → ${to.label}`;
    const take = {
      type: 'call', fn: () => {
        pallet = from.pallet;
        sku = from.sku;
        this.forks.attach(pallet);
        from.pallet = null;
        from.sku = null;
        if (from.kind === 'palletizer') {
          // its cartons will not go back to where they came from: give up the hold there
          const o = from.group ? this.L.slotByLabel.get(from.group) : null;
          if (o && o !== to && o.awaitReturn) o.awaitReturn = null;
          this.line.pal.palletRemoved(from);
        }
      },
    };
    const steps = [];
    if (from.kind === 'palletizer') {
      steps.push(
        { type: 'go', lead: true, points: [V(lane, from.pos.z)], status: `Going to ${from.label} with the pallet jack` },
        { type: 'go', lead: true, slow: true, points: [V(from.pos.x, from.pos.z)], status: `Sliding the forks under the pallet at ${from.label}` },
        take,
        { type: 'lift', y: this.forkY + 0.12, status: 'Pumping the pallet up' },
        { type: 'go', lead: false, slow: true, points: [V(lane, from.pos.z)], status: `Pulling the pallet out of ${from.label}` },
        { type: 'call', fn: () => ((from.reserved = false), this.rules.freeZone(this)) },
        { type: 'go', lead: false, points: [V(lane, zc), V(to.pos.x, zc)], status: `Pulling ${sku ?? 'the pallet'} to ${to.label}` },
      );
    } else {
      const zs = this.g.aisles.find((a) => a.A === from.aisle).z;
      steps.push(
        { type: 'go', lead: true, points: [V(lane, zs), V(from.pos.x, zs)], status: `Going to ${from.label} with the pallet jack` },
        { type: 'turn', yaw: towardRack(from), status: `Turning toward ${from.label}` },
        { type: 'go', lead: true, slow: true, points: [V(from.pos.x, from.pos.z)], status: `Sliding the forks under the pallet at ${from.label}` },
        take,
        { type: 'lift', y: this.forkY + 0.12, status: 'Pumping the pallet up' },
        { type: 'go', lead: false, slow: true, points: [V(from.pos.x, zs)], status: `Pulling the pallet out of ${from.label}` },
        { type: 'call', fn: () => (from.reserved = false) },
        {
          type: 'go', lead: false, status: () => `Pulling ${sku} to ${to.label}`,
          points: from.aisle === to.aisle ? [V(to.pos.x, zc)] : [V(lane, zs), V(lane, zc), V(to.pos.x, zc)],
        },
      );
    }
    steps.push(
      { type: 'turn', yaw: towardRack(to), status: `Turning toward ${to.label}` },
      { type: 'go', lead: true, slow: true, points: [V(to.pos.x, to.pos.z)], status: `Pushing the pallet into ${to.label}` },
      { type: 'lift', y: this.forkY, status: 'Lowering the pallet' },
      {
        type: 'call', fn: () => {
          this.L.putPallet(to, pallet, sku);
          const back = to.awaitReturn;
          to.awaitReturn = null;
          to.reserved = false;
          this.moved++;
          this.log(back ? `Pallet jack: returned ${sku} to ${to.label}, where its cartons came from` : `Pallet jack: moved ${sku} ${label}`);
        },
      },
      { type: 'go', lead: false, slow: true, points: [V(to.pos.x, zc)], status: 'Pulling the forks out' },
      { type: 'go', lead: true, points: [V(lane, zc)], status: 'Leaving the aisle' },
      { type: 'go', lead: true, points: [V(lane, zc + 3.2)], status: 'Going back' },
      // from here on (walking back to park) a new order goes first
      { type: 'call', fn: () => (aisles.forEach((A) => this.rules.freeAisle(A, this)), (this.pending = true)) },
      { type: 'go', lead: true, points: [this.home.clone()], status: 'Going back' },
      { type: 'turn', yaw: -Math.PI / 2, status: 'Parking the pallet jack' },
      { type: 'call', fn: () => ((this.pending = false), (this.state = 'Waiting for a finished pallet')) },
    );
    return steps;
  }
}

/**
 * Picker with a DeskRack cart in the rack warehouse: the floor level (level 1) of the racks is
 * the picking zone. Aisle by aisle (A, B, C, D, C, B, ...) the picker pushes the cart from the
 * back cross aisle into the aisle, stops at a few floor pallets, takes goods off each pallet
 * onto the cart, turns round at the last one and goes on to the next aisle.
 */
export const ITEM = [0.26, 0.18, 0.2]; // a picked item (w along the cart's X, h, d along its Z)

/**
 * The DeskRack's mesh as a collider for the picked items: rays cast straight down through the
 * model find the up-facing shelf surfaces inside it (above the base, below the frame's top, with
 * room above for an item). An item place is where the item's whole footprint rests on one shelf,
 * and places on a shelf do not overlap. Returns the places in the object's own frame
 * ({ pos, rx, rz }: the item's centre and its tilt with the sloped tray), the top shelf first.
 */
export function shelfPlaces(object, [w, h, d] = ITEM) {
  const g = object.clone();
  g.position.set(0, 0, 0);
  g.rotation.set(0, 0, 0);
  g.updateMatrixWorld(true);
  const bb = new THREE.Box3().setFromObject(g);
  const rc = new THREE.Raycaster();
  const down = new THREE.Vector3(0, -1, 0);
  const n = new THREE.Vector3();
  const STEP = 0.04;
  const cache = new Map();
  /** Shelf surface heights under grid point (i, j). */
  const surfaces = (i, j) => {
    const k = `${i},${j}`;
    if (cache.has(k)) return cache.get(k);
    rc.set(new THREE.Vector3(i * STEP, bb.max.y + 1, j * STEP), down);
    const out = [];
    let above = Infinity; // the nearest thing above along the ray
    for (const hit of rc.intersectObject(g, true)) {
      const y = hit.point.y;
      n.copy(hit.face.normal).transformDirection(hit.object.matrixWorld);
      if (n.y > 0.85 && y > bb.min.y + 0.2 && y < bb.max.y - 0.3 && above - y > h + 0.04) out.push(y);
      above = y;
    }
    cache.set(k, out);
    return out;
  };
  // corners of the footprint, in grid steps (slightly inside the item)
  const ci = Math.floor(w / 2 / STEP), cj = Math.floor(d / 2 / STEP);
  const places = [];
  const i0 = Math.ceil(bb.min.x / STEP) + ci, i1 = Math.floor(bb.max.x / STEP) - ci;
  const j0 = Math.ceil(bb.min.z / STEP) + cj, j1 = Math.floor(bb.max.z / STEP) - cj;
  for (let i = i0; i <= i1; i++) {
    for (let j = j0; j <= j1; j++) {
      for (const y0 of surfaces(i, j)) {
        const ys = [];
        for (const [di, dj] of [[-ci, -cj], [ci, -cj], [-ci, cj], [ci, cj]]) {
          const y = surfaces(i + di, j + dj).find((v) => Math.abs(v - y0) < 0.08);
          if (y === undefined) break;
          ys.push(y);
        }
        if (ys.length < 4) continue;
        const x = i * STEP, z = j * STEP;
        // no overlap with a place already on this shelf
        if (places.some((p) => Math.abs(p.pos.y - y0) < 0.15 && Math.abs(p.pos.x - x) < w + 0.02 && Math.abs(p.pos.z - z) < d + 0.02)) continue;
        const sz = (ys[2] + ys[3] - ys[0] - ys[1]) / 2 / (2 * cj * STEP);
        const sx = (ys[1] + ys[3] - ys[0] - ys[2]) / 2 / (2 * ci * STEP);
        const mid = (ys[0] + ys[1] + ys[2] + ys[3]) / 4;
        const lim = (v) => Math.max(-0.3, Math.min(0.3, v)); // a tray's lip is not its slope
        places.push({ pos: new THREE.Vector3(x, mid + h / 2 + 0.004, z), rx: lim(-Math.atan(sz)), rz: lim(Math.atan(sx)), y0 });
      }
    }
  }
  return places.sort((a, b) => b.y0 - a.y0);
}

export class Picker extends FloorWorker {
  constructor({ rules, parent, layout, model, log }) {
    const g = layout.geo;
    const cart = new THREE.Group();
    cart.name = 'DeskRack cart';
    const m = model.clone();
    m.rotation.y = 0; // the cart's handle side toward the picker
    cart.add(m);
    const bb = new THREE.Box3().setFromObject(m);
    const ctr = bb.getCenter(new THREE.Vector3());
    m.position.x -= ctr.x;
    m.position.z -= ctr.z;
    const depth = bb.max.z - bb.min.z;
    const lane = g.xBack + 1.7; // back cross aisle, beside the forklift's lane
    const home = V(lane, g.aisles[0].z - 3.25);
    super({
      rules, parent, colors: { vest: 0x18c8ff, shirt: 0x24324a, helmet: 0xffffff }, name: 'Picker',
      vehicle: cart, arm: depth / 2 + 0.38, c: home, yaw: 0, speed: 0.8,
    });
    this.L = layout;
    this.g = g;
    this.lane = lane;
    this.top = bb.max.y - bb.min.y;
    this.width = bb.max.x - bb.min.x;
    this.log = log || (() => {});
    this.order = [0, 1, 2, 3, 2, 1].filter((k) => k < g.aisles.length);
    this.k = 0;
    this.items = [];
    this.places = shelfPlaces(cart); // where the picked items go on the DeskRack's shelves
    this.picked = 0;
    this.state = 'Starting the picking round';
  }

  plan() {
    const aisle = this.g.aisles[this.order[this.k % this.order.length]];
    this.k++;
    const zc = aisle.z, lane = this.lane;
    // a few floor pallets with goods, in the order the picker comes to them (from the back)
    const stock = this.L.rackSlots.filter((s) => s.aisle === aisle.A && s.level === 1 && s.pallet && s.sku && s.sku !== 'EMPTY' && !s.reserved);
    const picks = stock.sort(() => Math.random() - 0.5).slice(0, 3).sort((a, b) => b.pos.x - a.pos.x);
    const dir = this.c.z <= zc ? 1 : -1; // coming from the -Z or the +Z side
    const wait = V(lane, zc - 3.25 * dir);
    if (!picks.length) {
      this.queue.push({ type: 'go', lead: true, points: [wait], status: `Nothing to pick in aisle ${aisle.A}` });
      return;
    }
    const steps = [
      { type: 'go', lead: true, points: [wait], status: `Going to aisle ${aisle.A}` },
      { type: 'until', test: () => this.rules.takeAisle(aisle.A, this) || this._halt(`Waiting: aisle ${aisle.A} is busy`) },
      { type: 'go', lead: true, points: [V(lane, zc)], status: `Into aisle ${aisle.A}` },
    ];
    for (const s of picks) {
      const side = s.pos.z < zc ? -1 : 1;
      const stop = V(s.pos.x - (this.arm - 0.3), zc); // the person (behind the cart) next to the pallet
      const at = V(s.pos.x, zc + side * 1.45); // in front of the pallet
      const cartSide = V(stop.x, zc + side * (this.width / 2 + 0.3));
      steps.push(
        { type: 'go', lead: true, points: [stop], status: `Pushing the DeskRack to ${s.label}` },
        { type: 'detach' },
        { type: 'walk', points: [at], status: `Picking at ${s.label}` },
        { type: 'face', yaw: side < 0 ? Math.PI : 0 },
        { type: 'reach', to: 1, status: `Picking at ${s.label}` },
        { type: 'wait', t: 2.5, status: `Picking goods from ${s.sku} at ${s.label}` },
        { type: 'call', fn: () => this._takeItem() },
        { type: 'reach', to: 0 },
        { type: 'walk', points: [cartSide], status: 'Putting the goods on the DeskRack' },
        { type: 'face', yaw: side < 0 ? 0 : Math.PI },
        { type: 'reach', to: 1 },
        { type: 'call', fn: () => this._putItem(s) },
        { type: 'reach', to: 0 },
        { type: 'attach' },
      );
    }
    steps.push(
      { type: 'go', lead: true, points: [V(lane, zc)], status: `Out of aisle ${aisle.A}` },
      { type: 'go', lead: true, points: [V(lane, zc + 2.5 * this._next(zc))], status: 'On to the next aisle' },
      { type: 'call', fn: () => this.rules.freeAisle(aisle.A, this) },
    );
    this.queue.push(...steps);
  }
  /** Which way the next aisle is (+1: +Z). */
  _next(zc) {
    const a = this.g.aisles[this.order[this.k % this.order.length]];
    return a.z >= zc ? 1 : -1;
  }

  _takeItem() {
    const colors = [0xc9a26b, 0xd6c3a0, 0x9fb7d6, 0xe8e2d4];
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(...ITEM),
      new THREE.MeshStandardMaterial({ color: colors[Math.floor(Math.random() * colors.length)], roughness: 0.85 }),
    );
    box.castShadow = true;
    this.root.add(box);
    box.position.set(0, 0.8, 0.36);
    this.carry = box;
  }
  _putItem(s) {
    const box = this.carry;
    this.carry = null;
    if (!box) return;
    if (this.items.length >= Math.max(1, this.places.length)) {
      for (const b of this.items) b.removeFromParent();
      this.log(`Picker: DeskRack full (${this.items.length} items), emptied`);
      this.items = [];
    }
    // on the next free place on a shelf inside the DeskRack (see shelfPlaces)
    const p = this.places[this.items.length];
    this.veh.attach(box);
    if (p) {
      box.position.copy(p.pos);
      box.rotation.set(p.rx, 0, p.rz);
    } else box.position.set(0, this.top + ITEM[1] / 2, 0);
    this.items.push(box);
    this.picked++;
    this.lastPick = s.label;
  }
}
