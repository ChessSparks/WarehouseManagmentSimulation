import * as THREE from 'three';
import { ribbonGeometry } from './pathfinding.js';

const FORK_IN = 0.03; // carriage height (above the slot floor) that slides the tines into the pallet
const FORK_UP = 0.15; // carriage height while the pallet is raised off the shelf

let nextId = 1;

/**
 * Turns high-level tasks ("move pallet from A-03-2 to DOCK-04") into forklift
 * actions along the predetermined lanes, and keeps slot reservations/inventory.
 */
export class Dispatcher {
  constructor({ forklift, layout, scene, onLog }) {
    this.f = forklift;
    this.L = layout;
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
    if (task.type === 'move') {
      if (!from?.pallet || from.reserved) return `${from?.label ?? '?'} has no available pallet`;
      if (!to || to.pallet || to.reserved) return `${to?.label ?? '?'} is not free`;
      if (from === to) return 'Source and destination are the same';
      from.reserved = to.reserved = true;
      task.text = `Move ${from.label} → ${to.label}`;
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
    if (this.active || this.f.busy) return;
    if (!this.tasks.length && this.auto) this._autoTask();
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

    actions.push({ type: 'call', fn: () => this._finish(task) });
    this._showRoute(routes);
    this.onLog(`Started #${task.id}: ${task.text}`);
    f.enqueue(actions);
  }

  _attach(slot) {
    const p = slot.pallet;
    this.f.carriage.attach(p);
    this.f.load = { pallet: p, sku: slot.sku };
    this.onLog(`Picked ${slot.sku} from ${slot.label}`);
    slot.pallet = null;
    slot.sku = null;
  }

  _detach(slot) {
    const { pallet, sku } = this.f.load;
    this.L.putPallet(slot, pallet, sku);
    this.f.load = null;
    this.onLog(`Stored ${sku} at ${slot.label}`);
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
    const empty = this.freeSlots('rack', false);
    if (!empty.length) return null;
    empty.sort((a, b) => a.level + Math.random() * 2.5 - (b.level + Math.random() * 2.5));
    return empty[0];
  }

  pickTarget() {
    const docks = this.freeSlots('dock', false);
    return docks[Math.floor(Math.random() * docks.length)] || null;
  }

  _autoTask() {
    const rand = (arr) => arr[Math.floor(Math.random() * arr.length)];
    const dockFull = this.freeSlots('dock', true);
    const rackFull = this.freeSlots('rack', true);
    const canPutaway = dockFull.length && this.freeSlots('rack', false).length;
    const canPick = rackFull.length && this.freeSlots('dock', false).length;
    if (canPutaway && (!canPick || Math.random() < 0.5)) {
      this.add({ type: 'move', from: rand(dockFull), to: this.putawayTarget() });
    } else if (canPick) {
      this.add({ type: 'move', from: rand(rackFull), to: this.pickTarget() });
    }
  }
}
