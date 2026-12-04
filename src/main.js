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

  const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.1, 500);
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
  try {
    [rack, pallet, forkliftModel, robot, conveyor, ctu, amr, cartRack, deskRack, trolley] = await Promise.all(
      ['rack_bay', 'pallet', 'forklift', 'robot_arm', 'conveyor', 'ctu', 'amr', 'cart_rack', 'DeskRack', 'trolley'].map(load),
    );
  } catch (e) {
    document.getElementById('loading').innerHTML =
      'Could not load the Blender models.<br>Run <code>npm run models</code> to export them, then reload.';
    throw e;
  }

  // ---------------------------------------------------------------- world
  const layout = buildWarehouse(scene, cfg, { rack, pallet, deskRack }, renderer);
  const { bounds, center } = layout;

  scene.add(new THREE.HemisphereLight(0xf2f5ff, 0x55504a, 1.1));
  const sun = new THREE.DirectionalLight(0xffffff, 1.8);
  sun.position.set(center.x - 18, 40, center.z - 22);
  sun.target.position.copy(center);
  const ext = Math.max(bounds.xMax - bounds.xMin, bounds.zMax - bounds.zMin) / 2 + 4;
  Object.assign(sun.shadow.camera, { left: -ext, right: ext, top: ext, bottom: -ext, near: 1, far: 120 });
  sun.shadow.mapSize.set(4096, 4096);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  sun.castShadow = true;
  scene.add(sun, sun.target);

  const forklift = new Forklift(forkliftModel, cfg.forklift);
  const homeNode = layout.graph.get(layout.home.node);
  forklift.place(homeNode.pos, layout.home.yaw, layout.home.node);
  forklift.setLift(cfg.forklift.travelHeight);
  scene.add(forklift.root);

  let ui = null;
  const log = (msg) => ui?.log(msg);
  const line = layout.station
    ? new DepalletizingLine({ scene, layout, models: { robot, conveyor, ctu, amr, cartRack, trolley }, cfg: cfg.station, onLog: log })
    : null;

  ui = setupUI({ scene, camera, renderer, controls, layout, forklift, line, cfg });
  const dispatcher = new Dispatcher({ forklift, layout, scene, line, onLog: ui.log });
  ui.attach(dispatcher);

  camera.position.set(bounds.xMin - 6, 26, center.z + 30);
  controls.target.copy(center);
  ui.saveOverview();

  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  });

  document.getElementById('loading').remove();
  ui.log('System online. Click a shelf, or switch on Auto mode.');

  // ---------------------------------------------------------------- loop
  const clock = new THREE.Clock();
  renderer.setAnimationLoop(() => {
    const real = Math.min(clock.getDelta(), 0.05);
    const dt = real * ui.simSpeed;
    const steps = Math.ceil(dt / 0.02);
    for (let i = 0; i < steps; i++) {
      dispatcher.update();
      forklift.update(dt / steps);
      line?.update(dt / steps);
    }
    ui.update(real);
    controls.update();
    layout.updateWalls(camera);
    renderer.render(scene, camera);
  });
}

main();
