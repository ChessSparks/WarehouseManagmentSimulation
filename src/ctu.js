import * as THREE from 'three';

/**
 * CTU geometry in its local frame (Three.js axes, +Z = front / handler side).
 * Must match CTU_SHELVES, CTU_TRAY, CTU_HANDLER_Y and CTU_SHELF_Y in blender/build_models.py.
 */
export const CTU_DIM = { shelves: [0.45, 0.95, 1.45, 1.95, 2.45, 2.95], trayY: 0.75, handlerZ: 0.42, shelfZ: -0.38 };

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * Case-handling mobile robot (CTU) at the end of a conveyor, with six carton places.
 *
 * At the conveyor end its telescopic fork reaches out, pulls the front carton onto the
 * handler, the handler lifts to a free shelf and the fork pushes the carton in.
 * With all six places full it drives its route to its drop-off point and moves the cartons
 * one by one onto the target there, then returns to the conveyor:
 *   CTU-1: to the handover in front of the production-hall door, onto the AMR's rack;
 *   CTU-2: from the production conveyor through door 2 to the palletizing infeed conveyor.
 *
 * The target has the AMR's interface: present, freeSlot(), slotLevel(slot), slotWorld(slot),
 * put(box, slot), depart(), and optionally accepts() (room for the next carton).
 * Route entries { p, take, free }: take = wait for the shared crossing lock before driving to
 * p, free = give it back on arrival. A door on the route is opened while the CTU passes.
 *
 * Actions: drive (polyline) | turn | lift | fork | until (predicate) | wait | call
 */
export class CTURobot {
  constructor(model, opts, { park, yaw, handover, handoverYaw, out, back, door, doorZ, wallX }, amr, { name = 'CTU', lock = null, fifo = false } = {}) {
    this.fifo = fifo; // unload in the order the cartons were collected (else top shelf first)
    this.opts = opts;
    this.amr = amr;
    this.name = name;
    this.lock = lock;
    this.door = door ?? null;
    this.doorZ = doorZ;
    this.wallX = wallX;
    this.out = out ?? [{ p: handover, take: true, free: true }];
    this.back = back ?? [{ p: park, take: true, free: true }];
    this.root = new THREE.Group();
    this.root.name = name;
    this.root.add(model);
    const get = (n) => {
      const o = model.getObjectByName(n);
      if (!o) throw new Error(`ctu.glb has no node "${n}" (run npm run models)`);
      return o;
    };
    this.lift = get('Lift');
    this.fork = get('Fork');
    this.liftBase = this.lift.position.y;
    this.forkBase = this.fork.position.z;
    this.park = park.clone();
    this.parkYaw = yaw;
    this.handover = handover.clone();
    this.handoverYaw = handoverYaw;
    this.root.position.copy(park);
    this.root.rotation.y = yaw;
    this.root.updateMatrixWorld(true);

    this.shelves = CTU_DIM.shelves.map(() => null);
    this.queue = [];
    this.current = null;
    this.state = 'Ready at conveyor end';
    this.atPark = true;
    this.handedOver = 0;
    this.hold = false; // UI: keep the CTU from taking cartons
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

  /** Fork extension (local Z, from the handler centre) that reaches a world point in front. */
  reachTo(world) {
    return this.root.worldToLocal(world.clone()).z - CTU_DIM.handlerZ;
  }

  /**
   * Pull `box` (front carton at the conveyor end, bottom centre at `centre`) onto the handler
   * and store it on the lowest free shelf. onHooked runs when the fork has hold of it.
   */
  take(box, centre, onHooked = () => {}) {
    const k = this.shelves.findIndex((s) => !s);
    this.shelves[k] = box;
    const { trayY, shelfZ, handlerZ } = CTU_DIM;
    this.enqueue([
      { type: 'fork', z: this.reachTo(centre), status: 'Reaching for carton' },
      { type: 'call', fn: () => (this.fork.attach(box), onHooked()) },
      { type: 'fork', z: 0, status: 'Pulling carton onto handler' },
      { type: 'lift', h: CTU_DIM.shelves[k] - trayY, status: `Lifting carton to place ${k + 1}` },
      { type: 'fork', z: shelfZ - handlerZ, status: `Storing carton in place ${k + 1}` },
      {
        type: 'call', fn: () => {
          this.root.attach(box);
          box.position.set(0, CTU_DIM.shelves[k], shelfZ);
          box.rotation.set(0, 0, 0);
        },
      },
      { type: 'fork', z: 0 },
      { type: 'lift', h: 0, status: 'Lowering handler' },
    ]);
    if (this.stored === this.shelves.length) this._deliver();
  }

  /** Drive to the handover point, unload all cartons onto the AMR, return. */
  _deliver() {
    const { trayY, shelfZ, handlerZ } = CTU_DIM;
    const amr = this.amr;
    this.atPark = false;
    const where = amr.label ?? 'AMR handover';
    const steps = [
      ...this._route(this.out, `Full (${this.shelves.length} cartons): driving to ${where}`),
      { type: 'turn', yaw: this.handoverYaw, status: `Docking at ${where}` },
      { type: 'until', test: () => amr.present, status: `Waiting for the ${amr.label ? 'conveyor' : 'AMR'}` },
    ];
    // top shelf first; AMR fills bottom level first, far slot before near slot
    for (let n = 0; n < this.shelves.length; n++) {
      const k = this.fifo ? n : this.shelves.length - 1 - n;
      steps.push(
        { type: 'lift', h: CTU_DIM.shelves[k] - trayY, status: `Unloading place ${k + 1}` },
        { type: 'fork', z: shelfZ - handlerZ, status: `Pulling carton from place ${k + 1}` },
        { type: 'call', fn: (c) => (c.carry = this.shelves[k], this.fork.attach(c.carry), (this.shelves[k] = null)) },
        { type: 'fork', z: 0 },
        { type: 'until', test: () => amr.accepts?.() ?? true, status: 'Waiting for room on the conveyor' },
        { type: 'call', fn: (c) => (c.slot = amr.freeSlot()) },
        { type: 'lift', h: () => amr.slotLevel(this.ctx.slot) - trayY, status: 'Lifting to AMR rack' },
        { type: 'fork', z: () => this.reachTo(amr.slotWorld(this.ctx.slot)), status: 'Placing carton on AMR' },
        { type: 'call', fn: (c) => (amr.put(c.carry, c.slot), this.handedOver++) },
        { type: 'fork', z: 0 },
      );
    }
    steps.push(
      { type: 'lift', h: 0, status: 'Lowering handler' },
      { type: 'call', fn: () => amr.depart() },
      ...this._route(this.back, 'Returning to conveyor end'),
      { type: 'turn', yaw: this.parkYaw, status: 'Docking at conveyor end' },
      { type: 'call', fn: () => (this.atPark = true) },
    );
    this.enqueue(steps);
  }

  /** Drive steps along route entries, with the crossing lock where marked. */
  _route(entries, status) {
    const steps = [];
    for (const e of entries) {
      if (e.take && this.lock) steps.push({ type: 'until', test: () => this.lock.take(this), status: 'Waiting for the crossing to clear' });
      steps.push({ type: 'drive', points: [e.p.clone()], status });
      if (e.free && this.lock) steps.push({ type: 'call', fn: () => this.lock.free(this) });
    }
    return steps;
  }

  enqueue(actions) {
    this.queue.push(...actions);
  }

  update(dt) {
    this.ctx ??= {};
    this._doorUpdate(dt);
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
    const val = (v) => (typeof v === 'function' ? v() : v);
    switch (a.type) {
      case 'fork': {
        a.target ??= val(a.z);
        const z = this.fork.position.z - this.forkBase;
        const d = a.target - z;
        const max = o.forkSpeed * dt;
        this.fork.position.z = this.forkBase + (Math.abs(d) <= max ? a.target : z + Math.sign(d) * max);
        return Math.abs(d) <= max;
      }
      case 'lift': {
        a.target ??= val(a.h);
        const y = this.lift.position.y - this.liftBase;
        const d = a.target - y;
        const max = o.liftSpeed * dt;
        this.lift.position.y = this.liftBase + (Math.abs(d) <= max ? a.target : y + Math.sign(d) * max);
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
        const nx = pos.x + (dx / dist) * step, nz = pos.z + (dz / dist) * step;
        if (this._doorShut(nx, nz)) return false; // wait for the door to open
        pos.x = nx;
        pos.z = nz;
        return false;
      }
      case 'until':
        return a.test();
      case 'wait':
        a.t -= dt;
        return a.t <= 0;
      case 'call':
        a.fn(this.ctx);
        return true;
      default:
        return true;
    }
  }

  /** A door on the route opens while the CTU is driving close to it, and closes behind it. */
  _doorUpdate(dt) {
    const d = this.door;
    if (!d) return;
    const p = this.root.position;
    const near = this.current?.type === 'drive' && Math.abs(p.x - this.wallX) < 3.5 && Math.abs(p.z - this.doorZ) < 3.5;
    d.set(d.open + (near ? 1 : -1) * (dt / (this.opts.doorTime ?? 2.5)));
  }
  _doorShut(x, z) {
    const d = this.door;
    return !!d && d.open < 1 && Math.abs(x - this.wallX) < 1.3 && Math.abs(z - this.doorZ) < 2.5;
  }

  _turn(target, dt) {
    const diff = wrap(target - this.root.rotation.y);
    const max = this.opts.turnSpeed * dt;
    if (Math.abs(diff) <= max) {
      this.root.rotation.y = target;
      this.root.updateMatrixWorld(true);
      return true;
    }
    this.root.rotation.y = wrap(this.root.rotation.y + Math.sign(diff) * max);
    return false;
  }
}
