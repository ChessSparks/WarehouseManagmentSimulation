import * as THREE from 'three';

/**
 * Carton rack geometry in its local frame (Three.js axes; the rack's length runs along Z).
 * Must match RACK_LEVELS, RACK_SLOT_Y, RACK_CONTACT and AMR_TOP in blender/build_models.py.
 */
export const RACK_DIM = { levels: [0.55, 1.05, 1.55], slotZ: 0.3 };
const CONTACT = 0.03; // lift travel until the AMR's plate touches the rack (RACK_CONTACT - AMR_TOP)
const STROKE = 0.08; // full lift travel: the rack's casters come 5 cm off the floor

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
/** Smallest turn that makes two directions parallel (a rack looks the same turned by 180°). */
const wrapHalf = (a) => {
  a = wrap(a);
  return a > Math.PI / 2 ? a - Math.PI : a < -Math.PI / 2 ? a + Math.PI : a;
};
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const worldYaw = (o) => _e.setFromQuaternion(o.getWorldQuaternion(_q), 'YXZ').y;

/** A mobile carton rack: 3 decks x 2 places. */
class CartRack {
  constructor(model, id) {
    this.id = id;
    this.root = new THREE.Group();
    this.root.name = `Rack ${id}`;
    this.root.add(model.clone());
    this.slots = RACK_DIM.levels.flatMap((y) => [new THREE.Vector3(0, y, RACK_DIM.slotZ), new THREE.Vector3(0, y, -RACK_DIM.slotZ)]);
    this.cartons = this.slots.map(() => null);
    this.claims = 0; // cartons operators are on their way to take
  }
  get load() {
    return this.cartons.filter(Boolean).length;
  }
}

/**
 * Autonomous mobile robot that carries carton racks between the CTU handover and the
 * incoming-rack locations of the production warehouse.
 *
 * At the handover it waits under a rack, front toward the production door, while the CTU
 * fills the rack. Then it drives along its lanes to the nearest free incoming location, turns
 * the rack on its lifting turntable to the location's orientation, drives in sideways, lowers
 * the rack and backs out. Without a rack, it drives under the nearest empty rack, lifts it,
 * turns it in line with itself and brings it back to the CTU. The operators empty the racks.
 * It stops for an operator in its way.
 *
 * Actions: route (lane graph) | turn | move (straight, + forward / - reverse) | lift | spin | until | call
 */
export class AMRRobot {
  constructor(models, opts, prod, log = () => {}) {
    this.opts = opts;
    this.P = prod;
    this.graph = prod.graph;
    this.shutter = prod.shutter;
    this.log = log;
    this.group = new THREE.Group();
    this.group.name = 'AMR system';

    this.root = new THREE.Group();
    this.root.name = 'AMR';
    this.root.add(models.amr);
    this.lift = models.amr.getObjectByName('LiftTop');
    if (!this.lift) throw new Error('amr.glb has no node "LiftTop" (run npm run models)');
    this.liftBase = this.lift.position.y;
    this.node = prod.home;
    this.spot = this.graph.get(prod.home).pos.clone();
    this.root.position.copy(this.spot);
    this.root.rotation.y = prod.homeYaw;
    this.group.add(this.root);

    // racks: one under the AMR at the handover, the rest empty on incoming locations;
    // at least one location always stays free, so a full rack can always be set down
    const n = Math.max(2, Math.min(prod.cfg.racks, prod.slots.length));
    this.racks = Array.from({ length: n }, (_, i) => new CartRack(models.rack, i + 1));
    this.lift.position.y = this.liftBase + STROKE;
    this.group.updateMatrixWorld(true);
    this.rack = this.racks[0];
    this.rack.root.position.set(this.spot.x, STROKE - CONTACT, this.spot.z);
    this.rack.root.rotation.y = prod.homeYaw;
    this.group.add(this.rack.root);
    this.group.updateMatrixWorld(true);
    this.lift.attach(this.rack.root);
    for (let i = 1; i < n; i++) this._setDown(this.racks[i], prod.slots[i - 1], true);
    this.operators = []; // set by the line: the AMR stops for them

    this.queue = [];
    this.current = null;
    this.ctx = {};
    this.phase = 'present';
    this.state = 'At the CTU handover';
    this.trips = 0;
    this.delivered = 0; // cartons brought to production
  }

  // ------------------------------------------------------------------ interface used by the CTU
  /** At the handover with a rack that has room? */
  get present() {
    return this.phase === 'present' && !!this.rack && this.rack.load < this.rack.slots.length;
  }
  get load() {
    return this.rack ? this.rack.load : 0;
  }
  /** Driving, turning or lifting (not waiting)? */
  get working() {
    return !!this.current && this.current.type !== 'until' && this.current.type !== 'call';
  }
  /** Next place to fill: bottom deck first, the place farther from the CTU (AMR front) first. */
  freeSlot() {
    const r = this.rack;
    let best = -1, bestKey = Infinity;
    r.slots.forEach((p, i) => {
      if (r.cartons[i]) return;
      const local = this.root.worldToLocal(r.root.localToWorld(p.clone()));
      const key = p.y * 100 - local.z;
      if (key < bestKey) (bestKey = key), (best = i);
    });
    return best;
  }
  slotLevel(i) {
    return this.slotWorld(i).y;
  }
  /** Bottom centre of place i, in world coordinates. */
  slotWorld(i) {
    this.group.updateMatrixWorld(true);
    return this.rack.root.localToWorld(this.rack.slots[i].clone());
  }
  put(box, i) {
    this.rack.root.attach(box);
    box.position.copy(this.rack.slots[i]);
    box.rotation.set(0, 0, 0);
    this.rack.cartons[i] = box;
  }
  /** Called by the CTU once the rack is full. */
  depart() {
    this.phase = 'delivering';
    this.queue.push({ type: 'until', test: () => this._planDelivery(), status: 'Full rack: waiting for a free production location' });
  }

  // ------------------------------------------------------------------ production locations
  get prodSlots() {
    return this.P.slots;
  }
  /** Rack stands on `slot` (lengthwise along Z, as on the floor plan). */
  _setDown(rack, slot, init = false) {
    this.group.attach(rack.root);
    rack.root.position.set(slot.pos.x, 0, slot.pos.z);
    if (init) rack.root.rotation.set(0, 0, 0);
    slot.rack = rack;
  }
  _nearest(slots) {
    const p = this.root.position;
    let best = null;
    for (const s of slots) if (!best || s.pos.distanceToSquared(p) < best.pos.distanceToSquared(p)) best = s;
    return best;
  }

  /** Pick a free location for the full rack and queue the drive there; false = none free yet. */
  _planDelivery() {
    const to = this._nearest(this.prodSlots.filter((s) => !s.rack && !s.reserved));
    if (!to) return false;
    to.reserved = true;
    const rack = this.rack;
    this.queue.push(
      { type: 'route', to: to.node, status: `Driving full rack to ${to.label}` },
      { type: 'turn', yaw: to.yaw, status: `Turning toward ${to.label}` },
      { type: 'spin', world: 0, status: `Turning the rack to fit ${to.label}` },
      { type: 'move', dist: to.approach, status: `Driving into ${to.label}` },
      { type: 'lift', up: false, status: `Setting rack down at ${to.label}` },
      {
        type: 'call', fn: () => {
          this._setDown(rack, to);
          to.reserved = false;
          this.rack = null;
          this.trips++;
          this.delivered += rack.load;
          this.log(`AMR: rack ${rack.id} with ${rack.load} cartons left at ${to.label}`);
        },
      },
      { type: 'spin', status: 'Turning the lift plate back' },
      { type: 'move', dist: -to.approach, status: `Backing out of ${to.label}` },
      {
        type: 'call', fn: () => {
          // no empty rack yet: wait by the door, out of the operators' way
          if (!this._planFetch()) {
            this.queue.push(
              { type: 'route', to: this.P.door, status: 'No empty rack yet: parking by the door' },
              { type: 'until', test: () => this._planFetch(), status: 'Waiting for an empty rack' },
            );
          }
        },
      },
    );
    return true;
  }

  /** Pick an empty rack in production and queue taking it to the CTU; false = none empty yet. */
  _planFetch() {
    // empty, and no operator still fetching from it or loading a trolley next to it
    const from = this._nearest(this.prodSlots.filter((s) => s.rack && !s.rack.load && !s.rack.claims && !s.rack.visits && !s.reserved));
    if (!from) return false;
    from.reserved = true;
    const rack = from.rack;
    const home = this.graph.get(this.P.home).pos;
    const door = this.graph.get(this.P.door).pos;
    this.queue.push(
      { type: 'route', to: from.node, status: `Going to empty rack at ${from.label}` },
      { type: 'turn', yaw: from.yaw, status: `Turning into ${from.label}` },
      { type: 'move', dist: from.approach, status: `Driving under rack ${rack.id}` },
      { type: 'call', fn: (c) => (c.pick = rack) },
      { type: 'lift', up: true, status: `Lifting rack ${rack.id}` },
      { type: 'call', fn: () => ((from.rack = null), (from.reserved = false), (this.rack = rack)) },
      { type: 'move', dist: -from.approach, status: `Backing out of ${from.label}` },
      { type: 'spin', world: 'base', status: 'Turning the rack in line' },
      { type: 'route', to: this.P.door, status: 'Bringing empty rack to the CTU' },
      { type: 'turn', yaw: this.P.homeYaw, status: 'Turning to back into the handover' },
      { type: 'move', dist: -home.distanceTo(door), status: 'Backing into the CTU handover' },
      {
        type: 'call', fn: () => {
          this.node = this.P.home;
          this.phase = 'present';
          this.log(`AMR: empty rack ${rack.id} ready at the CTU handover`);
        },
      },
    );
    return true;
  }

  // ------------------------------------------------------------------ simulation
  update(dt) {
    for (let guard = 0; guard < 8; guard++) {
      if (!this.current) {
        this.current = this.queue.shift() || null;
        if (!this.current) {
          if (this.phase === 'present') this.state = `At the CTU handover, rack ${this.load}/${this.rack?.slots.length ?? 6} cartons`;
          break;
        }
      }
      const a = this.current;
      if (a.status) this.state = a.status;
      if (!this._step(a, dt)) break;
      this.current = null;
    }
    this._door(dt);
    this.group.updateMatrixWorld(true);
  }

  /** The production door opens while the AMR drives near it. */
  _door(dt) {
    const d = this.shutter;
    if (!d) return;
    const p = this.root.position;
    const moving = !!this.current && this.current.type !== 'until';
    const near = moving && Math.abs(p.x - this.P.wallX) < 3.3 && Math.abs(p.z - this.P.doorZ) < 2.5;
    const t = dt / this.opts.doorTime;
    if (near && d.open < 1) d.set(Math.min(1, d.open + t));
    if (!near && d.open > 0) d.set(Math.max(0, d.open - t));
  }

  /** May the AMR move to p? Not into the doorway before the door is open, not into an operator. */
  _clear(p) {
    const d = this.shutter;
    if (d && d.open < 1 && Math.abs(p.x - this.P.wallX) < 1.4 && Math.abs(p.z - this.P.doorZ) < 2.5) return false;
    const cur = this.root.position;
    for (const op of this.operators) {
      const o = op.root.position;
      if (!this.P.inCorridor(o)) continue;
      const dn = Math.hypot(p.x - o.x, p.z - o.z);
      if (dn < 0.95 && dn < Math.hypot(cur.x - o.x, cur.z - o.z)) {
        this.state = `Waiting for ${op.name} to pass`;
        return false;
      }
    }
    return true;
  }

  _step(a, dt) {
    const o = this.opts;
    const pos = this.root.position;
    switch (a.type) {
      case 'route': {
        a.points ??= this.graph.route(this.node, a.to) ?? [];
        a.i ??= 0;
        const t = a.points[a.i];
        if (!t) return (this.node = a.to), true;
        const dx = t.x - pos.x, dz = t.z - pos.z;
        const dist = Math.hypot(dx, dz);
        if (dist < 1e-3) {
          a.i++;
          return false;
        }
        if (!this._turn(Math.atan2(dx, dz), dt)) return false;
        const step = Math.min(o.speed * dt, dist);
        const next = pos.clone().add(new THREE.Vector3((dx / dist) * step, 0, (dz / dist) * step));
        if (this._clear(next)) pos.copy(next);
        return false;
      }
      case 'turn':
        return this._turn(a.yaw, dt);
      case 'move': {
        if (!a.target) {
          const yaw = this.root.rotation.y;
          a.target = pos.clone().add(new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw)).multiplyScalar(a.dist));
        }
        const d = a.target.clone().sub(pos);
        const dist = d.length();
        const step = Math.min(o.creep * dt, dist);
        if (dist > 1e-6) {
          const next = pos.clone().addScaledVector(d, step / dist);
          if (this._clear(next)) pos.copy(next);
        }
        return dist - step < 1e-4;
      }
      case 'lift': {
        const y = this.lift.position.y - this.liftBase;
        const target = a.up ? STROKE : 0;
        const max = o.liftSpeed * dt;
        const ny = Math.abs(target - y) <= max ? target : y + Math.sign(target - y) * max;
        this.group.updateMatrixWorld(true);
        // pick up / set down when the plate passes the contact height
        if (a.up && ny >= CONTACT && this.ctx.pick) {
          this.lift.position.y = this.liftBase + CONTACT;
          this.group.updateMatrixWorld(true);
          this.lift.attach(this.ctx.pick.root);
          this.ctx.pick = null;
        }
        if (!a.up && ny <= CONTACT && this.rack && this.rack.root.parent === this.lift) {
          this.lift.position.y = this.liftBase + CONTACT;
          this.group.updateMatrixWorld(true);
          this.group.attach(this.rack.root);
          this.rack.root.position.y = 0;
        }
        this.lift.position.y = this.liftBase + ny;
        return ny === target;
      }
      case 'spin': {
        // turn the lift plate; with a rack: until the rack's length is parallel to `world`
        // (a yaw, or 'base' = the AMR's heading); without: back to straight
        if (a.target === undefined) {
          const plate = this.lift.rotation.y;
          if (this.rack && a.world !== undefined) {
            const want = a.world === 'base' ? this.root.rotation.y : a.world;
            this.group.updateMatrixWorld(true);
            a.target = plate + wrapHalf(want - worldYaw(this.rack.root));
          } else a.target = plate - wrap(plate);
        }
        const d = a.target - this.lift.rotation.y;
        const max = o.spinSpeed * dt;
        this.lift.rotation.y = Math.abs(d) <= max ? a.target : this.lift.rotation.y + Math.sign(d) * max;
        if (Math.abs(d) <= max && !this.rack) this.lift.rotation.y = 0;
        return Math.abs(d) <= max;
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
    const max = this.opts.turnSpeed * dt;
    if (Math.abs(diff) <= max) {
      this.root.rotation.y = target;
      return true;
    }
    this.root.rotation.y = wrap(this.root.rotation.y + Math.sign(diff) * max);
    return false;
  }
}
