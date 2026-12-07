"""Deterministic Blender 5.3 builder, QA validator, and GLB exporter for 7 modular props.

Builds and exports to public/assets/props/:
1. pine_tree.glb           (Sunset Circuit instanced evergreen tree)
2. grandstand.glb          (Sunset Circuit spectator stadium stand)
3. start_gantry_sunset.glb (Sunset Circuit start/finish steel truss + start light pods)
4. asteroid_rock.glb       (Orbital Tube instanced faceted asteroid + crystal veins)
5. orbital_beacon.glb      (Orbital Tube sci-fi relay tower / satellite beacon)
6. shock_mine.glb          (Vex Shock Mine spiky hazard pod)
7. homing_orb.glb          (Nova Homing Orb gyroscopic energy orb)

Constraints:
- Each GLB < 120 KB, < 1,500 tris, bottom-center origin (Z = 0), no Draco dependency
- Passes blender-asset-qa (profile="game") with zero errors
- Renders 2x4 studio EEVEE contact sheet to tools/blender/out/props_preview.png

Usage:
  blender -b --factory-startup --python-exit-code 1 -P tools/blender/build_props.py
"""

from __future__ import annotations

import json
import math
import struct
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector

REPO_ROOT = Path(__file__).resolve().parents[2]
QA_SCRIPTS_DIR = REPO_ROOT / ".agents" / "skills" / "blender-asset-qa" / "scripts"
OUT_BLEND_DIR = REPO_ROOT / "tools" / "blender" / "out"
OUT_GLB_DIR = REPO_ROOT / "public" / "assets" / "props"

if str(QA_SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(QA_SCRIPTS_DIR))

import qa_check  # noqa: E402


def srgb_to_linear(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_rgba(hex_val: int, alpha: float = 1.0) -> tuple[float, float, float, float]:
    r = srgb_to_linear(((hex_val >> 16) & 0xFF) / 255.0)
    g = srgb_to_linear(((hex_val >> 8) & 0xFF) / 255.0)
    b = srgb_to_linear((hex_val & 0xFF) / 255.0)
    return (r, g, b, alpha)


def make_pbr_material(
    name: str,
    color_hex: int,
    *,
    metallic: float = 0.15,
    roughness: float = 0.45,
    coat_weight: float = 0.0,
    emission_hex: int | None = None,
    emission_strength: float = 0.0,
) -> bpy.types.Material:
    mat = bpy.data.materials.new(name=name)
    tree = mat.node_tree
    bsdf = next(n for n in tree.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = hex_rgba(color_hex)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat_weight
    if emission_hex is not None and emission_strength > 0.0:
        bsdf.inputs["Emission Color"].default_value = hex_rgba(emission_hex)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


class MeshBuilder:
    """Accumulates clean closed-manifold BMesh parts with material slots."""

    def __init__(self, materials: list[bpy.types.Material]) -> None:
        self.bm = bmesh.new()
        self.materials = materials

    def _finish_part(
        self,
        faces: list[bmesh.types.BMFace],
        mat_idx: int,
        *,
        bevel_width: float = 0.0,
        bevel_segments: int = 1,
        bevel_angle_deg: float = 36.0,
    ) -> None:
        for f in faces:
            f.material_index = mat_idx
            f.smooth = True
        part_edges = list({e for f in faces for e in f.edges})
        bmesh.ops.recalc_face_normals(self.bm, faces=faces)
        if bevel_width > 0.0:
            sharp_edges = [
                e
                for e in part_edges
                if len(e.link_faces) == 2
                and e.calc_face_angle(0.0) > math.radians(bevel_angle_deg)
            ]
            if sharp_edges:
                bmesh.ops.bevel(
                    self.bm,
                    geom=sharp_edges,
                    offset=bevel_width,
                    offset_type="OFFSET",
                    segments=bevel_segments,
                    profile=0.5,
                    affect="EDGES",
                    clamp_overlap=True,
                )

    def add_box(
        self,
        size: tuple[float, float, float],
        center: tuple[float, float, float] = (0.0, 0.0, 0.0),
        rot_deg: tuple[float, float, float] = (0.0, 0.0, 0.0),
        mat_idx: int = 0,
        bevel: float = 0.0,
    ) -> None:
        sx, sy, sz = size
        xform = (
            Matrix.Translation(center)
            @ Euler([math.radians(a) for a in rot_deg], "XYZ").to_matrix().to_4x4()
            @ Matrix.Diagonal((sx, sy, sz, 1.0))
        )
        ret = bmesh.ops.create_cube(self.bm, size=1.0, matrix=xform)
        faces = list({f for v in ret["verts"] for f in v.link_faces})
        self._finish_part(faces, mat_idx, bevel_width=bevel)

    def add_tapered_box(
        self,
        back_size: tuple[float, float],
        front_size: tuple[float, float],
        length: float,
        center: tuple[float, float, float] = (0.0, 0.0, 0.0),
        rot_deg: tuple[float, float, float] = (0.0, 0.0, 0.0),
        mat_idx: int = 0,
        bevel: float = 0.0,
    ) -> None:
        bw, bh = back_size[0] * 0.5, back_size[1] * 0.5
        fw, fh = front_size[0] * 0.5, front_size[1] * 0.5
        hy = length * 0.5
        pts = [
            Vector((-bw, -hy, -bh)),
            Vector((bw, -hy, -bh)),
            Vector((bw, -hy, bh)),
            Vector((-bw, -hy, bh)),
            Vector((-fw, hy, -fh)),
            Vector((fw, hy, -fh)),
            Vector((fw, hy, fh)),
            Vector((-fw, hy, fh)),
        ]
        xform = (
            Matrix.Translation(center)
            @ Euler([math.radians(a) for a in rot_deg], "XYZ").to_matrix().to_4x4()
        )
        vs = [self.bm.verts.new(xform @ p) for p in pts]
        quads = [
            (0, 3, 2, 1),
            (4, 5, 6, 7),
            (0, 1, 5, 4),
            (3, 7, 6, 2),
            (0, 4, 7, 3),
            (1, 2, 6, 5),
        ]
        faces = [self.bm.faces.new([vs[i] for i in q]) for q in quads]
        self._finish_part(faces, mat_idx, bevel_width=bevel)

    def add_cylinder(
        self,
        radius1: float,
        radius2: float,
        depth: float,
        segments: int = 10,
        center: tuple[float, float, float] = (0.0, 0.0, 0.0),
        rot_deg: tuple[float, float, float] = (0.0, 0.0, 0.0),
        mat_idx: int = 0,
        bevel: float = 0.0,
    ) -> None:
        xform = (
            Matrix.Translation(center)
            @ Euler([math.radians(a) for a in rot_deg], "XYZ").to_matrix().to_4x4()
        )
        ret = bmesh.ops.create_cone(
            self.bm,
            cap_ends=True,
            cap_tris=True,
            segments=segments,
            radius1=radius1,
            radius2=radius2,
            depth=depth,
            matrix=xform,
        )
        faces = list({f for v in ret["verts"] for f in v.link_faces})
        self._finish_part(faces, mat_idx, bevel_width=bevel)

    def add_strut(
        self,
        p0: tuple[float, float, float],
        p1: tuple[float, float, float],
        radius: float,
        segments: int = 6,
        mat_idx: int = 0,
    ) -> None:
        v0, v1 = Vector(p0), Vector(p1)
        vec = v1 - v0
        length = vec.length
        if length < 1e-4:
            return
        mid = (v0 + v1) * 0.5
        quat = vec.normalized().to_track_quat("Z", "Y")
        rot_deg = tuple(math.degrees(a) for a in quat.to_euler("XYZ"))
        self.add_cylinder(
            radius, radius, length, segments=segments, center=tuple(mid), rot_deg=rot_deg, mat_idx=mat_idx
        )

    def add_icosphere(
        self,
        radius: float,
        subdivisions: int = 2,
        scale: tuple[float, float, float] = (1.0, 1.0, 1.0),
        center: tuple[float, float, float] = (0.0, 0.0, 0.0),
        rot_deg: tuple[float, float, float] = (0.0, 0.0, 0.0),
        mat_idx: int = 0,
        jitter_amp: float = 0.0,
        seed: int = 1,
    ) -> None:
        xform = (
            Matrix.Translation(center)
            @ Euler([math.radians(a) for a in rot_deg], "XYZ").to_matrix().to_4x4()
            @ Matrix.Diagonal((scale[0], scale[1], scale[2], 1.0))
        )
        ret = bmesh.ops.create_icosphere(
            self.bm, subdivisions=subdivisions, radius=radius, matrix=xform
        )
        verts = ret["verts"]
        if jitter_amp > 0.0:
            cvec = Vector(center)
            for idx, v in enumerate(verts):
                dir_v = (v.co - cvec)
                if dir_v.length > 1e-4:
                    dir_n = dir_v.normalized()
                    wave = math.sin(dir_n.x * 4.3 + seed) * math.cos(dir_n.y * 5.1 - seed * 0.7) + 0.5 * math.sin(dir_n.z * 6.7 + seed * 1.3)
                    v.co = v.co + dir_n * (wave * jitter_amp)
        faces = list({f for v in verts for f in v.link_faces})
        self._finish_part(faces, mat_idx)

    def add_torus_ring(
        self,
        major_radius: float,
        minor_radius: float,
        major_segs: int = 18,
        minor_segs: int = 6,
        center: tuple[float, float, float] = (0.0, 0.0, 0.0),
        rot_deg: tuple[float, float, float] = (0.0, 0.0, 0.0),
        mat_idx: int = 0,
    ) -> None:
        xform = (
            Matrix.Translation(center)
            @ Euler([math.radians(a) for a in rot_deg], "XYZ").to_matrix().to_4x4()
        )
        rings: list[list[bmesh.types.BMVert]] = []
        for i in range(major_segs):
            theta = (i / major_segs) * math.tau
            ct, st = math.cos(theta), math.sin(theta)
            ring: list[bmesh.types.BMVert] = []
            for j in range(minor_segs):
                phi = (j / minor_segs) * math.tau
                cp, sp = math.cos(phi), math.sin(phi)
                r = major_radius + minor_radius * cp
                local = Vector((r * ct, r * st, minor_radius * sp))
                ring.append(self.bm.verts.new(xform @ local))
            rings.append(ring)

        faces: list[bmesh.types.BMFace] = []
        for i in range(major_segs):
            r_cur = rings[i]
            r_nxt = rings[(i + 1) % major_segs]
            for j in range(minor_segs):
                jn = (j + 1) % minor_segs
                faces.append(self.bm.faces.new([r_cur[j], r_nxt[j], r_nxt[jn], r_cur[jn]]))
        self._finish_part(faces, mat_idx)

    def build_object(
        self,
        name: str,
        collection: bpy.types.Collection,
        location: tuple[float, float, float] = (0.0, 0.0, 0.0),
        sharp_angle_deg: float = 38.0,
        flat_shading: bool = False,
    ) -> bpy.types.Object:
        bmesh.ops.remove_doubles(self.bm, verts=self.bm.verts[:], dist=1e-4)
        bmesh.ops.dissolve_degenerate(self.bm, dist=1e-4, edges=self.bm.edges[:])
        loose_v = [v for v in self.bm.verts if not v.link_faces]
        if loose_v:
            bmesh.ops.delete(self.bm, geom=loose_v, context="VERTS")
        ngons = [f for f in self.bm.faces if len(f.verts) > 4]
        if ngons:
            bmesh.ops.triangulate(self.bm, faces=ngons)
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces[:])

        uv_layer = self.bm.loops.layers.uv.verify()
        self.bm.verts.ensure_lookup_table()
        if self.bm.verts:
            xs = [v.co.x for v in self.bm.verts]
            ys = [v.co.y for v in self.bm.verts]
            zs = [v.co.z for v in self.bm.verts]
            span = max(max(xs) - min(xs), max(ys) - min(ys), max(zs) - min(zs), 0.25)
            cx = (max(xs) + min(xs)) * 0.5
            cy = (max(ys) + min(ys)) * 0.5
            cz = (max(zs) + min(zs)) * 0.5
        else:
            span, cx, cy, cz = 1.0, 0.0, 0.0, 0.0

        for f in self.bm.faces:
            f.smooth = not flat_shading
            n = f.normal
            ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
            for loop in f.loops:
                co = loop.vert.co
                if az >= ax and az >= ay:
                    u_raw = (co.x - cx) / span + 0.5
                    v_raw = (co.y - cy) / span + 0.5
                elif ax >= ay and ax >= az:
                    u_raw = (co.y - cy) / span + 0.5
                    v_raw = (co.z - cz) / span + 0.5
                else:
                    u_raw = (co.x - cx) / span + 0.5
                    v_raw = (co.z - cz) / span + 0.5
                u = min(0.98, max(0.02, 0.02 + u_raw * 0.96))
                v = min(0.98, max(0.02, 0.02 + v_raw * 0.96))
                loop[uv_layer].uv = (u, v)

        mesh = bpy.data.meshes.new(f"{name}_Mesh")
        self.bm.to_mesh(mesh)
        self.bm.free()

        for mat in self.materials:
            mesh.materials.append(mat)

        if not flat_shading:
            sh_attr = mesh.attributes.get("sharp_edge") or mesh.attributes.new(
                "sharp_edge", "BOOLEAN", "EDGE"
            )
            bm_check = bmesh.new()
            bm_check.from_mesh(mesh)
            bm_check.edges.ensure_lookup_table()
            thresh = math.radians(sharp_angle_deg)
            for e in bm_check.edges:
                is_sharp = len(e.link_faces) == 2 and e.calc_face_angle(0.0) > thresh
                sh_attr.data[e.index].value = is_sharp
            bm_check.free()

        ob = bpy.data.objects.new(name, mesh)
        ob.location = location
        ob.scale = (1.0, 1.0, 1.0)
        collection.objects.link(ob)

        if not flat_shading:
            wn = ob.modifiers.new("WeightedNormal", "WEIGHTED_NORMAL")
            wn.mode = "FACE_AREA"
            wn.keep_sharp = True
            wn.weight = 50
        return ob


# ---------------------------------------------------------------------------
# 7 Modular Prop Builders
# ---------------------------------------------------------------------------

def build_pine_tree(collection: bpy.types.Collection) -> list[bpy.types.Object]:
    """Layered stylized low-poly evergreen tree (2 separate meshes for clean instancing)."""
    mat_bark = make_pbr_material("M_Pine_Bark", 0x6B4226, metallic=0.0, roughness=0.88)
    mat_foliage = make_pbr_material("M_Pine_Foliage", 0x2A7A38, metallic=0.0, roughness=0.76)

    mb_trunk = MeshBuilder([mat_bark])
    # Flared root collar at Z=0 + tapered trunk rising into foliage
    mb_trunk.add_cylinder(0.54, 0.40, 0.45, segments=7, center=(0.0, 0.0, 0.225), mat_idx=0)
    mb_trunk.add_cylinder(0.42, 0.26, 2.50, segments=7, center=(0.0, 0.0, 1.50), mat_idx=0)
    trunk = mb_trunk.build_object("Pine_Trunk", collection, sharp_angle_deg=36.0)

    mb_canopy = MeshBuilder([mat_foliage])
    # 3 overlapping stylized evergreen tiers (lowest tier overlaps trunk at Z=2.0..2.75)
    mb_canopy.add_cylinder(2.15, 0.35, 2.30, segments=7, center=(0.0, 0.0, 3.00), rot_deg=(0.0, 0.0, 10.0), mat_idx=0)
    mb_canopy.add_cylinder(1.65, 0.28, 2.10, segments=7, center=(0.0, 0.0, 4.45), rot_deg=(0.0, 0.0, 36.0), mat_idx=0)
    mb_canopy.add_cylinder(1.12, 0.04, 1.90, segments=7, center=(0.0, 0.0, 5.85), rot_deg=(0.0, 0.0, 62.0), mat_idx=0)
    canopy = mb_canopy.build_object("Pine_Canopy", collection, sharp_angle_deg=35.0)
    return [trunk, canopy]


def build_grandstand(collection: bpy.types.Collection) -> list[bpy.types.Object]:
    """Tiered trackside stadium grandstand facing +X (origin Z=0)."""
    mat_concrete = make_pbr_material("M_Stand_Concrete", 0x475569, metallic=0.12, roughness=0.78)
    mat_crimson = make_pbr_material("M_Stand_Crimson", 0xDC2626, metallic=0.22, roughness=0.38, coat_weight=0.25)
    mat_gold = make_pbr_material("M_Stand_Gold", 0xFACC15, metallic=0.35, roughness=0.32)

    mb = MeshBuilder([mat_concrete, mat_crimson, mat_gold])

    # Stadium base & stepped seating tiers (length 28m along Y, rising from +X to -X)
    mb.add_box((7.8, 28.0, 0.90), center=(0.0, 0.0, 0.45), mat_idx=0, bevel=0.04)
    for tier in range(4):
        tx = 2.4 - tier * 1.65
        tz = 1.20 + tier * 0.85
        tw = 2.20
        mb.add_box((tw, 27.6, 0.95), center=(tx, 0.0, tz), mat_idx=0, bevel=0.03)
        # Colorful seat bench strip along each tier
        mb.add_box((1.10, 27.2, 0.22), center=(tx + 0.15, 0.0, tz + 0.52), mat_idx=1 if tier % 2 == 0 else 2, bevel=0.02)

    # Rear backing wall (inset from base & tiers so no shared planes)
    mb.add_box((0.72, 27.2, 6.50), center=(-3.50, 0.0, 3.30), mat_idx=0, bevel=0.04)

    # Front safety wall + gold fascia trim
    mb.add_box((0.45, 27.4, 1.35), center=(3.72, 0.0, 1.25), mat_idx=0, bevel=0.03)
    mb.add_box((0.30, 27.8, 0.55), center=(3.94, 0.0, 1.60), mat_idx=2, bevel=0.02)

    # Steel support columns up to roof canopy
    for y_pos in (-12.5, -4.2, 4.2, 12.5):
        mb.add_box((0.55, 0.60, 3.20), center=(-3.20, y_pos, 5.40), mat_idx=0, bevel=0.03)

    # Cantilevered crimson canopy roof + gold racing lip
    mb.add_box((9.20, 29.2, 0.48), center=(0.60, 0.0, 7.00), rot_deg=(0.0, 4.0, 0.0), mat_idx=1, bevel=0.04)
    mb.add_box((0.45, 29.4, 0.65), center=(5.05, 0.0, 6.72), mat_idx=2, bevel=0.03)

    # Corner pennant masts on roof
    for y_pos in (-13.6, 13.6):
        mb.add_cylinder(0.08, 0.06, 2.00, segments=6, center=(4.85, y_pos, 7.80), mat_idx=0)
        mb.add_tapered_box((0.10, 0.65), (0.08, 0.10), 1.30, center=(4.85, y_pos + (-0.65 if y_pos > 0 else 0.65), 8.35), mat_idx=2, bevel=0.01)

    stand = mb.build_object("Grandstand", collection, sharp_angle_deg=38.0)
    return [stand]


def build_start_gantry_sunset(collection: bpy.types.Collection) -> list[bpy.types.Object]:
    """Sunset Circuit start/finish steel truss arch with 3 glowing race-start light pods."""
    mat_steel = make_pbr_material("M_Gantry_Steel", 0x334155, metallic=0.55, roughness=0.42)
    mat_crimson = make_pbr_material("M_Gantry_Crimson", 0xDC2626, metallic=0.22, roughness=0.36, coat_weight=0.35)
    mat_lights = make_pbr_material(
        "M_Gantry_Lights",
        0xFF3B30,
        metallic=0.1,
        roughness=0.2,
        emission_hex=0xFF453A,
        emission_strength=1.8,
    )

    mb = MeshBuilder([mat_steel, mat_crimson, mat_lights])

    half_span = 9.90
    # Left & right tower bases + tapered truss pillars (Z = 0 .. 7.3)
    for side in (-1.0, 1.0):
        px = side * half_span
        mb.add_box((1.35, 1.35, 0.55), center=(px, 0.0, 0.275), mat_idx=0, bevel=0.03)
        mb.add_box((0.95, 0.95, 6.80), center=(px, 0.0, 3.85), mat_idx=1, bevel=0.03)
        # Decorative steel collar bands
        for cz in (1.5, 4.0, 6.4):
            mb.add_box((1.14, 1.14, 0.24), center=(px, 0.0, cz), mat_idx=0, bevel=0.02)

    # Overhead truss span (lower & upper girders + angled web braces)
    mb.add_box((21.2, 0.80, 0.36), center=(0.0, 0.0, 6.00), mat_idx=0, bevel=0.02)
    mb.add_box((21.4, 0.90, 0.42), center=(0.0, 0.0, 7.35), mat_idx=1, bevel=0.02)
    for seg in range(-4, 5):
        x0 = seg * 2.1
        x1 = (seg + 1) * 2.1 if seg % 2 == 0 else (seg - 1) * 2.1
        mb.add_strut((x0, 0.0, 6.05), (x1, 0.0, 7.30), 0.11, segments=6, mat_idx=0)

    # Overhead racing signboard housing
    mb.add_box((13.6, 0.96, 1.25), center=(0.0, 0.0, 6.68), mat_idx=1, bevel=0.04)
    mb.add_box((12.4, 1.04, 0.72), center=(0.0, 0.0, 6.68), mat_idx=0, bevel=0.02)

    # 3 Race-start light pods suspended under gantry center
    for lx in (-2.2, 0.0, 2.2):
        mb.add_box((0.78, 0.68, 0.78), center=(lx, 0.0, 5.50), mat_idx=0, bevel=0.03)
        # Glowing start lens faces on both front (-Y) and back (+Y)
        mb.add_cylinder(0.22, 0.22, 0.76, segments=10, center=(lx, 0.0, 5.50), rot_deg=(90.0, 0.0, 0.0), mat_idx=2)

    gantry = mb.build_object("Start_Gantry_Sunset", collection, sharp_angle_deg=38.0)
    return [gantry]


def build_asteroid_rock(collection: bpy.types.Collection) -> list[bpy.types.Object]:
    """Faceted space asteroid with glowing mineral crystal veins (bottom Z=0)."""
    mat_rock = make_pbr_material("M_Asteroid_Rock", 0x526074, metallic=0.14, roughness=0.86)
    mat_crystal = make_pbr_material(
        "M_Asteroid_Crystal",
        0x38BDF8,
        metallic=0.25,
        roughness=0.22,
        emission_hex=0x0EA5E9,
        emission_strength=1.6,
    )

    mb = MeshBuilder([mat_rock, mat_crystal])
    mb.add_icosphere(
        1.02,
        subdivisions=2,
        scale=(1.12, 0.95, 0.88),
        center=(0.0, 0.0, 1.00),
        mat_idx=0,
        jitter_amp=0.19,
        seed=7,
    )

    # Mineral crystal shards jutting from rock facets
    crystals = [
        ((0.45, 0.35, 1.55), (28.0, 34.0, 0.0), 0.16, 0.72),
        ((0.62, 0.18, 1.38), (16.0, 54.0, 20.0), 0.12, 0.56),
        ((-0.52, -0.30, 1.48), (-32.0, -38.0, 12.0), 0.15, 0.68),
        ((-0.34, 0.54, 0.88), (58.0, -24.0, 0.0), 0.13, 0.60),
        ((0.18, -0.58, 0.76), (-64.0, 16.0, 0.0), 0.13, 0.54),
    ]
    for pos, rot, rad, depth in crystals:
        mb.add_cylinder(rad, rad * 0.15, depth, segments=6, center=pos, rot_deg=rot, mat_idx=1)

    # Ensure exact Z=0 bottom contact by shifting vertices so min_z == 0.0
    mb.bm.verts.ensure_lookup_table()
    min_z = min(v.co.z for v in mb.bm.verts)
    for v in mb.bm.verts:
        v.co.z -= min_z

    rock = mb.build_object("Asteroid_Rock", collection, flat_shading=True)
    return [rock]


def build_orbital_beacon(collection: bpy.types.Collection) -> list[bpy.types.Object]:
    """Sci-fi floating orbital relay tower / satellite beacon with glowing cyan solar fins."""
    mat_hull = make_pbr_material("M_Beacon_Hull", 0x1E293B, metallic=0.55, roughness=0.40)
    mat_silver = make_pbr_material("M_Beacon_Silver", 0xCBD5E1, metallic=0.62, roughness=0.28)
    mat_cyan = make_pbr_material(
        "M_Beacon_Cyan",
        0x00F5FF,
        metallic=0.15,
        roughness=0.20,
        emission_hex=0x00E5FF,
        emission_strength=1.9,
    )

    mb = MeshBuilder([mat_hull, mat_silver, mat_cyan])

    # Lower anchor thruster spire (Z = 0 .. 4.2)
    mb.add_cylinder(0.55, 1.35, 3.60, segments=8, center=(0.0, 0.0, 1.80), mat_idx=0)
    mb.add_cylinder(1.55, 1.55, 0.80, segments=8, center=(0.0, 0.0, 3.80), mat_idx=1, bevel=0.04)

    # Central hexagonal relay tower core (Z = 4.0 .. 10.6)
    mb.add_cylinder(1.15, 0.95, 6.20, segments=6, center=(0.0, 0.0, 7.10), mat_idx=0)
    # Glowing core energy ring collar
    mb.add_cylinder(1.24, 1.24, 0.95, segments=6, center=(0.0, 0.0, 7.20), mat_idx=2)

    # 4 radiating glowing cyan solar/radiator fins
    for k in range(4):
        ang = k * 90.0 + 45.0
        rad = math.radians(ang)
        cx, cy = math.cos(rad) * 2.55, math.sin(rad) * 2.55
        mb.add_box((3.20, 0.16, 2.80), center=(cx, cy, 7.20), rot_deg=(0.0, 0.0, ang), mat_idx=1, bevel=0.03)
        mb.add_box((2.70, 0.22, 2.20), center=(cx, cy, 7.20), rot_deg=(0.0, 0.0, ang), mat_idx=2, bevel=0.02)

    # Upper antenna mast & sensor crown (Z = 10.0 .. 14.0)
    mb.add_cylinder(1.30, 0.65, 1.10, segments=8, center=(0.0, 0.0, 10.65), mat_idx=1)
    mb.add_cylinder(0.24, 0.09, 3.00, segments=8, center=(0.0, 0.0, 12.50), mat_idx=1)
    mb.add_icosphere(0.38, subdivisions=1, center=(0.0, 0.0, 13.95), mat_idx=2)

    beacon = mb.build_object("Orbital_Beacon", collection, sharp_angle_deg=38.0)
    return [beacon]


def build_shock_mine(collection: bpy.types.Collection) -> list[bpy.types.Object]:
    """Sculpted spiky sci-fi hazard pod with dark armored shell & glowing lime/violet core."""
    mat_armor = make_pbr_material("M_Mine_Armor", 0x1E1B2E, metallic=0.48, roughness=0.45)
    mat_violet = make_pbr_material("M_Mine_Violet", 0xA855F7, metallic=0.28, roughness=0.30, coat_weight=0.35)
    mat_core = make_pbr_material(
        "M_Mine_Core",
        0xA3E635,
        metallic=0.1,
        roughness=0.2,
        emission_hex=0xA3E635,
        emission_strength=2.0,
    )

    mb = MeshBuilder([mat_armor, mat_violet, mat_core])

    # Armored octagonal base housing (Z = 0 .. 0.34)
    mb.add_cylinder(1.02, 0.86, 0.34, segments=8, center=(0.0, 0.0, 0.17), mat_idx=0, bevel=0.02)
    mb.add_cylinder(0.76, 0.66, 0.16, segments=8, center=(0.0, 0.0, 0.38), mat_idx=1, bevel=0.015)

    # Pulsing central plasma dome
    mb.add_icosphere(0.46, subdivisions=2, scale=(1.0, 1.0, 0.85), center=(0.0, 0.0, 0.44), mat_idx=2)

    # 8 radial armored hazard spikes
    for k in range(8):
        ang = k * 45.0
        rad = math.radians(ang)
        sx, sy = math.cos(rad) * 0.78, math.sin(rad) * 0.78
        mb.add_cylinder(
            0.13,
            0.02,
            0.46,
            segments=6,
            center=(sx, sy, 0.34),
            rot_deg=(0.0, 48.0, ang),
            mat_idx=1 if k % 2 == 0 else 0,
        )

    # Top containment cap ring prongs
    for k in range(4):
        ang = k * 90.0 + 45.0
        rad = math.radians(ang)
        px, py = math.cos(rad) * 0.42, math.sin(rad) * 0.42
        mb.add_strut((px * 1.25, py * 1.25, 0.36), (px * 0.55, py * 0.55, 0.78), 0.045, segments=6, mat_idx=0)

    mine = mb.build_object("Shock_Mine", collection, sharp_angle_deg=38.0)
    return [mine]


def build_homing_orb(collection: bpy.types.Collection) -> list[bpy.types.Object]:
    """Gyroscopic energy orb: Orb_Core + Orb_RingA + Orb_RingB (bottom Z=0)."""
    mat_core = make_pbr_material(
        "M_Orb_Core",
        0x00F5FF,
        metallic=0.1,
        roughness=0.15,
        emission_hex=0x00F0FF,
        emission_strength=2.2,
    )
    mat_ring_white = make_pbr_material(
        "M_Orb_RingWhite", 0xF1F5F9, metallic=0.45, roughness=0.25, coat_weight=0.4
    )
    mat_ring_cyan = make_pbr_material(
        "M_Orb_RingCyan",
        0x0EA5E9,
        metallic=0.35,
        roughness=0.25,
        emission_hex=0x00E5FF,
        emission_strength=1.2,
    )

    center_z = 0.85

    # 1. Orb_Core (energy core + polar emitter prongs touching Orb_RingB cleanly)
    mb_core = MeshBuilder([mat_core, mat_ring_white])
    mb_core.add_icosphere(0.42, subdivisions=2, center=(0.0, 0.0, 0.0), mat_idx=0)
    mb_core.add_cylinder(0.08, 0.04, 1.38, segments=8, center=(0.0, 0.0, 0.0), mat_idx=1)
    core_obj = mb_core.build_object("Orb_Core", collection, location=(0.0, 0.0, center_z), sharp_angle_deg=38.0)

    # 2. Orb_RingA (outer gyro ring, touches Z=0 at bottom in rest pose)
    mb_ring_a = MeshBuilder([mat_ring_white, mat_ring_cyan])
    mb_ring_a.add_torus_ring(0.79, 0.06, major_segs=20, minor_segs=6, center=(0.0, 0.0, 0.0), rot_deg=(90.0, 0.0, 0.0), mat_idx=0)
    for k in range(4):
        ang = math.radians(k * 90.0)
        mb_ring_a.add_box(
            (0.14, 0.14, 0.14),
            center=(math.cos(ang) * 0.79, 0.0, math.sin(ang) * 0.79),
            mat_idx=1,
            bevel=0.015,
        )
    ring_a = mb_ring_a.build_object("Orb_RingA", collection, location=(0.0, 0.0, center_z), sharp_angle_deg=38.0)

    # 3. Orb_RingB (inner tilted gyro ring intersecting Orb_RingA & core polar pins)
    mb_ring_b = MeshBuilder([mat_ring_cyan])
    mb_ring_b.add_torus_ring(0.69, 0.055, major_segs=18, minor_segs=6, center=(0.0, 0.0, 0.0), rot_deg=(38.0, 42.0, 0.0), mat_idx=0)
    ring_b = mb_ring_b.build_object("Orb_RingB", collection, location=(0.0, 0.0, center_z), sharp_angle_deg=38.0)

    return [core_obj, ring_a, ring_b]


# ---------------------------------------------------------------------------
# Export, QA, & Studio Contact Sheet
# ---------------------------------------------------------------------------

def inspect_glb(glb_path: Path) -> dict:
    with open(glb_path, "rb") as f:
        magic, _ver, _length = struct.unpack("<4sII", f.read(12))
        if magic != b"glTF":
            raise ValueError(f"{glb_path} is not valid GLB")
        clen, _ctype = struct.unpack("<II", f.read(8))
        doc = json.loads(f.read(clen))
    tris = 0
    for m in doc.get("meshes", []):
        for p in m.get("primitives", []):
            acc = doc["accessors"][p["indices"]] if "indices" in p else None
            tris += (acc["count"] // 3) if acc else 0
    return {
        "kb": round(glb_path.stat().st_size / 1024.0, 2),
        "tris": tris,
        "meshes": len(doc.get("meshes", [])),
        "materials": len(doc.get("materials", [])),
        "nodes": [n.get("name") for n in doc.get("nodes", [])],
    }


def render_eevee_prop(
    prop_id: str,
    mesh_objs: list[bpy.types.Object],
    out_path: Path,
    res_x: int = 512,
    res_y: int = 384,
) -> None:
    sc = bpy.context.scene
    r = sc.render
    r.engine = "BLENDER_EEVEE"
    r.resolution_x = res_x
    r.resolution_y = res_y
    r.resolution_percentage = 100
    r.film_transparent = False
    if hasattr(r.image_settings, "media_type"):
        r.image_settings.media_type = "IMAGE"
    r.image_settings.file_format = "PNG"
    try:
        sc.view_settings.view_transform = "AgX"
    except TypeError:
        pass

    world = bpy.data.worlds.new(f"PropWorld_{prop_id}")
    sc.world = world
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.045, 0.055, 0.085, 1.0)
        bg.inputs["Strength"].default_value = 0.75

    bpy.context.view_layer.update()
    pts = [o.matrix_world @ Vector(c) for o in mesh_objs for c in o.bound_box]
    lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    center = (lo + hi) * 0.5
    radius = max((hi - lo).length * 0.5, 0.5)

    temp_objs: list[bpy.types.Object] = []

    def add_light(name: str, energy: float, color: tuple[float, float, float], loc: Vector, size: float) -> None:
        ld = bpy.data.lights.new(name, type="AREA")
        ld.energy = energy
        ld.color = color
        ld.size = size
        lo_obj = bpy.data.objects.new(name, ld)
        lo_obj.location = loc
        lo_obj.rotation_euler = (center - loc).to_track_quat("-Z", "Y").to_euler()
        sc.collection.objects.link(lo_obj)
        temp_objs.append(lo_obj)

    add_light("Key", 260.0 * (radius / 1.5) ** 2, (1.0, 0.96, 0.90), center + Vector((radius * 1.8, -radius * 1.8, radius * 1.6)), radius * 1.5)
    add_light("Fill", 120.0 * (radius / 1.5) ** 2, (0.72, 0.86, 1.0), center + Vector((-radius * 2.0, -radius * 1.2, radius * 1.0)), radius * 2.0)

    cam_data = bpy.data.cameras.new(f"Cam_{prop_id}")
    cam_data.lens = 45.0
    cam = bpy.data.objects.new(f"Cam_{prop_id}", cam_data)
    view_dir = Vector((1.0, -1.15, 0.52)).normalized()
    dist = radius * 2.75
    cam.location = center + view_dir * dist
    cam.rotation_euler = (center - cam.location).to_track_quat("-Z", "Y").to_euler()
    cam_data.clip_end = dist * 8
    sc.collection.objects.link(cam)
    sc.camera = cam
    temp_objs.append(cam)

    r.filepath = str(out_path)
    bpy.ops.render.render(write_still=True)

    for ob in temp_objs:
        bpy.data.objects.remove(ob, do_unlink=True)
    bpy.data.worlds.remove(world)


def compose_props_sheet(cell_paths: list[Path], out_path: Path, res_x: int = 512, res_y: int = 384) -> None:
    import numpy as np

    cols, rows = 4, 2
    imgs = []
    for p in cell_paths:
        im = bpy.data.images.load(str(p), check_existing=False)
        arr = np.empty(res_x * res_y * 4, dtype=np.float32)
        im.pixels.foreach_get(arr)
        imgs.append(arr.reshape(res_y, res_x, 4))
        bpy.data.images.remove(im)

    sheet = np.zeros((rows * res_y, cols * res_x, 4), dtype=np.float32)
    sheet[:] = imgs[0][0, 0]  # match background for 8th empty cell
    for idx, a in enumerate(imgs):
        rr = rows - 1 - (idx // cols)
        cc = idx % cols
        sheet[rr * res_y : (rr + 1) * res_y, cc * res_x : (cc + 1) * res_x] = a

    out_img = bpy.data.images.new("PropsPreview4x2", cols * res_x, rows * res_y, alpha=True)
    out_img.pixels.foreach_set(sheet.ravel())
    out_img.filepath_raw = str(out_path)
    out_img.file_format = "PNG"
    out_img.save()
    bpy.data.images.remove(out_img)


def main() -> None:
    OUT_BLEND_DIR.mkdir(parents=True, exist_ok=True)
    OUT_GLB_DIR.mkdir(parents=True, exist_ok=True)

    builders = {
        "pine_tree": build_pine_tree,
        "grandstand": build_grandstand,
        "start_gantry_sunset": build_start_gantry_sunset,
        "asteroid_rock": build_asteroid_rock,
        "orbital_beacon": build_orbital_beacon,
        "shock_mine": build_shock_mine,
        "homing_orb": build_homing_orb,
    }

    report: dict[str, dict] = {}
    cell_paths: list[Path] = []

    for prop_id, builder_fn in builders.items():
        bpy.ops.wm.read_factory_settings(use_empty=True)
        sc = bpy.context.scene
        sc.unit_settings.system = "METRIC"
        sc.unit_settings.scale_length = 1.0

        col = bpy.data.collections.new(f"Prop_{prop_id}")
        sc.collection.children.link(col)

        mesh_objs = builder_fn(col)
        blend_path = OUT_BLEND_DIR / f"{prop_id}.blend"
        bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))

        qa = qa_check.run(objects=[o.name for o in mesh_objs], profile="game")
        total_tris = sum(m["tris"] for m in qa["objects"].values())
        nonmanif = sum(m["nonmanifold_edges"] for m in qa["objects"].values())
        flipped = sum(m["inside_out_islands"] for m in qa["objects"].values())
        inconsist = sum(m["inconsistent_normals_edges"] for m in qa["objects"].values())

        if not qa["pass"]:
            raise RuntimeError(f"QA failed for {prop_id}: {qa['errors']}")
        if nonmanif > 0 or flipped > 0 or inconsist > 0:
            raise RuntimeError(
                f"Topology error on {prop_id}: nonmanif={nonmanif}, flipped={flipped}, inconsist={inconsist}"
            )
        if total_tris >= 1500:
            raise RuntimeError(f"Triangle count >= 1500 for {prop_id}: {total_tris}")

        for o in sc.objects:
            o.select_set(o in mesh_objs)
        bpy.context.view_layer.objects.active = mesh_objs[0]

        glb_path = OUT_GLB_DIR / f"{prop_id}.glb"
        res = bpy.ops.export_scene.gltf(
            filepath=str(glb_path),
            use_selection=True,
            export_format="GLB",
            export_yup=True,
            export_apply=True,
            export_texcoords=True,
            export_normals=True,
            export_tangents=False,
            export_materials="EXPORT",
            export_animations=False,
            export_extras=False,
            export_cameras=False,
            export_lights=False,
            export_draco_mesh_compression_enable=False,
        )
        if res != {"FINISHED"} or not glb_path.exists():
            raise RuntimeError(f"GLB export failed for {prop_id}")

        summary = inspect_glb(glb_path)
        if summary["kb"] >= 120.0:
            raise RuntimeError(f"GLB >= 120 KB for {prop_id}: {summary['kb']} KB")

        report[prop_id] = {
            "blend": str(blend_path),
            "glb": str(glb_path),
            "kb": summary["kb"],
            "qa_tris": total_tris,
            "glb_tris": summary["tris"],
            "materials": summary["materials"],
            "ground_z": qa["ground_z"],
            "qa_pass": qa["pass"],
            "qa_errors": qa["errors"],
            "nodes": summary["nodes"],
        }

    # Render EEVEE previews only after all 7 props pass QA and export
    for prop_id, info in report.items():
        bpy.ops.wm.open_mainfile(filepath=info["blend"])
        mesh_objs = [o for o in bpy.context.scene.objects if o.type == "MESH"]
        cell_png = OUT_BLEND_DIR / f"_prop_{prop_id}.png"
        render_eevee_prop(prop_id, mesh_objs, cell_png)
        cell_paths.append(cell_png)

    bpy.ops.wm.read_factory_settings(use_empty=True)
    preview_path = OUT_BLEND_DIR / "props_preview.png"
    compose_props_sheet(cell_paths, preview_path)
    for cp in cell_paths:
        if cp.exists():
            cp.unlink()

    print("@@JSON@@" + json.dumps({"ok": True, "preview": str(preview_path), "props": report}, indent=2))


if __name__ == "__main__":
    main()
