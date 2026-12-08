import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * Looks only: the surroundings of the building (sky, ground, yard, road, empty pallet areas at the
 * receiving doors, trucks parked behind the building, parked cars, fence, lights, trees, neighbouring buildings, hills) and the details of the
 * halls (wall cladding, a concrete plinth with a hazard stripe, roof steel and skylights, fire
 * extinguishers, an emergency exit). Nothing here takes part in the simulation.
 *
 * Returns { update(camera) }: like the walls, the roof steel and the things on a wall are only drawn
 * from inside, so the view into the halls from outside stays clear.
 */
export function buildEnvironment(scene, layout, renderer) {
  const { wallX, roomH, rooms, wallMat, ceilMat, doorZ, receivingZ, dockZ, shipX } = layout.shell;
  const { xMin, xMax } = layout.bounds;
  const zMin = Math.min(...rooms.map((r) => r.z0));
  const zMax = Math.max(...rooms.map((r) => r.z1));
  const cx = (xMin + xMax) / 2, cz = (zMin + zMax) / 2;
  const aniso = renderer.capabilities.getMaxAnisotropy();
  const rnd = mulberry(7);

  const root = new THREE.Group();
  root.name = 'Environment';
  scene.add(root);
  const mat = (color, rough = 0.8, metal = 0, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, ...extra });
  const box = (w, h, d, m, x, y, z, parent = root, shadow = true) => {
    const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    o.position.set(x, y, z);
    o.castShadow = shadow;
    o.receiveShadow = true;
    parent.add(o);
    return o;
  };
  const tex = (w, h, draw, repeat = [1, 1]) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    draw(c.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(...repeat);
    t.anisotropy = aniso;
    return t;
  };
  const speckle = (g, w, h, n, colors, size = 2) => {
    for (let i = 0; i < n; i++) {
      g.fillStyle = colors[(rnd() * colors.length) | 0];
      g.fillRect(rnd() * w, rnd() * h, size * rnd() + 0.6, size * rnd() + 0.6);
    }
  };

  // ------------------------------------------------------------------ sky, light haze
  const horizon = new THREE.Color(0xdde6ee);
  scene.background = horizon;
  scene.fog = new THREE.Fog(horizon, 160, 760);
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(900, 32, 16),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: { top: { value: new THREE.Color(0x5d93cf) }, bottom: { value: horizon }, sun: { value: new THREE.Vector3(-0.45, 0.55, -0.7).normalize() } },
      vertexShader: 'varying vec3 vDir; void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `uniform vec3 top; uniform vec3 bottom; uniform vec3 sun; varying vec3 vDir;
        void main() {
          float h = clamp(vDir.y, 0.0, 1.0);
          vec3 c = mix(bottom, top, pow(h, 0.55));
          float s = max(dot(vDir, sun), 0.0);
          c += vec3(1.0, 0.95, 0.85) * (pow(s, 600.0) * 1.2 + pow(s, 12.0) * 0.12);
          // a few soft cloud bands
          float cl = sin(vDir.x * 9.0 + vDir.z * 4.0) * sin(vDir.z * 7.0 - vDir.x * 3.0);
          c = mix(c, vec3(0.97), smoothstep(0.55, 0.95, cl) * smoothstep(0.04, 0.3, h) * 0.35);
          gl_FragColor = vec4(c, 1.0);
        }`,
    }),
  );
  sky.renderOrder = -1;
  sky.frustumCulled = false;
  scene.add(sky);

  // ------------------------------------------------------------------ ground: grass, yard, road
  const grass = new THREE.Mesh(
    new THREE.PlaneGeometry(2000, 2000),
    mat(0xffffff, 1, 0, {
      map: tex(256, 256, (g, w, h) => {
        g.fillStyle = '#5d7a3c';
        g.fillRect(0, 0, w, h);
        speckle(g, w, h, 5000, ['#4f6b31', '#6b8a45', '#557236', '#78944f', '#4a632d'], 3);
      }, [260, 260]),
    }),
  );
  grass.rotation.x = -Math.PI / 2;
  grass.position.y = -0.12;
  // the ground lies just under the yard and the road: pushed back in the depth test, so they
  // never flicker through each other from far away
  grass.material.polygonOffset = true;
  grass.material.polygonOffsetFactor = 4;
  grass.material.polygonOffsetUnits = 8;
  grass.receiveShadow = true;
  root.add(grass);

  // the yard round the building: deep at the receiving side (-X) for the trucks
  const yard = { x0: xMin - 42, x1: xMax + 30, z0: zMin - 16, z1: zMax + 30 }; // trucks park behind (+X)
  const asphalt = (rx, rz) =>
    mat(0xffffff, 0.95, 0, {
      polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 4,
      map: tex(256, 256, (g, w, h) => {
        g.fillStyle = '#55585d';
        g.fillRect(0, 0, w, h);
        speckle(g, w, h, 9000, ['#4a4d52', '#606369', '#45484c', '#6b6e73', '#3f4246'], 1.6);
      }, [rx, rz]),
    });
  const yw = yard.x1 - yard.x0, yd = yard.z1 - yard.z0;
  const yardMesh = new THREE.Mesh(new THREE.PlaneGeometry(yw, yd), asphalt(yw / 8, yd / 8));
  yardMesh.rotation.x = -Math.PI / 2;
  yardMesh.position.set((yard.x0 + yard.x1) / 2, -0.02, (yard.z0 + yard.z1) / 2);
  yardMesh.receiveShadow = true;
  root.add(yardMesh);
  // kerb round the yard
  const kerbMat = mat(0xb9b6ae, 0.9);
  box(yw + 0.4, 0.14, 0.25, kerbMat, (yard.x0 + yard.x1) / 2, 0.03, yard.z0 - 0.12, root, false);
  box(yw + 0.4, 0.14, 0.25, kerbMat, (yard.x0 + yard.x1) / 2, 0.03, yard.z1 + 0.12, root, false);
  box(0.25, 0.14, yd, kerbMat, yard.x1 + 0.12, 0.03, (yard.z0 + yard.z1) / 2, root, false);

  // paint on the yard: a white walkway edge along the building and the truck bays
  const paint = new THREE.MeshBasicMaterial({ color: 0xf2f2ee, transparent: true, opacity: 0.85, depthWrite: false });
  const yellowPaint = new THREE.MeshBasicMaterial({ color: 0xf2c200, transparent: true, opacity: 0.85, depthWrite: false });
  /** A painted line: on the yard (y below the hall floor), or inside a hall with y = INSIDE. */
  const INSIDE = 0.006;
  const line = (x0, z0, x1, z1, w = 0.12, m = paint, y = -0.012) => {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const o = new THREE.Mesh(new THREE.PlaneGeometry(len, w), m);
    o.rotation.x = -Math.PI / 2;
    o.rotation.z = -Math.atan2(z1 - z0, x1 - x0);
    o.position.set((x0 + x1) / 2, y, (z0 + z1) / 2);
    root.add(o);
  };

  // road along the far side of the yard, with a dashed centre line and a pavement
  const roadX = yard.x0 - 9;
  const road = new THREE.Mesh(new THREE.PlaneGeometry(10, 2000), asphalt(1.2, 250));
  road.rotation.x = -Math.PI / 2;
  road.position.set(roadX, -0.025, cz);
  road.receiveShadow = true;
  root.add(road);
  for (let z = cz - 600; z < cz + 600; z += 9) line(roadX, z, roadX, z + 4.5, 0.15);
  line(roadX - 4.6, cz - 1000, roadX - 4.6, cz + 1000, 0.15);
  line(roadX + 4.6, cz - 1000, roadX + 4.6, cz + 1000, 0.15);
  box(3, 0.16, 2000, mat(0xa8a59e, 0.9), roadX + 6.5, 0.04, cz, root, false); // pavement
  // the yard's gate: a gap in the fence and asphalt to the road
  const gateZ = (yard.z0 + yard.z1) / 2;
  const drive = new THREE.Mesh(new THREE.PlaneGeometry(6, 14), asphalt(0.8, 1.8));
  drive.rotation.x = -Math.PI / 2;
  drive.position.set(yard.x0 - 3.5, -0.022, gateZ);
  root.add(drive);

  // ------------------------------------------------------------------ fence and yard lighting
  const fenceH = 2.2;
  const fenceTex = tex(64, 64, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    g.strokeStyle = 'rgba(170,176,182,0.9)';
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(0, 0); g.lineTo(w, h); g.moveTo(w, 0); g.lineTo(0, h);
    g.stroke();
  });
  const fence = (x0, z0, x1, z1) => {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const t = fenceTex.clone();
    t.repeat.set(len / 0.25, fenceH / 0.25);
    t.needsUpdate = true;
    const o = new THREE.Mesh(new THREE.PlaneGeometry(len, fenceH), new THREE.MeshStandardMaterial({ map: t, transparent: true, alphaTest: 0.3, side: THREE.DoubleSide, metalness: 0.4, roughness: 0.6 }));
    o.position.set((x0 + x1) / 2, fenceH / 2, (z0 + z1) / 2);
    o.rotation.y = -Math.atan2(z1 - z0, x1 - x0);
    root.add(o);
    const n = Math.ceil(len / 3);
    for (let i = 0; i <= n; i++) {
      const f = i / n;
      box(0.06, fenceH + 0.1, 0.06, postMat, x0 + (x1 - x0) * f, (fenceH + 0.1) / 2, z0 + (z1 - z0) * f, root, false);
    }
  };
  const postMat = mat(0x7f868d, 0.5, 0.6);
  const fz0 = yard.z0 - 1, fz1 = yard.z1 + 1, fx0 = yard.x0 - 1, fx1 = yard.x1 + 1;
  fence(fx0, fz0, fx1, fz0);
  fence(fx0, fz1, fx1, fz1);
  fence(fx1, fz0, fx1, fz1);
  fence(fx0, fz0, fx0, gateZ - 7);
  fence(fx0, gateZ + 7, fx0, fz1);

  const poleMat = mat(0x6b7178, 0.5, 0.7), headMat = new THREE.MeshBasicMaterial({ color: 0xfff6dc });
  const lightPole = (x, z, yaw) => {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = yaw;
    const p = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.14, 10, 10), poleMat);
    p.position.y = 5;
    p.castShadow = true;
    g.add(p);
    box(1.6, 0.08, 0.08, poleMat, 0.75, 9.9, 0, g);
    box(0.7, 0.14, 0.35, poleMat, 1.45, 9.82, 0, g);
    box(0.6, 0.02, 0.28, headMat, 1.45, 9.74, 0, g, false);
    root.add(g);
  };
  for (let x = yard.x0 + 6; x < yard.x1 - 2; x += 22) {
    lightPole(x, yard.z0 + 1.5, -Math.PI / 2);
    lightPole(x, yard.z1 - 1.5, Math.PI / 2);
  }

  // ------------------------------------------------------------------ trucks at the receiving doors, and parked cars
  const trailerMats = [mat(0xf4f5f6, 0.5), mat(0xe9ecef, 0.5)];
  const cabColors = [0xc0392b, 0x1f5fa8, 0xf2f4f6, 0x2c3e50, 0x16825d];
  const tyre = mat(0x1b1c1e, 0.85), rim = mat(0xb9bec4, 0.35, 0.8), chrome = mat(0xd5d9dd, 0.2, 0.9);
  const glass = mat(0x1c2834, 0.1, 0.3, { envMapIntensity: 1.5 });
  const wheel = (parent, x, z, r = 0.5, w = 0.32) => {
    const t = new THREE.Mesh(new THREE.CylinderGeometry(r, r, w, 20).rotateX(Math.PI / 2), tyre);
    t.position.set(x, r, z);
    t.castShadow = true;
    parent.add(t);
    const h = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.55, r * 0.55, w + 0.02, 14).rotateX(Math.PI / 2), rim);
    h.position.set(x, r, z);
    parent.add(h);
  };
  /** Truck along +X (the trailer's rear at x = 0), the tractor at -X. */
  /** open: a trailer being loaded, its rear doors swung open and the inside visible. */
  const truck = (k, withCab, open = false) => {
    const g = new THREE.Group();
    const L = 13.6, W = 2.5, H = 2.9, floor = 1.25;
    if (open) {
      const tm = trailerMats[k % 2], inside = mat(0x9a9488, 0.85);
      box(L, 0.06, W, inside, -L / 2, floor - 0.03, 0, g); // bed
      for (const sz of [-1, 1]) box(L, H, 0.04, tm, -L / 2, floor + H / 2, sz * (W / 2 - 0.02), g);
      box(L, 0.04, W, tm, -L / 2, floor + H - 0.02, 0, g); // roof
      box(0.04, H, W, tm, -L + 0.02, floor + H / 2, 0, g); // front wall
      box(0.08, 0.12, W, mat(0x3a3d41, 0.6, 0.4), -0.04, floor + H - 0.06, 0, g); // rear frame
      // rear doors swung round flat against the sides
      for (const sz of [-1, 1]) box(W / 2, H - 0.1, 0.04, tm, -(W / 4 + 0.02), floor + H / 2, sz * (W / 2 + 0.05), g);
    } else {
      const trailer = box(L, H, W, trailerMats[k % 2], -L / 2, floor + H / 2, 0, g);
      trailer.castShadow = true;
    }
    // company stripe along the sides
    for (const sz of [-1, 1]) box(L - 1, 0.35, 0.02, mat(cabColors[k % cabColors.length], 0.5), -L / 2, floor + 0.7, sz * (W / 2 + 0.01), g, false);
    box(L, 0.22, W - 0.3, mat(0x2b2d30, 0.7), -L / 2, floor - 0.12, 0, g); // chassis
    for (const x of [-2.0, -3.3, -4.6]) for (const sz of [-1, 1]) wheel(g, x, sz * 0.95, 0.5); // rear axles
    box(0.08, 1.1, W - 0.2, mat(0x3a3d41, 0.6), -L + 3.5, 0.6, 0, g); // landing legs
    if (withCab) {
      const cab = new THREE.Group();
      cab.position.x = -L - 0.3;
      const cm = mat(cabColors[(k + 2) % cabColors.length], 0.35, 0.3);
      box(2.3, 2.6, 2.45, cm, -1.5, 2.25, 0, cab);
      box(0.05, 1.1, 2.1, glass, -2.66, 2.85, 0, cab, false); // windscreen
      for (const sz of [-1, 1]) box(1.0, 0.85, 0.04, glass, -1.9, 2.85, sz * 1.23, cab, false);
      box(0.1, 0.7, 2.2, chrome, -2.67, 1.4, 0, cab, false); // grille
      box(0.3, 0.3, 2.5, mat(0x2b2d30, 0.6), -2.7, 0.85, 0, cab); // bumper
      box(4.4, 0.3, 1.6, mat(0x2b2d30, 0.7), -0.9, 0.95, 0, cab); // chassis
      for (const sz of [-1, 1]) {
        wheel(cab, -2.0, sz * 1.0, 0.52);
        wheel(cab, 0.4, sz * 1.0, 0.52);
      }
      g.add(cab);
    }
    return g;
  };
  // empty pallet one: deck boards, blocks and bottom boards in one geometry, instanced in stacks
  const palletGeo = (() => {
    const parts = [];
    const add = (w, h, d, x, y, z) => parts.push(new THREE.BoxGeometry(w, h, d).translate(x, y, z));
    for (let i = 0; i < 5; i++) add(1.2, 0.022, 0.1, 0, 0.133, -0.45 + i * 0.225); // top deck
    for (const z of [-0.45, 0, 0.45]) {
      add(1.2, 0.022, 0.1, 0, 0.011, z); // bottom boards
      for (const x of [-0.55, 0, 0.55]) add(0.14, 0.078, 0.1, x, 0.061, z); // blocks
    }
    for (const x of [-0.55, 0, 0.55]) add(0.1, 0.022, 1.0, x, 0.111, 0); // stringer boards
    return mergeGeometries(parts);
  })();
  const PALLET_H = 0.144;
  const stacks = []; // [x, z, count, yaw]
  /** The area for empty pallets in front of each receiving door, where trucks used to stand. */
  const emptyPalletArea = (z) => {
    const x0 = wallX - 1.2, x1 = wallX - 11;
    line(x0, z - 2.6, x1, z - 2.6, 0.15, yellowPaint);
    line(x0, z + 2.6, x1, z + 2.6, 0.15, yellowPaint);
    line(x1, z - 2.6, x1, z + 2.6, 0.15, yellowPaint);
    const txt = new THREE.Mesh(
      new THREE.PlaneGeometry(4.6, 0.75),
      new THREE.MeshBasicMaterial({
        transparent: true, depthWrite: false,
        map: tex(512, 84, (g, w, h) => {
          g.clearRect(0, 0, w, h);
          g.fillStyle = '#f2c200';
          g.font = 'bold 58px Arial';
          g.textAlign = 'center';
          g.textBaseline = 'middle';
          g.fillText('EMPTY PALLETS', w / 2, h / 2 + 3);
        }),
      }),
    );
    txt.rotation.set(-Math.PI / 2, 0, -Math.PI / 2);
    txt.position.set(x1 + 0.9, -0.01, z);
    root.add(txt);
    for (let i = 0; i < 3; i++)
      for (const sz of [-1, 1]) if (rnd() < 0.85) stacks.push([x0 - 1.6 - i * 2.4, z + sz * 1.25, 3 + ((rnd() * 11) | 0), (rnd() - 0.5) * 0.06]);
  };
  receivingZ.forEach(emptyPalletArea);
  // a few stacks by the back of the building too
  for (let i = 0; i < 3; i++) stacks.push([xMax + 4 + i * 1.5, zMin - 6, 4 + ((rnd() * 6) | 0), (rnd() - 0.5) * 0.08]);
  const count = stacks.reduce((n, st) => n + st[2], 0);
  const pallets = new THREE.InstancedMesh(palletGeo, mat(0xb08a5a, 0.9), count);
  {
    const o = new THREE.Object3D();
    let n = 0;
    for (const [x, z, c, yaw] of stacks)
      for (let j = 0; j < c; j++) {
        o.position.set(x + (rnd() - 0.5) * 0.04, j * PALLET_H, z + (rnd() - 0.5) * 0.04);
        o.rotation.y = Math.PI / 2 + yaw + (rnd() - 0.5) * 0.03;
        o.updateMatrix();
        pallets.setMatrixAt(n++, o.matrix);
      }
    pallets.castShadow = pallets.receiveShadow = true;
    root.add(pallets);
  }

  // the shipping area at the back of the rack hall: trucks backed up to the dock doors in the back
  // wall, each trailer's rear 0.6 m inside the opening. The middle one is being loaded: a
  // truckload of pallets with goods waits in the loading area inside, and a second forklift takes
  // them into the open trailer (see yardloading.js)
  const backZ = dockZ;
  const RX = xMax - 0.6; // the trailers' rear, just inside
  const loadK = Math.floor(backZ.length / 2);
  let loadBay = null;
  const dockMat = mat(0x1d1f22, 0.9), shutterMat = mat(0x5b6470, 0.5, 0.5);
  const dockOpen = []; // a truck docked there: the shutter is rolled up
  backZ.forEach((z, k) => {
    line(xMax + 0.3, z - 2.1, xMax + 19, z - 2.1, 0.15, paint);
    if (k === backZ.length - 1) line(xMax + 0.3, z + 2.1, xMax + 19, z + 2.1, 0.15, paint);
    const loading = k === loadK;
    const docked = loading || rnd() < 0.7;
    // dock door: a black seal round the opening outside, bumpers, and the roller shutter (up while
    // a truck is docked)
    for (const sz of [-1, 1]) box(0.3, 4.6, 0.3, dockMat, xMax + 0.15, 2.3, z + sz * 1.65, root);
    box(0.3, 0.4, 3.6, dockMat, xMax + 0.15, 4.6, z, root);
    for (const sz of [-1, 1]) box(0.2, 0.45, 0.25, tyre, xMax + 0.1, 1.05, z + sz * 1.2, root);
    dockOpen[k] = docked;
    if (!docked) return; // a free bay
    const t = truck(k, loading || rnd() < 0.75, loading);
    t.rotation.y = Math.PI;
    t.position.set(RX, 0, z);
    root.add(t);
    if (loading) loadBay = { truck: t, z, rearX: RX, floor: 1.25, stageX: xMax - 8.0, parkX: xMax - 5.0 };
  });
  // the shipping area's edge: a yellow line along the back cross aisle, and its name
  line(shipX, rooms[0].z0 + 0.3, shipX, rooms[0].z1 - 0.3, 0.12, yellowPaint, INSIDE);
  const floorText = (text, color, x, z, rot, w = 2.6) => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(w, w * 0.19),
      new THREE.MeshBasicMaterial({
        transparent: true, depthWrite: false,
        map: tex(512, 100, (g, cw, ch) => {
          g.clearRect(0, 0, cw, ch);
          g.fillStyle = color;
          g.font = 'bold 70px Arial';
          g.textAlign = 'center';
          g.textBaseline = 'middle';
          g.fillText(text, cw / 2, ch / 2 + 4);
        }),
      }),
    );
    m.rotation.set(-Math.PI / 2, 0, rot);
    m.position.set(x, INSIDE + 0.002, z);
    root.add(m);
  };
  floorText('SHIPPING', '#f2c200', shipX + 0.6, rooms[0].z0 + 3, Math.PI / 2, 3.2);
  if (loadBay) {
    // the loading area inside, in front of the trailer: long enough for a truckload of 10 pallets
    // in a row (yardloading.js)
    const z = loadBay.z, x0 = loadBay.stageX - 1.0, x1 = loadBay.stageX + 1.0, hz = 7.0;
    line(x0, z - hz, x1, z - hz, 0.12, yellowPaint, INSIDE);
    line(x0, z + hz, x1, z + hz, 0.12, yellowPaint, INSIDE);
    line(x0, z - hz, x0, z + hz, 0.12, yellowPaint, INSIDE);
    line(x1, z - hz, x1, z + hz, 0.12, yellowPaint, INSIDE);
    floorText('LOADING', '#f2c200', x0 - 0.45, z, Math.PI / 2);
  }
  // the AS/RS is filled from a truck at its back (+X): an open trailer backed up to its dock door,
  // its rear just inside; its moving floor pushes the pallets onto the dock conveyor (asrs.js)
  const asrsGeo = layout.asrs;
  const asrsDocks = [];
  (asrsGeo?.dockZ ?? []).forEach((z, k) => {
    line(xMax + 0.3, z - 2.1, xMax + 19, z - 2.1, 0.15, paint);
    line(xMax + 0.3, z + 2.1, xMax + 19, z + 2.1, 0.15, paint);
    for (const sz of [-1, 1]) box(0.3, 4.6, 0.3, dockMat, xMax + 0.15, 2.3, z + sz * 1.65, root);
    box(0.3, 0.4, 3.6, dockMat, xMax + 0.15, 4.6, z, root);
    for (const sz of [-1, 1]) box(0.2, 0.45, 0.25, tyre, xMax + 0.1, 1.05, z + sz * 1.2, root);
    const t = truck(k + 5, true, true);
    t.rotation.y = Math.PI;
    t.position.set(RX, 0, z);
    root.add(t);
    asrsDocks.push({ truck: t, z, rearX: RX, floor: 1.25 });
  });
  // a truck on its way in, by the gate
  const parked = truck(3, true);
  parked.rotation.y = Math.PI / 2;
  parked.position.set(yard.x0 + 6, 0, yard.z1 - 5);
  root.add(parked);

  const car = (color) => {
    const g = new THREE.Group();
    const body = mat(color, 0.3, 0.5);
    box(4.3, 0.65, 1.8, body, 0, 0.6, 0, g);
    const cabin = box(2.3, 0.6, 1.6, body, -0.2, 1.2, 0, g);
    cabin.scale.set(1, 1, 1);
    box(2.0, 0.5, 1.64, glass, -0.2, 1.2, 0, g, false);
    box(0.05, 0.12, 1.4, mat(0xfff3c4, 0.3, 0, { emissive: 0x332a10 }), 2.16, 0.7, 0, g, false);
    box(0.05, 0.12, 1.4, mat(0x9a1010, 0.4), -2.16, 0.75, 0, g, false);
    for (const x of [-1.35, 1.35]) for (const sz of [-1, 1]) wheel(g, x, sz * 0.82, 0.33, 0.22);
    return g;
  };
  const carColors = [0x9aa3ad, 0x1d2430, 0xf2f2f2, 0x8b1e1e, 0x23406e, 0x3d4a3a, 0xb7b9bd, 0x111111, 0x5d6d7e, 0xe6e1d6];
  // staff parking along the far end (+Z) of the yard
  const pz = yard.z1 - 3.2;
  let ci = 0;
  for (let x = xMin + 2; x < xMax - 2; x += 2.8) {
    line(x - 1.4, pz - 3, x - 1.4, pz + 2.6);
    if (rnd() < 0.72) {
      const c = car(carColors[ci++ % carColors.length]);
      c.rotation.y = Math.PI / 2 + (rnd() - 0.5) * 0.06;
      c.position.set(x, 0, pz + (rnd() - 0.5) * 0.3);
      root.add(c);
    }
  }
  line(xMin + 0.6, pz - 3, xMax - 0.6, pz - 3);
  // a skip by the back of the building
  box(3.6, 1.4, 1.9, mat(0x2f6b3a, 0.6, 0.3), xMax + 8.5, 0.7, zMin - 6, root);

  // ------------------------------------------------------------------ trees, neighbouring buildings, hills
  const trunkGeo = new THREE.CylinderGeometry(0.18, 0.28, 3, 6).translate(0, 1.5, 0);
  const crownGeo = new THREE.IcosahedronGeometry(2.4, 1).translate(0, 4.6, 0);
  const pineGeo = new THREE.ConeGeometry(2.1, 6.5, 8).translate(0, 5, 0);
  const spots = [];
  const outside = (x, z, pad) => x < yard.x0 - pad || x > yard.x1 + pad || z < yard.z0 - pad || z > yard.z1 + pad;
  const offRoad = (x) => Math.abs(x - roadX) > 9;
  // a row along the fence, and groups further out
  for (let x = yard.x0; x < yard.x1; x += 7 + rnd() * 3) spots.push([x, yard.z0 - 5 - rnd() * 2], [x, yard.z1 + 5 + rnd() * 2]);
  for (let z = yard.z0; z < yard.z1; z += 7 + rnd() * 3) spots.push([yard.x1 + 5 + rnd() * 2, z]);
  for (let i = 0; i < 260; i++) {
    const a = rnd() * Math.PI * 2, r = 70 + rnd() * 230;
    const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
    if (outside(x, z, 10) && offRoad(x)) spots.push([x, z]);
  }
  const blocks = [];
  // neighbouring halls, kept clear of the trees
  const halls = [
    [cx + 95, cz - 40, 50, 12, 36, 0xc9ced3],
    [cx + 100, cz + 55, 40, 10, 45, 0xb8c2cc],
    [cx - 10, cz - 110, 70, 14, 30, 0xd6d2c8],
    [cx + 30, cz + 120, 55, 11, 32, 0xa9b4bf],
    [roadX - 60, cz - 30, 34, 9, 60, 0xc4c9ce],
    [roadX - 55, cz + 70, 45, 13, 38, 0xd1d4d8],
  ];
  const cladTex = (base) =>
    tex(64, 64, (g, w, h) => {
      g.fillStyle = base;
      g.fillRect(0, 0, w, h);
      for (let x = 0; x < w; x += 16) {
        g.fillStyle = 'rgba(0,0,0,0.12)';
        g.fillRect(x, 0, 3, h);
        g.fillStyle = 'rgba(255,255,255,0.18)';
        g.fillRect(x + 3, 0, 2, h);
      }
    });
  for (const [x, z, w, h, d, color] of halls) {
    const t = cladTex('#' + new THREE.Color(color).getHexString());
    t.repeat.set(w / 2, 1);
    const sideT = t.clone();
    sideT.repeat.set(d / 2, 1);
    sideT.needsUpdate = true;
    const wallM = mat(0xffffff, 0.7, 0.2, { map: t }), sideM = mat(0xffffff, 0.7, 0.2, { map: sideT }), roofM = mat(0x8f969d, 0.8, 0.3);
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), [sideM, sideM, roofM, roofM, wallM, wallM]);
    b.position.set(x, h / 2, z);
    b.castShadow = b.receiveShadow = true;
    root.add(b);
    // a band of windows and a few doors
    const win = mat(0x2d3e50, 0.15, 0.4);
    for (const sz of [-1, 1]) {
      box(w * 0.8, 0.9, 0.05, win, x, h - 2, z + sz * (d / 2 + 0.03), root, false);
      for (let i = -1; i <= 1; i++) box(3.6, 4, 0.08, mat(0x6b737c, 0.5, 0.5), x + i * w * 0.28, 2, z + sz * (d / 2 + 0.04), root, false);
    }
    blocks.push([x - w / 2 - 6, x + w / 2 + 6, z - d / 2 - 6, z + d / 2 + 6]);
  }
  const free = ([x, z]) => !blocks.some(([a, b, c, d]) => x > a && x < b && z > c && z < d);
  const treeSpots = spots.filter(free);
  const pines = treeSpots.filter(() => rnd() < 0.35);
  const leafy = treeSpots.filter((p) => !pines.includes(p));
  const instanced = (geo, m, list, scale) => {
    const im = new THREE.InstancedMesh(geo, m, list.length);
    const o = new THREE.Object3D();
    list.forEach(([x, z], i) => {
      const s = scale(i);
      o.position.set(x, 0, z);
      o.rotation.y = rnd() * 6.28;
      o.scale.set(s, s * (0.85 + rnd() * 0.35), s);
      o.updateMatrix();
      im.setMatrixAt(i, o.matrix);
    });
    im.castShadow = true;
    root.add(im);
    return im;
  };
  const sizes = treeSpots.map(() => 0.8 + rnd() * 0.6);
  instanced(trunkGeo, mat(0x5a4130, 0.9), treeSpots, (i) => sizes[i]);
  const crowns = instanced(crownGeo, mat(0xffffff, 0.85, 0, { flatShading: true }), leafy, (i) => sizes[treeSpots.indexOf(leafy[i])]);
  const greens = [0x4d7a35, 0x5b8a3c, 0x406b2e, 0x6a9443, 0x3f6630];
  leafy.forEach((_, i) => crowns.setColorAt(i, new THREE.Color(greens[i % greens.length])));
  instanced(pineGeo, mat(0x2f5a32, 0.85, 0, { flatShading: true }), pines, (i) => sizes[treeSpots.indexOf(pines[i])]);

  // hills on the horizon, hazy in the fog
  const hills = new THREE.BufferGeometry();
  const pos = [], idx = [];
  const N = 120;
  for (let i = 0; i <= N; i++) {
    const a = (i / N) * Math.PI * 2;
    const hgt = 25 + 22 * Math.sin(a * 3 + 1) + 14 * Math.sin(a * 7 + 2) + 8 * Math.sin(a * 13);
    pos.push(cx + Math.cos(a) * 640, -1, cz + Math.sin(a) * 640, cx + Math.cos(a) * 560, Math.max(6, hgt), cz + Math.sin(a) * 560);
    if (i < N) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
  }
  hills.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  hills.setIndex(idx);
  hills.computeVertexNormals();
  root.add(new THREE.Mesh(hills, mat(0x6f8a5c, 1, 0, { side: THREE.DoubleSide, flatShading: true })));

  // ------------------------------------------------------------------ the halls: cladding, plinth, roof steel, safety
  // trapezoidal steel cladding (wall UVs are in metres)
  wallMat.color.set(0xffffff);
  wallMat.map = tex(128, 384, (g, w, h) => {
    g.fillStyle = '#dfe3e7';
    g.fillRect(0, 0, w, h);
    for (let x = 0; x < w; x += w / 4) {
      const grd = g.createLinearGradient(x, 0, x + w / 8, 0);
      grd.addColorStop(0, '#c4c9cf');
      grd.addColorStop(0.3, '#eef1f3');
      grd.addColorStop(1, '#d4d9de');
      g.fillStyle = grd;
      g.fillRect(x, 0, w / 8, h);
    }
    g.fillStyle = 'rgba(0,0,0,0.08)';
    g.fillRect(0, 0, w, 2); // panel joint
  }, [1, 1 / 3]);
  wallMat.needsUpdate = true;
  // the roof deck seen from below
  ceilMat.color.set(0xffffff);
  ceilMat.map = tex(64, 64, (g, w, h) => {
    g.fillStyle = '#b9bfc6';
    g.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 16) {
      g.fillStyle = '#a5acb4';
      g.fillRect(0, y, w, 6);
      g.fillStyle = '#cfd4d9';
      g.fillRect(0, y + 6, w, 2);
    }
  }, [1, 1]);
  ceilMat.needsUpdate = true;

  const plinthMat = mat(0xffffff, 0.9, 0, {
    map: tex(256, 128, (g, w, h) => {
      g.fillStyle = '#9ea2a6';
      g.fillRect(0, 0, w, h);
      speckle(g, w, h, 1400, ['#8f9398', '#a9adb1', '#94989c'], 2);
      // yellow-black hazard band at the bottom
      const bh = h * 0.22;
      g.fillStyle = '#f2c200';
      g.fillRect(0, h - bh, w, bh);
      g.fillStyle = '#1b1b1b';
      for (let x = -bh; x < w + bh; x += bh * 1.6) {
        g.beginPath();
        g.moveTo(x, h);
        g.lineTo(x + bh * 0.8, h);
        g.lineTo(x + bh * 1.6, h - bh);
        g.lineTo(x + bh * 0.8, h - bh);
        g.fill();
      }
      g.fillStyle = '#f2c200';
      g.fillRect(0, 0, w, 4);
    }),
  });
  const plinthH = 1.1;
  /** A plinth strip along a wall, facing into the room; gaps where doors are. */
  const plinth = (x0, z0, x1, z1, nx, nz, gaps = []) => {
    const along = x0 === x1 ? 'z' : 'x';
    const a0 = along === 'z' ? z0 : x0, a1 = along === 'z' ? z1 : x1;
    const cuts = gaps.filter((g) => g[1] > a0 && g[0] < a1).sort((p, q) => p[0] - q[0]);
    let s = a0;
    for (const [g0, g1] of [...cuts, [a1, a1]]) {
      const e = Math.min(g0, a1);
      if (e - s > 0.2) {
        const t = plinthMat.map.clone();
        t.repeat.set((e - s) / 2.5, 1);
        t.needsUpdate = true;
        const m = new THREE.Mesh(new THREE.PlaneGeometry(e - s, plinthH), mat(0xffffff, 0.9, 0, { map: t }));
        const mid = (s + e) / 2;
        m.position.set(along === 'z' ? x0 + nx * 0.025 : mid, plinthH / 2, along === 'z' ? mid : z0 + nz * 0.025);
        m.rotation.y = Math.atan2(nx, nz);
        m.receiveShadow = true;
        root.add(m);
      }
      s = Math.max(s, g1);
    }
  };
  const doorGaps = doorZ.map((z) => [z - 1.85, z + 1.85]);
  for (const r of rooms) {
    const shared = (x) => Math.abs(x - wallX) < 0.01;
    const gp = (side) => r.gaps?.[side] ?? [];
    plinth(r.x0, r.z0, r.x0, r.z1, 1, 0, shared(r.x0) ? doorGaps : gp('minX'));
    plinth(r.x1, r.z0, r.x1, r.z1, -1, 0, shared(r.x1) ? doorGaps : gp('maxX'));
    plinth(r.x0, r.z0, r.x1, r.z0, 0, 1, gp('minZ'));
    plinth(r.x0, r.z1, r.x1, r.z1, 0, -1, gp('maxZ'));
  }

  // Things on a wall (columns, extinguishers) are drawn only from the wall's inner side, like the
  // wall itself: from outside the halls are open to look into.
  const wallGroups = [];
  const onWall = (r, side) => {
    const key = `${rooms.indexOf(r)}/${side}`;
    let w = wallGroups.find((g) => g.key === key);
    if (!w) {
      const n = { z0: [0, 1], z1: [0, -1], x0: [1, 0], x1: [-1, 0] }[side];
      const p = { z0: [r.x0, r.z0], z1: [r.x0, r.z1], x0: [r.x0, r.z0], x1: [r.x1, r.z0] }[side];
      w = { key, n, p, group: new THREE.Group() };
      root.add(w.group);
      wallGroups.push(w);
    }
    return w.group;
  };

  // roof steel: I-beams across each hall every 6 m, purlins along, and skylight strips
  const roof = new THREE.Group();
  roof.name = 'Roof steel';
  root.add(roof);
  const steel = mat(0x6d7884, 0.55, 0.6);
  const iBeam = (len, x, z, alongZ) => {
    const g = new THREE.Group();
    const h = 0.7;
    const parts = [[0.012, h, len], [0.28, 0.025, len], [0.28, 0.025, len]];
    const ys = [0, h / 2, -h / 2];
    parts.forEach(([w, hh, l], i) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, hh, l), steel);
      m.position.y = ys[i];
      g.add(m);
    });
    g.position.set(x, roomH - h / 2 - 0.12, z);
    if (!alongZ) g.rotation.y = Math.PI / 2;
    roof.add(g);
  };
  const skyMat = new THREE.MeshBasicMaterial({ color: 0xeef5fc });
  const frameMat = mat(0x8a939c, 0.5, 0.5);
  for (const r of rooms) {
    const w = r.x1 - r.x0, d = r.z1 - r.z0;
    for (let x = r.x0 + 1; x < r.x1 - 0.5; x += 6) iBeam(d, x, (r.z0 + r.z1) / 2, true);
    for (let z = r.z0 + 1.25; z < r.z1; z += 2.5) {
      const p = new THREE.Mesh(new THREE.BoxGeometry(w, 0.16, 0.08), steel);
      p.position.set((r.x0 + r.x1) / 2, roomH - 0.2, z);
      roof.add(p);
    }
    // skylights between every other pair of beams
    for (let x = r.x0 + 4; x < r.x1 - 2; x += 12) {
      const sl = new THREE.Mesh(new THREE.PlaneGeometry(1.6, d - 4), skyMat);
      sl.rotation.x = Math.PI / 2;
      sl.position.set(x, roomH - 0.02, (r.z0 + r.z1) / 2);
      roof.add(sl);
      for (const sx of [-1, 1]) box(0.08, 0.1, d - 4, frameMat, x + sx * 0.84, roomH - 0.06, (r.z0 + r.z1) / 2, roof, false);
    }
    // bracing: a column at each beam end on the long walls, standing proud of the wall; where a
    // hall is open to the next (no wall), only a few slim free-standing columns on the line, every
    // 18 m (drawn once, by the AS/RS), so they don't get in the way
    const asrsG = layout.asrs;
    const isAsrs = asrsG && r.x0 === asrsG.x0 && r.z0 === asrsG.z0;
    for (let x = r.x0 + 1, k = 0; x < r.x1 - 0.5; x += 6, k++) {
      for (const [z, sz, side, key] of [[r.z0, 1, 'z0', 'minZ'], [r.z1, -1, 'z1', 'maxZ']]) {
        const open = r.open?.[key];
        if ((r.gaps?.[key] ?? []).some(([g0, g1]) => x > g0 - 0.3 && x < g1 + 0.3) && !(open && x > open[0] && x < open[1])) continue; // an opening
        if (open && x > open[0] - 0.5 && x < open[1] + 0.5) {
          if (isAsrs && k % 3 === 0 && k > 0) box(0.2, roomH - 0.1, 0.2, steel, x, (roomH - 0.1) / 2, z, root, false);
          continue;
        }
        box(0.3, roomH - 0.1, 0.18, steel, x, (roomH - 0.1) / 2, z + sz * 0.1, onWall(r, side), false);
      }
    }
  }

  // fire extinguishers and signs on the long walls, an emergency exit at the far end
  const red = mat(0xc4161c, 0.35, 0.1), black = mat(0x151515, 0.6);
  const signTex = (text, bg, fg = '#fff') =>
    tex(256, 128, (g, w, h) => {
      g.fillStyle = bg;
      g.fillRect(0, 0, w, h);
      g.fillStyle = fg;
      g.font = 'bold 54px Arial';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(text, w / 2, h / 2 + 2);
    });
  const fireSign = new THREE.MeshBasicMaterial({ map: signTex('🧯 FIRE', '#c4161c') });
  const extinguisher = (x, z, nx, nz, parent) => {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = Math.atan2(nx, nz);
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.5, 16), red);
    body.position.set(0, 1.0, 0.13);
    body.castShadow = true;
    g.add(body);
    const top = new THREE.Mesh(new THREE.SphereGeometry(0.09, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), red);
    top.position.set(0, 1.25, 0.13);
    g.add(top);
    box(0.06, 0.08, 0.06, black, 0, 1.36, 0.13, g, false);
    box(0.2, 0.04, 0.12, black, 0, 0.76, 0.08, g, false); // bracket
    const s = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.25), fireSign);
    s.position.set(0, 1.75, 0.03);
    g.add(s);
    parent.add(g);
  };
  const exitMat = new THREE.MeshBasicMaterial({ map: signTex('EXIT  ➜', '#1b8a3a') });
  // dock numbers inside, over the dock doors
  dockZ.forEach((z, k) => {
    const num = new THREE.Mesh(
      new THREE.PlaneGeometry(1.2, 0.45),
      new THREE.MeshBasicMaterial({ map: signTex(`DOCK ${k + 1}`, '#1f2a36') }),
    );
    num.position.set(xMax - 0.05, 5.0, z);
    num.rotation.y = -Math.PI / 2;
    onWall(rooms[0], 'x1').add(num);
    // the roller shutter: down, or rolled up above the opening while a truck is docked
    const sh = box(0.08, 4.4, 3.0, shutterMat, xMax - 0.04, dockOpen[k] ? 6.0 : 2.2, z, onWall(rooms[0], 'x1'));
    if (dockOpen[k]) sh.scale.y = 0.25;
  });
  // the AS/RS's dock door: its number over it inside, the shutter rolled up
  asrsDocks.forEach(({ z }, k) => {
    const num = new THREE.Mesh(
      new THREE.PlaneGeometry(1.2, 0.45),
      new THREE.MeshBasicMaterial({ map: signTex(`IN ${k + 1}`, '#1f2a36') }),
    );
    num.position.set(xMax - 0.05, 5.0, z);
    num.rotation.y = -Math.PI / 2;
    onWall(rooms[1], 'x1').add(num);
    box(0.08, 4.4, 3.0, shutterMat, xMax - 0.04, 6.0, z, onWall(rooms[1], 'x1')).scale.y = 0.25;
  });
  const isOpen = (r, side, a) => r.open?.[side] && a > r.open[side][0] - 0.5 && a < r.open[side][1] + 0.5;
  for (const r of rooms) {
    for (let x = r.x0 + 4; x < r.x1 - 2; x += 12) {
      if (!isOpen(r, 'minZ', x)) extinguisher(x, r.z0 + 0.02, 0, 1, onWall(r, 'z0'));
      if (!isOpen(r, 'maxZ', x)) extinguisher(x, r.z1 - 0.02, 0, -1, onWall(r, 'z1'));
    }
  }
  // the rack hall's side wall (+Z) by the shipping area: a personnel door with an exit sign over it
  const rack = rooms[0];
  const door = new THREE.Group();
  door.position.set(rack.x1 - 3, 0, rack.z1 - 0.03);
  door.rotation.y = Math.PI;
  box(1.2, 2.2, 0.04, mat(0x7c8794, 0.45, 0.4), 0, 1.1, 0, door, false);
  box(1.36, 0.08, 0.06, frameMat, 0, 2.24, 0, door, false);
  for (const sx of [-1, 1]) box(0.08, 2.24, 0.06, frameMat, sx * 0.64, 1.12, 0, door, false);
  box(0.9, 0.04, 0.08, chrome, 0, 1.05, 0.06, door, false); // push bar
  const ex = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.4), exitMat);
  ex.position.set(0, 2.65, 0.03);
  door.add(ex);
  if (!isOpen(rack, 'maxZ', door.position.x)) onWall(rack, 'z1').add(door);

  return {
    loadBay, // the truck being loaded behind the warehouse (yardloading.js)
    asrsDocks, // the truck at the AS/RS's dock door (asrs.js unloads it)
    /** The roof steel only from inside a hall (below the roof), so the view from above stays clear. */
    update(camera) {
      const c = camera.position;
      roof.visible = c.y < roomH && rooms.some((r) => c.x > r.x0 && c.x < r.x1 && c.z > r.z0 && c.z < r.z1);
      for (const w of wallGroups) w.group.visible = (c.x - w.p[0]) * w.n[0] + (c.z - w.p[1]) * w.n[1] > 0;
    },
  };
}

/** Small seeded random generator, so the surroundings look the same every load. */
function mulberry(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
