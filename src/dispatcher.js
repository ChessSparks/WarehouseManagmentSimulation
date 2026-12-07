import * as THREE from 'three';
import { ribbonGeometry } from './pathfinding.js';

const FORK_IN = 0.03; // carriage height (above the slot floor) that slides the tines into the pallet
const FORK_UP = 0.15; // carriage height while the pallet is raised off the shelf
const PALLET_H = 0.144; // height of an empty pallet (blender build_pallet), for stacking empties

let nextId = 1;

/**
 * Turns high-level tasks ("move pallet from A-03-2 to PAL-04") into forklift
 * actions along the predetermined lanes, and keeps slot reservations/inventory.
 */
export class Dispatcher {
  constructor({ forklift, layout, scene, line, onLog }) {
    this.f = forklift;
    this.L = layout;
    this.line = line || null;
    this.tasks = [];
    this.active = null;
    this.auto = false;
    this.completed = 0;
    this.onLog = onLog || (() => {});
    this.routeMat = new THREE.MeshBasicMaterial({
      color: 0x22e4ff, transparent: true, opacity: 0.75, side: THREE.DoubleSide, depthWrite: false,
    });
    this.routeMesh = null;
    this.scene = scene;
  }

  /** @returns {string|null} error message, or null if accepted */
  add(task) {
    const { from, to } = task;
    if (from?.kind === 'prod' || to?.kind === 'prod') return 'Production locations are served by the AMR, not the forklift';
    if (task.type === 'move') {
      const stackFrom = from?.kind === 'empties';
      if (!(from?.pallet || (stackFrom && from.stack.length)) || from.reserved) return `${from?.label ?? '?'} has no available pallet`;
      if (task.whole && !(stackFrom && to?.kind === 'estore')) return 'Only the EMPTY-PAL stack goes to the empty pallet storage, as a whole';
      if (to?.kind === 'estore' && !task.whole) return `${to.label} takes a whole stack from ${this.L.emptySlot?.label ?? 'EMPTY-PAL'}`;
      if (stackFrom && !task.whole && to?.kind !== 'palletizer') return `Empty pallets from ${from.label} only go to the palletizing position`;
      if (to?.kind === 'palletizer' && !stackFrom && from.sku !== 'EMPTY') return `Only empty pallets go to ${to.label}`;
      if (from.kind === 'palletizer' && from.placed > 0 && !this.line?.pal?.isDone(from)) return `${from.label} is still being stacked`;
      if (to?.awaitReturn && !(from.kind === 'palletizer' && from.group === to.label)) {
        return `${to.label} is kept free: its commissioned cartons come back there`;
      }
      if (stackFrom) task.sku = 'EMPTY';
      if (!to || to.pallet || to.reserved || (to.kind === 'estore' && to.stack.length)) return `${to?.label ?? '?'} is not free`;
      if (from === to) return 'Source and destination are the same';
      if (to.kind === 'empties' && from.sku !== 'EMPTY') return `Only empty pallets go to ${to.label}`;
      if (from.sku === 'EMPTY' && to.kind !== 'empties' && to.kind !== 'palletizer' && this.L.emptySlot) return `Empty pallets always go to ${this.L.emptySlot.label}`;
      if (to.kind === 'empties' && to.stack.length >= to.capacity) return `${to.label} is full`;
      if (from.kind === 'station' && from.boxesLeft > 0) return `${from.label} still has ${from.boxesLeft} cartons: the robot empties it first`;
      from.reserved = to.reserved = true;
      task.text = task.whole ? `Stack of ${from.stack.length} empty pallets ${from.label} → ${to.label}` : `Move ${from.label} → ${to.label}`;
    } else if (task.type === 'goto') {
      task.text = `Drive to ${to.label}`;
    } else if (task.type === 'home') {
      task.text = 'Return to charger';
    }
    task.id = nextId++;
    this.tasks.push(task);
    this.onLog(`Queued #${task.id}: ${task.text}`);
    return null;
  }

  cancel(id) {
    const i = this.tasks.findIndex((t) => t.id === id);
    if (i < 0) return;
    const [t] = this.tasks.splice(i, 1);
    if (t.from) t.from.reserved = false;
    if (t.to) t.to.reserved = false;
    this.onLog(`Cancelled #${t.id}`);
  }

  cancelAll() {
    for (const t of [...this.tasks]) this.cancel(t.id);
  }

  update() {
    this._emptyPallets();
    if (this.active || this.f.busy) return;
    if (!this.tasks.length && this.auto) this._autoTask();
    // nothing to do: back to the charger, out of the aisles and the people's way
    if (!this.tasks.length && this.rules && this.f.node !== this.L.home.node) this.add({ type: 'home' });
    const t = this.tasks.shift();
    if (t) this._start(t);
  }

  // ------------------------------------------------------------------ planning
  _start(task) {
    this.active = task;
    const f = this.f;
    const o = f.opts;
    let node = f.node;
    const actions = [];
    const routes = [];

    const travel = (target, status, loaded) => {
      const pts = this.L.graph.route(node, target);
      if (!pts) throw new Error(`No lane from ${node} to ${target}`);
      actions.push({ type: 'lift', h: loaded ? o.travelLoaded : o.travelHeight, status: 'Setting travel height' });
      actions.push({ type: 'drive', points: pts, node: target, status });
      routes.push(pts);
      node = target;
    };

    if (task.type === 'move') {
      const { from, to } = task;
      if (to.kind === 'empties') to.height = to.stack.length * PALLET_H; // set down on top of the stack
      if (from.kind === 'empties') from.height = task.whole ? 0 : (from.stack.length - 1) * PALLET_H; // the top one, or the whole stack
      travel(from.node, `Driving to ${from.label}`, false);
      actions.push(
        { type: 'turn', yaw: from.yaw, status: `Aligning with ${from.label}` },
        { type: 'lift', h: from.height + FORK_IN, status: 'Raising forks' },
        { type: 'move', dist: from.approach, status: 'Entering pallet' },
        { type: 'call', fn: () => this._attach(from) },
        { type: 'lift', h: from.height + FORK_UP, status: 'Lifting pallet' },
        { type: 'move', dist: -from.approach, status: 'Backing out' },
        { type: 'lift', h: o.travelLoaded, status: 'Lowering load' },
      );
      travel(to.node, `Carrying ${task.sku ?? from.sku} to ${to.label}`, true);
      actions.push(
        { type: 'turn', yaw: to.yaw, status: `Aligning with ${to.label}` },
        { type: 'lift', h: to.height + FORK_UP, status: 'Raising load' },
        { type: 'move', dist: to.approach, status: 'Placing pallet' },
        { type: 'lift', h: to.height + FORK_IN, status: 'Setting pallet down' },
        { type: 'call', fn: () => this._detach(to) },
        { type: 'move', dist: -to.approach, status: 'Backing out' },
        { type: 'lift', h: o.travelHeight, status: 'Lowering forks' },
      );
    } else if (task.type === 'goto') {
      travel(task.to.node, `Driving to ${task.to.label}`, !!f.load);
      actions.push({ type: 'turn', yaw: task.to.yaw, status: `Facing ${task.to.label}` });
    } else if (task.type === 'home') {
      travel(this.L.home.node, 'Returning to charger', !!f.load);
      actions.push({ type: 'turn', yaw: this.L.home.yaw, status: 'Docking at charger' });
    }

    if (this.rules && (task.from?.kind === 'palletizer' || task.to?.kind === 'palletizer')) {
      // the palletizing positions: not while the pallet jack operator is there
      actions.unshift({ type: 'until', test: () => this.rules.takeZone(f), status: 'Waiting: pallet jack at the palletizing positions' });
    }
    actions.push({ type: 'call', fn: () => this._finish(task) });
    this._showRoute(routes);
    this.onLog(`Started #${task.id}: ${task.text}`);
    f.enqueue(actions);
  }

  _attach(slot) {
    if (slot.kind === 'empties' && this.active?.whole) {
      // the whole stack on the forks
      const stack = slot.stack;
      for (const p of stack) this.f.carriage.attach(p);
      slot.stack = [];
      this.f.load = { pallet: stack[0], stack, sku: 'EMPTY' };
      this.onLog(`Took the stack of ${stack.length} empty pallets from ${slot.label}`);
      return;
    }
    if (slot.kind === 'empties') {
      const top = slot.stack.pop();
      this.f.carriage.attach(top);
      this.f.load = { pallet: top, sku: 'EMPTY' };
      this.onLog(`Took an empty pallet from ${slot.label} (${slot.stack.length} left)`);
      return;
    }
    const p = slot.pallet;
    this.f.carriage.attach(p);
    this.f.load = { pallet: p, sku: slot.sku, origin: slot.kind === 'rack' ? slot : null };
    this.onLog(`Picked ${slot.sku} from ${slot.label}`);
    slot.pallet = null;
    slot.sku = null;
    if (slot.kind === 'station') this.line?.palletRemoved(slot);
    if (slot.kind === 'palletizer') this.line?.pal?.palletRemoved(slot);
  }

  _detach(slot) {
    const { pallet, sku, origin, stack } = this.f.load;
    if (slot.kind === 'estore') {
      stack.forEach((p, i) => {
        this.L.palletGroup.attach(p);
        p.position.copy(slot.pos).setY(i * PALLET_H);
        p.rotation.set(0, slot.rotY + (Math.random() - 0.5) * 0.04, 0);
      });
      slot.stack = stack;
      slot.storedAt = this.completed;
      this.f.load = null;
      this.onLog(`Stack of ${stack.length} empty pallets stored at ${slot.label}`);
      return;
    }
    if (slot.kind === 'empties') {
      this.L.palletGroup.attach(pallet);
      pallet.position.copy(slot.pos).setY(slot.height);
      pallet.rotation.set(0, slot.rotY, 0);
      slot.stack.push(pallet);
      this.f.load = null;
      this.onLog(`Empty pallet stacked at ${slot.label} (${slot.stack.length}/${slot.capacity})`);
      return;
    }
    this.L.putPallet(slot, pallet, sku);
    this.f.load = null;
    if (slot.awaitReturn) {
      this.onLog(`Returned ${sku} to ${slot.label}: its cartons are back where they came from`);
      slot.awaitReturn = null;
    } else this.onLog(`Stored ${sku} at ${slot.label}`);
    if (slot.kind === 'station') this.line?.palletArrived(slot, false, origin);
    if (slot.kind === 'palletizer') this.line?.pal?.palletArrived(slot);
  }

  _finish(task) {
    if (task.from) task.from.reserved = false;
    if (task.to) task.to.reserved = false;
    this.active = null;
    this.completed++;
    this._showRoute([]);
    this.onLog(`Done #${task.id}`);
  }

  _showRoute(routes) {
    if (this.routeMesh) {
      this.scene.remove(this.routeMesh);
      this.routeMesh.geometry.dispose();
      this.routeMesh = null;
    }
    const segs = [];
    for (const pts of routes) for (let i = 1; i < pts.length; i++) segs.push([pts[i - 1], pts[i]]);
    if (!segs.length) return;
    this.routeMesh = new THREE.Mesh(ribbonGeometry(segs, 0.32, 0.012), this.routeMat);
    this.routeMesh.renderOrder = 5;
    this.scene.add(this.routeMesh);
  }

  // ------------------------------------------------------------------ helpers
  freeSlots(kind, withPallet) {
    return this.L.slots.filter((s) => s.kind === kind && !s.reserved && !!s.pallet === withPallet);
  }

  /** Empty rack slot for a put-away: random, slightly preferring lower levels. */
  putawayTarget() {
    const empty = this.freeSlots('rack', false).filter((s) => !s.awaitReturn);
    if (!empty.length) return null;
    empty.sort((a, b) => a.level + Math.random() * 2.5 - (b.level + Math.random() * 2.5));
    return empty[0];
  }

  /** Free pallet position on the depalletizing line, preferring a robot that has nothing to pick. */
  stationTarget() {
    const free = this.freeSlots('station', false);
    const starving = (sl) => (sl.cell?.slots.some((o) => o.pallet && o.boxesLeft > 0) ? 1 : 0);
    free.sort((a, b) => starving(a) - starving(b) || Math.random() - 0.5);
    return free[0] || null;
  }

  /** A rack pallet that still carries its carton. */
  stationSource() {
    const full = this.freeSlots('rack', true).filter((s) => s.sku !== 'EMPTY' && !s.sku?.startsWith('FG-'));
    return full[Math.floor(Math.random() * full.length)] || null;
  }

  /** Where an empty pallet goes: the empty-pallet area, if it has room. */
  emptiesTarget() {
    const e = this.L.emptySlot;
    return e && !e.reserved && e.stack.length < e.capacity ? e : null;
  }

  /**
   * Runs always, with or without Auto mode: an empty pallet on the robot's pallet position is
   * taken to the empty-pallet area as the forklift's next task, and a full stack there is collected.
   */
  _emptyPallets() {
    const e = this.L.emptySlot;
    if (!e) return;
    if (!e.reserved && e.stack.length >= e.capacity) {
      const store = this.L.emptyStore ?? [];
      const free = store.find((s) => !s.reserved && !s.stack.length);
      if (free) {
        // the full stack goes to the empty pallet storage, as the forklift's next task
        if (!this.add({ type: 'move', from: e, to: free, whole: true })) this.tasks.unshift(this.tasks.pop());
      } else {
        // storage full (or none): a truck collects the oldest stack
        const old = store.filter((s) => !s.reserved && s.stack.length).sort((a, b) => (a.storedAt ?? -1) - (b.storedAt ?? -1))[0] ?? e;
        for (const p of old.stack) p.removeFromParent();
        old.stack = [];
        this.onLog(`${old.label}: stack of empty pallets collected by a truck`);
      }
    }
    for (const s of this.freeSlots('station', true)) {
      if (s.boxesLeft > 0 || !this.emptiesTarget()) continue;
      if (!this.add({ type: 'move', from: s, to: e })) this.tasks.unshift(this.tasks.pop()); // do it next
    }
    // palletizing: the next empty pallet comes from the stack. A finished pallet is taken to a
    // floor location by the pallet jack operator (see PalletJackOperator), or without one by the
    // forklift, back to the rack location its cartons came from
    const pal = this.line?.pal;
    for (const P of pal ? this.L.palSlots ?? [] : []) {
      if (P.reserved) continue;
      if (pal.isDone(P)) {
        if (this.rules?.people.some((w) => w.moved !== undefined)) continue;
        const home = P.group ? this.L.slotByLabel.get(P.group) : null;
        let to = home && !home.pallet && !home.reserved ? home : null;
        if (!to && home && !home.reserved) home.awaitReturn = null; // taken meanwhile: store elsewhere
        to ??= this.putawayTarget();
        if (to && !this.add({ type: 'move', from: P, to })) this.tasks.unshift(this.tasks.pop());
      } else if (!P.pallet && !e.reserved && e.stack.length) {
        if (!this.add({ type: 'move', from: e, to: P })) this.tasks.unshift(this.tasks.pop());
      }
    }
  }

  _autoTask() {
    // bring a full pallet to the robot (empties are handled in _emptyPallets)
    const feedTo = this.stationTarget();
    const feedFrom = feedTo && this.stationSource();
    if (feedFrom) this.add({ type: 'move', from: feedFrom, to: feedTo });
  }
}
