import * as THREE from 'three';
import { FORK_CENTER } from './layout.js';

const V = (x, z) => new THREE.Vector3(x, 0, z);
const STAGED = 10; // pallets with goods waiting in the loading area: a full truck (10 in a row)
const GAP = 1.4; // their spacing across the loading area
const PITCH = 1.25; // a pallet's place along the trailer
const SHIFT_SPEED = 0.6; // m/s, the trailer's moving floor

/**
 * Looks only: behind the warehouse a yard forklift loads a truck. Pallets with boxes wait in the
 * loading area in front of the open trailer. The forklift takes them one by one, lifts each to
 * the height of the trailer's floor and sets it down just inside; the trailer's moving floor
 * then carries it deeper in to make room for the next. When all are loaded the forklift parks,
 * the truck is dispatched (its load is gone) and the next pallets are brought out.
 *
 * bay: { truck (group, rotated so its local -X runs into the trailer), z, rearX, floor,
 *        stageX (the loading area's pallet row), parkX }
 */
export class TruckLoading {
  constructor({ parent, bay, forklift, makePallet }) {
    this.bay = bay;
    this.f = forklift;
    this.parent = parent;
    this.makePallet = makePallet;
    this.staged = []; // pallets waiting in the loading area
    this.loaded = []; // pallets in the trailer (children of the truck)
    this.shift = 0; // how far the moving floor still has to carry the load
    this.pause = 0;
    const o = forklift.opts;
    this.travel = o.travelHeight;
    this.travelLoaded = o.travelLoaded;
    this.park = V(bay.parkX, bay.z - 4.2);
    forklift.place(this.park, -Math.PI / 2, null);
    forklift.setLift(this.travel);
    forklift.state = 'Waiting';
    parent.add(forklift.root);
    this._stage();
  }

  /** The next pallets with boxes, in a row across the loading area. */
  _stage() {
    for (let k = 0; k < STAGED; k++) {
      const p = this.makePallet();
      p.position.set(this.bay.stageX, 0, this.bay.z + (k - (STAGED - 1) / 2) * GAP);
      p.rotation.set(0, -Math.PI / 2, 0);
      this.parent.add(p);
      this.staged.push(p);
    }
  }

  update(dt) {
    // the moving floor carries the loaded pallets deeper into the trailer
    if (this.shift > 0) {
      const d = Math.min(this.shift, SHIFT_SPEED * dt);
      this.shift -= d;
      for (const p of this.loaded) p.position.x -= d;
    }
    this.f.update(dt);
    if (this.f.busy || this.shift > 0) return;
    if (this.pause > 0) {
      this.pause -= dt;
      if (this.pause <= 0) {
        // the truck leaves with its load, and the next pallets come out
        for (const p of this.loaded) p.removeFromParent();
        this.loaded = [];
        this._stage();
      }
      return;
    }
    const p = this.staged.shift();
    if (p) this.f.enqueue(this._trip(p));
    else {
      this.f.enqueue([
        { type: 'drive', points: [this.park.clone()], status: 'Truck loaded' },
        { type: 'turn', yaw: -Math.PI / 2 },
      ]);
      this.pause = 8;
    }
  }

  /** Take pallet p from the loading area into the trailer. */
  _trip(p) {
    const b = this.bay;
    const f = this.f;
    const IN = 1.0; // how far the forklift creeps in under a pallet
    const pick = V(p.position.x + FORK_CENTER + IN, p.position.z); // facing -X at the pallet
    const put = V(b.rearX + 0.65 - FORK_CENTER - IN, b.z); // facing +X at the trailer's rear
    return [
      { type: 'drive', points: [pick], status: 'Taking a pallet from the loading area' },
      { type: 'turn', yaw: -Math.PI / 2 },
      { type: 'lift', h: 0.03 },
      { type: 'move', dist: IN },
      { type: 'call', fn: () => f.carriage.attach(p) },
      { type: 'lift', h: 0.15 },
      { type: 'move', dist: -IN },
      { type: 'lift', h: this.travelLoaded },
      { type: 'drive', points: [put], status: 'Loading the truck' },
      { type: 'turn', yaw: Math.PI / 2 },
      { type: 'lift', h: b.floor + 0.15, status: 'Lifting to the trailer floor' },
      { type: 'move', dist: IN },
      { type: 'lift', h: b.floor + 0.03 },
      {
        type: 'call',
        fn: () => {
          b.truck.attach(p);
          p.position.set(-0.65, b.floor, 0);
          this.loaded.push(p);
        },
      },
      { type: 'move', dist: -IN },
      { type: 'lift', h: this.travel },
      { type: 'call', fn: () => (this.shift = PITCH) },
    ];
  }
}
