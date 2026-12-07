import * as THREE from 'three';

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const WHEEL_RADIUS = { WheelFL: 0.33, WheelFR: 0.33, WheelRL: 0.25, WheelRR: 0.25 };

/**
 * Forklift driven by a queue of primitive actions:
 *   { type: 'drive', points }   follow a polyline (turns in place at corners)
 *   { type: 'turn', yaw }       rotate in place to a heading
 *   { type: 'move', dist }      creep straight forward (+) / reverse (-)
 *   { type: 'lift', h }         raise/lower the fork carriage to height h
 *   { type: 'call', fn }        run a callback
 *   { type: 'wait', t }         pause
 *   { type: 'until', test }     wait for a condition
 * Every action may carry a `status` string shown in the UI.
 * Local +Z is the front (fork side), heading yaw = atan2(dx, dz).
 */
export class Forklift {
  constructor(model, opts) {
    this.opts = opts;
    this.root = new THREE.Group();
    this.root.name = 'Forklift';
    this.root.add(model);

    this.carriage = model.getObjectByName('Carriage');
    this.mastInner = model.getObjectByName('MastInner');
    this.carriageBase = this.carriage.position.y;
    this.mastBase = this.mastInner.position.y;
    this.wheels = Object.keys(WHEEL_RADIUS).map((n) => model.getObjectByName(n)).filter(Boolean);

    const beacon = model.getObjectByName('Beacon');
    this.beaconMat = null;
    beacon?.traverse((o) => {
      if (o.isMesh) {
        o.material = o.material.clone();
        this.beaconMat = o.material;
      }
    });

    this.lift = 0;
    this.speed = 0;
    this.queue = [];
    this.current = null;
    this.load = null; // { pallet, sku }
    this.node = null;
    this.state = 'Idle';
    this.odometer = 0;
    this._t = 0;
    this._moving = false;
  }

  get position() {
    return this.root.position;
  }
  get yaw() {
    return this.root.rotation.y;
  }
  set yaw(v) {
    this.root.rotation.y = wrap(v);
  }
  get busy() {
    return !!this.current || this.queue.length > 0;
  }

  place(pos, yaw, node) {
    this.root.position.set(pos.x, 0, pos.z);
    this.yaw = yaw;
    this.node = node;
  }

  setLift(h) {
    this.lift = h;
    this.carriage.position.y = this.carriageBase + h;
    this.mastInner.position.y = this.mastBase + h * 0.55;
  }

  enqueue(actions) {
    this.queue.push(...actions);
  }

  update(dt) {
    this._t += dt;
    this._moving = false;
    for (let guard = 0; guard < 16; guard++) {
      if (!this.current) {
        this.current = this.queue.shift() || null;
        if (!this.current) {
          this.state = 'Idle';
          break;
        }
      }
      const a = this.current;
      if (a.status) this.state = a.status;
      if (!this._step(a, dt)) break;
      this.current = null;
    }

    if (this.beaconMat) {
      const on = this._moving ? (Math.sin(this._t * 12) > 0 ? 6 : 0.2) : 0.4;
      this.beaconMat.emissiveIntensity = on;
    }
  }

  _step(a, dt) {
    switch (a.type) {
      case 'drive': return this._drive(a, dt);
      case 'turn': {
        // nobody close by while turning on the spot (the forks swing round)
        const why = Math.abs(wrap(a.yaw - this.yaw)) > 1e-3 && this.rules?.turnBlocked(this);
        if (why) return (this.state = why), false;
        return this._turnToward(a.yaw, dt);
      }
      case 'move': return this._move(a, dt);
      case 'lift': return this._lift(a, dt);
      case 'call': a.fn(this); return true;
      case 'wait': a.t -= dt; return a.t <= 0;
      case 'until': return a.test(this);
      default: return true;
    }
  }

  _turnToward(target, dt) {
    const diff = wrap(target - this.yaw);
    const max = this.opts.turnSpeed * dt;
    if (Math.abs(diff) <= max) {
      this.yaw = target;
      return true;
    }
    this.yaw = this.yaw + Math.sign(diff) * max;
    this._moving = true;
    return false;
  }

  _drive(a, dt) {
    a.i ??= 0;
    const pos = this.root.position;
    while (a.i < a.points.length) {
      const t = a.points[a.i];
      if (Math.hypot(t.x - pos.x, t.z - pos.z) > 1e-3) break;
      a.i++;
    }
    if (a.i >= a.points.length) {
      if (a.node) this.node = a.node;
      return true;
    }
    const t = a.points[a.i];
    const dx = t.x - pos.x, dz = t.z - pos.z;
    const dist = Math.hypot(dx, dz);
    // people: no aisle with a person in it, stop for anyone in the way
    const why = this.rules?.driveBlocked(this, a, t);
    if (why) {
      this.state = why;
      this.speed = 0;
      return false;
    }
    if (a.status && this.state !== a.status) this.state = a.status;
    if (!this._turnToward(Math.atan2(dx, dz), dt)) {
      this.speed = 0;
      return false;
    }
    const o = this.opts;
    const vmax = o.speed * (this.load ? 0.7 : 1);
    this.speed = Math.min(this.speed + o.accel * dt, vmax, Math.sqrt(2 * o.accel * dist) + 0.05);
    const step = Math.min(this.speed * dt, dist);
    pos.x += (dx / dist) * step;
    pos.z += (dz / dist) * step;
    this._roll(step);
    if (step >= dist - 1e-6) {
      pos.x = t.x;
      pos.z = t.z;
      this.speed = 0;
      a.i++;
    }
    return false;
  }

  _move(a, dt) {
    const pos = this.root.position;
    if (!a.target) {
      a.target = new THREE.Vector3(
        pos.x + Math.sin(this.yaw) * a.dist, 0, pos.z + Math.cos(this.yaw) * a.dist,
      );
    }
    const dx = a.target.x - pos.x, dz = a.target.z - pos.z;
    const dist = Math.hypot(dx, dz);
    const v = Math.min(this.opts.creep, Math.sqrt(2 * this.opts.accel * dist) + 0.04);
    const step = Math.min(v * dt, dist);
    if (dist < 1e-6 || step >= dist) {
      pos.x = a.target.x;
      pos.z = a.target.z;
      this._roll(dist * Math.sign(a.dist));
      return true;
    }
    pos.x += (dx / dist) * step;
    pos.z += (dz / dist) * step;
    this._roll(step * Math.sign(a.dist));
    return false;
  }

  _lift(a, dt) {
    const d = a.h - this.lift;
    const max = this.opts.liftSpeed * dt;
    if (Math.abs(d) <= max) {
      this.setLift(a.h);
      return true;
    }
    this.setLift(this.lift + Math.sign(d) * max);
    return false;
  }

  _roll(dist) {
    this._moving = true;
    this.odometer += Math.abs(dist);
    for (const w of this.wheels) w.rotation.x += dist / WHEEL_RADIUS[w.name];
  }
}
