import * as THREE from 'three';
import { Graph, ribbonGeometry } from './pathfinding.js';
import { slotLabelTexture, signTexture, floorTextTexture, concreteTexture } from './labels.js';

/** Distance from the forklift origin to the centre of its fork tines (see blender/build_models.py). */
export const FORK_CENTER = 1.385;

const pad = (n) => String(n).padStart(2, '0');

/**
 * Builds the whole warehouse from warehouse.config.json:
 *   racks + shelf labels, dock spots, floor lanes (the forklift path graph),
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
  const dockPalletX = xDock - 3.0;
  const wallX = dockPalletX - 2.6;
  const aisleZ = (k) => k * pitch;
  const zMin = -rowOffset - D / 2 - 3;
  const zMax = aisleZ(cfg.aisles.length - 1) + rowOffset + D / 2 + 3;
  const xMax = xBack + 3;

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

  // ------------------------------------------------------------------ dock lane, dock spots, home
  const dockLane = [];
  const home = graph.addNode('HOME', xDock, zMin + 1.6, { name: 'Charging station' });
  dockLane.push(home);
  let dockNo = 1;
  const dockSlots = [];
  cfg.aisles.forEach((A, k) => {
    const zc = aisleZ(k);
    for (const [dz, isJunction] of [[-1.6, false], [0, true], [1.6, false]]) {
      const z = zc + dz;
      if (isJunction) {
        const j = graph.addNode(`J-${A}`, xDock, z, { name: `Dock lane ↔ aisle ${A}` });
        graph.addEdge(j, `${A}-F`);
        dockLane.push(j);
        continue;
      }
      const label = `DOCK-${pad(dockNo++)}`;
      const id = graph.addNode(`N-${label}`, xDock, z, { name: label });
      dockLane.push(id);
      const pos = new THREE.Vector3(dockPalletX, 0, z);
      dockSlots.push(
        addSlot(
          {
            kind: 'dock', label, node: id, yaw: -Math.PI / 2, height: 0,
            approach: xDock - dockPalletX - FORK_CENTER, pos, rotY: -Math.PI / 2,
          },
          [1.1, 1.5, 1.3],
          pos.clone().setY(0.76),
          root,
        ),
      );
      // painted spot outline + floor label
      const hw = 0.75, hd = 0.7;
      const c = [
        new THREE.Vector3(pos.x - hw, 0, z - hd), new THREE.Vector3(pos.x + hw, 0, z - hd),
        new THREE.Vector3(pos.x + hw, 0, z + hd), new THREE.Vector3(pos.x - hw, 0, z + hd),
      ];
      const outline = new THREE.Mesh(
        ribbonGeometry([[c[0], c[1]], [c[1], c[2]], [c[2], c[3]], [c[3], c[0]]], 0.08, 0.006),
        new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide }),
      );
      root.add(outline);
      const ft = new THREE.Mesh(
        new THREE.PlaneGeometry(1.6, 0.4),
        new THREE.MeshBasicMaterial({ map: floorTextTexture(label, renderer, '#2a2f38'), transparent: true, depthWrite: false }),
      );
      const holder = new THREE.Group();
      holder.position.set(pos.x - 1.15, 0.008, z);
      holder.rotation.y = Math.PI / 2;
      ft.rotation.x = -Math.PI / 2;
      holder.add(ft);
      labelGroup.add(holder);
    }
  });
  for (let i = 1; i < dockLane.length; i++) graph.addEdge(dockLane[i - 1], dockLane[i]);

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

  // dock doors
  cfg.aisles.forEach((A, k) => {
    const door = new THREE.Mesh(
      new THREE.BoxGeometry(0.1, 3.8, 3.4),
      new THREE.MeshStandardMaterial({ color: 0x5b6470, metalness: 0.5, roughness: 0.5 }),
    );
    door.position.set(wallX + 0.06, 1.9, aisleZ(k));
    root.add(door);
    for (let s = 0; s < 12; s++) {
      const slat = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.03, 3.4), new THREE.MeshStandardMaterial({ color: 0x3c434c }));
      slat.position.set(wallX + 0.12, 0.2 + s * 0.3, aisleZ(k));
      root.add(slat);
    }
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(1.6, 0.8),
      new THREE.MeshBasicMaterial({ map: signTexture(`DOOR ${k + 1}`, 'SHIPPING / RECEIVING', renderer, { bg: '#1f2a36' }) }),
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
    if (load) load.scale.y = 0.55 + Math.random() * 0.5;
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
    const chance = s.kind === 'dock' ? 0.35 : cfg.occupancy;
    if (Math.random() < chance) putPallet(s, makePallet(), randomSku());
  }

  return {
    graph, slots, slotByLabel, hitMeshes, hitMats, palletGroup, labelGroup, lanes,
    rackSlots: slots.filter((s) => s.kind === 'rack'),
    dockSlots,
    home: { node: home, yaw: Math.PI },
    putPallet,
    bounds: { xMin: wallX, xMax, zMin, zMax },
    center: new THREE.Vector3((xMax + wallX) / 2, 0, (zMax + zMin) / 2),
  };
}
