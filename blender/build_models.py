"""
Builds the warehouse 3D models in Blender and exports them as GLB for Three.js.

Run headless (or use `npm run models`):
    blender -b --factory-startup --python blender/build_models.py

Outputs:
    public/models/rack_bay.glb   one pallet-rack bay (uprights, beams, decks)
    public/models/pallet.glb     pallet + six cartons ("Pallet", "Load" > "Carton1".."Carton6")
    public/models/forklift.glb   forklift with animatable parts
    public/models/robot_arm.glb  6-axis robot arm with vacuum gripper (joint nodes A1..A6)
    public/models/conveyor.glb   2 m belt-conveyor segment (tiled along the line in Three.js)
    public/models/ctu.glb        CTU robot: chassis + 6 shelves ("CTU") > handler ("Lift") > telescopic fork ("Fork")
    public/models/amr.glb        AMR that lifts carton racks ("AMR" > "LiftTop")
    public/models/cart_rack.glb  mobile carton rack, 3 levels x 2 cartons (6 places)
    public/models/trolley.glb    blue two-shelf hand trolley of the production operators
    blender/source/*.blend       editable Blender files

Conventions (the Three.js code relies on these):
    * Blender -Y is the model's FRONT. glTF export (+Y up) turns that into Three.js +Z.
    * Every part's origin is at world (0,0,0) unless noted, so parts can be moved
      by simply setting position.y in Three.js.
    * Forklift node names: Body, Mast, MastInner, Carriage, Beacon,
      WheelFL, WheelFR, WheelRL, WheelRR (wheels have their origin at the hub).
    * Fork tines are centred 1.385 m in front of the forklift origin (FORK_CENTER in JS).
"""
import bpy
import json
import math
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CFG = json.load(open(os.path.join(ROOT, "warehouse.config.json"), encoding="utf-8"))

BAY_W = CFG["bayWidth"]
RACK_D = CFG["rackDepth"]
RACK_H = CFG["rackHeight"]
LEVELS = CFG["levels"]

OUT = os.path.join(ROOT, "public", "models")
SRC = os.path.join(ROOT, "blender", "source")
os.makedirs(OUT, exist_ok=True)
os.makedirs(SRC, exist_ok=True)

MATS = {}


# --------------------------------------------------------------------------- helpers
def reset():
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.cameras, bpy.data.lights):
        for item in list(coll):
            coll.remove(item)
    MATS.clear()


def mat(name, rgb, metallic=0.0, rough=0.6, emit=0.0):
    """Principled material. rgb is linear colour."""
    if name in MATS:
        return MATS[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    p = m.node_tree.nodes["Principled BSDF"]
    p.inputs["Base Color"].default_value = (*rgb, 1.0)
    p.inputs["Metallic"].default_value = metallic
    p.inputs["Roughness"].default_value = rough
    if emit > 0:
        p.inputs["Emission Color"].default_value = (*rgb, 1.0)
        p.inputs["Emission Strength"].default_value = emit
    MATS[name] = m
    return m


def box(size, loc, material, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc, rotation=rot)
    o = bpy.context.active_object
    o.scale = size
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    o.data.materials.append(material)
    return o


def cyl(radius, depth, loc, material, axis="Z", verts=24):
    rot = {"X": (0, math.pi / 2, 0), "Y": (math.pi / 2, 0, 0), "Z": (0, 0, 0)}[axis]
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=radius, depth=depth, location=loc, rotation=rot)
    o = bpy.context.active_object
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    o.data.materials.append(material)
    smooth(o)
    return o


def smooth(o):
    bpy.ops.object.select_all(action="DESELECT")
    o.select_set(True)
    bpy.context.view_layer.objects.active = o
    try:
        bpy.ops.object.shade_smooth_by_angle(angle=math.radians(40))
    except Exception:
        pass


def rbox(size, loc, material, bevel=0.03, segs=3, rot=(0, 0, 0)):
    """Box with rounded (bevelled) edges; the bevel is applied so it survives join()."""
    o = box(size, loc, material, rot)
    m = o.modifiers.new("Bevel", "BEVEL")
    m.width = min(bevel, min(size) * 0.49)
    m.segments = segs
    m.limit_method = "ANGLE"
    bpy.ops.object.select_all(action="DESELECT")
    o.select_set(True)
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.modifier_apply(modifier=m.name)
    smooth(o)
    return o


def rcyl(radius, depth, loc, material, axis="Z", verts=32, bevel=0.02):
    """Cylinder with rounded rims."""
    o = cyl(radius, depth, loc, material, axis, verts)
    m = o.modifiers.new("Bevel", "BEVEL")
    m.width = min(bevel, radius * 0.4, depth * 0.45)
    m.segments = 3
    m.limit_method = "ANGLE"
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.modifier_apply(modifier=m.name)
    smooth(o)
    return o


def cone(r1, r2, depth, loc, material, axis="Z", verts=32):
    """Tapered cylinder (r1 at the -axis end, r2 at the +axis end)."""
    rot = {"X": (0, math.pi / 2, 0), "Y": (-math.pi / 2, 0, 0), "Z": (0, 0, 0)}[axis]
    bpy.ops.mesh.primitive_cone_add(vertices=verts, radius1=r1, radius2=r2, depth=depth, location=loc, rotation=rot)
    o = bpy.context.active_object
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    o.data.materials.append(material)
    smooth(o)
    return o


def join(objs, name, origin=(0, 0, 0)):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1:
        bpy.ops.object.join()
    o = bpy.context.view_layer.objects.active
    o.name = name
    o.data.name = name
    bpy.context.scene.cursor.location = origin
    bpy.ops.object.origin_set(type="ORIGIN_CURSOR")
    return o


def export(name):
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(
        filepath=os.path.join(OUT, name + ".glb"),
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=True,
    )
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(SRC, name + ".blend"), copy=True)
    print(f"[models] exported {name}.glb")


# --------------------------------------------------------------------------- rack bay
def build_rack():
    reset()
    steel = mat("RackUpright", (0.02, 0.09, 0.36), 0.6, 0.45)
    beam_m = mat("RackBeam", (1.0, 0.22, 0.0), 0.3, 0.5)
    deck_m = mat("RackDeck", (0.33, 0.34, 0.36), 0.85, 0.35)

    hw = BAY_W / 2
    hd = RACK_D / 2 - 0.05  # upright centre-line (front = -Y, back = +Y)
    parts = []

    for sx in (-1, 1):
        x = sx * hw
        # uprights + base plates
        for sy in (-1, 1):
            parts.append(box((0.08, 0.08, RACK_H), (x, sy * hd, RACK_H / 2), steel))
            parts.append(box((0.16, 0.14, 0.012), (x, sy * hd, 0.006), steel))
        # frame bracing: horizontals and zig-zag diagonals
        zs = []
        z = 0.25
        while z < RACK_H - 0.1:
            zs.append(z)
            z += 1.15
        for z in zs:
            parts.append(box((0.03, 2 * hd, 0.03), (x, 0, z), steel))
        for i in range(len(zs) - 1):
            z0, z1 = zs[i], zs[i + 1]
            dz = z1 - z0
            length = math.hypot(2 * hd, dz)
            ang = math.atan2(dz, 2 * hd) * (1 if i % 2 == 0 else -1)
            parts.append(box((0.025, length, 0.025), (x, 0, (z0 + z1) / 2), steel, rot=(ang, 0, 0)))

    # step beams + wire decks for every raised level
    for lv in LEVELS:
        if lv <= 0:
            continue
        for sy in (-1, 1):
            parts.append(box((BAY_W - 0.08, 0.05, 0.12), (0, sy * hd, lv - 0.06), beam_m))
        parts.append(box((BAY_W - 0.1, 2 * hd - 0.05, 0.02), (0, 0, lv - 0.015), deck_m))
        for k in range(-2, 3):  # deck support channels
            parts.append(box((0.04, 2 * hd - 0.05, 0.04), (k * (BAY_W - 0.3) / 4, 0, lv - 0.045), deck_m))

    join(parts, "RackBay")
    export("rack_bay")


# --------------------------------------------------------------------------- pallet
def build_pallet():
    reset()
    wood = mat("PalletWood", (0.42, 0.26, 0.11), 0.0, 0.9)
    card = mat("Cardboard", (0.50, 0.32, 0.14), 0.0, 0.85)
    tape = mat("Tape", (0.85, 0.80, 0.70), 0.0, 0.5)

    PW, PD = 1.2, 1.0  # width (X) x depth (Y = fork entry direction)
    parts = []
    for x in (-0.55, 0.0, 0.55):
        parts.append(box((0.1, PD, 0.022), (x, 0, 0.011), wood))  # bottom boards
        parts.append(box((0.1, PD, 0.1), (x, 0, 0.072), wood))  # stringers
    for i in range(7):  # top deck boards
        y = -0.45 + i * 0.15
        parts.append(box((PW, 0.1, 0.022), (0, y, 0.133), wood))
    join(parts, "Pallet")

    # six cartons, 3 x 2 in one layer (size shared with CARTON in src/station.js).
    # "Load" is an empty at deck height; each carton is its own node with its origin at its
    # bottom centre, so the robot can take them one by one.
    base = 0.144
    bw, bd, bh = 0.38, 0.48, 0.4
    bpy.ops.object.empty_add(location=(0, 0, base))
    load = bpy.context.active_object
    load.name = "Load"
    n = 1
    for ix in (-1, 0, 1):
        for iy in (-1, 1):
            cx, cy = ix * (bw + 0.02), iy * (bd / 2 + 0.01)
            c = join([
                box((bw, bd, bh), (cx, cy, base + bh / 2), card),
                box((bw + 0.004, 0.05, bh + 0.004), (cx, cy, base + bh / 2), tape),
                box((0.05, bd + 0.004, bh + 0.004), (cx, cy, base + bh / 2), tape),
            ], f"Carton{n}", origin=(cx, cy, base))
            set_parent(c, load)
            n += 1
    export("pallet")


# --------------------------------------------------------------------------- forklift
def build_forklift():
    """Counterbalance forklift. Keeps the node names, wheel hubs and fork geometry that
    src/forklift.js and FORK_CENTER rely on (see the module docstring)."""
    reset()
    yellow = mat("ForkliftYellow", (1.0, 0.55, 0.0), 0.15, 0.35)
    dark = mat("DarkMetal", (0.03, 0.03, 0.035), 0.6, 0.45)
    grey = mat("Counterweight", (0.09, 0.09, 0.1), 0.5, 0.5)
    steel = mat("Steel", (0.6, 0.61, 0.63), 0.95, 0.2)
    chrome = mat("Chrome", (0.85, 0.86, 0.88), 1.0, 0.08)
    rubber = mat("Tyre", (0.015, 0.015, 0.015), 0.0, 0.85)
    seat_m = mat("Seat", (0.025, 0.025, 0.03), 0.0, 0.7)
    tank = mat("GasTank", (0.55, 0.57, 0.6), 0.7, 0.3)
    beacon_m = mat("Beacon", (1.0, 0.25, 0.0), 0.0, 0.3, emit=4.0)
    head = mat("Headlight", (1.0, 0.97, 0.85), 0.0, 0.1, emit=6.0)
    tail = mat("TailLight", (1.0, 0.02, 0.0), 0.0, 0.2, emit=3.0)
    screen = mat("Display", (0.1, 0.6, 1.0), 0.0, 0.2, emit=1.5)

    # body ------------------------------------------------------------
    body = [
        rbox((0.84, 1.8, 0.46), (0, 0.45, 0.6), yellow, 0.06),  # chassis
        rbox((0.8, 1.7, 0.14), (0, 0.45, 0.3), dark, 0.03),  # lower frame
        rbox((0.78, 0.85, 0.2), (0, 0.82, 0.93), yellow, 0.08),  # engine hood
        rbox((1.12, 0.52, 0.82), (0, 1.55, 0.72), grey, 0.14),  # counterweight
        rbox((1.1, 0.5, 0.06), (0, 1.53, 1.14), yellow, 0.03),  # counterweight cap
        rbox((0.84, 0.32, 0.3), (0, -0.2, 1.05), yellow, 0.07),  # dashboard
        box((0.18, 0.01, 0.1), (0, -0.365, 1.12), screen),  # display
    ]
    for sx in (-1, 1):
        body.append(rbox((0.3, 0.86, 0.07), (sx * 0.52, -0.35, 0.73), yellow, 0.03))  # front fender
        body.append(rbox((0.3, 0.2, 0.3), (sx * 0.52, 0.0, 0.6), yellow, 0.04))
        body.append(rbox((0.24, 0.55, 0.06), (sx * 0.5, 1.25, 0.58), yellow, 0.025))  # rear fender
        body.append(rbox((0.16, 0.3, 0.03), (sx * 0.47, 0.25, 0.36), dark, 0.01))  # step
        body.append(rcyl(0.055, 0.03, (sx * 0.4, 1.81, 0.95), tail, axis="Y"))  # tail lights
    for i in range(7):  # hazard stripes on the counterweight
        body.append(box((0.07, 0.012, 0.12), (-0.42 + i * 0.14, 1.815, 0.5), yellow if i % 2 == 0 else dark, rot=(0, 0.6, 0)))
    # seat, steering, levers
    body += [
        rbox((0.5, 0.46, 0.12), (0, 0.72, 1.1), seat_m, 0.05),
        rbox((0.5, 0.12, 0.5), (0, 0.98, 1.38), seat_m, 0.05, rot=(-0.15, 0, 0)),
        rbox((0.06, 0.32, 0.05), (0.28, 0.75, 1.22), seat_m, 0.02),  # armrest
        cyl(0.035, 0.48, (0, -0.06, 1.36), dark),  # steering column
    ]
    bpy.ops.mesh.primitive_torus_add(major_radius=0.17, minor_radius=0.022, location=(0, 0.04, 1.62), rotation=(0.55, 0, 0))
    wheel = bpy.context.active_object
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    wheel.data.materials.append(dark)
    smooth(wheel)
    body.append(wheel)
    for x in (0.2, 0.26, 0.32):
        body.append(cyl(0.01, 0.22, (x, -0.24, 1.3), dark))
        body.append(sphere(0.022, (x, -0.24, 1.41), dark))
    # LPG tank behind the seat
    body.append(rcyl(0.16, 0.72, (0, 1.36, 1.42), tank, axis="X", bevel=0.06))
    for sx in (-1, 1):
        body.append(box((0.04, 0.2, 0.2), (sx * 0.3, 1.36, 1.3), dark))
    # overhead guard
    for sx in (-1, 1):
        body.append(rbox((0.08, 0.08, 1.34), (sx * 0.5, -0.22, 1.58), dark, 0.025, rot=(0.06, 0, 0)))
        body.append(rbox((0.08, 0.08, 1.15), (sx * 0.5, 1.24, 1.7), dark, 0.025))
        body.append(rbox((0.08, 1.62, 0.08), (sx * 0.5, 0.52, 2.26), dark, 0.025))
        body.append(rcyl(0.06, 0.08, (sx * 0.46, -0.32, 2.18), dark, axis="Y"))  # headlights
        body.append(cyl(0.045, 0.01, (sx * 0.46, -0.365, 2.18), head, axis="Y"))
    for i in range(7):
        body.append(box((1.06, 0.04, 0.035), (0, -0.22 + i * 0.245, 2.27), dark))
    # outer mast, tilt cylinders, lift cylinder
    for sx in (-1, 1):
        body.append(rbox((0.1, 0.15, 2.5), (sx * 0.38, -0.62, 1.4), dark, 0.02))
        body.append(cyl(0.04, 0.45, (sx * 0.3, -0.46, 0.78), chrome, axis="Y"))
        body.append(cyl(0.055, 0.2, (sx * 0.3, -0.3, 0.78), dark, axis="Y"))
    body.append(rbox((0.86, 0.1, 0.1), (0, -0.62, 0.25), dark, 0.02))
    body.append(rbox((0.86, 0.1, 0.1), (0, -0.62, 2.6), dark, 0.02))
    body.append(cyl(0.05, 2.3, (0, -0.56, 1.3), chrome))
    join(body, "Body")

    # inner mast (rises at ~55% of fork lift) -------------------------
    inner = [rbox((0.07, 0.09, 2.5), (sx * 0.28, -0.72, 1.45), steel, 0.015) for sx in (-1, 1)]
    inner.append(rbox((0.63, 0.08, 0.1), (0, -0.72, 2.65), steel, 0.02))
    for sx in (-1, 1):
        inner.append(rcyl(0.06, 0.05, (sx * 0.17, -0.72, 2.72), dark, axis="X"))  # chain sheaves
        inner.append(box((0.03, 0.02, 2.2), (sx * 0.17, -0.765, 1.6), dark))  # lift chains
    join(inner, "MastInner")

    # fork carriage ----------------------------------------------------
    car = [
        rbox((1.0, 0.07, 0.12), (0, -0.8, 0.2), dark, 0.02),
        rbox((1.0, 0.07, 0.12), (0, -0.8, 0.6), dark, 0.02),
        rbox((1.0, 0.05, 0.05), (0, -0.8, 1.3), dark, 0.015),
    ]
    for x in (-0.45, -0.15, 0.15, 0.45):  # load backrest
        car.append(box((0.04, 0.04, 1.1), (x, -0.8, 0.75), dark))
    car.append(box((1.0, 0.04, 0.04), (0, -0.8, 0.98), dark))
    for sx in (-1, 1):
        car.append(rbox((0.12, 0.05, 0.65), (sx * 0.3, -0.84, 0.35), steel, 0.015))  # shank
        car.append(rbox((0.12, 0.08, 0.08), (sx * 0.3, -0.86, 0.06), steel, 0.03))  # heel
        car.append(rbox((0.12, 1.0, 0.05), (sx * 0.3, -1.335, 0.05), steel, 0.01))  # tine
        car.append(box((0.12, 0.12, 0.05), (sx * 0.3, -1.88, 0.045), steel, rot=(0.15, 0, 0)))  # tapered tip
    join(car, "Carriage")

    # wheels (origin at hub so they can spin) --------------------------
    for name, x, y, r, w in (
        ("WheelFL", -0.52, -0.35, 0.33, 0.24),
        ("WheelFR", 0.52, -0.35, 0.33, 0.24),
        ("WheelRL", -0.52, 1.25, 0.25, 0.2),
        ("WheelRR", 0.52, 1.25, 0.25, 0.2),
    ):
        sx = 1 if x > 0 else -1
        parts = [
            rcyl(r, w, (x, y, r), rubber, axis="X", verts=36, bevel=0.05),
            rcyl(r * 0.6, w + 0.012, (x, y, r), yellow, axis="X", verts=28, bevel=0.015),
            rcyl(r * 0.3, w + 0.03, (x, y, r), steel, axis="X", verts=20, bevel=0.01),
        ]
        for i in range(6):  # wheel nuts
            a = i * math.pi / 3
            parts.append(cyl(0.018, w + 0.04, (x, y + math.cos(a) * r * 0.42, r + math.sin(a) * r * 0.42), dark, axis="X", verts=8))
        join(parts, name, origin=(x, y, r))

    # warning beacon
    join([cyl(0.04, 0.04, (0, 1.1, 2.31), dark), rcyl(0.07, 0.1, (0, 1.1, 2.38), beacon_m)], "Beacon")
    export("forklift")


def set_parent(child, parent):
    """Parent while keeping the child's world transform (glTF exports it as a node hierarchy)."""
    bpy.context.view_layer.update()
    child.parent = parent
    child.matrix_parent_inverse = parent.matrix_world.inverted()


def sphere(radius, loc, material):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=20, ring_count=12, radius=radius, location=loc)
    o = bpy.context.active_object
    o.data.materials.append(material)
    smooth(o)
    return o


# --------------------------------------------------------------------------- robot arm
# Dimensions shared with src/station.js (ROBOT). Blender: front = -Y, so the arm reaches toward -Y
# in its rest pose: lower arm vertical, forearm horizontal, tool pointing straight down.
R_SH, R_SA, R_L2, R_L3, R_TOOL = 1.0, 0.35, 1.2, 1.3, 0.30


def build_robot():
    """Industrial 6-axis arm with a vacuum gripper.

    Node hierarchy (each origin sits on its joint axis):
        RobotBase > A1 (turns about vertical) > A2 (shoulder, X) > A3 (elbow, X)
                  > A5 (wrist pitch, X) > A6 (flange, vertical, vacuum gripper) > GripLED
    """
    reset()
    orange = mat("RobotOrange", (0.9, 0.19, 0.005), 0.1, 0.28)
    black = mat("RobotBlack", (0.02, 0.02, 0.022), 0.3, 0.45)
    grey = mat("RobotMotor", (0.4, 0.41, 0.43), 0.85, 0.3)
    plate = mat("BasePlate", (0.25, 0.26, 0.28), 0.6, 0.45)
    teal = mat("BaseRing", (0.0, 0.55, 0.6), 0.2, 0.3, emit=1.5)
    rubber = mat("SuctionCup", (0.01, 0.01, 0.01), 0.0, 0.8)
    led = mat("GripLED", (0.1, 1.0, 0.3), 0.0, 0.3, emit=1.0)

    sh, sa, l2, l3, tool = R_SH, R_SA, R_L2, R_L3, R_TOOL
    p2 = (0, -sa, sh)
    p3 = (0, -sa, sh + l2)
    p5 = (0, -sa - l3, sh + l2)
    wz = sh + l2
    side = 0.24  # the lower arm sits beside the turret, like on a heavy-payload robot

    # base: floor plate with a lit ring, black foot with the A1 bearing
    base = [
        rbox((1.25, 1.25, 0.06), (0, 0, 0.03), plate, 0.02),
        rcyl(0.66, 0.035, (0, 0, 0.075), teal, verts=64, bevel=0.01),
        rbox((0.92, 0.92, 0.16), (0, 0, 0.17), black, 0.08),
        rcyl(0.46, 0.14, (0, 0, 0.31), black, verts=48, bevel=0.04),
    ]
    for sx in (-1, 1):
        for sy in (-1, 1):
            base.append(cyl(0.025, 0.03, (sx * 0.54, sy * 0.54, 0.07), grey, verts=12))  # anchor bolts
    base = join(base, "RobotBase")

    # A1 carousel: round turret, shoulder yoke, A1/A2 motors, counterbalance housing
    a1 = [
        rcyl(0.45, 0.16, (0, 0, 0.46), orange, verts=48, bevel=0.05),
        rbox((0.66, 0.74, 0.42), (0, -0.12, 0.72), orange, 0.14),
        rcyl(0.29, 0.26, (-side + 0.05, -sa, sh), orange, axis="X", verts=40, bevel=0.06),  # shoulder bearing
        rcyl(0.17, 0.2, (-side - 0.18, -sa, sh), grey, axis="X", bevel=0.03),  # A2 motor
        rcyl(0.13, 0.04, (-side - 0.3, -sa, sh), black, axis="X", bevel=0.015),
        rcyl(0.11, 0.3, (0.2, 0.3, 0.78), grey, bevel=0.03),  # A1 motor
        rcyl(0.09, 0.04, (0.2, 0.3, 0.95), black, bevel=0.015),
        rbox((0.5, 0.36, 0.3), (side - 0.05, 0.3, 0.85), black, 0.12),  # counterbalance housing
    ]
    a1 = join(a1, "A1")

    # A2 lower arm: thick rounded link beside the turret, with a counterbalance cylinder
    a2 = [
        rcyl(0.27, 0.24, (side, -sa, sh), orange, axis="X", verts=40, bevel=0.06),
        rcyl(0.22, 0.22, (side, -sa, sh + l2), orange, axis="X", verts=40, bevel=0.05),
        rbox((0.22, 0.4, l2 - 0.1), (side, -sa, sh + l2 / 2), orange, 0.1),
        rbox((0.235, 0.18, l2 * 0.55), (side, -sa, sh + l2 / 2), black, 0.06),  # side recess
        rcyl(0.08, 0.7, (side + 0.05, -sa + 0.3, sh + 0.55), grey, bevel=0.03),  # counterbalance cylinder
        cyl(0.035, 0.5, (side + 0.05, -sa + 0.3, sh + 1.05), mat("Chrome", (0.85, 0.86, 0.88), 1.0, 0.08)),
    ]
    a2 = join(a2, "A2", origin=p2)

    # A3 arm: big rounded elbow with the wrist motors behind it, tapered forearm
    a3 = [
        rbox((0.5, 0.7, 0.5), (0.03, -sa + 0.1, wz), orange, 0.18),
        cone(0.2, 0.13, l3 - 0.5, (0, -sa - 0.25 - (l3 - 0.5) / 2, wz + 0.02), orange, axis="Y"),
        rbox((0.3, 0.3, 0.32), (0, -sa - l3 + 0.22, wz), orange, 0.1),  # wrist housing
        cyl(0.02, l3 - 0.4, (0.16, -sa - (l3 - 0.4) / 2 - 0.2, wz + 0.13), black, axis="Y"),  # cable hose
    ]
    for x in (-0.13, 0.0, 0.13):
        a3.append(rcyl(0.07, 0.3, (x, 0.12, wz + 0.06), grey, axis="Y", bevel=0.02))
        a3.append(rcyl(0.055, 0.03, (x, 0.28, wz + 0.06), black, axis="Y", bevel=0.01))
    for sx in (-1, 1):  # wrist yoke
        a3.append(rbox((0.05, 0.24, 0.26), (sx * 0.13, -sa - l3 + 0.02, wz), orange, 0.05))
    a3 = join(a3, "A3", origin=p3)

    a5 = join([
        rcyl(0.11, 0.21, p5, orange, axis="X", bevel=0.03),
        rbox((0.19, 0.19, 0.14), (0, -sa - l3, wz - 0.08), orange, 0.06),
    ], "A5", origin=p5)

    # vacuum gripper: plate with four suction cups; the tool tip is the cups' contact face
    tip = wz - tool
    a6 = [
        cyl(0.075, 0.05, (0, -sa - l3, wz - 0.165), grey),
        cyl(0.045, 0.06, (0, -sa - l3, wz - 0.215), grey),
        box((0.34, 0.30, 0.04), (0, -sa - l3, tip + 0.045), black),
        box((0.06, 0.06, 0.03), (0.12, -sa - l3 + 0.1, tip + 0.08), grey),  # vacuum valve
        cyl(0.012, 0.25, (0.12, -sa - l3 + 0.1, tip + 0.2), black),  # vacuum hose
    ]
    for sx in (-1, 1):
        for sy in (-1, 1):
            a6.append(cyl(0.012, 0.02, (sx * 0.11, -sa - l3 + sy * 0.09, tip + 0.03), grey))
            a6.append(cyl(0.04, 0.02, (sx * 0.11, -sa - l3 + sy * 0.09, tip + 0.01), rubber))
    a6 = join(a6, "A6", origin=p5)
    lamp = join([box((0.04, 0.04, 0.025), (-0.13, -sa - l3 + 0.11, tip + 0.078), led)], "GripLED")

    set_parent(a1, base)
    set_parent(a2, a1)
    set_parent(a3, a2)
    set_parent(a5, a3)
    set_parent(a6, a5)
    set_parent(lamp, a6)
    export("robot_arm")


# --------------------------------------------------------------------------- conveyor
CONV_SEG = 2.0  # segment length; Three.js tiles segments into one line (src/station.js)


def build_conveyor():
    """One 2 m belt-conveyor segment running from its origin toward -Y (Three.js +Z)."""
    reset()
    H = CFG.get("station", {}).get("conveyorHeight", 0.75)
    L = CONV_SEG
    belt = mat("Belt", (0.62, 0.48, 0.28), 0.0, 0.8)
    alu = mat("ConveyorFrame", (0.6, 0.62, 0.65), 0.85, 0.35)
    dark = mat("ConveyorDark", (0.05, 0.05, 0.06), 0.4, 0.6)

    parts = [box((0.64, L, 0.03), (0, -L / 2, H - 0.015), belt)]
    for sx in (-1, 1):
        parts.append(box((0.05, L, 0.16), (sx * 0.345, -L / 2, H - 0.07), alu))  # side frame
        parts.append(box((0.025, L, 0.025), (sx * 0.37, -L / 2, H + 0.09), alu))  # guide rail
        for y in (-0.5, -1.5):
            parts.append(box((0.02, 0.02, 0.1), (sx * 0.37, y, H + 0.04), alu))
        parts.append(box((0.05, 0.05, H - 0.15), (sx * 0.33, -L / 2, (H - 0.15) / 2), alu))  # leg
        parts.append(box((0.12, 0.12, 0.015), (sx * 0.33, -L / 2, 0.0075), dark))
    parts.append(box((0.62, 0.04, 0.04), (0, -L / 2, 0.2), alu))
    parts.append(box((0.62, 0.03, 0.03), (0, -0.02, H - 0.12), dark))  # joint between segments
    join(parts, "Conveyor")
    export("conveyor")


# --------------------------------------------------------------------------- CTU robot
# Shared with src/ctu.js (CTU_DIM). Three.js front (+Z) = Blender -Y: the handler is at the front,
# the six storage shelves are stacked behind the mast.
CTU_SHELVES = [0.45, 0.95, 1.45, 1.95, 2.45, 2.95]  # shelf top heights
CTU_TRAY = 0.75  # handler tray top when Lift is at 0 (= conveyor height)
CTU_HANDLER_Y = -0.42  # handler centre (Blender Y)
CTU_SHELF_Y = 0.38  # shelf centre (Blender Y)


def build_ctu():
    """Case-handling (CTU) mobile robot with six carton places.

    Nodes: CTU (chassis, mast, shelves) > Lift (handler, moves up/down) > Fork (telescopic arms
    that pull a carton onto the handler or push it off, move along Blender Y / Three.js Z).
    """
    reset()
    body = mat("CTUBody", (0.02, 0.07, 0.2), 0.3, 0.4)
    white = mat("CTUWhite", (0.8, 0.82, 0.85), 0.2, 0.4)
    dark = mat("CTUDark", (0.03, 0.03, 0.035), 0.5, 0.5)
    tray_m = mat("CTUTray", (0.5, 0.52, 0.55), 0.8, 0.35)
    light = mat("CTULight", (0.0, 0.6, 1.0), 0.0, 0.3, emit=3.0)
    rubber = mat("CTUTyre", (0.015, 0.015, 0.015), 0.0, 0.9)
    orange = mat("CTUAccent", (1.0, 0.3, 0.0), 0.1, 0.4)
    screen = mat("CTUScreen", (0.05, 0.35, 0.6), 0.0, 0.2, emit=1.2)
    red = mat("CTUStop", (0.8, 0.02, 0.02), 0.0, 0.4)

    top = CTU_SHELVES[-1] + 0.55
    parts = [
        box((0.84, 1.58, 0.26), (0, 0, 0.21), body),  # chassis
        box((0.86, 1.6, 0.04), (0, 0, 0.36), white),  # top cover
        box((0.9, 0.06, 0.14), (0, -0.82, 0.15), dark),  # bumpers
        box((0.9, 0.06, 0.14), (0, 0.82, 0.15), dark),
        box((0.6, 0.02, 0.04), (0, -0.852, 0.27), light),  # light strips
        box((0.6, 0.02, 0.04), (0, 0.852, 0.27), light),
        box((0.02, 1.2, 0.04), (-0.431, 0, 0.27), light),
        box((0.02, 1.2, 0.04), (0.431, 0, 0.27), light),
        box((0.86, 0.02, 0.06), (0, -0.81, 0.32), orange),  # accent stripes
        box((0.86, 0.02, 0.06), (0, 0.81, 0.32), orange),
        cyl(0.06, 0.06, (0, -0.84, 0.08), dark),  # front lidar
        cyl(0.06, 0.06, (0, 0.84, 0.08), dark),  # rear lidar
    ]
    for sx in (-1, 1):
        for y in (-0.55, 0.55):
            parts.append(cyl(0.08, 0.05, (sx * 0.4, y, 0.08), rubber, axis="X"))
        # mast (the handler runs on it) and rear posts carrying the shelves
        parts.append(box((0.07, 0.1, top - 0.38), (sx * 0.43, -0.02, 0.38 + (top - 0.38) / 2), white))
        parts.append(box((0.03, 0.04, top - 0.38), (sx * 0.395, -0.02, 0.38 + (top - 0.38) / 2), dark))  # guide rail
        parts.append(box((0.05, 0.05, top - 0.38), (sx * 0.4, 0.76, 0.38 + (top - 0.38) / 2), white))
        parts.append(box((0.02, 0.76, 0.025), (sx * 0.4, 0.37, top - 0.02), white))
        for h in CTU_SHELVES:
            parts.append(box((0.02, 0.72, 0.07), (sx * 0.38, CTU_SHELF_Y, h + 0.025), white))  # shelf side guard
    parts.append(box((0.94, 0.12, 0.1), (0, -0.02, top), white))
    parts.append(box((0.8, 0.05, 0.04), (0, 0.76, top - 0.02), white))
    for h in CTU_SHELVES:
        parts.append(box((0.74, 0.7, 0.02), (0, CTU_SHELF_Y, h - 0.01), tray_m))
        parts.append(box((0.74, 0.02, 0.05), (0, CTU_SHELF_Y + 0.35, h + 0.015), white))  # back stop
    # drag chain for the handler cables
    parts.append(box((0.08, 0.06, top - 0.5), (0.5, 0.1, 0.5 + (top - 0.5) / 2), dark))
    # control panel at the back: touch screen + emergency stop
    parts.append(box((0.3, 0.02, 0.2), (0, 0.85, 0.55), dark))
    parts.append(box((0.27, 0.01, 0.17), (0, 0.861, 0.55), screen))
    parts.append(cyl(0.035, 0.03, (0.25, 0.85, 0.55), red, axis="Y"))
    parts.append(cyl(0.05, 0.08, (0, 0.6, top + 0.09), light))  # beacon
    ctu = join(parts, "CTU")

    y0 = CTU_TRAY
    hy = CTU_HANDLER_Y
    lift = [box((0.66, 0.68, 0.025), (0, hy, y0 - 0.0125), tray_m)]
    for sx in (-1, 1):
        lift.append(box((0.04, 0.72, 0.08), (sx * 0.355, hy, y0 + 0.02), dark))  # fork guide channels
        lift.append(box((0.06, 0.24, 0.32), (sx * 0.39, -0.1, y0 + 0.06), white))  # carriage brackets
    lift.append(box((0.74, 0.04, 0.06), (0, -0.1, y0 - 0.04), white))
    lift = join(lift, "Lift")

    fork = []
    for sx in (-1, 1):
        fork.append(box((0.025, 0.62, 0.06), (sx * 0.325, hy, y0 + 0.06), orange))  # telescopic arm
        for y in (hy - 0.29, hy + 0.29):
            fork.append(box((0.07, 0.02, 0.05), (sx * 0.29, y, y0 + 0.07), dark))  # finger flaps
    fork = join(fork, "Fork")
    set_parent(lift, ctu)
    set_parent(fork, lift)
    export("ctu")


# --------------------------------------------------------------------------- AMR + carton rack
# Shared with src/amr.js (AMR_DIM / RACK_DIM).
AMR_TOP = 0.33  # lift plate top at rest
RACK_LEVELS = [0.55, 1.05, 1.55]  # deck tops of the carton rack
RACK_SLOT_Y = 0.3  # two cartons per level, at +/- this along the rack's length
RACK_CONTACT = 0.36  # underside of the rack's lifting plate (the AMR lifts it there)


def build_amr():
    """Low autonomous mobile robot that drives under a carton rack and lifts it.
    Nodes: AMR (body) > LiftTop (lifting turntable: moves up and turns about the AMR centre).
    Three.js front (+Z) = Blender -Y."""
    reset()
    base = mat("AMRBase", (0.06, 0.065, 0.07), 0.4, 0.45)
    yellow = mat("AMRYellow", (1.0, 0.6, 0.0), 0.1, 0.4)
    light = mat("AMRLight", (0.1, 1.0, 0.4), 0.0, 0.3, emit=3.0)
    rubber = mat("AMRTyre", (0.015, 0.015, 0.015), 0.0, 0.9)
    dark = mat("AMRDark", (0.02, 0.02, 0.025), 0.4, 0.5)
    steel = mat("AMRSteel", (0.55, 0.56, 0.58), 0.9, 0.3)

    L, W = 1.1, 0.7
    parts = [
        rbox((W, L, 0.24), (0, 0, 0.16), base, 0.05),
        rbox((W + 0.02, L + 0.02, 0.035), (0, 0, 0.27), yellow, 0.015),
        box((W - 0.12, 0.02, 0.03), (0, -L / 2 - 0.005, 0.18), light),
        box((W - 0.12, 0.02, 0.03), (0, L / 2 + 0.005, 0.18), light),
        box((0.02, L - 0.2, 0.03), (W / 2 + 0.005, 0, 0.18), light),
        box((0.02, L - 0.2, 0.03), (-W / 2 - 0.005, 0, 0.18), light),
        rcyl(0.055, 0.05, (0, -L / 2 + 0.06, 0.31), dark, bevel=0.01),  # lidar
        rbox((0.16, 0.02, 0.06), (0, -L / 2 - 0.01, 0.12), dark, 0.01),  # front sensor
    ]
    for sx in (-1, 1):
        for y in (-0.38, 0.38):
            parts.append(rcyl(0.06, 0.04, (sx * 0.31, y, 0.06), rubber, axis="X", bevel=0.015))
    join(parts, "AMR")
    lift = join([
        rcyl(0.25, 0.03, (0, 0, AMR_TOP - 0.015), steel, verts=40, bevel=0.008),  # turntable: origin on the AMR centre
        box((0.36, 0.36, 0.008), (0, 0, AMR_TOP - 0.002), dark),
        box((0.04, 0.2, 0.004), (0, -0.1, AMR_TOP + 0.002), yellow),  # shows the plate turning
    ], "LiftTop")
    set_parent(lift, bpy.data.objects["AMR"])
    export("amr")


def build_cart_rack():
    """Mobile carton rack the AMR carries: 3 decks, two cartons deep, on four legs with casters.
    Origin on the floor at its centre; length along Blender Y (Three.js Z)."""
    reset()
    alu = mat("RackFrame", (0.6, 0.62, 0.65), 0.85, 0.35)
    deck = mat("RackDeck", (0.2, 0.22, 0.25), 0.6, 0.4)
    blue = mat("RackBlue", (0.02, 0.18, 0.55), 0.3, 0.4)
    rubber = mat("Caster", (0.02, 0.02, 0.02), 0.0, 0.8)

    lx, ly, top = 0.41, 0.63, RACK_LEVELS[-1] + 0.48
    parts = []
    for sx in (-1, 1):
        for sy in (-1, 1):
            parts.append(rbox((0.04, 0.04, top - 0.08), (sx * lx, sy * ly, 0.08 + (top - 0.08) / 2), alu, 0.01))
            parts.append(rcyl(0.035, 0.03, (sx * lx, sy * ly, 0.035), rubber, axis="X", bevel=0.01))  # caster
            parts.append(box((0.05, 0.05, 0.03), (sx * lx, sy * ly, 0.075), alu))
        parts.append(rbox((0.04, 2 * ly, 0.05), (sx * lx, 0, RACK_CONTACT + 0.02), blue, 0.01))  # base rails
        for h in RACK_LEVELS:
            parts.append(box((0.02, 2 * ly, 0.06), (sx * (lx - 0.01), 0, h + 0.03), alu))  # side guards
    parts.append(rbox((2 * lx, 0.06, 0.05), (0, 0, RACK_CONTACT + 0.025), blue, 0.01))  # lifting plate
    parts.append(box((0.4, 0.4, 0.02), (0, 0, RACK_CONTACT + 0.01), blue))
    for sy in (-1, 1):
        parts.append(rbox((2 * lx, 0.04, 0.05), (0, sy * ly, RACK_CONTACT + 0.02), blue, 0.01))
    for h in RACK_LEVELS:
        parts.append(box((2 * lx - 0.02, 2 * ly - 0.02, 0.02), (0, 0, h - 0.01), deck))
    parts.append(rbox((2 * lx + 0.04, 2 * ly + 0.04, 0.04), (0, 0, top), blue, 0.015))
    join(parts, "CartRack")
    export("cart_rack")


# --------------------------------------------------------------------------- hand trolley (kolica)
# Shared with src/operator.js (TROLLEY_SLOTS).
TROLLEY_SHELVES = [0.24, 0.84]  # shelf tops
TROLLEY_L, TROLLEY_W = 1.0, 0.55


def build_trolley():
    """Blue two-shelf hand trolley, as in kolicakolica.jpeg. Origin on the floor at its centre;
    the push handle is at Blender +Y (Three.js -Z, toward the operator)."""
    reset()
    blue = mat("TrolleyBlue", (0.02, 0.17, 0.75), 0.35, 0.35)
    rubber = mat("TrolleyTyre", (0.02, 0.02, 0.02), 0.0, 0.85)
    steel = mat("TrolleySteel", (0.7, 0.71, 0.73), 0.9, 0.25)
    L, W = TROLLEY_L, TROLLEY_W
    parts = []
    for top in TROLLEY_SHELVES:
        z = top - 0.0125
        parts.append(rbox((W, L, 0.025), (0, 0, z), blue, 0.008))
        for sx in (-1, 1):  # raised lips
            parts.append(box((0.012, L, 0.035), (sx * (W / 2 - 0.006), 0, top + 0.0175), blue))
        for sy in (-1, 1):
            parts.append(box((W, 0.012, 0.035), (0, sy * (L / 2 - 0.006), top + 0.0175), blue))
    for sx in (-1, 1):
        for sy in (-1, 1):
            parts.append(cyl(0.014, 0.72, (sx * (W / 2 - 0.02), sy * (L / 2 - 0.02), 0.48), blue, verts=12))
    # push handle: two bent tubes and a grip at the +Y end, a lower one at the -Y end
    hy = L / 2 + 0.04
    for sx in (-1, 1):
        parts.append(cyl(0.015, 0.22, (sx * (W / 2 - 0.03), hy, 0.95), blue, verts=12))
        parts.append(cyl(0.015, 0.06, (sx * (W / 2 - 0.03), L / 2 + 0.01, 0.845), blue, axis="Y", verts=12))
        parts.append(sphere(0.016, (sx * (W / 2 - 0.03), hy, 1.06), blue))
        parts.append(cyl(0.014, 0.1, (sx * (W / 2 - 0.03), -L / 2 - 0.03, 0.88), blue, verts=12))
    parts.append(cyl(0.016, W - 0.06, (0, hy, 1.06), blue, axis="X", verts=12))
    parts.append(cyl(0.014, W - 0.06, (0, -L / 2 - 0.03, 0.93), blue, axis="X", verts=12))
    # casters
    for sx in (-1, 1):
        for sy in (-1, 1):
            x, y = sx * (W / 2 - 0.07), sy * (L / 2 - 0.09)
            parts.append(box((0.05, 0.05, 0.02), (x, y, 0.2), steel))
            parts.append(box((0.008, 0.05, 0.1), (x - 0.025, y, 0.13), steel))
            parts.append(box((0.008, 0.05, 0.1), (x + 0.025, y, 0.13), steel))
            parts.append(rcyl(0.065, 0.035, (x, y, 0.065), rubber, axis="X", verts=20, bevel=0.01))
            parts.append(cyl(0.03, 0.04, (x, y, 0.065), steel, axis="X", verts=12))
    join(parts, "Trolley")
    export("trolley")


if __name__ == "__main__":
    build_rack()
    build_pallet()
    build_forklift()
    build_robot()
    build_conveyor()
    build_ctu()
    build_amr()
    build_cart_rack()
    build_trolley()
    print("[models] done ->", OUT)
