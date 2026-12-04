import * as THREE from 'three';

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const HIP_STAND = 0.93;
const HIP_SIT = 0.5;

/** Simple jointed worker figure, facing +Z: hips > torso/head/arms, hips > thighs > shins. */
function buildFigure(colors) {
  const m = (color, rough = 0.7) => new THREE.MeshStandardMaterial({ color, roughness: rough });
  const skin = m(0xe0b08a), trousers = m(0x283244), vest = m(colors.vest, 0.5), shirt = m(colors.shirt);
  const stripe = m(0xd9dde2, 0.3), shoe = m(0x16181c), helmet = m(colors.helmet, 0.35), hair = m(0x3b2a1e);
  const mesh = (geo, mat, x, y, z, parent) => {
    const o = new THREE.Mesh(geo, mat);
    o.position.set(x, y, z);
    o.castShadow = true;
    parent.add(o);
    return o;
  };
  const root = new THREE.Group();
  const hips = new THREE.Group();
  root.add(hips);
  mesh(new THREE.BoxGeometry(0.34, 0.16, 0.2), trousers, 0, 0, 0, hips);
  mesh(new THREE.CapsuleGeometry(0.17, 0.32, 4, 12), shirt, 0, 0.33, 0, hips).scale.set(1.05, 1, 0.68);
  mesh(new THREE.CapsuleGeometry(0.175, 0.26, 4, 12), vest, 0, 0.32, 0, hips).scale.set(1.08, 1, 0.72);
  for (const y of [0.24, 0.36]) mesh(new THREE.BoxGeometry(0.39, 0.03, 0.27), stripe, 0, y, 0, hips);
  mesh(new THREE.CylinderGeometry(0.05, 0.055, 0.08), skin, 0, 0.62, 0, hips);
  const head = mesh(new THREE.SphereGeometry(0.105, 20, 14), skin, 0, 0.74, 0.01, hips);
  head.scale.set(0.92, 1.08, 1);
  mesh(new THREE.SphereGeometry(0.108, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), hair, 0, 0.76, -0.01, hips);
  const hat = mesh(new THREE.SphereGeometry(0.125, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), helmet, 0, 0.79, 0, hips);
  hat.scale.set(1, 0.8, 1.08);
  mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.012, 20), helmet, 0, 0.79, 0.02, hips);

  const arms = [-1, 1].map((sx) => {
    const sh = new THREE.Group();
    sh.position.set(sx * 0.215, 0.52, 0);
    hips.add(sh);
    mesh(new THREE.CapsuleGeometry(0.05, 0.24, 4, 10), vest, 0, -0.14, 0, sh);
    const fore = new THREE.Group();
    fore.position.set(0, -0.3, 0);
    sh.add(fore);
    mesh(new THREE.CapsuleGeometry(0.043, 0.22, 4, 10), shirt, 0, -0.13, 0, fore);
    mesh(new THREE.SphereGeometry(0.048, 12, 8), skin, 0, -0.28, 0, fore);
    return { sh, fore };
  });
  const legs = [-1, 1].map((sx) => {
    const hip = new THREE.Group();
    hip.position.set(sx * 0.1, -0.03, 0);
    hips.add(hip);
    mesh(new THREE.CapsuleGeometry(0.07, 0.32, 4, 10), trousers, 0, -0.22, 0, hip);
    const knee = new THREE.Group();
    knee.position.set(0, -0.44, 0);
    hip.add(knee);
    mesh(new THREE.CapsuleGeometry(0.058, 0.32, 4, 10), trousers, 0, -0.21, 0, knee);
    mesh(new THREE.BoxGeometry(0.1, 0.07, 0.24), shoe, 0, -0.44, 0.05, knee);
    return { hip, knee };
  });
  return { root, hips, arms, legs };
}

/**
 * Production operator (OP1, OP2 on the floor plan). Sits at the table; when an incoming rack
 * holds a carton nobody else is fetching, walks there along the walkway, takes the topmost
 * carton, carries it back, sits down and works on it for workTime seconds. The carton is then
 * used up. The AMR has right of way in its corridor: operators wait at its edge.
 *
 * Actions: pose (sit/stand) | walk (polyline) | turn | reach | wait | call
 */
export class Operator {
  constructor(place, opts, prod, amr) {
    this.name = place.name;
    this.place = place;
    this.opts = opts;
    this.prod = prod;
    this.amr = amr;
    const fig = buildFigure(place.name === 'OP1'
      ? { vest: 0xff7a00, shirt: 0x2d4f8a, helmet: 0xffffff }
      : { vest: 0xd8ff1f, shirt: 0x6b2d2d, helmet: 0x1e6fff });
    Object.assign(this, fig);
    this.root.name = place.name;
    this.root.position.copy(place.seat);
    this.root.rotation.y = place.yaw;
    this.sit = 1;
    this.phase = 0;
    this.speedNow = 0;
    this.carry = 0;
    this.reach = 0;
    this.carton = null;
    this.queue = [];
    this.current = null;
    this.state = 'Waiting for cartons';
    this.used = 0;
    this._pose(0);
  }

  get busy() {
    return !!this.current || this.queue.length > 0;
  }

  /** Nearest incoming rack (standing on its location) with a carton nobody is fetching yet. */
  _target() {
    const free = this.prod.slots.filter((s) => s.rack && !s.reserved && s.rack.load - s.rack.claims > 0);
    const p = this.place.seat;
    return free.sort((a, b) => a.face.distanceTo(p) - b.face.distanceTo(p))[0] ?? null;
  }

  _plan() {
    const s = this._target();
    if (!s) return;
    const rack = s.rack;
    rack.claims++;
    const seat = this.place.seat;
    const wx = this.place.walkways[s.walkway];
    const out = [new THREE.Vector3(wx, 0, seat.z), new THREE.Vector3(wx, 0, s.face.z), s.face.clone()];
    const back = [new THREE.Vector3(wx, 0, s.face.z), new THREE.Vector3(wx, 0, seat.z), seat.clone()];
    this.queue.push(
      { type: 'pose', sit: 0, status: `Standing up: carton waiting at ${s.label}` },
      { type: 'walk', points: out, status: `Walking to ${s.label}` },
      { type: 'turn', yaw: Math.atan2(s.pos.x - s.face.x, s.pos.z - s.face.z) },
      { type: 'reach', to: 1, status: `Taking a carton from ${s.label}` },
      {
        type: 'call', fn: () => {
          rack.claims--;
          let k = -1;
          rack.cartons.forEach((c, i) => c && (k < 0 || rack.slots[i].y > rack.slots[k].y) && (k = i));
          if (k < 0) return;
          this.carton = rack.cartons[k];
          rack.cartons[k] = null;
          this.root.attach(this.carton);
          this.carton.position.set(0, 0.78, 0.4);
          this.carton.rotation.set(0, Math.PI / 2, 0);
          this.carry = 1;
        },
      },
      { type: 'reach', to: 0 },
      { type: 'walk', points: back, status: 'Carrying the carton to the table' },
      { type: 'turn', yaw: this.place.yaw },
      { type: 'pose', sit: 1, status: 'Sitting down' },
      {
        type: 'call', fn: () => {
          if (!this.carton) return;
          this.root.parent.attach(this.carton);
          this.carton.position.copy(this.place.desk);
          this.carton.rotation.set(0, Math.PI / 2, 0);
          this.carry = 0;
        },
      },
      { type: 'wait', t: this.opts.workTime, status: 'Working on the carton' },
      {
        type: 'call', fn: () => {
          if (!this.carton) return;
          this.carton.removeFromParent();
          this.carton = null;
          this.used++;
        },
      },
    );
  }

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
   * Traffic rule: stepping into the AMR's corridor only while the AMR is not working within
   * 3.5 m. Inside the corridor the operator keeps walking (the AMR waits for them).
   */
  _blocked(p) {
    const inC = this.prod.inCorridor;
    if (!inC(p) || inC(this.root.position)) return false;
    const a = this.amr.root.position;
    return this.amr.working && Math.hypot(p.x - a.x, p.z - a.z) < 3.5;
  }

  _step(a, dt) {
    const o = this.opts;
    const pos = this.root.position;
    switch (a.type) {
      case 'pose': {
        const d = a.sit - this.sit;
        const max = dt / 0.8;
        this.sit = Math.abs(d) <= max ? a.sit : this.sit + Math.sign(d) * max;
        return this.sit === a.sit;
      }
      case 'reach': {
        const d = a.to - this.reach;
        const max = dt / 0.5;
        this.reach = Math.abs(d) <= max ? a.to : this.reach + Math.sign(d) * max;
        return this.reach === a.to;
      }
      case 'turn':
        return this._turn(a.yaw, dt);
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
      case 'wait':
        a.t -= dt;
        return a.t <= 0;
      case 'call':
        a.fn();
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

  /** Blend sitting, walking (leg and arm swing), carrying and reaching. */
  _pose(dt) {
    const s = this.sit;
    this.phase += dt * this.speedNow * 5.5;
    const walk = this.speedNow > 0 ? 1 : 0;
    this.swing = (this.swing ?? 0) + ((walk ? 1 : 0) - (this.swing ?? 0)) * Math.min(1, dt * 8);
    const sw = Math.sin(this.phase) * 0.5 * this.swing * (1 - s);
    this.hips.position.y = HIP_STAND + (HIP_SIT - HIP_STAND) * s;
    this.legs.forEach(({ hip, knee }, i) => {
      const side = i ? 1 : -1;
      hip.rotation.x = (-Math.PI / 2) * s + side * sw;
      knee.rotation.x = (Math.PI / 2) * s + Math.max(0, -side * sw) * 1.2;
    });
    const work = s * (this.carton ? 0.9 : 0.55); // hands on the table while seated
    this.arms.forEach(({ sh, fore }, i) => {
      const side = i ? 1 : -1;
      const carry = this.carry * (1 - s);
      sh.rotation.x = -side * sw * 0.8 * (1 - carry) - carry * 0.55 - this.reach * 1.1 - work;
      sh.rotation.z = side * (0.08 + carry * 0.12);
      fore.rotation.x = -carry * 0.9 - this.reach * 0.3 - s * 0.6;
    });
  }
}
