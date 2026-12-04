import * as THREE from 'three';
import { CTURobot } from './ctu.js';
import { WallConveyor } from './operator.js';

const BELT_H = 0.75; // belt top of a conveyor segment
const IN_S = 0.3; // where CTU-2 puts cartons on the infeed conveyor

const wrapHalf = (a) => {
  a = Math.atan2(Math.sin(a), Math.cos(a));
  if (a > Math.PI / 2) a -= Math.PI;
  if (a < -Math.PI / 2) a += Math.PI;
  return a;
};

/**
 * Palletizing station (the return line), in the corner at the end wall of the rack warehouse:
 *
 *   CTU-2 collects six commissioned cartons at the end of the production conveyor, drives
 *   through production door 2 into the rack warehouse and puts them one by one on the infeed
 *   conveyor (in the order it collected them). Robot arm R2 picks each carton at the end of the
 *   infeed conveyor and stacks it onto a pallet (the same 3 x 2 layer as incoming pallets).
 *
 *   Every carton remembers the rack location its pallet came from (its origin; see
 *   DepalletizingLine.palletArrived). The cartons of one origin are stacked together on one
 *   pallet, at PAL-02 or PAL-03: a position takes the next origin when its pallet is empty.
 *   Once all cartons of the origin are on it, the forklift takes the pallet back to that very
 *   rack location (kept free for it), and brings the next empty pallet from the stack.
 */
export class PalletizingLine {
  constructor({ group, info, models, cfg, RobotArm, lock, source, log }) {
    this.cfg = cfg;
    this.log = log || (() => {});
    this.slots = info.slots;
    for (const sl of this.slots) sl.cell = this;
    this.expected = new Map(); // origin label → number of cartons that came off that pallet
    this.name = 'R2';

    this.infeed = new WallConveyor(models.conveyor, info.conveyor, 0.5, { name: 'Palletizing infeed conveyor', ship: false });
    group.add(this.infeed.root);
    this.infeed.root.updateMatrixWorld(true);

    this.robot = new RobotArm(models.robot.clone(), cfg);
    this.robot.place(info.robot.pos, info.robot.yaw);
    group.add(this.robot.root);
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.78, 0.86, 48),
      new THREE.MeshBasicMaterial({ color: 0x5cff8d, transparent: true, opacity: 0.9, depthWrite: false }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.copy(info.robot.pos).setY(0.006);
    group.add(ring);
    // wait pose: tool over the end of the infeed conveyor
    this.waitTip = this.infeed.root.localToWorld(new THREE.Vector3(0, 1.85, this.infeed.end));
    this.waitTip.lerp(info.robot.pos.clone().setY(1.85), 0.35);
    this.waitYaw = info.conveyor.yaw + Math.PI / 2;
    this.robot.apply(this.robot.solve(this.waitTip, this.waitYaw));
    this.atWait = true;
    this.waiting = 'Idle';

    // carton places on a pallet: the layer of the pallet model (Load > Carton1..6)
    const load = models.pallet.getObjectByName('Load');
    this.places = load.children.map((c) => ({ pos: c.position.clone(), rot: c.rotation.y }));
    this.capacity = this.places.length;

    // CTU-2: from the production conveyor to the infeed conveyor
    const infeed = this.infeed;
    const target = {
      label: 'palletizing conveyor',
      get present() {
        return true;
      },
      accepts: () => infeed.free(IN_S),
      freeSlot: () => 0,
      slotLevel: () => BELT_H,
      slotWorld: () => infeed.root.localToWorld(new THREE.Vector3(0, BELT_H, IN_S)),
      put: (box) => infeed.put(box, IN_S),
      depart: () => {},
    };
    this.ctu = new CTURobot(models.ctu.clone(), cfg.ctu, info.ctu, target, { name: 'CTU-2', lock, fifo: true });
    group.add(this.ctu.root);
    source.taker = this.ctu;

    this.stacked = 0; // cartons put on pallets
    this.pallets = 0; // full pallets finished
    for (const sl of this.slots) if (sl.pallet) this.palletArrived(sl, true);
  }

  /** The cartons of a depalletized pallet: n of them, from rack location `origin` (or null). */
  expect(origin, n) {
    this.expected.set(origin, (this.expected.get(origin) ?? 0) + n);
  }
  /** Group key of a carton: its origin location label, or '' when unknown. */
  static key(box) {
    return box.userData.origin ?? '';
  }

  // ------------------------------------------------------------------ pallet position (called by the dispatcher)
  palletArrived(slot, quiet = false) {
    const load = slot.pallet.getObjectByName('Load');
    if (load && !load.children.length) load.scale.y = 1; // fresh layer on an emptied pallet
    slot.placed = load?.children.length ?? 0;
    slot.group = null;
    slot.done = false;
    if (!quiet) this.log(`${slot.label}: empty pallet in position for robot ${this.name}`);
  }
  palletRemoved(slot) {
    slot.placed = 0;
    slot.group = null;
    slot.done = false;
  }
  /** A finished pallet, waiting for the forklift to take it back to its origin. */
  isDone(slot) {
    return !!slot.pallet && slot.done;
  }
  get state() {
    return this.robot.busy ? this.robot.state : this.waiting;
  }
  /** Where a carton of group `key` goes: the pallet already collecting it, or an empty one. */
  _positionFor(key) {
    const ok = (sl) => sl.pallet && !sl.reserved && !sl.done && sl.placed < this.capacity;
    return this.slots.find((sl) => ok(sl) && sl.group === key) ?? this.slots.find((sl) => ok(sl) && sl.group === null && sl.placed === 0) ?? null;
  }

  update(dt) {
    if (!this.robot.busy) this._plan();
    this.robot.update(dt);
    this.infeed.update(dt);
    this.ctu.update(dt);
  }

  _idle(reason) {
    this.waiting = reason;
    if (!this.atWait) {
      this.atWait = true;
      this.robot.enqueue([{ type: 'joint', to: this.waitTip, yaw: this.waitYaw, status: 'Moving to wait position' }]);
    }
  }

  _plan() {
    const it = this.infeed.front();
    if (!it) return this._idle('Waiting for cartons');
    const box = it.mesh;
    const key = PalletizingLine.key(box);
    const sl = this._positionFor(key);
    if (!sl) return this._idle(`Waiting for a free pallet for the cartons of ${key || 'the first pallet'}`);
    sl.group = key;

    box.updateMatrixWorld(true);
    const bb = new THREE.Box3().setFromObject(box);
    const h = bb.max.y - bb.min.y;
    const bp = box.getWorldPosition(new THREE.Vector3());
    const top = new THREE.Vector3(bp.x, bb.max.y, bp.z);
    const pickYaw = new THREE.Euler().setFromQuaternion(box.getWorldQuaternion(new THREE.Quaternion()), 'YXZ').y;

    const pallet = sl.pallet;
    pallet.updateMatrixWorld(true);
    const load = pallet.getObjectByName('Load');
    const i = sl.placed;
    const place = load.localToWorld(this.places[i].pos.clone());
    place.y += h;
    const finalYaw = pallet.rotation.y + this.places[i].rot;
    const placeYaw = pickYaw + wrapHalf(finalYaw - pickYaw);
    const safe = Math.max(BELT_H, place.y) + h + 0.25;
    const cur = this.robot.tip();

    it.picking = true;
    this.atWait = false;
    this.robot.enqueue([
      ...(cur.y < safe - 0.01 ? [{ type: 'line', to: cur.clone().setY(safe), status: 'Rising to safe height' }] : []),
      { type: 'joint', to: top.clone().setY(safe), yaw: pickYaw, status: 'Moving to the infeed conveyor' },
      { type: 'line', to: top.clone().setY(top.y + 0.1), status: 'Descending to carton' },
      { type: 'line', to: top, slow: true, status: 'Descending to carton' },
      { type: 'call', fn: () => this._grip(it) },
      { type: 'wait', t: this.cfg.gripTime, status: 'Vacuum on' },
      { type: 'line', to: top.clone().setY(safe), status: 'Lifting carton' },
      { type: 'joint', to: place.clone().setY(safe), yaw: placeYaw, status: `Moving carton to ${sl.label}` },
      { type: 'line', to: place.clone().setY(place.y + 0.1), status: `Stacking on ${sl.label} (${i + 1}/${this.capacity})` },
      { type: 'line', to: place, slow: true, status: `Stacking on ${sl.label} (${i + 1}/${this.capacity})` },
      { type: 'call', fn: () => this._release(sl, box, load, i) },
      { type: 'wait', t: 0.2, status: 'Vacuum off' },
      { type: 'line', to: place.clone().setY(place.y + 0.3), status: 'Retracting' },
    ]);
  }

  _grip(it) {
    this.infeed.remove(it);
    this.robot.A6.attach(it.mesh);
    this.robot.setLed(true);
  }

  _release(sl, box, load, i) {
    load.attach(box);
    box.position.copy(this.places[i].pos);
    box.rotation.set(0, this.places[i].rot, 0);
    this.robot.setLed(false);
    sl.placed++;
    this.stacked++;
    const want = Math.min(this.capacity, this.expected.get(sl.group) ?? this.capacity);
    if (sl.placed >= want) {
      this.expected.set(sl.group, (this.expected.get(sl.group) ?? want) - sl.placed);
      sl.done = true;
      sl.sku = `FG-${Math.floor(10000 + Math.random() * 89999)}`;
      this.pallets++;
      const where = sl.group ? `back to ${sl.group}` : 'into storage';
      this.log(`${sl.label}: all ${sl.placed} commissioned cartons${sl.group ? ` of ${sl.group}` : ''} stacked (${sl.sku}), going ${where}`);
    }
  }
}
