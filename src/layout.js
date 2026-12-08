import * as THREE from 'three';
import { Graph, ribbonGeometry } from './pathfinding.js';
import { asrsGeometry } from './asrs.js';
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
  // behind the back cross aisle: the shipping area (trucks are loaded through dock doors in the
  // back wall, see environment.js / yardloading.js)
  const SHIP = cfg.shippingDepth ?? 10;
  const xMax = xBack + 3 + SHIP;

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
  const amrSpot = new THREE.Vector3(convX - 1.575, 0, handZ);
  if (st) zMax = Math.max(zMax, handZ + 3, emptyZ + 3);
  // palletizing station in the corner at the end wall (the wall without doors): a CTU from the
  // production hall puts commissioned cartons on an infeed conveyor running along the end wall
  // (flowing +X, away from the front wall), and robot arm R2 stacks them onto a pallet at PAL-02
  // on the forklift lane
  const inConvLength = 4;
  const inConvZ = zMax - 1.0; // conveyor centre line, parallel to the end wall
  const inConvX = wallX + 1.8; // conveyor start (room for CTU-2 between it and the front wall)
  // two pallet positions next to each other on the forklift lane (PAL-02 by the conveyor end,
  // PAL-03 beside it), robot R2 between them and the conveyor
  const pal2Z = inConvZ - 1.4;
  const pal3Z = pal2Z - 1.4;
  const robot2Z = (pal2Z + pal3Z) / 2;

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
  const palSlots = [];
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

    // palletizing positions: robot R2 fills an empty pallet here with the commissioned cartons
    // of one origin pallet, then the forklift takes it back to that pallet's rack location
    [['PAL-02', pal2Z], ['PAL-03', pal3Z]].forEach(([pLabel, z]) => {
      const pid = graph.addNode(`N-${pLabel}`, xDock, z, { name: `Palletizing pallet position ${pLabel}` });
      lane.push([z, pid]);
      const ppos = new THREE.Vector3(palletX, 0, z);
      const ps = addSlot(
        {
          kind: 'palletizer', label: pLabel, node: pid, yaw: -Math.PI / 2, height: 0, robot: 'R2',
          approach: xDock - palletX - FORK_CENTER, pos: ppos, rotY: -Math.PI / 2,
        },
        [1.1, 1.5, 1.3],
        ppos.clone().setY(0.76),
        root,
      );
      ps.placed = 0;
      ps.group = null; // origin location label of the cartons being stacked here
      palSlots.push(ps);
      paintSpot(ppos, pLabel, new THREE.Vector3(ppos.x + 1.0, 0, z), Math.PI / 2, 0x5cff8d, '#5cff8d');
    });
  }
  lane.push([zMin + 1.6, home]);
  lane.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < lane.length; i++) graph.addEdge(lane[i - 1][1], lane[i][1]);

  /** Painted pallet-spot outline plus a floor label at textPos. */
  function paintSpot(pos, label, textPos, textRot, color = 0xffffff, textColor = '#2a2f38', hw = 0.75, hd = 0.7) {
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
    paintSpot(amrSpot, 'AMR', new THREE.Vector3(amrSpot.x, 0, handZ - 1.05), 0, 0x5cff8d, '#5cff8d');
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(3.2, 1.6),
      new THREE.MeshBasicMaterial({ map: signTexture('DEPAL', 'PALLET → ROBOT → CONVEYOR → CTU', renderer, { bg: '#7a2e00' }) }),
    );
    sign.position.set(wallX + 0.08, 5.6, (palZ + convEndZ) / 2);
    sign.rotation.y = Math.PI / 2;
    root.add(sign);
  }

  // ------------------------------------------------------------------ production warehouse (next to the front wall)
  // Built from the floor plan proizvodnaHala.jpeg (top view, 640 x 650 px; right = the wall shared
  // with the rack warehouse, door near its bottom end at the CTU handover):
  //   left column:  3 desk racks (DeskRack device carts) and 1 incoming rack location (here a 4th
  //                 desk rack, DESK-4, takes that place)
  //   right column: 4 incoming rack locations
  //   middle:       operators OP1 and OP2 (on the plan with a chair and a table; here they work
  //                 standing, with a hand trolley where the table is)
  // The AMR drops full carton racks on the incoming locations and takes empty ones back.
  const pc = st && cfg.production;
  const roomH = 9;
  const amrGraph = new Graph();
  const prodSlots = [];
  const operators = [];
  let pX0 = wallX, zTop = zMin, zBot = zMax;
  let inCorridor = () => false;
  let parkLimitZ = Infinity;
  let belt = null;
  if (pc) {
    // Along the shared wall the hall spans the last three doors (doors 2-4 with four aisles), from
    // 0.5 m beyond the edge of the first of them; the plan is scaled to 0.5 m beyond the last, and
    // the hall itself goes on to the end of the building (with DESK-4 there). The production door
    // (at the CTU handover) is one of them.
    const edge = 3.4 / 2 + 0.5;
    const nA = cfg.aisles.length;
    zTop = Math.min(aisleZ(Math.max(0, nA - 3)), handZ) - edge;
    zBot = Math.max(aisleZ(nA - 1), handZ) + edge;
    const depth = zBot - zTop;
    const sx = pc.width / 640, sz = depth / 650;
    pX0 = wallX - pc.width;
    const P = (px, py) => new THREE.Vector3(pX0 + px * sx, 0, zTop + (py - 30) * sz);
    const spotW = 82 * sx, spotD = 126 * sz;

    // AMR lanes: door → main lane (along the wall, beyond the right column of racks, so the AMR
    // stays away from the operators and never crosses a rack) → locations
    const laneX = 470;
    const H = amrGraph.addNode('AMR-H', amrSpot.x, handZ, { name: 'CTU handover' });
    const dp = P(540, 0);
    const door = amrGraph.addNode('P-DOOR', dp.x, handZ, { name: 'Production door' });
    amrGraph.addEdge(H, door);
    const incoming = [
      // [plan x, plan y, lane node x] of each incoming rack (Dolazni rack)
      [370, 166, laneX], [370, 305, laneX], [370, 443, laneX], [370, 581, laneX],
    ];
    const laneNodes = [];
    incoming.forEach(([px, py, nx], i) => {
      const label = `IN-${pad(i + 1)}`;
      const pos = P(px, py);
      const np = P(nx, py);
      const id = amrGraph.addNode(`P-${label}`, np.x, np.z, { name: `Lane at ${label}` });
      if (nx === laneX) laneNodes.push([np.z, id]);
      prodSlots.push(addSlot(
        {
          kind: 'prod', label, node: id, graph: amrGraph, pos,
          yaw: pos.x > np.x ? Math.PI / 2 : -Math.PI / 2, // AMR heading when driving in
          approach: Math.abs(pos.x - np.x),
          face: P(px > 300 ? 335 : 160, py), // where an operator stands to take cartons
          walkway: px > 300 ? 310 : 190,
        },
        [0.95, 2.1, 1.4],
        pos.clone().setY(1.05),
        root,
      ));
      prodSlots[i].rack = null;
      paintSpot(pos, label, pos, Math.PI / 2, 0x5cff8d, '#5cff8d', spotW / 2, spotD / 2);
    });
    // the door path joins the lane straight across, at the door's height
    const lx = P(laneX, 0).x;
    let junction = laneNodes.find(([z]) => Math.abs(z - handZ) < 0.3)?.[1];
    if (!junction) {
      junction = amrGraph.addNode('P-JUNCTION', lx, handZ, { name: 'Lane at the production door' });
      laneNodes.push([handZ, junction]);
    }
    laneNodes.sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < laneNodes.length; i++) amrGraph.addEdge(laneNodes[i - 1][1], laneNodes[i][1]);
    amrGraph.addEdge(door, junction);
    // (the plan's fifth incoming location, IN-05 in the left column, is a desk rack now: DESK-4)
    // the AMR's corridor: operators only step into it when the AMR is not working close by
    const last = prodSlots[prodSlots.length - 1];
    const bz = last.pos.z + 1.05 + 0.475 + 0.13; // just past the last rack on the right
    const z0 = laneNodes[0][0] - 1;
    parkLimitZ = bz - 1.0 - 1.2; // a parked trolley stays clear of the end of the AMR's lane
    inCorridor = (p) =>
      (Math.abs(p.x - lx) < 0.9 && p.z > z0 && p.z < bz + 1) || // main lane
      (Math.abs(p.z - handZ) < 1.0 && p.x > lx - 0.9 && p.x < wallX); // to the door

    // desk racks (DeskRack device carts), turned round by 180° so their shelves face the aisle.
    // They stand 1.2 m further toward the outer wall than on the plan, so that a trolley can be
    // pushed along the walkway past an operator working at a desk rack (both operators work at
    // the same time, each at a free desk rack).
    const DESK_SHIFT = 1.2;
    // DESK-1..3 as on the plan, DESK-4 in the left column with them, where the plan has IN-05
    const deskZ = [163, 301, 439, 577].map((py) => P(126, py).z);
    // the hall reaches to the end of the building, past door 4 (the plan keeps its scale)
    zBot = Math.max(zBot, zMax);
    deskZ.forEach((z, i) => {
      const pos = P(126, 0).setZ(z);
      pos.x -= DESK_SHIFT;
      paintSpot(pos, `DESK-${i + 1}`, pos.clone().setX(pos.x + spotW / 2 + 0.25), Math.PI / 2, 0x8fb7ff, '#8fb7ff', spotW / 2, spotD / 2);
      if (!models.deskRack) return;
      const d = models.deskRack.clone();
      d.position.copy(pos);
      d.rotation.y = -Math.PI / 2;
      root.add(d);
    });

    // operator places (OP1, OP2). Where the plan has a table there is now each operator's hand
    // trolley; the operator's desk rack (bubble-wrap commissioning) is to the left, and one long
    // conveyor close to the wall behind the operators' backs takes the commissioned cartons away.
    const deskFaceX = P(168, 0).x - DESK_SHIFT;
    // a trolley brought to a desk rack is parked right beside it, alongside the rack's side (on
    // the +Z side, 3-4 cm off it), sticking out in front of it next to the operator at the rack.
    // Footprint of the DeskRack model, as turned: 1.16 m deep (X), 1.18 m wide (Z).
    const deskFront = P(126, 0).x - DESK_SHIFT + 0.58;
    const parkZ = 0.59 + 0.035 + 0.275; // desk centre → trolley centre
    const parkPivotX = deskFront + 0.02 + 0.55; // trolley centre 2 cm in front of the rack front
    const SEG_L = 2;
    // along the wall behind the operators (the plan's top wall), flowing toward the left corner
    // flowing toward the shared wall: at its end CTU-2 collects the cartons and takes them through
    // the production door next to it to the palletizing station in the rack warehouse
    const beltEndX = wallX - 2.6;
    const beltLen = Math.floor((beltEndX - pX0 - 0.4) / SEG_L) * SEG_L;
    belt = { start: new THREE.Vector3(beltEndX - beltLen, 0, zTop + 1.1), yaw: Math.PI / 2, length: beltLen };
    const beltStandZ = belt.start.z + 0.75;
    const leftWalk = P(190, 0).x;
    const deskLane = leftWalk - 0.2; // trolley lane past the desk racks, clear of the operators' homes
    [['OP1', [239, 231]], ['OP2', [263, 463]]].forEach(([name, [tx, ty]]) => {
      const T = P(tx, ty); // trolley home (centre)
      const S = T.clone().setZ(T.z - 1.15); // operator stands behind the trolley handle, facing +Z
      const tag = new THREE.Mesh(
        new THREE.PlaneGeometry(1.6, 0.4),
        new THREE.MeshBasicMaterial({ map: floorTextTexture(name, renderer, '#ffd21f'), transparent: true, depthWrite: false }),
      );
      tag.rotation.x = -Math.PI / 2;
      tag.position.set(S.x + 0.9, 0.01, S.z + 0.05);
      labelGroup.add(tag);
      paintSpot(T, '', T, 0, 0xffd21f, '#ffd21f', 0.4, 0.62);
      operators.push({
        name, stand: S, trolleyHome: T, yaw: 0,
        desks: deskZ.map((z, i) => ({
          label: `DESK-${i + 1}`,
          face: new THREE.Vector3(deskFaceX, 0, z), // where the operator works
          park: new THREE.Vector3(parkPivotX, 0, z + parkZ), // trolley pivot when parked there
        })),
        lane: deskLane, // trolleys go to the desk racks and the conveyor along the left walkway
        beltPivotZ: beltStandZ + 0.6, // trolley pivot at the conveyor (operator between it and the belt)
        beltS: deskLane - belt.start.x, // where on the belt the cartons are put
        walkways: { 190: P(190, 0).x, 310: P(310, 0).x },
      });
    });

    const ps = new THREE.Mesh(
      new THREE.PlaneGeometry(3.6, 1.8),
      new THREE.MeshBasicMaterial({ map: signTexture('PRODUCTION', 'WAREHOUSE', renderer, { bg: '#0f5132', accent: '#5cff8d' }) }),
    );
    ps.position.set(pX0 + 0.08, 5.2, (zTop + zBot) / 2);
    ps.rotation.y = Math.PI / 2;
    root.add(ps);
  }
  const xMin = pc ? pX0 : wallX;

  // ------------------------------------------------------------------ building shell
  function addFloor(x0, x1, z0, z1) {
    const tex = concreteTexture(renderer);
    tex.repeat.set((x1 - x0) / 6, (z1 - z0) / 6);
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(x1 - x0, z1 - z0),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 0.75, metalness: 0.05 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.set((x0 + x1) / 2, 0, (z0 + z1) / 2);
    floor.receiveShadow = true;
    root.add(floor);
  }
  addFloor(wallX, xMax, zMin, zMax);
  if (pc) addFloor(pX0, wallX, zTop, zBot);
  // the automated high-bay warehouse (AS/RS) beside the rack hall and the production hall, on their
  // +Z side (asrs.side '-Z' puts it on the -Z side), sharing that wall, as long as the two halls
  // together (asrs.js); a little narrower than the rack hall unless its width is set
  const asrsW = cfg.asrs?.width ?? zMax - zMin - 5;
  const asrsMinZ = cfg.asrs?.side === '-Z';
  const asrs = cfg.asrs === false ? null : asrsGeometry({
    x0: pc ? pX0 : wallX, x1: xMax, xProd: wallX, z0: asrsMinZ ? zMin - asrsW : zMax, z1: asrsMinZ ? zMin : zMax + asrsW,
    rackX0: -W / 2, rackX1: (n - 1) * W + W / 2, ...(cfg.asrs ?? {}), shared: asrsMinZ ? 'maxZ' : 'minZ',
  });
  if (asrs) addFloor(asrs.x0, asrs.x1, asrs.z0, asrs.z1);

  // Walls face inward only, so the camera can look in from outside. The wall shared by the two
  // halls has real openings at the production doors (every door into the production hall) and
  // is only drawn from inside a hall.
  const wallMat = new THREE.MeshStandardMaterial({ color: 0xd9dde2, roughness: 0.9 });
  const ceilMat = new THREE.MeshStandardMaterial({ color: 0xd9dde2, roughness: 0.9 });
  const sharedWalls = [];
  const rooms = [];
  const prodDoors = new Set(
    pc ? cfg.aisles.map((_, k) => k).filter((k) => aisleZ(k) - 1.7 > zTop && aisleZ(k) + 1.7 < zBot) : [],
  );
  // empty pallet storage: an annex in front of door 1 (beside the production hall), where the
  // forklift takes a full stack from EMPTY-PAL; door 1 stays open
  const annexDoor = st && pc && emptySlot && aisleZ(0) + 1.7 < zTop - 0.5 ? 0 : -1;
  const aX0 = pX0; // as long as the production hall
  const openDoors = [...prodDoors, ...(annexDoor >= 0 ? [annexDoor] : [])];
  const doorHoles = openDoors.map((k) => ({ z: aisleZ(k), w: 3.4, h: 3.8 }));
  function wallMesh(w, holes) {
    const shape = new THREE.Shape();
    shape.moveTo(-w / 2, 0);
    shape.lineTo(w / 2, 0);
    shape.lineTo(w / 2, roomH);
    shape.lineTo(-w / 2, roomH);
    shape.closePath();
    for (const hl of holes) {
      const p = new THREE.Path();
      const y0 = hl.y0 ?? 0.001;
      p.moveTo(hl.c - hl.w / 2, y0);
      p.lineTo(hl.c - hl.w / 2, hl.h);
      p.lineTo(hl.c + hl.w / 2, hl.h);
      p.lineTo(hl.c + hl.w / 2, y0);
      p.closePath();
      shape.holes.push(p);
    }
    const m = new THREE.Mesh(new THREE.ShapeGeometry(shape), wallMat);
    m.receiveShadow = true;
    return m;
  }
  /**
   * A hall; shared: its sides shared with another hall (drawn only from inside, with the door
   * openings into the production hall in its X walls). extraHoles: more openings per side, in
   * world coordinates along the wall ({ at, w, h, y0 }). open: per side, a stretch [a0, a1] (world
   * coordinates along it) with no wall at all, where the hall is open to the next one.
   */
  function room(x0, x1, z0, z1, shared = [], extraHoles = {}, open = {}) {
    const zc = (z0 + z1) / 2, xc = (x0 + x1) / 2;
    const box = { x0, x1, z0, z1, gaps: {}, open };
    rooms.push(box);
    // -X wall (faces +X), +X wall (faces -X), -Z wall, +Z wall
    const local = { minX: (a) => zc - a, maxX: (a) => a - zc, minZ: (a) => a - xc, maxZ: (a) => xc - a };
    const hole = (side) => {
      const extra = (extraHoles[side] ?? []).map((d) => ({ ...d, c: local[side](d.at) }));
      // plinth gaps (environment.js) at openings down to the floor or nearly
      box.gaps[side] = (extraHoles[side] ?? []).map((d) => [d.at - d.w / 2 - 0.15, d.at + d.w / 2 + 0.15]);
      if (!(shared.includes(side) && pc && (side === 'minX' || side === 'maxX'))) return extra;
      return doorHoles
        .filter((d) => d.z - d.w / 2 > z0 && d.z + d.w / 2 < z1)
        .map((d) => ({ c: local[side](d.z), w: d.w, h: d.h }))
        .concat(extra);
    };
    const walls = [
      [wallMesh(z1 - z0, hole('minX')), [x0, zc], Math.PI / 2, 'minX'],
      [wallMesh(z1 - z0, hole('maxX')), [x1, zc], -Math.PI / 2, 'maxX'],
      [wallMesh(x1 - x0, hole('minZ')), [xc, z0], 0, 'minZ'],
      [wallMesh(x1 - x0, hole('maxZ')), [xc, z1], Math.PI, 'maxZ'],
    ];
    for (const [m, [x, z], ry, side] of walls) {
      const cut = open[side];
      if (cut) {
        // the wall only beside the open stretch (no openings in what is left of it)
        const alongX = side === 'minZ' || side === 'maxZ';
        const [lo, hi] = alongX ? [x0, x1] : [z0, z1];
        box.gaps[side] = [...(box.gaps[side] ?? []), [cut[0] - 0.01, cut[1] + 0.01]];
        for (const [a, b] of [[lo, Math.min(hi, cut[0])], [Math.max(lo, cut[1]), hi]]) {
          if (b - a < 0.01) continue;
          // openings in this piece, centred on it (the same direction along it as the whole wall)
          const mid = (a + b) / 2, dir = Math.sign(local[side](1) - local[side](0));
          const holes = (extraHoles[side] ?? []).filter((d) => d.at > a && d.at < b).map((d) => ({ ...d, c: dir * (d.at - mid) }));
          const piece = wallMesh(b - a, holes);
          piece.position.set(alongX ? (a + b) / 2 : x, 0, alongX ? z : (a + b) / 2);
          piece.rotation.y = ry;
          root.add(piece);
          if (shared.includes(side)) sharedWalls.push({ mesh: piece, box });
        }
        continue;
      }
      m.position.set(x, 0, z);
      m.rotation.y = ry;
      root.add(m);
      if (shared.includes(side)) sharedWalls.push({ mesh: m, box });
    }
    const ceil = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, z1 - z0), ceilMat);
    ceil.rotation.x = Math.PI / 2;
    ceil.position.set(xc, roomH, zc);
    root.add(ceil);
    return box;
  }
  // dock doors in the back wall (+X), one per truck bay
  const dockZ = [];
  for (let z = zMin + 3; z < zMax - 2; z += 4.2) dockZ.push(z);
  // the rack hall and the AS/RS are one open space: no wall between them
  const rackSide = asrs ? (asrs.u > 0 ? 'minZ' : 'maxZ') : null;
  const asrsSide = asrs ? (asrs.u > 0 ? 'maxZ' : 'minZ') : null;
  room(wallX, xMax, zMin, zMax, [...(pc ? ['minX'] : []), ...(asrs ? [rackSide] : [])], {
    maxX: dockZ.map((z) => ({ at: z, w: 3.0, h: 4.4 })),
  }, asrs ? { [rackSide]: [wallX, xMax] } : {});
  // the AS/RS: dock doors in its back wall (+X), where it is filled from trucks; open to the rack
  // hall (no wall between them); toward the production hall a wall with an opening where its
  // conveyor B runs through, wide enough to walk through to the start of conveyor C too
  const asrsGap = asrs && pc ? [{ at: asrs.x0 + 1.95, w: 3.7, h: 3.2 }] : [];
  if (asrs) {
    room(asrs.x0, asrs.x1, asrs.z0, asrs.z1, [asrsSide], { maxX: asrs.dockZ.map((z) => ({ at: z, w: 3.0, h: 4.4 })), [asrsSide]: asrsGap }, { [asrsSide]: [wallX, asrs.x1] });
  }
  if (pc) room(pX0, wallX, zTop, zBot, [...(annexDoor >= 0 ? ['maxX', 'minZ'] : ['maxX']), ...(asrs ? [rackSide] : [])], asrs ? { [rackSide]: asrsGap } : {});
  const storeSlots = [];
  if (annexDoor >= 0) {
    room(aX0, wallX, zMin, zTop, ['maxX', 'maxZ']);
    addFloor(aX0, wallX, zMin, zTop);
    // the forklift's way in: from the front lane at aisle A, beside the depalletizing conveyor,
    // through door 1 and along the annex, with stack places on both sides (like a rack aisle)
    const pz = aisleZ(0) - 0.6;
    let prev = graph.addNode('EP-IN', xDock - 1.6, pz, { name: 'Way to the empty pallet storage' });
    graph.addEdge(`J-${cfg.aisles[0]}`, prev);
    // stack places 1.6 m apart, leaving room at the far wall for the forklift to turn
    for (let i = 0; wallX - 2.0 - i * 1.6 > aX0 + 3.5; i++) {
      const x = wallX - 2.0 - i * 1.6;
      const id = graph.addNode(`EP-${i}`, x, pz, { name: 'Empty pallet storage' });
      graph.addEdge(prev, id);
      prev = id;
      for (const side of [-1, 1]) {
        const z = pz + side * rowOffset;
        const label = `EP-${pad(storeSlots.length + 1)}`;
        const pos = new THREE.Vector3(x, 0, z);
        const yaw = side > 0 ? 0 : Math.PI;
        const slot = addSlot(
          { kind: 'estore', label, node: id, yaw, height: 0, approach: rowOffset - FORK_CENTER, pos, rotY: yaw },
          [1.3, 1.6, 1.1],
          pos.clone().setY(0.8),
          root,
        );
        slot.stack = [];
        slot.capacity = emptySlot.capacity;
        storeSlots.push(slot);
        paintSpot(pos, label, new THREE.Vector3(x, 0, z + side * 0.95), 0, 0xffffff, '#e6e9ee', 0.68, 0.58);
      }
    }
    const es = new THREE.Mesh(
      new THREE.PlaneGeometry(3.6, 1.8),
      new THREE.MeshBasicMaterial({ map: signTexture('EMPTY PALLETS', 'STORAGE', renderer, { bg: '#3a3f47' }) }),
    );
    es.position.set(aX0 + 0.08, 5.2, (zMin + zTop) / 2);
    es.rotation.y = Math.PI / 2;
    root.add(es);
  }
  /** Call every frame: the shared wall is only drawn when the camera is inside its hall. */
  function updateWalls(camera) {
    const c = camera.position;
    for (const w of sharedWalls) {
      w.mesh.visible = c.y < roomH && c.x > w.box.x0 && c.x < w.box.x1 && c.z > w.box.z0 && c.z < w.box.z1;
    }
  }

  // roller doors in the front wall. Doors into the production hall are production doors; the
  // one at the CTU handover opens for the AMR (door.open = 0..1), the others stay shut.
  const doors = [];
  cfg.aisles.forEach((A, k) => {
    const isProd = prodDoors.has(k);
    const isAnnex = k === annexDoor;
    if (!isProd && !isAnnex) {
      const doorway = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 3.8), new THREE.MeshBasicMaterial({ color: 0x0b0d11 }));
      doorway.position.set(wallX + 0.012, 1.9, aisleZ(k));
      doorway.rotation.y = Math.PI / 2;
      root.add(doorway);
    }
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
          ? signTexture('PRODUCTION', k === prodDoor ? `DOOR ${k + 1} · AMR` : `DOOR ${k + 1}`, renderer, { bg: '#0f5132', accent: '#5cff8d' })
          : isAnnex
            ? signTexture(`DOOR ${k + 1}`, 'EMPTY PALLETS', renderer, { bg: '#3a3f47' })
            : signTexture(`DOOR ${k + 1}`, 'RECEIVING', renderer, { bg: '#1f2a36' }),
      }),
    );
    if (isAnnex) doors[k].set(1); // always open for the forklift
    sign.position.set(wallX + 0.12, 4.4, aisleZ(k));
    sign.rotation.y = Math.PI / 2;
    root.add(sign);
  });

  // ------------------------------------------------------------------ palletizing station (return line)
  // CTU-2 waits at the end of the production conveyor, collects six commissioned cartons, drives
  // through the production door next to it (door 2) into the rack warehouse, along the wall
  // behind the depalletizing conveyor, across CTU-1's path (a lock keeps the two apart) and down
  // to the infeed conveyor, where it puts the cartons down one by one. Robot R2 stacks them onto
  // the pallet at PAL-02, and the forklift puts the full pallet away.
  let palletizer = null;
  if (st && pc && belt && palSlots.length) {
    const near = [...prodDoors].filter((k) => k !== prodDoor).sort((a, b) => Math.abs(aisleZ(a) - belt.start.z) - Math.abs(aisleZ(b) - belt.start.z))[0];
    const dZ = aisleZ(near ?? prodDoor);
    const park = new THREE.Vector3(belt.start.x + belt.length + 0.77, 0, belt.start.z);
    const stripX = wallX + 1.25; // between the wall and the depalletizing conveyor
    const crossZ = ctuPark.z + 0.8 + 0.43 + 0.33; // just past CTU-1 at the conveyor end
    const eastX = convX + 1.75; // between CTU-1's path and the empty-pallet area
    const dock = new THREE.Vector3(inConvX - 0.77, 0, inConvZ); // CTU-2 facing the conveyor start
    const approachZ = pal3Z - 1.9; // across to the corner, clear of robot R2
    const V = (x, z) => new THREE.Vector3(x, 0, z);
    const out = [
      { p: V(park.x, dZ) }, { p: V(stripX, dZ) }, { p: V(stripX, crossZ) },
      { p: V(eastX, crossZ), take: true, free: true }, // crossing CTU-1's path
      { p: V(eastX, approachZ) }, { p: V(dock.x, approachZ) }, { p: dock.clone() },
    ];
    const back = [
      { p: V(dock.x, approachZ) }, { p: V(eastX, approachZ) }, { p: V(eastX, crossZ) },
      { p: V(stripX, crossZ), take: true, free: true },
      { p: V(stripX, dZ) }, { p: V(park.x, dZ) }, { p: park.clone() },
    ];
    palletizer = {
      robot: { pos: new THREE.Vector3(robotX, 0, robot2Z), yaw: Math.PI / 2 },
      slots: palSlots,
      conveyor: { start: new THREE.Vector3(inConvX, 0, inConvZ), yaw: Math.PI / 2, length: inConvLength },
      ctu: {
        park, yaw: -Math.PI / 2, handover: dock, handoverYaw: Math.PI / 2, out, back,
        door: doors[near ?? prodDoor], doorZ: dZ, wallX,
      },
    };
    // CTU-2 route paint + sign
    const pts = [park, ...out.map((e) => e.p)];
    const segs = pts.slice(1).map((q, i) => [pts[i], q]);
    root.add(new THREE.Mesh(ribbonGeometry(segs, 0.1, 0.005), new THREE.MeshBasicMaterial({ color: 0x3ad7ff, side: THREE.DoubleSide, transparent: true, opacity: 0.8 })));
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(3.2, 1.6),
      new THREE.MeshBasicMaterial({ map: signTexture('PALLETIZING', 'CTU-2 → CONVEYOR → ROBOT → PALLET', renderer, { bg: '#0f5132' }) }),
    );
    sign.position.set(inConvX + inConvLength / 2, 5.6, zMax - 0.08); // on the end wall
    sign.rotation.y = Math.PI;
    root.add(sign);
  }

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
  if (annexDoor >= 0) {
    for (let x = aX0 + 3; x < wallX - 1; x += 6) {
      for (const z of [zMin + 2.5, zTop - 2.5]) {
        const lamp = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.06, 0.25), lampMat);
        lamp.position.set(x, roomH - 0.4, z);
        root.add(lamp);
      }
    }
  }
  if (asrs) {
    for (let x = asrs.x0 + 3; x < asrs.x1 - 1; x += 6) {
      for (const z of asrs.aisleZ) {
        const lamp = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.06, 0.25), lampMat);
        lamp.position.set(x, roomH - 0.4, z);
        root.add(lamp);
      }
    }
  }
  for (let x = xMin + 4; x < xMax - 2; x += 6) {
    if (Math.abs(x - wallX) < 1) continue;
    const zs = x < wallX ? [zTop + 3, (zTop + zBot) / 2, zBot - 3] : cfg.aisles.map((_, k) => aisleZ(k));
    for (const z of zs) {
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.06, 0.25), lampMat);
      lamp.position.set(x, roomH - 0.4, z);
      root.add(lamp);
    }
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
  if (pc) {
    const amrLaneMat = new THREE.MeshBasicMaterial({ color: 0x5cff8d, side: THREE.DoubleSide, transparent: true, opacity: 0.85 });
    lanes.add(new THREE.Mesh(ribbonGeometry(amrGraph.segments(), 0.1, 0.005), amrLaneMat));
    for (const nd of amrGraph.nodes.values()) {
      const dot = new THREE.Mesh(nodeGeo, amrLaneMat);
      dot.rotation.x = -Math.PI / 2;
      dot.position.set(nd.pos.x, 0.006, nd.pos.z);
      lanes.add(dot);
    }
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
  /** A stack of n empty pallets on slot s (EMPTY-PAL or the empty pallet storage). */
  function putEmptyStack(s, n) {
    for (let i = 0; i < n; i++) {
      const p = models.pallet.clone();
      p.getObjectByName('Load')?.clear();
      palletGroup.attach(p);
      p.position.copy(s.pos).setY(i * 0.144);
      p.rotation.set(0, s.rotY + (Math.random() - 0.5) * 0.04, 0);
      s.stack.push(p);
    }
  }
  for (const s of slots) {
    if (s.kind === 'prod') continue; // racks are placed by the AMR system
    if (s.kind === 'estore') {
      if (Math.random() < 0.4) putEmptyStack(s, s.capacity);
      continue;
    }
    if (s.kind === 'palletizer') {
      const p = makePallet();
      const load = p.getObjectByName('Load');
      load.clear();
      load.scale.y = 1;
      putPallet(s, p, 'EMPTY');
      continue;
    }
    const chance = s.kind === 'station' ? 1 : s.kind === 'empties' ? 0 : cfg.occupancy;
    if (Math.random() < chance) putPallet(s, makePallet(), randomSku());
  }

  return {
    graph, slots, slotByLabel, hitMeshes, hitMats, palletGroup, labelGroup, lanes,
    rackSlots: slots.filter((s) => s.kind === 'rack'),
    stationSlots,
    emptySlot,
    emptyStore: storeSlots, // empty pallet storage (whole stacks from EMPTY-PAL)
    palSlots,
    palletizer,
    doors,
    productionDoor: st && prodDoor >= 0 ? doors[prodDoor] : null,
    station,
    production: pc && {
      graph: amrGraph, slots: prodSlots, operators, inCorridor, parkLimitZ, belt, home: 'AMR-H', door: 'P-DOOR', homeYaw: -Math.PI / 2,
      bounds: { x0: pX0, x1: wallX, z0: zTop, z1: zBot },
      wallX, shutter: st && prodDoor >= 0 ? doors[prodDoor] : null, doorZ: handZ, cfg: pc,
    },
    updateWalls,
    // the building shell, for the surroundings and the hall details (environment.js)
    asrs, // the automated high-bay warehouse's geometry (asrs.js), or null
    shell: { wallX, roomH, rooms, dockZ, asrs, shipX: xBack + 3, wallMat, ceilMat, doorZ: cfg.aisles.map((_, k) => aisleZ(k)), receivingZ: cfg.aisles.map((_, k) => aisleZ(k)).filter((_, k) => !openDoors.includes(k)) },
    home: { node: home, yaw: Math.PI },
    putPallet,
    bounds: { xMin, xMax, zMin: asrs ? Math.min(asrs.z0, zMin) : zMin, zMax: asrs ? Math.max(asrs.z1, zMax) : zMax },
    // rack-area geometry for the people on foot (pallet jack operator, picker)
    geo: {
      xDock, xFront, xBack, palletX, rowOffset, aisleWidth: AW,
      aisles: cfg.aisles.map((A, k) => ({ A, z: aisleZ(k) })),
    },
    center: new THREE.Vector3((xMax + xMin) / 2, 0, (Math.max(zMax, asrs?.z1 ?? zMax) + Math.min(zMin, asrs?.z0 ?? zMin)) / 2),
  };
}
