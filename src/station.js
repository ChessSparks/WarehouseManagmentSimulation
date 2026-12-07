import * as THREE from 'three';
import { CTURobot } from './ctu.js';
import { AMRRobot } from './amr.js';
import { Operator, WallConveyor, Traffic } from './operator.js';
import { PalletizingLine } from './palletizer.js';

/**
 * Robot arm geometry in the arm's local frame (Three.js axes, +Z = front).
 * Must match R_SH, R_SA, R_L2, R_L3, R_TOOL in blender/build_models.py.
 */
export const ROBOT = { shoulderH: 1.0, shoulderA: 0.35, L2: 1.2, L3: 1.3, tool: 0.3 };

/**
 * A carton (blender build_pallet: six per pallet, nodes Carton1..6 under "Load", origin at the
 * bottom centre). len = its long side (pallet/carton local Z), h = height before the pallet's
 * random height scale.
 */
const CARTON = { len: 0.48, h: 0.4 };
const GAP = 0.05; // minimum gap between cartons on the conveyor

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
/** Angle mod PI, in [-PI/2, PI/2]: a carton looks the same turned by 180°. */
const wrapHalf = (a) => {
  a = wrap(a);
  if (a > Math.PI / 2) a -= Math.PI;
  if (a < -Math.PI / 2) a += Math.PI;
  return a;
};
const ease = (t) => t * t * (3 - 2 * t);
const JOINTS = ['q1', 'q2', 'q3', 'q5', 'q6'];

/**
 * Six-axis arm (A4 is held at 0) whose vacuum gripper always points straight down.
 * Analytic IK: A1 aims at the target, A2/A3 form a two-link arm to the wrist,
 * A5 keeps the tool vertical, A6 turns the tool to the carton's heading.
 *
 * Driven by a queue of actions, like the forklift:
 *   { type: 'joint', to, yaw }  joint-space move to a tool-tip position (world) and tool heading
 *   { type: 'line', to }        straight-line tool move (approach / lift / retract)
 *   { type: 'wait', t }         pause
 *   { type: 'call', fn }        run a callback
 */
export class RobotArm {
  constructor(model, opts) {
    this.opts = opts;
    this.root = new THREE.Group();
    this.root.name = 'RobotArm';
    this.root.add(model);
    const get = (n) => {
      const o = model.getObjectByName(n);
      if (!o) throw new Error(`robot_arm.glb has no node "${n}" (run npm run models)`);
      return o;
    };
    this.A1 = get('A1');
    this.A2 = get('A2');
    this.A3 = get('A3');
    this.A5 = get('A5');
    this.A6 = get('A6');
    this.ledMat = null;
    model.getObjectByName('GripLED')?.traverse((o) => {
      if (o.isMesh) {
        o.material = o.material.clone();
        this.ledMat = o.material;
      }
    });
    this.setLed(false);
    this.q = { q1: 0, q2: 0, q3: 0, q5: 0, q6: 0 };
    this.queue = [];
    this.current = null;
    this.state = 'Idle';
  }

  get busy() {
    return !!this.current || this.queue.length > 0;
  }

  place(pos, yaw) {
    this.root.position.copy(pos);
    this.root.rotation.y = yaw;
    this.root.updateMatrixWorld(true);
  }

  setLed(on) {
    if (!this.ledMat) return;
    this.ledMat.emissiveIntensity = on ? 4 : 0.05;
  }

  apply(q) {
    this.q = q;
    this.A1.rotation.y = q.q1;
    this.A2.rotation.x = q.q2;
    this.A3.rotation.x = q.q3;
    this.A5.rotation.x = q.q5;
    this.A6.rotation.y = q.q6;
  }

  /** Forward kinematics: tool tip (centre of the suction face) in world coordinates. */
  tip(q = this.q) {
    const { shoulderH: H, shoulderA: A, L2, L3, tool: T } = ROBOT;
    const s23 = q.q2 + q.q3, s = s23 + q.q5;
    const r = A + L2 * Math.sin(q.q2) + L3 * Math.cos(s23) - T * Math.sin(s);
    const y = H + L2 * Math.cos(q.q2) - L3 * Math.sin(s23) - T * Math.cos(s);
    return this.root.localToWorld(new THREE.Vector3(r * Math.sin(q.q1), y, r * Math.cos(q.q1)));
  }

  /** World heading of the tool about the vertical. */
  toolYaw(q = this.q) {
    return this.root.rotation.y + q.q1 + q.q6;
  }

  /**
   * Inverse kinematics for a tool tip at `world` with heading `yaw`, staying close to `near`.
   * halfTurn: A6 may pick the 180°-equivalent heading (cartons are symmetric).
   * @returns joint values, or null if out of reach
   */
  solve(world, yaw, near = this.q, halfTurn = true) {
    const { shoulderH: H, shoulderA: A, L2, L3, tool: T } = ROBOT;
    const p = this.root.worldToLocal(world.clone());
    const q1 = near.q1 + wrap(Math.atan2(p.x, p.z) - near.q1);
    const dx = Math.hypot(p.x, p.z) - A;
    const dy = p.y + T - H; // wrist centre sits one tool length above the tip
    const c = (dx * dx + dy * dy - L2 * L2 - L3 * L3) / (2 * L2 * L3);
    if (c > 1 || c < -1) return null;
    const beta = Math.acos(c); // elbow up
    const phi = Math.atan2(dy, dx) + Math.atan2(L3 * Math.sin(beta), L2 + L3 * Math.cos(beta)); // lower arm vs horizontal
    const psi = phi - beta; // forearm vs horizontal
    const q2 = Math.PI / 2 - phi;
    const q3 = -psi - q2;
    const q5 = psi; // q2 + q3 + q5 = 0 keeps the tool vertical
    const raw = yaw - this.root.rotation.y - q1;
    const q6 = halfTurn ? wrapHalf(raw) : near.q6 + wrap(raw - near.q6);
    return { q1, q2, q3, q5, q6 };
  }

  enqueue(actions) {
    this.queue.push(...actions);
  }

  update(dt) {
    for (let guard = 0; guard < 8; guard++) {
      if (!this.current) {
        this.current = this.queue.shift() || null;
        if (!this.current) break;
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
      case 'joint': {
        if (!a.started) {
          a.started = true;
          a.q0 = { ...this.q };
          a.q1 = this.solve(a.to, a.yaw ?? this.toolYaw(), this.q, true);
          if (!a.q1) {
            console.warn('Robot target out of reach', a.to);
            return true;
          }
          const span = Math.max(...JOINTS.map((j) => Math.abs(a.q1[j] - a.q0[j])));
          a.dur = span / o.jointSpeed + 0.2;
          a.t = 0;
        }
        if (!a.q1) return true;
        a.t += dt;
        const k = ease(Math.min(1, a.t / a.dur));
        const q = {};
        for (const j of JOINTS) q[j] = a.q0[j] + (a.q1[j] - a.q0[j]) * k;
        this.apply(q);
        return a.t >= a.dur;
      }
      case 'line': {
        if (!a.started) {
          a.started = true;
          a.from = this.tip();
          a.yaw = this.toolYaw();
          a.dur = a.from.distanceTo(a.to) / (o.linearSpeed * (a.slow ? 0.4 : 1)) + 0.1;
          a.t = 0;
        }
        a.t += dt;
        const k = ease(Math.min(1, a.t / a.dur));
        const q = this.solve(new THREE.Vector3().lerpVectors(a.from, a.to, k), a.yaw, this.q, false);
        if (q) this.apply(q);
        return a.t >= a.dur;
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
}

/**
 * Depalletizing station along the front wall:
 *   the forklift sets a pallet with six cartons down on the robot's pallet position, the robot
 *   arm takes them one by one with its vacuum gripper and puts them on the conveyor, and a
 *   CTU robot at the conveyor end collects them (six places) and hands them over to an AMR
 *   that drives them to the production hall. The empty pallet is taken by the forklift to the
 *   empty-pallet area (see Dispatcher).
 *
 * Before every pick cycle the robot checks, in this order:
 *   1. is its spot on the conveyor free?
 *   2. is there a carton on its pallet?
 * Only then does it reserve its conveyor spot, pick the carton and put it down there.
 * Cartons travel toward the end until they reach the end or the carton queued ahead, and
 * wait at the end until the CTU is there to take them.
 *
 * Written for any number of robot cells (each with its own pallet positions) sharing the
 * conveyor; while a cell's spot is reserved, cartons from upstream stop in front of it.
 */
export class DepalletizingLine {
  constructor({ scene, layout, models, cfg, onLog }) {
    const info = layout.station;
    this.cfg = cfg;
    this.log = onLog || (() => {});
    this.group = new THREE.Group();
    this.group.name = 'DepalletizingLine';
    scene.add(this.group);

    // conveyor: tiled segments
    this.H = cfg.conveyorHeight;
    this.length = info.conveyor.length;
    this.conv = new THREE.Group();
    this.conv.name = 'Conveyor';
    this.conv.position.copy(info.conveyor.pos);
    this.conv.rotation.y = info.conveyor.yaw;
    for (let z = 0; z < this.length - 1e-6; z += info.conveyor.segment) {
      const seg = models.conveyor.clone();
      seg.position.z = z;
      this.conv.add(seg);
    }
    this.group.add(this.conv);
    this.conv.updateMatrixWorld(true);
    this.sEnd = this.length - CARTON.len / 2 - 0.02; // carton centre at the end of the belt
    this.boxes = []; // front (closest to the end) first: { mesh, s, len }
    this.running = false;
    this.capacity = Math.floor(this.length / (CARTON.len + GAP));

    // robot cells
    this.cells = info.cells.map((c) => {
      const robot = new RobotArm(models.robot.clone(), cfg);
      robot.place(c.robot.pos, c.robot.yaw);
      this.group.add(robot.root);
      const local = this.conv.worldToLocal(c.robot.pos.clone());
      const cell = {
        name: c.name, robot, slots: c.slots, sPlace: local.z, reservation: null,
        waiting: 'Idle', atWait: true, picked: 0,
      };
      for (const sl of c.slots) sl.cell = cell;
      // wait pose: tool over the conveyor, clear of pallets and forklift
      cell.waitTip = this.conv.localToWorld(new THREE.Vector3(0, 1.85, cell.sPlace));
      cell.waitTip.lerp(c.robot.pos.clone().setY(1.85), 0.35);
      cell.waitYaw = this.conv.rotation.y + Math.PI / 2;
      robot.apply(robot.solve(cell.waitTip, cell.waitYaw));
      // floor marking around the robot base
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.78, 0.86, 48),
        new THREE.MeshBasicMaterial({ color: 0xffc400, transparent: true, opacity: 0.9, depthWrite: false }),
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.copy(c.robot.pos).setY(0.006);
      this.group.add(ring);
      return cell;
    });

    this.amr = new AMRRobot({ amr: models.amr, rack: models.cartRack }, cfg.amr, layout.production, (m) => this.log(m));
    this.group.add(this.amr.group);
    const prod = layout.production;
    this.prodBelt = new WallConveyor(models.conveyor, prod.belt);
    this.group.add(this.prodBelt.root);
    this.traffic = new Traffic();
    this.operators = prod.operators.map(
      (place) => new Operator(place, prod.cfg, prod, this.amr, this.group, { trolley: models.trolley }, this.prodBelt, this.traffic),
    );
    this.amr.operators = this.operators;
    // CTU-1 and CTU-2 share a crossing behind the conveyor end: whoever holds the lock drives
    this.crossLock = {
      owner: null,
      take(o) {
        if (this.owner && this.owner !== o) return false;
        this.owner = o;
        return true;
      },
      free(o) {
        if (this.owner === o) this.owner = null;
      },
    };
    this.ctu = new CTURobot(models.ctu.clone(), cfg.ctu, info.ctu, this.amr, { name: 'CTU-1', lock: this.crossLock });
    this.group.add(this.ctu.root);
    // return line: CTU-2 takes the commissioned cartons to the palletizing robot R2
    this.pal = layout.palletizer
      ? new PalletizingLine({
          group: this.group, info: layout.palletizer, models, cfg, RobotArm, lock: this.crossLock,
          source: this.prodBelt, log: (m) => this.log(m),
        })
      : null;

    this.slots = this.cells.flatMap((c) => c.slots);
    for (const sl of this.slots) if (sl.pallet) this.palletArrived(sl, true);
  }

  get picked() {
    return this.cells.reduce((n, c) => n + c.picked, 0);
  }

  cellState(cell) {
    return cell.robot.busy ? cell.robot.state : cell.waiting;
  }

  // ------------------------------------------------------------------ pallet positions (called by the dispatcher)
  /**
   * origin: the rack location the pallet came from. Its cartons remember it, and after
   * commissioning they are palletized together and go back there (see PalletizingLine).
   */
  palletArrived(slot, quiet = false, origin = null) {
    const cartons = this._cartons(slot);
    slot.boxesLeft = cartons.length;
    if (!slot.boxesLeft) slot.sku = 'EMPTY';
    if (cartons.length && this.pal) {
      for (const c of cartons) c.userData.origin = origin?.label ?? null;
      this.pal.expect(origin?.label ?? '', cartons.length);
      // a floor location is kept free: the pallet jack brings the finished pallet back there
      if (origin?.level === 1) origin.awaitReturn = slot.sku;
    }
    if (!quiet) this.log(`${slot.label}: pallet ${slot.sku} in position for robot ${slot.cell.name}`);
  }

  /** Cartons still on the pallet at `slot`. */
  _cartons(slot) {
    return slot.pallet?.getObjectByName('Load')?.children.slice() ?? [];
  }

  palletRemoved(slot) {
    slot.boxesLeft = 0;
  }

  // ------------------------------------------------------------------ conveyor
  /** Is a carton-sized spot centred at s free of cartons and other reservations? */
  spotFree(s, self = null) {
    const half = CARTON.len + GAP;
    if (this.boxes.some((b) => Math.abs(b.s - s) < (b.len + CARTON.len) / 2 + GAP)) return false;
    return !this.cells.some((c) => c !== self && c.reservation !== null && Math.abs(c.reservation - s) < half);
  }

  _conveyor(dt) {
    const v = this.cfg.conveyorSpeed;
    const res = this.cells.filter((c) => c.reservation !== null).map((c) => c.reservation);
    let prev = null;
    this.running = false;
    for (const b of this.boxes) {
      let max = prev ? prev.s - prev.len / 2 - GAP - b.len / 2 : this.sEnd;
      // a robot is about to put a carton down ahead: stop in front of its spot
      for (const r of res) if (r > b.s) max = Math.min(max, r - CARTON.len / 2 - GAP - b.len / 2);
      if (b.s < max - 1e-6) {
        b.s = Math.min(max, b.s + v * dt);
        this.running = true;
      }
      b.mesh.position.z = b.s;
      prev = b;
    }
    // hand-over to the CTU at the end: the carton stays on the belt (blocking the next one)
    // until the CTU's fork has hooked it
    const front = this.boxes[0];
    if (front && !front.leaving && front.s >= this.sEnd - 1e-4 && this.ctu.ready) {
      front.leaving = true;
      this.ctu.take(front.mesh, this.conv.localToWorld(new THREE.Vector3(0, this.H, front.s)), () => {
        this.boxes.splice(this.boxes.indexOf(front), 1);
      });
    }
  }

  // ------------------------------------------------------------------ robot cycles
  update(dt) {
    for (const c of this.cells) {
      if (!c.robot.busy) this._plan(c);
      c.robot.update(dt);
    }
    this._conveyor(dt);
    this.ctu.update(dt);
    this.amr.update(dt);
    for (const op of this.operators) op.update(dt);
    this.prodBelt.update(dt);
    this.pal?.update(dt);
  }

  _idle(cell, reason) {
    cell.waiting = reason;
    if (!cell.atWait) {
      cell.atWait = true;
      cell.robot.enqueue([{ type: 'joint', to: cell.waitTip, yaw: cell.waitYaw, status: 'Moving to wait position' }]);
    }
  }

  _plan(cell) {
    // 1. room on the conveyor at this robot's spot?
    if (!this.spotFree(cell.sPlace, cell)) return this._idle(cell, 'Waiting: conveyor full at my spot');
    // 2. a carton on one of my pallets?
    const slot = cell.slots.find((s) => s.pallet && s.boxesLeft > 0);
    if (!slot) return this._idle(cell, 'Waiting for a pallet');

    const p = slot.pallet;
    p.updateMatrixWorld(true);
    // carton tops (carton local units are before the pallet's height scale)
    const topOf = (c) => c.localToWorld(new THREE.Vector3(0, CARTON.h, 0));
    const left = cell.slots.flatMap((s) => this._cartons(s));
    const tallest = Math.max(...left.map((c) => topOf(c).y));
    // next carton: the one closest to the robot
    const rp = cell.robot.root.position;
    const box = this._cartons(slot).sort((a, b) => topOf(a).distanceTo(rp) - topOf(b).distanceTo(rp))[0];
    const top = topOf(box);
    const h = CARTON.h * box.getWorldScale(new THREE.Vector3()).y;
    const safe = Math.max(tallest, this.H) + h + 0.25; // tool height that clears everything while carrying
    const place = this.conv.localToWorld(new THREE.Vector3(0, this.H + h, cell.sPlace));
    const pickYaw = p.rotation.y;
    const placeYaw = this.conv.rotation.y; // long side along the belt
    const cur = cell.robot.tip();

    cell.reservation = cell.sPlace;
    cell.atWait = false;
    cell.robot.enqueue([
      ...(cur.y < safe - 0.01 ? [{ type: 'line', to: cur.clone().setY(safe), status: 'Rising to safe height' }] : []),
      { type: 'joint', to: top.clone().setY(safe), yaw: pickYaw, status: `Moving to ${slot.label}` },
      { type: 'line', to: top.clone().setY(top.y + 0.1), status: 'Descending to carton' },
      { type: 'line', to: top, slow: true, status: 'Descending to carton' },
      { type: 'call', fn: () => this._grip(cell, slot, box) },
      { type: 'wait', t: this.cfg.gripTime, status: 'Vacuum on' },
      { type: 'line', to: top.clone().setY(safe), status: 'Lifting carton' },
      { type: 'joint', to: place.clone().setY(safe), yaw: placeYaw, status: 'Moving carton to conveyor' },
      { type: 'line', to: place.clone().setY(place.y + 0.1), status: 'Placing on conveyor' },
      { type: 'line', to: place, slow: true, status: 'Placing on conveyor' },
      { type: 'call', fn: () => this._release(cell, box) },
      { type: 'wait', t: 0.2, status: 'Vacuum off' },
      { type: 'line', to: place.clone().setY(place.y + 0.3), status: 'Retracting' },
    ]);
  }

  _grip(cell, slot, box) {
    cell.robot.A6.attach(box);
    cell.robot.setLed(true);
    slot.boxesLeft = this._cartons(slot).length;
    if (!slot.boxesLeft) {
      slot.sku = 'EMPTY';
      this.log(`${slot.label}: last carton picked, pallet empty`);
    }
  }

  _release(cell, box) {
    this.conv.attach(box);
    box.position.set(0, this.H, cell.sPlace);
    box.rotation.set(0, 0, 0);
    const item = { mesh: box, s: cell.sPlace, len: CARTON.len };
    const i = this.boxes.findIndex((b) => b.s < item.s);
    this.boxes.splice(i < 0 ? this.boxes.length : i, 0, item);
    cell.reservation = null;
    cell.robot.setLed(false);
    cell.picked++;
  }
}
