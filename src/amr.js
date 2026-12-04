import * as THREE from 'three';

/**
 * AMR rack geometry in its local frame (Three.js axes, +Z = front).
 * Must match AMR_LEVELS and AMR_SLOT_Y in blender/build_models.py.
 * Two slots per level along the AMR's length: front (+Z) and back (-Z).
 */
export const AMR_DIM = { levels: [0.45, 0.95, 1.45], slotZ: 0.27 };

/**
 * Autonomous mobile robot that takes six cartons from the CTU and drives them through the
 * production-hall door. It waits at its spot with its front toward the door and the back
 * of its rack toward the CTU, so the CTU fills the front slot of each level first.
 *
 * States: present (at the spot, taking cartons) → leaving → away (in the production hall)
 * → arriving (an empty AMR backs in) → present.
 */
export class AMRRobot {
  constructor(model, opts, { spot, yaw, outsideX }, door) {
    this.opts = opts;
    this.door = door;
    this.root = new THREE.Group();
    this.root.name = 'AMR';
    this.root.add(model);
    this.spot = spot.clone();
    this.outsideX = outsideX;
    this.root.position.copy(spot);
    this.root.rotation.y = yaw;
    this.root.updateMatrixWorld(true);
    // slot order: bottom level first, front (toward the door) before back
    this.slots = AMR_DIM.levels.flatMap((y) => [new THREE.Vector3(0, y, AMR_DIM.slotZ), new THREE.Vector3(0, y, -AMR_DIM.slotZ)]);
    this.cartons = this.slots.map(() => null);
    this.phase = 'present';
    this.timer = 0;
    this.trips = 0;
    this.delivered = 0;
  }

  get present() {
    return this.phase === 'present';
  }
  get load() {
    return this.cartons.filter(Boolean).length;
  }
  get state() {
    return {
      present: `At handover, ${this.load}/${this.slots.length} cartons`,
      leaving: 'Driving to the production hall',
      away: 'In the production hall',
      arriving: 'Coming back empty',
    }[this.phase];
  }

  freeSlot() {
    return this.cartons.findIndex((c) => !c);
  }
  slotLevel(i) {
    return this.slots[i].y;
  }
  /** Centre of slot i at carton mid-height, in world coordinates. */
  slotWorld(i) {
    return this.root.localToWorld(this.slots[i].clone());
  }

  put(box, i) {
    this.root.attach(box);
    box.position.copy(this.slots[i]);
    box.rotation.set(0, 0, 0);
    this.cartons[i] = box;
  }

  /** Called by the CTU once it has unloaded. */
  depart() {
    this.phase = 'leaving';
  }

  update(dt) {
    const o = this.opts;
    const pos = this.root.position;
    const door = this.door;
    const dir = Math.sign(this.outsideX - this.spot.x); // toward the door
    if (this.phase === 'leaving') {
      // open the door, drive through it
      if (door && door.open < 1) door.set(door.open + dt / o.doorTime);
      if (!door || door.open >= 1) pos.x += dir * Math.min(o.speed * dt, Math.abs(this.outsideX - pos.x));
      if (Math.abs(pos.x - this.outsideX) < 1e-3) {
        this.phase = 'away';
        this.root.visible = false;
        this.timer = o.awayTime;
        this.delivered += this.load;
        this.trips++;
        for (const c of this.cartons) c?.removeFromParent();
        this.cartons = this.cartons.map(() => null);
      }
    } else if (this.phase === 'away') {
      if (door && door.open > 0) door.set(door.open - dt / o.doorTime);
      this.timer -= dt;
      if (this.timer <= 0) {
        this.phase = 'arriving';
        this.root.visible = true;
      }
    } else if (this.phase === 'arriving') {
      if (door && door.open < 1) door.set(door.open + dt / o.doorTime);
      if (!door || door.open >= 1) pos.x -= dir * Math.min(o.speed * 0.6 * dt, Math.abs(pos.x - this.spot.x));
      if (Math.abs(pos.x - this.spot.x) < 1e-3) this.phase = 'present';
    }
    if (this.phase === 'present' && door && door.open > 0) door.set(door.open - dt / o.doorTime);
    this.root.updateMatrixWorld(true);
  }
}
