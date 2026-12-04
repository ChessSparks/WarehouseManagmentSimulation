# Warehouse System (Blender + Three.js)

A 3D warehouse with a label on every shelf location, a forklift that drives only on predetermined lanes, and a depalletizing station: a robot arm, a conveyor and a CTU robot.

## Run it

```bash
npm install
npm run dev          # open the printed URL (http://localhost:5173)
```

To rebuild the 3D models after you change them or the layout:

```bash
npm run models       # runs Blender headless: blender/build_models.py → public/models/*.glb
```

Blender is found automatically in `C:\Program Files\Blender Foundation\…`. If it isn't, set `BLENDER_PATH`.

## How it works

| Piece | File |
|---|---|
| Layout (aisles, bays, levels, sizes, forklift speeds) | `warehouse.config.json`, which Blender and Three.js both read |
| Models: rack bay, pallet + carton, forklift, robot arm with claw, conveyor segment, CTU robot | `blender/build_models.py` (editable `.blend` copies go in `blender/source/`) |
| Racks, shelf labels, station floor plan, lanes, inventory | `src/layout.js` |
| Depalletizing station: robot arm (IK), pick cycle, conveyor | `src/station.js` |
| CTU robot at the conveyor end | `src/ctu.js` |
| Lane graph + shortest path | `src/pathfinding.js` |
| Forklift motion (drive / turn / creep / lift) | `src/forklift.js` |
| Tasks: feed the robot, take away empty pallets, move, reservations | `src/dispatcher.js` |
| Panel, hover, click, search, camera | `src/ui.js` |

### Location labels
`<AISLE>-<BAY>-<LEVEL>`, e.g. `B-07-3`. Odd bays are on the left of the aisle (seen from the front lane) and even bays on the right. Level 1 is the floor. Labels sit on the front beam with an arrow toward the slot they belong to, plus a barcode. The robot's pallet position is `PAL-01` and the empty-pallet area is `EMPTY-PAL`.

### Depalletizing station
Along the front wall: the pallet position `PAL-01`, a six-axis robot arm with a claw gripper, a conveyor, and a CTU robot at the conveyor's far end. Every pallet carries one carton.

1. The forklift brings a full pallet from the racks and sets it down on `PAL-01`.
2. Before each pick cycle the robot checks **first** that its spot on the conveyor is free, **then** that there is a carton on the pallet. Only if both are true does it close the claw on the carton and put it on the conveyor. Otherwise it waits in its wait pose, and the panel shows which condition it is waiting on.
3. Each carton travels toward the end of the conveyor until it reaches the end or the carton queued in front of it.
4. The CTU robot at the end takes each carton onto its handler, lifts it and stores it on one of its 5 shelves. When it is full, it drives to `OUTBOUND`, unloads and comes back. While it is away, cartons queue up on the conveyor. When the robot's spot is taken, the robot waits. The panel shows whether the CTU is at the conveyor end.
5. The empty pallet left on `PAL-01` is taken by the forklift to the empty-pallet area `EMPTY-PAL`, where empties are stacked up to `emptyStackMax` high. In Auto mode a full stack is collected. Then the next full pallet is brought in.

Station settings are in `warehouse.config.json` under `station` (conveyor length/speed, robot speeds, claw time, CTU speeds).

### Predetermined paths
The yellow floor lines are a graph: a dock lane, a front and a back cross aisle, and the centre line of each aisle, with a node at every bay. The forklift only drives along these lines, using the shortest route. At a location it turns to face the rack, raises the forks, creeps in, lifts the pallet, backs out to the lane and lowers the load before it drives on. The planned route is drawn in cyan.

### Using it
- Hover or click a shelf, or type a location in **Find location**.
- **→ Robot (PAL-01)** (full rack pallet), **Empty → EMPTY-PAL** (empty pallet on `PAL-01`), **Move to…** (then click an empty location), **Drive here**.
- **Depalletizing station** panel: **Feed pallet** (fetch any full rack pallet), **Hold CTU** (keep the CTU away, so cartons back up and the robot stops), **View** (alternates between the robot and the CTU).
- **Auto mode** keeps the station running: it takes empty pallets away and brings full ones.
- URL options: `?auto&speed=3`, `?focus=C-05-2`, `?station` (start at the station view).

### Changing the warehouse
Edit `warehouse.config.json`: the number of aisles, `baysPerRow`, `levels`, `aisleWidth` and so on. If you change `bayWidth`, `rackDepth`, `rackHeight` or `levels`, run `npm run models` again so the Blender rack matches.
