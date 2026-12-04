"""
Builds the warehouse 3D models in Blender and exports them as GLB for Three.js.

Run headless (or use `npm run models`):
    blender -b --factory-startup --python blender/build_models.py

Outputs:
    public/models/rack_bay.glb   one pallet-rack bay (uprights, beams, decks)
    public/models/pallet.glb     pallet + one carton ("Pallet", "Load" nodes)
    public/models/forklift.glb   forklift with animatable parts
    public/models/robot_arm.glb  6-axis robot arm with claw gripper (joints A1..A6, jaws JawA/JawB)
    public/models/conveyor.glb   2 m belt-conveyor segment (tiled along the line in Three.js)
    public/models/ctu.glb        CTU robot: chassis + 5 shelves ("CTU") and a lifting handler ("Lift")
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

    # one carton per pallet (size shared with CARTON in src/station.js)
    base = 0.144
    bw, bd, bh = 0.6, 0.45, 0.5
    load = [
        box((bw, bd, bh), (0, 0, base + bh / 2), card),
        box((bw + 0.004, 0.06, bh + 0.004), (0, 0, base + bh / 2), tape),
        box((0.06, bd + 0.004, bh + 0.004), (0, 0, base + bh / 2), tape),
    ]
    join(load, "Load", origin=(0, 0, base))
    export("pallet")


# --------------------------------------------------------------------------- forklift
def build_forklift():
    reset()
    yellow = mat("ForkliftYellow", (1.0, 0.55, 0.0), 0.1, 0.45)
    dark = mat("DarkMetal", (0.03, 0.03, 0.035), 0.7, 0.5)
    grey = mat("Counterweight", (0.08, 0.08, 0.09), 0.4, 0.6)
    steel = mat("Steel", (0.55, 0.56, 0.58), 0.9, 0.3)
    rubber = mat("Tyre", (0.015, 0.015, 0.015), 0.0, 0.9)
    seat_m = mat("Seat", (0.02, 0.02, 0.02), 0.0, 0.8)
    beacon_m = mat("Beacon", (1.0, 0.25, 0.0), 0.0, 0.3, emit=4.0)

    # body ------------------------------------------------------------
    body = [
        box((0.8, 1.85, 0.5), (0, 0.45, 0.6), yellow),  # chassis
        box((1.16, 1.85, 0.08), (0, 0.45, 0.89), yellow),  # deck / fenders
        box((1.16, 0.5, 0.85), (0, 1.55, 0.72), grey),  # counterweight
        box((0.9, 0.35, 0.3), (0, -0.25, 1.08), yellow),  # dashboard
        box((0.5, 0.45, 0.1), (0, 0.75, 1.0), seat_m),  # seat
        box((0.5, 0.1, 0.5), (0, 1.0, 1.25), seat_m),  # backrest
        cyl(0.03, 0.45, (0, -0.05, 1.4), dark),  # steering column
    ]
    bpy.ops.mesh.primitive_torus_add(major_radius=0.17, minor_radius=0.022, location=(0, 0.02, 1.62), rotation=(0.55, 0, 0))
    wheel = bpy.context.active_object
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    wheel.data.materials.append(dark)
    body.append(wheel)
    # overhead guard
    for sx in (-1, 1):
        for y in (-0.2, 1.25):
            body.append(box((0.07, 0.07, 1.3), (sx * 0.5, y, 1.58), dark))
        body.append(box((0.07, 1.55, 0.07), (sx * 0.5, 0.525, 2.22), dark))
    for i in range(6):
        body.append(box((1.07, 0.05, 0.04), (0, -0.2 + i * 0.29, 2.22), dark))
    # outer mast (fixed) + lift cylinder
    for sx in (-1, 1):
        body.append(box((0.1, 0.14, 2.5), (sx * 0.38, -0.62, 1.4), dark))
    body.append(box((0.86, 0.1, 0.1), (0, -0.62, 0.25), dark))
    body.append(box((0.86, 0.1, 0.1), (0, -0.62, 2.6), dark))
    body.append(cyl(0.05, 2.3, (0, -0.56, 1.3), steel))
    join(body, "Body")

    # inner mast (rises at ~55% of fork lift) -------------------------
    inner = [box((0.07, 0.08, 2.5), (sx * 0.28, -0.72, 1.45), steel) for sx in (-1, 1)]
    inner.append(box((0.63, 0.08, 0.1), (0, -0.72, 2.65), steel))
    join(inner, "MastInner")

    # fork carriage ----------------------------------------------------
    car = [
        box((1.0, 0.06, 0.1), (0, -0.8, 0.2), dark),
        box((1.0, 0.06, 0.1), (0, -0.8, 0.6), dark),
        box((1.0, 0.04, 0.05), (0, -0.8, 1.3), dark),
    ]
    for x in (-0.45, -0.15, 0.15, 0.45):
        car.append(box((0.05, 0.04, 1.1), (x, -0.8, 0.75), dark))
    for sx in (-1, 1):
        car.append(box((0.12, 0.05, 0.65), (sx * 0.3, -0.84, 0.35), steel))  # shank
        car.append(box((0.12, 1.1, 0.05), (sx * 0.3, -1.385, 0.05), steel))  # tine
    join(car, "Carriage")

    # wheels (origin at hub so they can spin) --------------------------
    for name, x, y, r, w in (
        ("WheelFL", -0.52, -0.35, 0.33, 0.24),
        ("WheelFR", 0.52, -0.35, 0.33, 0.24),
        ("WheelRL", -0.52, 1.25, 0.25, 0.2),
        ("WheelRR", 0.52, 1.25, 0.25, 0.2),
    ):
        tyre = cyl(r, w, (x, y, r), rubber, axis="X", verts=28)
        hub = cyl(r * 0.55, w + 0.01, (x, y, r), steel, axis="X", verts=20)
        join([tyre, hub], name, origin=(x, y, r))

    # warning beacon
    join([cyl(0.07, 0.1, (0, 1.1, 2.3), beacon_m)], "Beacon")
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
    """Industrial 6-axis arm with a claw gripper (two jaws that clamp the carton).

    Node hierarchy (each origin sits on its joint axis):
        RobotBase > A1 (turns about vertical) > A2 (shoulder, X) > A3 (elbow, X)
                  > A5 (wrist pitch, X) > A6 (flange, vertical) > GripLED, JawA, JawB (claw)
    """
    reset()
    orange = mat("RobotOrange", (1.0, 0.2, 0.0), 0.15, 0.35)
    black = mat("RobotBlack", (0.02, 0.02, 0.022), 0.3, 0.5)
    grey = mat("RobotMotor", (0.35, 0.36, 0.38), 0.8, 0.35)
    teal = mat("BaseRing", (0.0, 0.5, 0.55), 0.2, 0.4, emit=0.5)
    rubber = mat("GripPad", (0.01, 0.01, 0.01), 0.0, 0.8)
    led = mat("GripLED", (0.1, 1.0, 0.3), 0.0, 0.3, emit=1.0)

    sh, sa, l2, l3, tool = R_SH, R_SA, R_L2, R_L3, R_TOOL
    p2 = (0, -sa, sh)
    p3 = (0, -sa, sh + l2)
    p5 = (0, -sa - l3, sh + l2)
    wz = sh + l2

    base = join([
        box((1.1, 1.1, 0.06), (0, 0, 0.03), black),
        cyl(0.62, 0.05, (0, 0, 0.085), teal, verts=48),
        cyl(0.48, 0.05, (0, 0, 0.13), black, verts=48),
        cyl(0.42, 0.28, (0, 0, 0.29), orange, verts=40),
    ], "RobotBase")

    a1 = join([
        cyl(0.40, 0.14, (0, 0, 0.50), orange, verts=40),
        box((0.62, 0.70, 0.36), (0, -0.12, 0.72), orange),
        cyl(0.27, 0.56, p2, orange, axis="X", verts=32),
        cyl(0.11, 0.32, (0, 0.27, 0.80), grey),
        box((0.66, 0.06, 0.06), (0, 0.23, 0.56), black),
    ], "A1")

    a2 = join([
        box((0.34, 0.38, l2), (0, -sa, sh + l2 / 2), orange),
        cyl(0.25, 0.40, p2, orange, axis="X", verts=32),
        cyl(0.21, 0.42, p3, orange, axis="X", verts=32),
        cyl(0.15, 0.18, (0.37, -sa, sh), grey, axis="X"),
        box((0.36, 0.05, l2 * 0.6), (0, -sa + 0.2, sh + l2 / 2), black),
    ], "A2", origin=p2)

    a3 = [
        box((0.44, 0.62, 0.40), (0, -sa + 0.12, wz), orange),
        box((0.26, 0.85, 0.26), (0, -sa - 0.675, wz), orange),
        cyl(0.12, 0.4, (0, -sa - 0.45, wz), orange, axis="Y"),
    ]
    for x in (-0.12, 0.0, 0.12):
        a3.append(cyl(0.065, 0.30, (x, 0.12, wz + 0.05), grey, axis="Y"))
    for sx in (-1, 1):
        a3.append(box((0.04, 0.26, 0.24), (sx * 0.13, -sa - l3 + 0.07, wz), orange))
    a3 = join(a3, "A3", origin=p3)

    a5 = join([
        cyl(0.10, 0.22, p5, orange, axis="X"),
        box((0.20, 0.20, 0.12), (0, -sa - l3, wz - 0.08), orange),
    ], "A5", origin=p5)

    # claw gripper: a cross beam on the flange, two jaws (each with two fingers) that slide
    # along Blender Y (Three.js Z) and close on the carton's sides. Jaw origins sit on the A6 axis;
    # src/station.js moves them to +/- the jaw opening.
    tip = wz - tool
    a6 = [
        cyl(0.075, 0.05, (0, -sa - l3, wz - 0.165), grey),
        cyl(0.045, 0.06, (0, -sa - l3, wz - 0.215), grey),
        box((0.46, 0.20, 0.04), (0, -sa - l3, tip + 0.045), black),
        box((0.06, 0.74, 0.05), (0, -sa - l3, tip + 0.04), grey),  # jaw rail
    ]
    a6 = join(a6, "A6", origin=p5)
    lamp = join([box((0.05, 0.05, 0.025), (0.19, -sa - l3 + 0.06, tip + 0.078), led)], "GripLED")
    jaws = []
    for name in ("JawA", "JawB"):
        parts = [box((0.46, 0.05, 0.06), (0, -sa - l3, tip + 0.03), orange)]  # slider
        for x in (-0.17, 0.17):
            parts.append(box((0.06, 0.024, 0.24), (x, -sa - l3, tip - 0.09), black))  # finger
            parts.append(box((0.07, 0.03, 0.03), (x, -sa - l3, tip - 0.2), rubber))  # finger pad
        jaws.append(join(parts, name, origin=p5))

    set_parent(a1, base)
    set_parent(a2, a1)
    set_parent(a3, a2)
    set_parent(a5, a3)
    set_parent(a6, a5)
    set_parent(lamp, a6)
    for j in jaws:
        set_parent(j, a6)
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
# the storage shelves behind the mast.
CTU_SHELVES = [0.42, 1.0, 1.58, 2.16, 2.74]  # shelf top heights
CTU_TRAY = 0.75  # handler tray top when Lift is at 0 (= conveyor height)


def build_ctu():
    """Case-handling (CTU) mobile robot: takes cartons with its lifting handler, stores them on 5 shelves."""
    reset()
    body = mat("CTUBody", (0.02, 0.07, 0.2), 0.3, 0.4)
    white = mat("CTUWhite", (0.8, 0.82, 0.85), 0.2, 0.4)
    dark = mat("CTUDark", (0.03, 0.03, 0.035), 0.5, 0.5)
    tray_m = mat("CTUTray", (0.5, 0.52, 0.55), 0.8, 0.35)
    light = mat("CTULight", (0.0, 0.6, 1.0), 0.0, 0.3, emit=3.0)
    rubber = mat("CTUTyre", (0.015, 0.015, 0.015), 0.0, 0.9)

    top = CTU_SHELVES[-1] + 0.6
    parts = [
        box((0.86, 1.62, 0.28), (0, 0, 0.2), body),
        box((0.9, 0.06, 0.12), (0, -0.82, 0.14), dark),  # bumpers
        box((0.9, 0.06, 0.12), (0, 0.82, 0.14), dark),
        box((0.6, 0.02, 0.04), (0, -0.852, 0.26), light),  # light strips
        box((0.6, 0.02, 0.04), (0, 0.852, 0.26), light),
    ]
    for sx in (-1, 1):
        for y in (-0.55, 0.55):
            parts.append(cyl(0.07, 0.05, (sx * 0.4, y, 0.07), rubber, axis="X"))
        parts.append(box((0.06, 0.08, top - 0.34), (sx * 0.43, -0.02, 0.34 + (top - 0.34) / 2), white))  # mast
        parts.append(box((0.05, 0.05, top - 0.34), (sx * 0.4, 0.74, 0.34 + (top - 0.34) / 2), white))  # back posts
        parts.append(box((0.02, 0.7, 0.025), (sx * 0.4, 0.37, top - 0.02), white))
        for h in CTU_SHELVES:
            parts.append(box((0.02, 0.7, 0.06), (sx * 0.38, 0.38, h + 0.02), white))  # shelf side rails
    parts.append(box((0.92, 0.1, 0.1), (0, -0.02, top), white))
    parts.append(box((0.8, 0.05, 0.04), (0, 0.74, top - 0.02), white))
    for h in CTU_SHELVES:
        parts.append(box((0.74, 0.68, 0.02), (0, 0.38, h - 0.01), tray_m))
    parts.append(cyl(0.05, 0.08, (0, 0.6, top + 0.08), light))  # beacon
    ctu = join(parts, "CTU")

    y0 = CTU_TRAY
    lift = [box((0.7, 0.68, 0.025), (0, -0.42, y0 - 0.0125), tray_m)]
    for sx in (-1, 1):
        lift.append(box((0.03, 0.68, 0.1), (sx * 0.36, -0.42, y0 + 0.04), dark))  # tray side rails
        lift.append(box((0.06, 0.22, 0.3), (sx * 0.39, -0.12, y0 + 0.05), white))  # carriage brackets
    lift = join(lift, "Lift")
    set_parent(lift, ctu)
    export("ctu")


if __name__ == "__main__":
    build_rack()
    build_pallet()
    build_forklift()
    build_robot()
    build_conveyor()
    build_ctu()
    print("[models] done ->", OUT)
