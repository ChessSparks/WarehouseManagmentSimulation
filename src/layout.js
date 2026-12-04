import * as THREE from 'three';
import { Graph, ribbonGeometry } from './pathfinding.js';
import { slotLabelTexture, signTexture, floorTextTexture, concreteTexture } from './labels.js';

/** Distance from the forklift origin to the centre of its fork tines (see blender/build_models.py). */
export const FORK_CENTER = 1.385;

const pad = (n) => String(n).padStart(2, '0');

/**
 * Builds the whole warehouse from warehouse.config.json:
 *   racks + shelf labels, the depalletizing line's pallet positions, floor lanes (the forklift path graph),
 *   walls, signs and the initial inventory.
 *
 * Location code: <AISLE>-<BAY>-<LEVEL>, e.g. B-07-3.
 *   Odd bays are on the left side of the aisle, even bays on the right
 *   (walking from the dock), levels count from 1 at the floor.
 */
export function buildWarehouse(scene, cfg, models, renderer) {
  const W = cfg.bayWidth, D = cfg.rackDepth, AW = cfg.aisleWidth;
  const n = cfg.baysPerRow;
  const levels = cfg.levels;
  const pitch = AW + 2 * D + cfg.backToBackGap;
  const rowOffset = AW / 2 + D / 2;

  const xFront = -W / 2 - cfg.crossAisleWidth / 2;
  const xBack = (n - 1) * W + W / 2 + cfg.crossAisleWidth / 2;
  const xDock = xFront - cfg.crossAisleWidth / 2 - 2.5;
  // Front of the building: the depalletizing station. A pallet position on the forklift lane,
  // a robot arm behind it, a conveyor along the wall to a CTU robot, the CTU → AMR handover in
  // front of the production-hall door, and an empty-pallet area.
  const st = cfg.station;
  const palletX = xDock - 3.0;
  const robotX = palletX - 1.7;
  const convX = robotX - 1.6;
  const wallX = st ? convX - 3.0 : palletX - 2.6; // room behind the conveyor for the CTU → AMR handover
  const aisleZ = (k) => k * pitch;
  const zMin = -rowOffset - D / 2 - 3;
  let zMax = aisleZ(cfg.aisles.length - 1) + rowOffset + D / 2 + 3;
  const xMax = xBack + 3;

  // station geometry along the front lane (z): pallet position, conveyor flowing +Z, CTU beyond its end
  const SEG = 2.0; // conveyor segment length (blender CONV_SEG)
  const palZ = aisleZ(0) + 1.6;
  const emptyZ = aisleZ(Math.min(2, cfg.aisles.length - 1)) + 1.6;
  const convStartZ = palZ - 1.0;
  const convLength = Math.ceil((st?.conveyorLength ?? 8) / SEG) * SEG;
  const convEndZ = convStartZ + convLength;
  const ctuPark = new THREE.Vector3(convX, 0, convEndZ + 0.77);
  // handover: the CTU faces the wall (-X) with an AMR between it and the production-hall door
  const prodDoor = cfg.aisles.findIndex((_, k) => aisleZ(k) > ctuPark.z + 2.5);
  const handZ = prodDoor >= 0 ? aisleZ(prodDoor) : ctuPark.z + 4;
  const ctuHand = new THREE.Vector3(convX, 0, handZ);
  const amrSpot = new THREE.Vector3(convX - 1.475, 0, handZ);
  if (st) zMax = Math.max(zMax, handZ + 3, emptyZ + 3);

  const root = new THREE.Group();
  root.name = 'Warehouse';
  scene.add(root);
  const palletGroup = new THREE.Group();
  palletGroup.name = 'Pallets';
  scene.add(palletGroup);
  const labelGroup = new THREE.Group();
  labelGroup.name = 'Labels';

  const graph = new Graph();
  const slots = [];
  const slotByLabel = new Map();
  const hitMeshes = [];

  const hitGeo = new THREE.BoxGeometry(1, 1, 1);
  const hitMat = (color, opacity) =>
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false });
  const hitMats = {
    hidden: hitMat(0xffffff, 0),
    hover: hitMat(0x3ad7ff, 0.18),
    selected: hitMat(0xffa000, 0.35),
    target: hitMat(0x22ff88, 0.3),
    source: hitMat(0xff3d7f, 0.3),
  };

  const labelGeo = new THREE.PlaneGeometry(0.56, 0.15);

  function addSlot(slot, hitSize, hitPos, parent, hitRotY = 0) {
    const hit = new THREE.Mesh(hitGeo, hitMats.hidden);
    hit.scale.set(...hitSize);
    hit.position.copy(hitPos);
    hit.rotation.y = hitRotY;
    hit.userData.slot = slot;
    hit.renderOrder = 10;
    parent.add(hit);
    slot.hit = hit;
    slot.pallet = null;
    slot.sku = null;
    slot.reserved = false;
    hitMeshes.push(hit);
    slots.push(slot);
    slotByLabel.set(slot.label, slot);
    return slot;
  }

  // ------------------------------------------------------------------ racks + aisle lanes
  cfg.aisles.forEach((A, k) => {
    const zc = aisleZ(k);
    const F = graph.addNode(`${A}-F`, xFront, zc, { name: `Aisle ${A} front` });
    let prev = F;
    for (let i = 0; i < n; i++) {
      const id = graph.addNode(`${A}-${i}`, i * W, zc, { name: `Aisle ${A}, bays ${pad(2 * i + 1)}/${pad(2 * i + 2)}` });
      graph.addEdge(prev, id);
      prev = id;
    }
    const B = graph.addNode(`${A}-B`, xBack, zc, { name: `Aisle ${A} back` });
    graph.addEdge(prev, B);
    if (k > 0) {
      graph.addEdge(`${cfg.aisles[k - 1]}-F`, F);
      graph.addEdge(`${cfg.aisles[k - 1]}-B`, B);
    }

    for (const side of ['L', 'R']) {
      const rowZ = side === 'L' ? zc - rowOffset : zc + rowOffset;
      const rackRot = side === 'L' ? 0 : Math.PI; // rack front faces the aisle
      const yaw = side === 'L' ? Math.PI : 0; // forklift heading when facing the rack
      for (let i = 0; i < n; i++) {
        const bay = models.rack.clone();
        bay.position.set(i * W, 0, rowZ);
        bay.rotation.y = rackRot;
        root.add(bay);
        const bayNum = side === 'L' ? 2 * i + 1 : 2 * i + 2;

        levels.forEach((L, j) => {
          const label = `${A}-${pad(bayNum)}-${j + 1}`;

          // physical label on the front beam
          const tex = slotLabelTexture(label, j === 0 ? 'down' : 'up', renderer);
          const lm = new THREE.Mesh(labelGeo, new THREE.MeshBasicMaterial({ map: tex }));
          const ly = j === 0 ? (levels[1] ?? 0.6) - 0.12 - 0.1 : L - 0.06;
          lm.position.set(0, ly, D / 2 - 0.015);
          lm.rotation.y = rackRot;
          lm.position.applyAxisAngle(new THREE.Vector3(0, 1, 0), rackRot).add(bay.position);
          labelGroup.add(lm);

          const top = j + 1 < levels.length ? levels[j + 1] - 0.13 : Math.min(L + 1.4, cfg.rackHeight);
          const h = top - L - 0.02;
          addSlot(
            {
              kind: 'rack', label, aisle: A, bay: bayNum, level: j + 1, side,
              node: `${A}-${i}`, yaw, height: L,
              approach: rowOffset - FORK_CENTER,
              pos: new THREE.Vector3(i * W, L, rowZ), rotY: yaw,
            },
            [W - 0.16, h, D - 0.02],
            new THREE.Vector3(0, L + 0.01 + h / 2, 0),
            bay,
          );
        });
      }
    }

    // hanging aisle signs at both ends
    const range = `BAYS 01–${pad(2 * n)}`;
    const signTex = signTexture(`AISLE ${A}`, range, renderer);
    for (const [x, ry] of [[xFront + 1.2, -Math.PI / 2], [xBack - 1.2, Math.PI / 2]]) {
      const s = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 1.2), new THREE.MeshBasicMaterial({ map: signTex }));
      s.position.set(x, 7.2, zc);
      s.rotation.y = ry;
      root.add(s);
      for (const dz of [-1, 1]) {
        const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 1.2), new THREE.MeshStandardMaterial({ color: 0x333333 }));
        rod.position.set(x, 8.4, zc + dz);
        root.add(rod);
      }
    }
  });

  // ------------------------------------------------------------------ front lane, pallet positions, home
  const home = graph.addNode('HOME', xDock, zMin + 1.6, { name: 'Charging station' });
  const lane = []; // [z, node id] along the front lane, connected in z order
  cfg.aisles.forEach((A, k) => {
    const j = graph.addNode(`J-${A}`, xDock, aisleZ(k), { name: `Front lane ↔ aisle ${A}` });
    graph.addEdge(j, `${A}-F`);
    lane.push([aisleZ(k), j]);
  });
  const stationSlots = [];
  let emptySlot = null;
  if (st) {
    // pallet position: the forklift sets a full pallet down here for the robot
    const label = 'PAL-01';
    const id = graph.addNode(`N-${label}`, xDock, palZ, { name: 'Robot pallet position' });
    lane.push([palZ, id]);
    const pos = new THREE.Vector3(palletX, 0, palZ);
    const slot = addSlot(
      {
        kind: 'station', label, node: id, yaw: -Math.PI / 2, height: 0, robot: 'R1',
        approach: xDock - palletX - FORK_CENTER, pos, rotY: -Math.PI / 2,
      },
      [1.1, 1.5, 1.3],
      pos.clone().setY(0.76),
      root,
    );
    slot.boxesLeft = 0;
    stationSlots.push(slot);
    paintSpot(pos, label, new THREE.Vector3(pos.x + 1.0, 0, palZ), Math.PI / 2, 0xffc400, '#ffc400');

    // empty-pallet area: the forklift stacks empty pallets here
    const eLabel = 'EMPTY-PAL';
    const eid = graph.addNode(`N-${eLabel}`, xDock, emptyZ, { name: 'Empty pallet area' });
    lane.push([emptyZ, eid]);
    const epos = new THREE.Vector3(palletX, 0, emptyZ);
    emptySlot = addSlot(
      {
        kind: 'empties', label: eLabel, node: eid, yaw: -Math.PI / 2, height: 0,
        approach: xDock - palletX - FORK_CENTER, pos: epos, rotY: -Math.PI / 2,
      },
      [1.1, 1.5, 1.3],
      epos.clone().setY(0.76),
      root,
    );
    emptySlot.stack = [];
    emptySlot.capacity = st.emptyStackMax ?? 10;
    paintSpot(epos, 'EMPTY PALLETS', new THREE.Vector3(epos.x + 1.0, 0, emptyZ), Math.PI / 2, 0xffffff, '#e6e9ee');
  }
  lane.push([zMin + 1.6, home]);
  lane.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < lane.length; i++) graph.addEdge(lane[i - 1][1], lane[i][1]);

  /** Painted pallet-spot outline plus a floor label at textPos. */
  function paintSpot(pos, label, textPos, textRot, color = 0xffffff, textColor = '#2a2f38') {
    const hw = 0.75, hd = 0.7;
    const c = [
      new THREE.Vector3(pos.x - hw, 0, pos.z - hd), new THREE.Vector3(pos.x + hw, 0, pos.z - hd),
      new THREE.Vector3(pos.x + hw, 0, pos.z + hd), new THREE.Vector3(pos.x - hw, 0, pos.z + hd),
    ];
    const outline = new THREE.Mesh(
      ribbonGeometry([[c[0], c[1]], [c[1], c[2]], [c[2], c[3]], [c[3], c[0]]], 0.08, 0.006),
      new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }),
    );
    root.add(outline);
    const ft = new THREE.Mesh(
      new THREE.PlaneGeometry(1.6, 0.4),
      new THREE.MeshBasicMaterial({ map: floorTextTexture(label, renderer, textColor), transparent: true, depthWrite: false }),
    );
    const holder = new THREE.Group();
    holder.position.set(textPos.x, 0.008, textPos.z);
    holder.rotation.y = textRot;
    ft.rotation.x = -Math.PI / 2;
    holder.add(ft);
    labelGroup.add(holder);
  }

  const station = st && {
    cells: [{ name: 'R1', robot: { pos: new THREE.Vector3(robotX, 0, palZ), yaw: Math.PI / 2 }, slots: stationSlots }],
    conveyor: { pos: new THREE.Vector3(convX, 0, convStartZ), yaw: 0, length: convLength, segment: SEG },
    ctu: { park: ctuPark, yaw: Math.PI, handover: ctuHand, handoverYaw: -Math.PI / 2 },
    amr: { spot: amrSpot, yaw: -Math.PI / 2, outsideX: wallX - 2.2 },
    emptySlot,
  };
  if (st) {
    // CTU route paint + floor text
    const ctuMat = new THREE.MeshBasicMaterial({ color: 0x3ad7ff, side: THREE.DoubleSide, transparent: true, opacity: 0.8 });
    root.add(new THREE.Mesh(ribbonGeometry([[ctuPark, ctuHand]], 0.1, 0.005), ctuMat));
    const amrMat = new THREE.MeshBasicMaterial({ color: 0x5cff8d, side: THREE.DoubleSide, transparent: true, opacity: 0.8 });
    root.add(new THREE.Mesh(ribbonGeometry([[amrSpot, new THREE.Vector3(wallX, 0, handZ)]], 0.1, 0.005), amrMat));
    paintSpot(amrSpot, 'AMR', new THREE.Vector3(amrSpot.x, 0, handZ - 1.05), 0, 0x5cff8d, '#5cff8d');
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(3.2, 1.6),
      new THREE.MeshBasicMaterial({ map: signTexture('DEPAL', 'PALLET → ROBOT → CONVEYOR → CTU', renderer, { bg: '#7a2e00' }) }),
    );
    sign.position.set(wallX + 0.08, 5.6, (palZ + convEndZ) / 2);
    sign.rotation.y = Math.PI / 2;
    root.add(sign);
  }

  // ------------------------------------------------------------------ building shell
  const floorTex = concreteTexture(renderer);
  floorTex.repeat.set((xMax - wallX) / 6, (zMax - zMin) / 6);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(xMax - wallX, zMax - zMin),
    new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.75, metalness: 0.05 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.set((xMax + wallX) / 2, 0, (zMax + zMin) / 2);
  floor.receiveShadow = true;
  root.add(floor);

  // walls are rendered from the inside only, so the camera can look in from outside
  const roomH = 9;
  const room = new THREE.Mesh(
    new THREE.BoxGeometry(xMax - wallX, roomH, zMax - zMin),
    new THREE.MeshStandardMaterial({ color: 0xd9dde2, side: THREE.BackSide, roughness: 0.9 }),
  );
  room.position.set((xMax + wallX) / 2, roomH / 2 - 0.02, (zMax + zMin) / 2);
  room.receiveShadow = true;
  root.add(room);

  // roller doors in the front wall; the production-hall door opens for the AMR (door.open = 0..1)
  const doors = [];
  cfg.aisles.forEach((A, k) => {
    const isProd = st && k === prodDoor;
    const doorway = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 3.8), new THREE.MeshBasicMaterial({ color: 0x0b0d11 }));
    doorway.position.set(wallX + 0.012, 1.9, aisleZ(k));
    doorway.rotation.y = Math.PI / 2;
    root.add(doorway);
    const shutter = new THREE.Group();
    const door = new THREE.Mesh(
      new THREE.BoxGeometry(0.1, 3.8, 3.4),
      new THREE.MeshStandardMaterial({ color: 0x5b6470, metalness: 0.5, roughness: 0.5 }),
    );
    door.position.set(wallX + 0.06, 1.9, aisleZ(k));
    shutter.add(door);
    for (let s = 0; s < 12; s++) {
      const slat = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.03, 3.4), new THREE.MeshStandardMaterial({ color: 0x3c434c }));
      slat.position.set(wallX + 0.12, 0.2 + s * 0.3, aisleZ(k));
      shutter.add(slat);
    }
    root.add(shutter);
    doors.push({
      shutter,
      open: 0,
      set(v) {
        this.open = Math.max(0, Math.min(1, v));
        shutter.position.y = this.open * 3.6;
      },
    });
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(1.6, 0.8),
      new THREE.MeshBasicMaterial({
        map: isProd
          ? signTexture('PRODUCTION', 'HALL / WAREHOUSE', renderer, { bg: '#0f5132', accent: '#5cff8d' })
          : signTexture(`DOOR ${k + 1}`, 'RECEIVING', renderer, { bg: '#1f2a36' }),
      }),
    );
    sign.position.set(wallX + 0.12, 4.4, aisleZ(k));
    sign.rotation.y = Math.PI / 2;
    root.add(sign);
  });

  // charging station at HOME
  const hp = graph.get(home).pos;
  const charger = new THREE.Mesh(new THREE.BoxGeometry(0.6, 1.4, 0.5), new THREE.MeshStandardMaterial({ color: 0x2b8a3e }));
  charger.position.set(hp.x - 2.4, 0.7, hp.z);
  charger.castShadow = true;
  root.add(charger);
  const chTxt = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 0.5),
    new THREE.MeshBasicMaterial({ map: floorTextTexture('CHARGE', renderer, '#5cff8d'), transparent: true, depthWrite: false }),
  );
  const chHolder = new THREE.Group();
  chHolder.position.set(hp.x, 0.008, hp.z - 1.2);
  chTxt.rotation.x = -Math.PI / 2;
  chHolder.add(chTxt);
  labelGroup.add(chHolder);

  // ceiling lamps (visual only)
  const lampMat = new THREE.MeshBasicMaterial({ color: 0xfffbe8 });
  for (let x = wallX + 4; x < xMax - 2; x += 6) {
    cfg.aisles.forEach((_, k) => {
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.06, 0.25), lampMat);
      lamp.position.set(x, roomH - 0.4, aisleZ(k));
      root.add(lamp);
    });
  }

  // ------------------------------------------------------------------ painted lanes (the predetermined paths)
  const laneMat = new THREE.MeshBasicMaterial({ color: 0xffc400, side: THREE.DoubleSide, transparent: true, opacity: 0.9 });
  const lanes = new THREE.Group();
  lanes.name = 'Lanes';
  lanes.add(new THREE.Mesh(ribbonGeometry(graph.segments(), 0.1, 0.004), laneMat));
  const nodeGeo = new THREE.CircleGeometry(0.16, 20);
  for (const nd of graph.nodes.values()) {
    if (nd.edges.size === 2 && !nd.id.startsWith('N-') && nd.id !== 'HOME') continue;
    const dot = new THREE.Mesh(nodeGeo, laneMat);
    dot.rotation.x = -Math.PI / 2;
    dot.position.set(nd.pos.x, 0.005, nd.pos.z);
    lanes.add(dot);
  }
  root.add(lanes);
  root.add(labelGroup);

  // ------------------------------------------------------------------ inventory
  function makePallet() {
    const p = models.pallet.clone();
    const load = p.getObjectByName('Load');
    if (load) load.scale.y = 0.75 + Math.random() * 0.3; // carton height varies per pallet
    return p;
  }
  const randomSku = () => `SKU-${Math.floor(10000 + Math.random() * 89999)}`;
  function putPallet(slot, pallet, sku) {
    palletGroup.attach(pallet);
    pallet.position.copy(slot.pos);
    pallet.rotation.set(0, slot.rotY, 0);
    slot.pallet = pallet;
    slot.sku = sku;
  }
  for (const s of slots) {
    const chance = s.kind === 'station' ? 1 : s.kind === 'empties' ? 0 : cfg.occupancy;
    if (Math.random() < chance) putPallet(s, makePallet(), randomSku());
  }

  return {
    graph, slots, slotByLabel, hitMeshes, hitMats, palletGroup, labelGroup, lanes,
    rackSlots: slots.filter((s) => s.kind === 'rack'),
    stationSlots,
    emptySlot,
    doors,
    productionDoor: st && prodDoor >= 0 ? doors[prodDoor] : null,
    station,
    home: { node: home, yaw: Math.PI },
    putPallet,
    bounds: { xMin: wallX, xMax, zMin, zMax },
    center: new THREE.Vector3((xMax + wallX) / 2, 0, (zMax + zMin) / 2),
  };
}
