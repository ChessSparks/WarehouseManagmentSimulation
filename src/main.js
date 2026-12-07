import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import cfg from '../warehouse.config.json';
import { buildWarehouse } from './layout.js';
import { Forklift } from './forklift.js';
import { Dispatcher } from './dispatcher.js';
import { DepalletizingLine } from './station.js';
import { setupUI } from './ui.js';
import { buildEnvironment } from './environment.js';
import { TruckLoading } from './yardloading.js';
import { AutomatedWarehouse } from './asrs.js';
import { FloorRules, PalletJackOperator, Picker } from './floorworkers.js';

const MIN_LOADING_MS = 3000; // the loading screen shows at least this long
const loadStart = performance.now();

async function main() {
  // ---------------------------------------------------------------- renderer / scene
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  document.getElementById('app').appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1a1f27);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.55;

  const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.1, 2000);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI * 0.495;
  controls.minDistance = 1.5;
  controls.maxDistance = 120;

  // ---------------------------------------------------------------- models (built in Blender)
  const loader = new GLTFLoader();
  const load = (name) =>
    loader.loadAsync(`${import.meta.env.BASE_URL}models/${name}.glb`).then((g) => {
      g.scene.traverse((o) => {
        if (o.isMesh) {
          o.castShadow = true;
          o.receiveShadow = true;
        }
      });
      return g.scene;
    });
  let rack, pallet, forkliftModel, robot, conveyor, ctu, amr, cartRack, deskRack, trolley;
  const names = ['rack_bay', 'pallet', 'forklift', 'robot_arm', 'conveyor', 'ctu', 'amr', 'cart_rack', 'DeskRack', 'trolley'];
  const fill = document.getElementById('ld-fill');
  const msg = document.getElementById('ld-msg');
  let done = 0;
  const progress = (label) => {
    if (fill) fill.style.width = `${Math.round((done / (names.length + 1)) * 100)}%`;
    if (msg) msg.textContent = label;
  };
  progress('Loading models…');
  try {
    [rack, pallet, forkliftModel, robot, conveyor, ctu, amr, cartRack, deskRack, trolley] = await Promise.all(
      names.map((n) => load(n).then((m) => (done++, progress(`Loading models… ${done}/${names.length}`), m))),
    );
  } catch (e) {
    if (msg) msg.innerHTML = 'Could not load the Blender models.<br>Run <code>npm run models</code> to export them, then reload.';
    throw e;
  }
  progress('Building the warehouse…');
  await new Promise((r) => requestAnimationFrame(() => r())); // let the message show

  // ---------------------------------------------------------------- world
  const layout = buildWarehouse(scene, cfg, { rack, pallet, deskRack }, renderer);
  const { bounds, center } = layout;
  const env = buildEnvironment(scene, layout, renderer); // surroundings and hall details (looks only)

  scene.add(new THREE.HemisphereLight(0xf2f5ff, 0x55504a, 1.1));
  const sun = new THREE.DirectionalLight(0xffffff, 1.8);
  sun.position.set(center.x - 18, 40, center.z - 22);
  sun.target.position.copy(center);
  const ext = Math.max(bounds.xMax - bounds.xMin, bounds.zMax - bounds.zMin) / 2 + 22; // the yard round it too
  Object.assign(sun.shadow.camera, { left: -ext, right: ext, top: ext, bottom: -ext, near: 1, far: 120 });
  sun.shadow.mapSize.set(4096, 4096);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  sun.castShadow = true;
  scene.add(sun, sun.target);

  // the automated high-bay warehouse (AS/RS) beside the rack hall: on its own, not connected to
  // the rest of the simulation
  const asrs = layout.asrs
    ? new AutomatedWarehouse({
        scene, geo: layout.asrs, renderer,
        models: { pallet, deskRack, trolley },
        docks: env.asrsDocks,
      })
    : null;

  // behind the warehouse a second forklift loads a truck (looks only)
  const yard = env.loadBay
    ? new TruckLoading({
        parent: scene,
        bay: env.loadBay,
        forklift: new Forklift(forkliftModel.clone(), cfg.forklift),
        makePallet: () => {
          const p = pallet.clone();
          const load = p.getObjectByName('Load');
          if (load) load.scale.y = 0.75 + Math.random() * 0.3;
          return p;
        },
      })
    : null;

  const forklift = new Forklift(forkliftModel, cfg.forklift);
  const homeNode = layout.graph.get(layout.home.node);
  forklift.place(homeNode.pos, layout.home.yaw, layout.home.node);
  forklift.setLift(cfg.forklift.travelHeight);
  scene.add(forklift.root);

  let ui = null;
  const log = (msg) => ui?.log(msg);
  const line = layout.station
    ? new DepalletizingLine({ scene, layout, models: { robot, conveyor, ctu, amr, cartRack, trolley, pallet }, cfg: cfg.station, onLog: log })
    : null;

  ui = setupUI({ scene, camera, renderer, controls, layout, forklift, line, cfg });
  const dispatcher = new Dispatcher({ forklift, layout, scene, line, onLog: ui.log });
  ui.attach(dispatcher);

  // people on foot in the rack warehouse: pallet jack operator and picker (DeskRack cart)
  const rules = new FloorRules(layout, forklift, dispatcher);
  const workers = [];
  if (line?.pal) workers.push(new PalletJackOperator({ rules, parent: scene, line, layout, log }));
  if (deskRack) workers.push(new Picker({ rules, parent: scene, layout, model: deskRack, log }));
  ui.attachWorkers?.(workers);
  window.__sim = { line, dispatcher, forklift, layout, asrs, yard }; window.__sim2 = { rules, workers, camera, controls }; // TEMP-DEBUG

  camera.position.set(bounds.xMin - 6, 26, center.z + 30);
  controls.target.copy(center);
  ui.saveOverview();

  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  });

  // the loading screen stays at least 3 s, then goes away at once (no fade)
  if (fill) fill.style.width = '100%';
  if (msg) msg.textContent = 'Ready';
  const loading = document.getElementById('loading');
  setTimeout(() => loading.remove(), Math.max(0, MIN_LOADING_MS - (performance.now() - loadStart)));
  ui.log('System online. Click a shelf, or switch on Auto mode.');

  // ---------------------------------------------------------------- loop
  const clock = new THREE.Clock();
  let asrsHud = 0;
  if (asrs) {
    document.getElementById('asrs-section').hidden = false;
    const g = layout.asrs;
    let v = 0;
    document.getElementById('btn-asrs-view').onclick = () => {
      // 0: over the whole AS/RS, 1: the conveyors, the desk racks and the pallet places, 2: down a
      // crane aisle, 3: the truck unloaded at the back
      const views = [
        [new THREE.Vector3(g.x0 - 6, 16, g.z0 - 8), new THREE.Vector3((g.x0 + g.x1) / 2, 2, (g.z0 + g.z1) / 2)],
        [new THREE.Vector3(g.pdX - 0.5, 8, g.z1 - 0.8), new THREE.Vector3(g.xA - 0.5, 0.6, (g.z0 + g.z1) / 2 - 1)],
        [new THREE.Vector3(g.pdX + 0.8, 4.5, g.aisleZ[1] + 0.6), new THREE.Vector3(g.xR1 - 6, 3, g.aisleZ[1])],
        [new THREE.Vector3(g.xI - 1.0, 9, g.z0 + 0.8), new THREE.Vector3(g.x1 - 2, 0.6, g.dockZ[0])],
      ];
      const [pos, target] = views[v++ % views.length];
      ui.flyTo(pos, target);
    };
  }
  renderer.setAnimationLoop(() => {
    const real = Math.min(clock.getDelta(), 0.05);
    const dt = real * ui.simSpeed;
    const steps = Math.ceil(dt / 0.02);
    for (let i = 0; i < steps; i++) {
      dispatcher.update();
      forklift.update(dt / steps);
      line?.update(dt / steps);
      rules.update();
      for (const w of workers) w.update(dt / steps);
      asrs?.update(dt / steps);
      yard?.update(dt / steps);
    }
    ui.update(real);
    if (asrs && (asrsHud -= real) <= 0) {
      asrsHud = 0.5;
      document.getElementById('asrs').innerHTML = asrs.statusHTML();
    }
    controls.update();
    layout.updateWalls(camera);
    env.update(camera);
    renderer.render(scene, camera);
  });
}

main();
