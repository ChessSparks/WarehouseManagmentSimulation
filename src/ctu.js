import * as THREE from 'three';

/**
 * CTU geometry in its local frame (Three.js axes, +Z = front / handler side).
 * Must match CTU_SHELVES, CTU_TRAY and the handler/shelf positions in blender/build_models.py.
 */
export const CTU_DIM = { shelves: [0.42, 1.0, 1.58, 2.16, 2.74], trayY: 0.75, handlerZ: 0.42, shelfZ: -0.38 };

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const ease = (t) => t * t * (3 - 2 * t);

/**
 * Case-handling mobile robot at the end of the conveyor. It takes a carton onto its
 * handler, lifts it to a free shelf and slides it in. When all shelves are full it
 * drives to the outbound point, unloads and comes back.
 *
 * Actions: drive (polyline) | turn | lift | slide (move a carton) | wait | call
 */
export class CTURobot {
  constructor(model, opts, { park, yaw, route }) {
    this.opts = opts;
    this.root = new THREE.Group();
    this.root.name = 'CTU';
    this.root.add(model);
    this.lift = model.getObjectByName('Lift');
    if (!this.lift) throw new Error('ctu.glb has no node "Lift" (run npm run models)');
    this.liftBase = this.lift.position.y;
    this.park = park.clone();
    this.parkYaw = yaw;
    this.route = route.map((p) => p.clone()); // waypoints from the park position to the outbound point
    this.root.position.copy(park);
    this.root.rotation.y = yaw;

    this.shelves = CTU_DIM.shelves.map(() => null);
    this.queue = [];
    this.current = null;
    this.state = 'Ready at conveyor end';
    this.atPark = true;
    this.delivered = 0;
    this.trips = 0;
    this.hold = false; // UI: keep the CTU away from the conveyor
  }

  get busy() {
    return !!this.current || this.queue.length > 0;
  }
  get stored() {
    return this.shelves.filter(Boolean).length;
  }
  /** Can take a carton from the conveyor right now? */
  get ready() {
    return !this.busy && this.atPark && !this.hold && this.stored < this.shelves.length;
  }

  /** Take `box` (a carton at the conveyor end) and store it on the lowest free shelf. */
  take(box) {
    const k = this.shelves.findIndex((s) => !s);
    this.shelves[k] = box;
    const { trayY, handlerZ, shelfZ } = CTU_DIM;
    this.enqueue([
      {
        type: 'call', fn: () => {
          this.lift.attach(box);
          box.rotation.set(0, Math.PI / 2, 0);
        },
      },
      { type: 'slide', box, to: new THREE.Vector3(0, trayY, handlerZ), status: 'Taking carton from conveyor' },
      { type: 'lift', h: CTU_DIM.shelves[k] - trayY, status: `Lifting carton to shelf ${k + 1}` },
      { type: 'slide', box, to: new THREE.Vector3(0, trayY, shelfZ), status: `Storing on shelf ${k + 1}` },
      { type: 'call', fn: () => this.root.attach(box) },
      { type: 'lift', h: 0, status: 'Lowering handler' },
    ]);
    if (this.stored === this.shelves.length) this.depart();
  }

  /** Drive to the outbound point, unload, come back. */
  depart() {
    const r = this.route;
    this.atPark = false;
    this.enqueue([
      { type: 'drive', points: r, status: `Full (${this.shelves.length} cartons): driving to outbound` },
      { type: 'wait', t: this.opts.unloadTime, status: 'Unloading at outbound' },
      {
        type: 'call', fn: () => {
          for (const b of this.shelves) b?.removeFromParent();
          this.delivered += this.stored;
          this.trips++;
          this.shelves = this.shelves.map(() => null);
        },
      },
      { type: 'drive', points: [...r.slice(0, -1).reverse(), this.park], status: 'Returning to conveyor end' },
      { type: 'turn', yaw: this.parkYaw, status: 'Docking at conveyor end' },
      { type: 'call', fn: () => (this.atPark = true) },
    ]);
  }

  enqueue(actions) {
    this.queue.push(...actions);
  }

  update(dt) {
    for (let guard = 0; guard < 8; guard++) {
      if (!this.current) {
        this.current = this.queue.shift() || null;
        if (!this.current) {
          this.state = this.hold ? 'On hold' : this.atPark ? 'Ready at conveyor end' : 'Idle';
          break;
        }
      }
      const a = this.current;
      if (a.status) this.state = a.status;
      if (!this._step(a, dt)) break;
      this.current = null;
    }
  }

  _step(a, dt) {
    const o = this.opts;
    switch (a.type) {
      case 'slide': {
        if (!a.from) {
          a.from = a.box.position.clone();
          a.t = 0;
        }
        a.t += dt;
        const k = ease(Math.min(1, a.t / o.transferTime));
        a.box.position.lerpVectors(a.from, a.to, k);
        return a.t >= o.transferTime;
      }
      case 'lift': {
        const y = this.lift.position.y - this.liftBase;
        const d = a.h - y;
        const max = o.liftSpeed * dt;
        this.lift.position.y = this.liftBase + (Math.abs(d) <= max ? a.h : y + Math.sign(d) * max);
        return Math.abs(d) <= max;
      }
      case 'turn':
        return this._turn(a.yaw, dt);
      case 'drive': {
        a.i ??= 0;
        const pos = this.root.position;
        const t = a.points[a.i];
        if (!t) return true;
        const dx = t.x - pos.x, dz = t.z - pos.z;
        const dist = Math.hypot(dx, dz);
        if (dist < 1e-3) {
          a.i++;
          return a.i >= a.points.length;
        }
        if (!this._turn(Math.atan2(dx, dz), dt)) return false;
        const step = Math.min(o.speed * dt, dist);
        pos.x += (dx / dist) * step;
        pos.z += (dz / dist) * step;
        return false;
      }
      case 'wait':
        a.t -= dt;
        return a.t <= 0;
      case 'call':
        a.fn(this);
        return true;
      default:
        return true;
    }
  }

  _turn(target, dt) {
    const diff = wrap(target - this.root.rotation.y);
    const max = this.opts.turnSpeed * dt;
    if (Math.abs(diff) <= max) {
      this.root.rotation.y = target;
      return true;
    }
    this.root.rotation.y = wrap(this.root.rotation.y + Math.sign(diff) * max);
    return false;
  }
}
