# Warehouse System (Blender + Three.js)

A 3D warehouse with a label on every shelf location, a forklift that drives only on predetermined lanes, and a depalletizing station: a robot arm, a conveyor, a CTU robot, and an AMR that carries carton racks into a production warehouse next door.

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
| Models: rack bay, pallet with 6 cartons, forklift, robot arm with vacuum gripper, conveyor segment, CTU robot, AMR with a lifting plate, mobile carton rack, hand trolley | `blender/build_models.py` (editable `.blend` copies go in `blender/source/`) |
| Racks, shelf labels, station floor plan, lanes, inventory | `src/layout.js` |
| Depalletizing station: robot arm (IK), pick cycle, conveyor | `src/station.js` |
| CTU robot at the conveyor end | `src/ctu.js` |
| AMR (lifting turntable) and carton racks | `src/amr.js` |
| Production operators, hand trolleys, bubble wrap, wall conveyor | `src/operator.js` |
| Palletizing station: CTU-2 return trip, infeed conveyor, robot R2 stacking pallets | `src/palletizer.js` |
| People on foot in the rack warehouse: pallet jack operator, picker with a DeskRack cart, rules with the forklift | `src/floorworkers.js` |
| Surroundings and hall details (looks only): sky, yard, road, empty pallet areas at the receiving doors, trucks behind the building with a loading area, parking, fence, trees, neighbouring halls, hills; wall cladding, plinth, roof steel, skylights, extinguishers, exit | `src/environment.js` |
| Shipping area at the back of the rack hall (`shippingDepth`, default 10 m) with dock doors; trucks back up with the trailer's rear 0.6 m inside the opening. Truck loading (looks only): a second forklift takes a truckload of 10 pallets with goods from the indoor loading area into the open trailer at the middle dock; its moving floor carries them in, then the truck leaves and new pallets come out | `src/yardloading.js` |
| Automated high-bay warehouse (AS/RS) on the +Z side of the rack hall and the production hall, open to the rack hall (no wall between them, only a few slim columns every 18 m); toward the production hall a wall with a 3.7 m wide opening in the corner, where conveyor B runs through and you can walk through to the start of conveyor C and as long as the two together (from the production hall's outer wall to the docks), a little narrower than the rack hall, on its own (not connected to the rest of the simulation). Its racks line up with the rack hall's racks: as many aisles as fit the hall (6 by default) × 2 rows × 15 bays × 7 levels, one stacker crane per aisle (twin mast, lift carriage with telescopic forks). At the racks' -X end, laid out as in `adjustments.png` (static, for show: nothing moves there): three separate box conveyors (not joined; the same belt conveyor model as in the rack hall and the production hall) with boxes on them: C along the wall shared with the production hall (along the production hall and a few metres on), B down the whole -X wall and on a few metres into the production hall (through the opening), A from C down the middle with 4 desk racks each side; between A and the desk racks an operator pushing a trolley of cartons on each side; 3 work tables with seated operators between B and the pallet places, a parked forklift, 8 pallet places with pallets beyond A's end toward the outer wall, and 6 carton racks at the C end beside the desk racks, with another operator pushing a trolley beside them. At the racks' +X end the store is filled automatically from one truck at its dock door (`IN 1`), with no forklift: the open trailer's moving floor pushes its 10 pallets out one by one onto a dock conveyor that slopes down from the trailer floor to the inbound conveyor along the racks' ends, which turns each pallet off into an aisle's infeed, where the crane stores it near that end. The emptied truck drives off and comes back full; unloading pauses when the store is nearly full. With nothing to store, the cranes now and then move a pallet to another location in their aisle. Status in the side panel (stock, cranes, truck, inbound), with a View button (4 views). Config: `asrs` (`width`, `aisles`, `levels`, `side: "-Z"` to put it on the other side; `false` turns it off) | `src/asrs.js` |
| Production warehouse from the floor plan, AMR lanes and locations | `src/layout.js` |
| Lane graph + shortest path | `src/pathfinding.js` |
| Forklift motion (drive / turn / creep / lift) | `src/forklift.js` |
| Tasks: feed the robot, take away empty pallets, move, reservations | `src/dispatcher.js` |
| Panel, hover, click, search, camera | `src/ui.js` |

### Location labels
`<AISLE>-<BAY>-<LEVEL>`, e.g. `B-07-3`. Odd bays are on the left of the aisle (seen from the front lane) and even bays on the right. Level 1 is the floor. Labels sit on the front beam with an arrow toward the slot they belong to, plus a barcode. The robot's pallet position is `PAL-01` and the empty-pallet area is `EMPTY-PAL`.

### Depalletizing station
Along the front wall: the pallet position `PAL-01`, a six-axis robot arm with a vacuum gripper, a conveyor, a CTU robot at the conveyor's end, and an AMR that waits by the production-hall door. Every pallet carries six cartons in one layer.

1. The forklift brings a full pallet from the racks and sets it down on `PAL-01`.
2. Before each pick cycle the robot checks **first** that its spot on the conveyor is free, **then** that there is a carton on the pallet. Only if both are true does it take the next carton (closest first) with the vacuum gripper and put it on the conveyor. Otherwise it waits in its wait pose, and the panel shows which condition it is waiting on.
3. Each carton travels toward the end of the conveyor until it reaches the end or the carton queued in front of it.
4. The **CTU** at the end reaches out with its telescopic fork and pulls the front carton onto its handler. The handler then lifts it to one of its **6 places**.
5. With all 6 places full, the CTU drives to the handover point and moves the cartons one by one onto the **carton rack** the AMR is carrying (3 decks × 2). Then it returns to the conveyor. While it is away, cartons queue up on the conveyor. When the robot's spot is taken, the robot waits.
6. The AMR drives the full rack through the **PRODUCTION** door (it opens only while the AMR passes) into the **production warehouse**. It follows its green lanes to the nearest free **incoming rack location** (`IN-01` … `IN-04`). Its main lane runs along the far wall, beyond the column of incoming racks: the racks stand next to the operators' walkway and the AMR never crosses a rack or comes near the operators. There it turns the rack on its lifting turntable to the location's orientation, drives in from the aisle, lowers the rack and backs out. This is the same principle as the forklift's predetermined pallet locations.
7. Without a rack, the AMR drives under the nearest **empty rack**, lifts it, turns it in line with itself, and backs into the CTU handover again. If no empty rack is available yet, it parks by the door. If no location is free, it waits at the CTU.
8. The operators **OP1** and **OP2** each have a blue two-shelf **hand trolley** (kolica, as in `kolicakolica.jpeg`). When an incoming rack holds cartons, the operator pushes the trolley along the walkway to it, parks it out of the AMR's lane, puts up to 4 cartons on it one by one, and pushes it back.
9. **Commissioning:** with a loaded trolley the operator does a **round of all four desk racks** (`DESK-4` → `DESK-3` → `DESK-2` → `DESK-1`), working on each carton at every one of them (`production.workTime` / 3 per carton at each desk rack). `DESK-4` stands in line with the other three, where the plan has the incoming location `IN-05`. OP1 and OP2 work **at the same time**, each at their own desk rack. The operator pushes the trolley along the left walkway and parks it right beside the rack, a few centimetres off its side. Standing at the rack, they take each carton from the trolley, work on it (with a "Commissioning" speech bubble over the operator; each desk rack adds a layer of bubble wrap) and put it back, then pull the trolley out and on to the next desk rack, reserving its way there. After the last one they pull the trolley up to the **long conveyor close to the wall behind their backs**, move the cartons onto the belt and push the empty trolley home. The belt carries them toward the shared wall. The desk racks stand 1.2 m further toward the outer wall than on the plan, so a trolley can pass behind someone working at a desk rack.
10. People and trolleys never collide: before each errand (a trolley trip to an incoming rack; on a commissioning trip: the way to the desk rack, then the way from it to the conveyor and home) an operator reserves the floor it will cover, including the trolley's outline and the space it swings through when turning, and waits if the other operator is using any of it. To bring a trolley back from a rack they walk round it and push it from its other end instead of swinging it round. The AMR has right of way: operators (and their trolleys) wait at the edge of its lanes while it is working nearby. An empty rack is only collected once no operator is fetching from it any more. If the CTU arrives while the AMR is away, it waits.
11. **Return line, CTU-2:** at the end of the production conveyor, next to production door 2, a second CTU collects six commissioned cartons. It drives through door 2 (the shutter opens only while it passes) into the rack warehouse, along the wall behind the depalletizing conveyor, across CTU-1's path to the handover, and down to the corner at the end wall. A lock ensures only one CTU is on that crossing at a time. Then it goes down to the **infeed conveyor** of the palletizing station and puts the cartons on it one by one. The infeed conveyor runs along the end wall of the rack warehouse, which has no doors, in the corner next to the front wall.
12. **Palletizing:** every carton remembers the rack location its pallet came from. When the forklift takes a pallet out of a floor location (level 1), say `C-04-1`, for the depalletizing robot, `C-04-1` is kept free (**AWAITING RETURN**). Robot **R2** picks each carton at the end of the infeed conveyor and stacks the cartons of one origin together on one pallet, at **`PAL-02`** or **`PAL-03`**. A position starts the next origin when its pallet is empty.
13. **Pallet jack operator:** when all cartons of an origin are on their pallet, the pallet jack operator, parked next to the palletizing positions, pushes the hand pallet jack under it, pumps it up and pulls it out. They pull it along the front of the racks into an aisle, push it into a **floor location (level 1)** and lower it: **back to the location its cartons came from** when that was a floor location, otherwise the nearest free floor location. A hand pallet jack only lifts a pallet off the floor, so it never serves higher levels. **Orders:** click the pallet jack operator and choose **Pallet jack order** to open the order form. It has a **source** (where to take the pallet from) and a **destination** (where to put it). Press **Choose location** next to a field, then click the location in the rack warehouse, or type its code. **Send order** queues the move, and the operator sets off at once: from the parking place, from waiting for an automatic job, or on the walk back to parking. If an aisle is busy, they wait just before it. Only a pallet already on the jack is delivered first. The form only takes **floor locations** (level 1). The source field offers only floor locations with a pallet on them, and the destination field only free ones, both when typing and when clicking. While you choose, these locations are highlighted and only they can be pointed at. Then the forklift brings the next empty pallet from the `EMPTY-PAL` stack.
14. **Picker:** a picker pushes a **DeskRack cart** round the rack warehouse. The floor level of the racks is the picking zone. Aisle by aisle (A, B, C, D, C, B, …) the picker comes from the back cross aisle and stops at a few floor pallets. At each one they take goods off the pallet and put them **on the shelves inside the cart**, then turn round at the last one and go on to the next aisle. The cart's own mesh is the collider for that: rays cast down through the DeskRack model find its shelf trays, and each item rests on a tray, tilted with its slope.
**Third-person view:** click the forklift or any person (the pallet jack operator, the picker, the production operators) for a small menu. **Third-person view** puts the camera behind them and follows them. The bar at the top, or Esc, leaves it. The *Forklift cam* button does the same for the forklift.

15. **Forklift and people:** an aisle belongs to one of them at a time. **The forklift never drives into an aisle with a person in it**, nor past its ends on the cross aisles; it waits before the aisle. People wait for an aisle the forklift (or the other person) is in, standing off the forklift's lanes. The palletizing positions `PAL-02`/`PAL-03` are a shared zone: the forklift and the pallet jack are never there together. Elsewhere the forklift stops for anyone in its way, and people stop while the forklift moves close by. When the forklift has nothing to do, it goes back to its charger.
    To keep the cartons of one pallet together, each operator finishes all the cartons of an incoming rack before starting another, and CTU-2 unloads in the order it collected. At most two origins are on the way back at once, one per operator, and R2 has a pallet position for each.

The production warehouse is built from the floor plan `proizvodnaHala.jpeg` (top view; its door is the production door on the right wall):

| Plan | In the simulation |
|---|---|
| Dest rack (4, left) | `DESK-1` … `DESK-3` as on the plan, `DESK-4` in the same column in place of the plan's `IN-05` (the hall reaches the end of the building, past door 4), the DeskRack device cart (`public/models/DeskRack.glb`), turned round so its shelves face the aisle |
| Dolazni rack (4, right) | incoming rack locations `IN-01` … `IN-04` for the AMR (the plan's fifth, bottom left, is `DESK-4` here) |
| OP1, OP2 with table | operators working standing; a hand trolley where the table is; one long conveyor close to the wall behind their backs |
7. As soon as the last carton is picked, the forklift's next task is to take the empty pallet to the empty-pallet area `EMPTY-PAL`. This happens always, with or without Auto mode. Empty pallets cannot be moved anywhere else. Empties are stacked there up to `emptyStackMax` high. A full stack is lifted as a whole by the forklift and driven through door 1 (always open) to the **empty pallet storage**, an annex beside the production hall, as long as it, with 14 stack places `EP-01` … `EP-14`. When every place is full, a truck collects the oldest stack. In Auto mode the forklift then brings the next full pallet.

Station settings are in `warehouse.config.json` under `station`: conveyor length and speed, robot speeds, vacuum time, CTU and AMR speeds, and the AMR's lift and door times. The production warehouse is configured under `production`: hall width in metres (along the shared wall the hall spans the last three doors, 2-4, all three production doors with green PRODUCTION signs; the AMR uses the middle one, door 3, and doors 2 and 4 stay shut; the plan is scaled to fit), number of carton racks (at most one per incoming location, so one location always stays free), commissioning (bubble wrap) time per carton, and walking speed.

### Predetermined paths
The yellow floor lines are a graph: a dock lane, a front and a back cross aisle, and the centre line of each aisle, with a node at every bay. The forklift only drives along these lines, using the shortest route. At a location it turns to face the rack, raises the forks, creeps in, lifts the pallet, backs out to the lane and lowers the load before it drives on. The planned route is drawn in cyan.

### Using it
- While the 3D models load, a **CODEL Solutions** loading screen shows the logo (`public/codel-logo.png`) and a progress bar. It stays at least 3 seconds and disappears once everything has loaded.
- Hover or click a shelf, or type a location in **Find location**.
- **View** section: **Overview**, **Top-down** (whole floor plan from above), **Forklift cam** (third-person camera behind the forklift), plus Labels / Lanes toggles.
- **→ Robot (PAL-01)** (full rack pallet), **Empty → EMPTY-PAL** (empty pallet on `PAL-01`), **Move to…** (then click an empty location), **Drive here**.
- **Depalletizing station** panel: **Feed pallet** (fetch any full rack pallet), **Hold CTU** (keep the CTU away, so cartons back up and the robot stops), **View** (cycles: robot, CTU at the conveyor end, CTU → AMR handover, production warehouse, palletizing station). Clicking an incoming location shows its rack and how many cartons it holds. The station panel shows what OP1 and OP2 are doing, and a **Palletizing** section shows CTU-2, the infeed conveyor, robot R2 and `PAL-02`.
- **Auto mode** keeps the station running: it takes empty pallets away and brings full ones. Palletizing always runs: the forklift stores full `PAL-02` pallets and brings empty ones.
- URL options: `?auto&speed=3`, `?focus=C-05-2`, `?station` (start at the station view), `?view=ctu` / `?view=amr` / `?view=prod` / `?view=pal`.

### Changing the warehouse
Edit `warehouse.config.json`: the number of aisles, `baysPerRow`, `levels`, `aisleWidth` and so on. If you change `bayWidth`, `rackDepth`, `rackHeight` or `levels`, run `npm run models` again so the Blender rack matches.
