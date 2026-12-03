# Warehouse System (Blender + Three.js)

A 3D warehouse with a label on every shelf location and a forklift that drives only on predetermined lanes.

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
| Models: rack bay, pallet + load, forklift with moving mast/carriage/wheels | `blender/build_models.py` (editable `.blend` copies go in `blender/source/`) |
| Racks, shelf labels, dock, lanes, inventory | `src/layout.js` |
| Lane graph + shortest path | `src/pathfinding.js` |
| Forklift motion (drive / turn / creep / lift) | `src/forklift.js` |
| Tasks: pick, put away, move, reservations | `src/dispatcher.js` |
| Panel, hover, click, search, camera | `src/ui.js` |

### Location labels
`<AISLE>-<BAY>-<LEVEL>`, e.g. `B-07-3`. Odd bays are on the left of the aisle (seen from the dock) and even bays on the right. Level 1 is the floor. Labels sit on the front beam with an arrow toward the slot they belong to, plus a barcode. Dock spots are `DOCK-01` … `DOCK-08`.

### Predetermined paths
The yellow floor lines are a graph: a dock lane, a front and a back cross aisle, and the centre line of each aisle, with a node at every bay. The forklift only drives along these lines, using the shortest route. At a location it turns to face the rack, raises the forks, creeps in, lifts the pallet, backs out to the lane and lowers the load before it drives on. The planned route is drawn in cyan.

### Using it
- Hover or click a shelf, or type a location in **Find location**.
- **Pick → dock**, **Put away** (from a dock spot), **Move to…** (then click an empty location), **Drive here**.
- **Auto mode** creates random pick and put-away tasks without stopping.
- URL options: `?auto&speed=3`, `?focus=C-05-2`.

### Changing the warehouse
Edit `warehouse.config.json`: the number of aisles, `baysPerRow`, `levels`, `aisleWidth` and so on. If you change `bayWidth`, `rackDepth`, `rackHeight` or `levels`, run `npm run models` again so the Blender rack matches.
