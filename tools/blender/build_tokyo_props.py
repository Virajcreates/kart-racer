"""Deterministic Blender 5.3 builder, QA validator, and GLB exporter for 6 cyberpunk Tokyo props.

Builds and exports to public/assets/props/:
1. torii_neon_gate.glb    (Crimson & cyan neon Torii arch: >=25m inner span, >=12.5m ceiling)
2. start_gantry_tokyo.glb (Midnight-steel gantry + magenta/cyan checkered banner + 3 light pods)
3. cyber_tower_a.glb      (Tall ~42m stepped skyscraper with cyan/magenta light strips & spire)
4. cyber_tower_b.glb      (Wide ~30m brutalist megablock tower with amber/violet facade strips)
5. highway_lamp.glb       (Cantilevered expressway LED streetlamp pole)
6. holo_billboard.glb     (Elevated steel-truss cyberpunk billboard with glowing neon frame)

Constraints:
- Each GLB < 120 KB, < 1,500 tris, bottom-center origin (Z = 0), no Draco dependency
- Passes blender-asset-qa (profile="game") with zero errors
- Renders 3x2 studio EEVEE contact sheet to tools/blender/out/tokyo_props_preview.png

Usage:
  "C:/Program Files/Blender Foundation/Blender 5.3/blender.exe" -b --factory-startup --python-exit-code 1 -P tools/blender/build_tokyo_props.py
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
    metallic: float = 0.0,
    roughness: float = 0.65,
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
        segments: int = 8,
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

    def build_object(
        self,
        name: str,
        collection: bpy.types.Collection,
        location: tuple[float, float, float] = (0.0, 0.0, 0.0),
        sharp_angle_deg: float = 36.0,
        flat_shading: bool = False,
        uv_tile_meters: float | None = None,
        screen_uv_box: tuple[int, float, float, float, float] | None = None,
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
            if screen_uv_box is not None and f.material_index == screen_uv_box[0] and ay >= 0.5:
                _, x_min, x_max, z_min, z_max = screen_uv_box
                dx = max(x_max - x_min, 0.1)
                dz = max(z_max - z_min, 0.1)
                for loop in f.loops:
                    co = loop.vert.co
                    u_val = 0.02 + min(1.0, max(0.0, (co.x - x_min) / dx)) * 0.96
                    v_val = 0.02 + min(1.0, max(0.0, (co.z - z_min) / dz)) * 0.96
                    loop[uv_layer].uv = (u_val, v_val)
                continue

            for loop in f.loops:
                co = loop.vert.co
                if uv_tile_meters is not None and uv_tile_meters > 0.0:
                    if az >= ax and az >= ay:
                        u = co.x / uv_tile_meters
                        v = co.y / uv_tile_meters
                    elif ax >= ay and ax >= az:
                        u = co.y / uv_tile_meters
                        v = co.z / uv_tile_meters
                    else:
                        u = co.x / uv_tile_meters
                        v = co.z / uv_tile_meters
                    loop[uv_layer].uv = (u, v)
                else:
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
# 6 Cyberpunk Tokyo Prop Builders
# ---------------------------------------------------------------------------

def build_torii_neon_gate(collection: bpy.types.Collection) -> tuple[list[bpy.types.Object], dict]:
    """Crimson & cyan illuminated cyber-Torii expressway arch over our 18m road.
    Requirements: inner clear span >= 25.0 m, inner ceiling height >= 12.5 m.
    """
    mat_crimson = make_pbr_material("M_Torii_Crimson", 0xC81E3A, metallic=0.2, roughness=0.38, coat_weight=0.45)
    mat_basalt = make_pbr_material("M_Torii_DarkSteel", 0x161B2B, metallic=0.65, roughness=0.42)
    mat_cyan = make_pbr_material(
        "M_Torii_NeonCyan",
        0x22D3EE,
        roughness=0.18,
        emission_hex=0x00F5FF,
        emission_strength=3.4,
    )
    mat_magenta = make_pbr_material(
        "M_Torii_NeonMag",
        0xF472B6,
        roughness=0.18,
        emission_hex=0xEC4899,
        emission_strength=3.0,
    )

    mb = MeshBuilder([mat_crimson, mat_basalt, mat_cyan, mat_magenta])

    # Twin columns centered at |x| = 15.0m (max foot box width 2.8m -> inner clear span >= 27.2m!)
    col_x = 15.0
    for side in (-1.0, 1.0):
        px = side * col_x
        # Stepped dark steel base pedestal (inner face at |x| = 13.6m)
        mb.add_box((2.8, 3.4, 2.0), center=(px, 0.0, 1.0), mat_idx=1, bevel=0.05)
        mb.add_box((2.3, 2.8, 1.1), center=(px, 0.0, 2.45), mat_idx=1, bevel=0.04)
        # Main crimson-lacquered cylindrical Torii pillar climbing to Z = 16.0m
        mb.add_cylinder(1.05, 0.92, 13.6, segments=10, center=(px, 0.0, 9.6), mat_idx=0)
        # Glowing cyan vertical neon strip inlaid down inner & front faces
        mb.add_box((0.28, 2.05, 9.8), center=(px, 0.0, 8.2), mat_idx=2)
        # Collar ring above nuki beam
        mb.add_box((2.5, 2.5, 0.65), center=(px, 0.0, 14.3), mat_idx=1, bevel=0.04)

    # Lower horizontal crossbeam (nuki): underside at Z = 12.9m (> 12.5m ceiling requirement!)
    mb.add_box((36.6, 1.45, 1.15), center=(0.0, 0.0, 13.48), mat_idx=0, bevel=0.04)
    # Glowing neon cyan trim strip running along front/back of nuki beam
    mb.add_box((35.2, 1.68, 0.28), center=(0.0, 0.0, 13.38), mat_idx=2)

    # Upper sweeping Kasagi roof lintel (underside >= 15.1m) + upturned curved wings
    mb.add_box((34.4, 2.15, 1.25), center=(0.0, 0.0, 15.8), mat_idx=0, bevel=0.06)
    mb.add_box((35.4, 2.45, 0.65), center=(0.0, 0.0, 16.65), mat_idx=1, bevel=0.05)
    for side in (-1.0, 1.0):
        # Iconic upturned Torii wing tips overlapping main kasagi
        mb.add_box((5.4, 2.25, 1.1), center=(side * 19.2, 0.0, 16.55), rot_deg=(0.0, -side * 14.0, 0.0), mat_idx=0, bevel=0.05)
        mb.add_box((5.6, 2.48, 0.55), center=(side * 19.4, 0.0, 17.32), rot_deg=(0.0, -side * 14.0, 0.0), mat_idx=1, bevel=0.04)
        mb.add_box((4.8, 2.42, 0.26), center=(side * 19.2, 0.0, 16.3), rot_deg=(0.0, -side * 14.0, 0.0), mat_idx=2)

    # Central glowing Gakuzuka name plaque connecting nuki to kasagi
    mb.add_box((2.8, 1.85, 2.35), center=(0.0, 0.0, 14.75), mat_idx=1, bevel=0.04)
    mb.add_box((2.15, 2.02, 1.65), center=(0.0, 0.0, 14.75), mat_idx=3)

    mb.bm.verts.ensure_lookup_table()
    min_z = min(v.co.z for v in mb.bm.verts)
    for v in mb.bm.verts:
        v.co.z -= min_z

    low_left_x = max(v.co.x for v in mb.bm.verts if v.co.x < 0.0 and 0.5 <= v.co.z <= 8.0)
    low_right_x = min(v.co.x for v in mb.bm.verts if v.co.x > 0.0 and 0.5 <= v.co.z <= 8.0)
    inner_clear_span = low_right_x - low_left_x

    overhead_zs = [v.co.z for v in mb.bm.verts if abs(v.co.x) <= 9.5 and v.co.z > 4.0]
    inner_ceiling_h = min(overhead_zs) if overhead_zs else 0.0

    gate = mb.build_object("Torii_Neon_Gate", collection, sharp_angle_deg=36.0)
    return [gate], {
        "inner_clear_span_m": round(inner_clear_span, 2),
        "inner_ceiling_height_m": round(inner_ceiling_h, 2),
    }


def build_start_gantry_tokyo(collection: bpy.types.Collection) -> list[bpy.types.Object]:
    """Midnight-steel Tokyo expressway gantry with crisp magenta/cyan banner & 3 light pods."""
    mat_steel = make_pbr_material("M_TokyoGantry_Steel", 0x1A2133, metallic=0.72, roughness=0.4)
    mat_dark = make_pbr_material("M_TokyoGantry_Dark", 0x0B0F1A, metallic=0.55, roughness=0.52)
    mat_cyan = make_pbr_material(
        "M_TokyoGantry_Cyan",
        0x0891B2,
        roughness=0.24,
        emission_hex=0x06B6D4,
        emission_strength=1.35,
    )
    mat_magenta = make_pbr_material(
        "M_TokyoGantry_Mag",
        0xDB2777,
        roughness=0.24,
        emission_hex=0xEC4899,
        emission_strength=1.35,
    )

    mb = MeshBuilder([mat_steel, mat_dark, mat_cyan, mat_magenta])

    span_x = 11.6
    for side in (-1.0, 1.0):
        px = side * span_x
        mb.add_box((2.1, 2.4, 0.9), center=(px, 0.0, 0.45), mat_idx=1, bevel=0.05)
        mb.add_tapered_box((1.55, 6.8), (1.2, 6.8), 1.65, center=(px, 0.0, 4.15), mat_idx=0, bevel=0.04)
        mb.add_box((0.22, 1.4, 4.8), center=(px - side * 0.62, 0.0, 4.0), mat_idx=2)
        mb.add_strut((px - side * 0.55, 0.0, 5.2), (px - side * 2.6, 0.0, 7.05), radius=0.20, segments=6, mat_idx=0)

    # Overhead expressway dark carbon-steel truss + recessed slim cyan edge strip
    mb.add_box((24.2, 1.75, 0.72), center=(0.0, 0.0, 7.25), mat_idx=0, bevel=0.04)
    mb.add_box((24.6, 1.45, 0.48), center=(0.0, 0.0, 7.82), mat_idx=1, bevel=0.03)
    mb.add_box((21.6, 1.62, 0.14), center=(0.0, 0.0, 7.66), mat_idx=2)

    # Crisp dark-framed digital checkered banner tiles (11 spaced segments front & back)
    mb.add_box((20.2, 1.68, 1.18), center=(0.0, 0.0, 7.12), mat_idx=1, bevel=0.02)
    banner_w = 19.6
    segs = 11
    cw = banner_w / segs
    for i in range(segs):
        cx = -banner_w * 0.5 + cw * (i + 0.5)
        m_idx = 2 if i % 2 == 0 else 3
        mb.add_box((cw * 0.80, 0.24, 0.88), center=(cx, 0.88, 7.12), mat_idx=m_idx)
        mb.add_box((cw * 0.80, 0.24, 0.88), center=(cx, -0.88, 7.12), mat_idx=m_idx)

    # 3 Overhead race-start light pods
    for lx in (-2.4, 0.0, 2.4):
        mb.add_box((0.92, 0.92, 0.88), center=(lx, 0.0, 6.2), mat_idx=1, bevel=0.04)
        mb.add_cylinder(0.24, 0.24, 0.98, segments=10, center=(lx, 0.0, 6.2), rot_deg=(90.0, 0.0, 0.0), mat_idx=3)

    mb.bm.verts.ensure_lookup_table()
    min_z = min(v.co.z for v in mb.bm.verts)
    for v in mb.bm.verts:
        v.co.z -= min_z

    gantry = mb.build_object("Start_Gantry_Tokyo", collection, sharp_angle_deg=36.0)
    return [gantry]


def build_cyber_tower_a(collection: bpy.types.Collection) -> list[bpy.types.Object]:
    """Tall ~42m stepped architectural skyscraper ready for procedural window-grid texture."""
    mat_windows = make_pbr_material("M_TowerA_WindowWall", 0x0F1528, metallic=0.45, roughness=0.28)
    mat_steel = make_pbr_material("M_TowerA_DarkSteel", 0x151C2D, metallic=0.68, roughness=0.46)
    mat_cyan = make_pbr_material(
        "M_TowerA_NeonCyan",
        0x22D3EE,
        roughness=0.24,
        emission_hex=0x06B6D4,
        emission_strength=1.35,
    )
    mat_beacon = make_pbr_material(
        "M_TowerA_Beacon",
        0xFF3355,
        roughness=0.2,
        emission_hex=0xFF2244,
        emission_strength=2.2,
    )

    mb = MeshBuilder([mat_windows, mat_steel, mat_cyan, mat_beacon])

    # Non-overlapping architectural tiers (zero back-to-back intersections):
    # Base street podium -> lower glass shaft -> belt course -> main setback shaft -> belt -> crown tier -> roof
    mb.add_box((12.8, 12.8, 4.4), center=(0.0, 0.0, 2.2), mat_idx=1, bevel=0.08)
    mb.add_box((11.6, 11.6, 11.4), center=(0.0, 0.0, 10.1), mat_idx=0, bevel=0.06)
    mb.add_box((12.0, 12.0, 0.55), center=(0.0, 0.0, 16.075), mat_idx=1, bevel=0.04)
    mb.add_box((9.8, 9.8, 12.4), center=(0.0, 0.0, 22.55), mat_idx=0, bevel=0.06)
    mb.add_box((10.2, 10.2, 0.55), center=(0.0, 0.0, 29.025), mat_idx=1, bevel=0.04)
    mb.add_box((7.6, 7.6, 6.4), center=(0.0, 0.0, 32.5), mat_idx=0, bevel=0.05)
    mb.add_box((8.0, 8.0, 0.65), center=(0.0, 0.0, 36.025), mat_idx=1, bevel=0.04)

    # Rooftop mechanical penthouse + spire + tiny aviation beacon
    mb.add_box((4.4, 4.4, 1.5), center=(0.0, 0.0, 37.1), mat_idx=1, bevel=0.04)
    mb.add_cylinder(0.32, 0.1, 4.8, segments=6, center=(0.0, 0.0, 40.25), mat_idx=1)
    mb.add_cylinder(0.28, 0.28, 0.45, segments=6, center=(0.0, 0.0, 42.85), mat_idx=3)

    # 2 Slim architectural cyan corner trim blades on main shaft (outside wall surface, zero wraparound frames)
    for sx, sy in ((-4.95, 4.95), (4.95, -4.95)):
        mb.add_box((0.22, 0.22, 12.2), center=(sx, sy, 22.55), mat_idx=2)

    mb.bm.verts.ensure_lookup_table()
    min_z = min(v.co.z for v in mb.bm.verts)
    for v in mb.bm.verts:
        v.co.z -= min_z

    tower = mb.build_object("Cyber_Tower_A", collection, sharp_angle_deg=36.0, uv_tile_meters=14.0)
    return [tower]


def build_cyber_tower_b(collection: bpy.types.Collection) -> list[bpy.types.Object]:
    """Wide ~30m brutalist corporate block ready for procedural window-grid texture."""
    mat_windows = make_pbr_material("M_TowerB_WindowWall", 0x12182C, metallic=0.4, roughness=0.32)
    mat_steel = make_pbr_material("M_TowerB_DarkSteel", 0x1D2438, metallic=0.62, roughness=0.48)
    mat_amber = make_pbr_material(
        "M_TowerB_NeonAmber",
        0xF59E0B,
        roughness=0.24,
        emission_hex=0xD97706,
        emission_strength=1.35,
    )
    mat_beacon = make_pbr_material(
        "M_TowerB_Beacon",
        0xFF3355,
        roughness=0.2,
        emission_hex=0xFF2244,
        emission_strength=2.2,
    )

    mb = MeshBuilder([mat_windows, mat_steel, mat_amber, mat_beacon])

    # Stepped non-overlapping megablock tiers
    mb.add_box((16.4, 12.4, 3.8), center=(0.0, 0.0, 1.9), mat_idx=1, bevel=0.08)
    mb.add_box((15.4, 11.4, 10.8), center=(0.0, 0.0, 9.2), mat_idx=0, bevel=0.06)
    mb.add_box((15.8, 11.8, 0.6), center=(0.0, 0.0, 14.9), mat_idx=1, bevel=0.04)
    mb.add_box((12.8, 9.6, 10.4), center=(0.0, 0.0, 20.4), mat_idx=0, bevel=0.06)
    mb.add_box((13.4, 10.2, 0.68), center=(0.0, 0.0, 25.94), mat_idx=1, bevel=0.04)

    # Structural side buttress columns framing ends (outside glass shaft cleanly)
    for sx in (-6.85, 6.85):
        mb.add_tapered_box((1.0, 10.2), (0.7, 8.6), 9.2, center=(sx, 0.0, 20.4), rot_deg=(0.0, 0.0, 0.0), mat_idx=1, bevel=0.04)

    # Rooftop mechanical HVAC penthouse + comms mast + aviation beacon
    mb.add_box((7.4, 5.4, 1.8), center=(0.0, 0.0, 27.18), mat_idx=1, bevel=0.05)
    mb.add_cylinder(0.24, 0.1, 3.2, segments=6, center=(2.2, 0.0, 29.68), mat_idx=1)
    mb.add_cylinder(0.26, 0.26, 0.4, segments=6, center=(2.2, 0.0, 31.45), mat_idx=3)

    # Slim vertical amber edge trim along upper facade corners
    for sx in (-6.46, 6.46):
        mb.add_box((0.2, 0.24, 10.2), center=(sx, -4.85, 20.4), mat_idx=2)

    mb.bm.verts.ensure_lookup_table()
    min_z = min(v.co.z for v in mb.bm.verts)
    for v in mb.bm.verts:
        v.co.z -= min_z

    tower = mb.build_object("Cyber_Tower_B", collection, sharp_angle_deg=36.0, uv_tile_meters=14.0)
    return [tower]


def build_highway_lamp(collection: bpy.types.Collection) -> list[bpy.types.Object]:
    """Sleek cantilevered Tokyo expressway streetlamp pole with cool-cyan LED head."""
    mat_steel = make_pbr_material("M_Lamp_Steel", 0x252E42, metallic=0.78, roughness=0.35)
    mat_led = make_pbr_material(
        "M_Lamp_LED",
        0x67E8F9,
        roughness=0.15,
        emission_hex=0x22D3EE,
        emission_strength=3.6,
    )

    mb = MeshBuilder([mat_steel, mat_led])
    mb.add_box((0.75, 0.75, 0.55), center=(0.0, 0.0, 0.275), mat_idx=0, bevel=0.03)
    mb.add_cylinder(0.22, 0.14, 7.6, segments=6, center=(0.0, 0.0, 4.1), mat_idx=0)
    # Cantilevered arm reaching toward +X (inward over highway curb)
    mb.add_strut((0.0, 0.0, 7.5), (3.1, 0.0, 8.35), radius=0.12, segments=6, mat_idx=0)
    mb.add_box((1.45, 0.52, 0.24), center=(3.35, 0.0, 8.38), rot_deg=(0.0, -8.0, 0.0), mat_idx=0, bevel=0.02)
    mb.add_box((1.25, 0.42, 0.14), center=(3.35, 0.0, 8.23), rot_deg=(0.0, -8.0, 0.0), mat_idx=1)

    mb.bm.verts.ensure_lookup_table()
    min_z = min(v.co.z for v in mb.bm.verts)
    for v in mb.bm.verts:
        v.co.z -= min_z

    lamp = mb.build_object("Highway_Lamp", collection, sharp_angle_deg=36.0)
    return [lamp]


def build_holo_billboard(collection: bpy.types.Collection) -> list[bpy.types.Object]:
    """Elevated steel-truss cyberpunk billboard with UV-mapped display screen & slim neon border."""
    mat_truss = make_pbr_material("M_Bill_Truss", 0x1A2133, metallic=0.72, roughness=0.44)
    mat_screen = make_pbr_material("M_Bill_Screen", 0x101830, metallic=0.15, roughness=0.25)
    mat_mag = make_pbr_material(
        "M_Bill_NeonMag",
        0xDB2777,
        roughness=0.24,
        emission_hex=0xEC4899,
        emission_strength=1.4,
    )
    mat_cyan = make_pbr_material(
        "M_Bill_NeonCyan",
        0x0891B2,
        roughness=0.24,
        emission_hex=0x06B6D4,
        emission_strength=1.4,
    )

    mb = MeshBuilder([mat_truss, mat_screen, mat_mag, mat_cyan])

    # Twin steel legs & cross-braces
    for sx in (-3.6, 3.6):
        mb.add_box((1.15, 1.15, 0.6), center=(sx, 0.0, 0.3), mat_idx=0, bevel=0.03)
        mb.add_cylinder(0.32, 0.26, 7.2, segments=6, center=(sx, 0.0, 4.0), mat_idx=0)
    mb.add_strut((-3.6, 0.0, 2.2), (3.6, 0.0, 5.4), radius=0.14, segments=6, mat_idx=0)
    mb.add_strut((3.6, 0.0, 2.2), (-3.6, 0.0, 5.4), radius=0.14, segments=6, mat_idx=0)
    mb.add_box((9.8, 0.65, 0.45), center=(0.0, 0.0, 6.2), mat_idx=0, bevel=0.03)

    # Steel outer bezel + flat 1:1 UV-mapped display screen panel (textures wired in TrackBuilder.ts)
    mb.add_box((11.5, 0.44, 4.9), center=(0.0, 0.0, 8.8), rot_deg=(7.0, 0.0, 0.0), mat_idx=0, bevel=0.04)
    mb.add_box((10.8, 0.58, 4.3), center=(0.0, 0.0, 8.8), rot_deg=(7.0, 0.0, 0.0), mat_idx=1)
    # Slim outer cyan & magenta frame strips overlapping bezel cleanly at 7 deg pitch
    top_dy = -math.sin(math.radians(7.0)) * 2.42
    top_dz = math.cos(math.radians(7.0)) * 2.42
    mb.add_box((11.6, 0.56, 0.24), center=(0.0, top_dy, 8.8 + top_dz), rot_deg=(7.0, 0.0, 0.0), mat_idx=3)
    mb.add_box((11.6, 0.56, 0.24), center=(0.0, -top_dy, 8.8 - top_dz), rot_deg=(7.0, 0.0, 0.0), mat_idx=2)

    mb.bm.verts.ensure_lookup_table()
    min_z = min(v.co.z for v in mb.bm.verts)
    for v in mb.bm.verts:
        v.co.z -= min_z

    board = mb.build_object(
        "Holo_Billboard",
        collection,
        sharp_angle_deg=36.0,
        screen_uv_box=(1, -5.4, 5.4, 6.65, 10.95),
    )
    return [board]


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

    world = bpy.data.worlds.new(f"TokyoPropWorld_{prop_id}")
    sc.world = world
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.025, 0.028, 0.068, 1.0)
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

    add_light("Key", 260.0 * (radius / 1.5) ** 2, (0.76, 0.90, 1.0), center + Vector((radius * 1.8, -radius * 1.8, radius * 1.6)), radius * 1.5)
    add_light("Fill", 140.0 * (radius / 1.5) ** 2, (1.0, 0.45, 0.85), center + Vector((-radius * 2.0, -radius * 1.2, radius * 1.0)), radius * 2.0)

    cam_data = bpy.data.cameras.new(f"Cam_{prop_id}")
    cam_data.lens = 45.0
    cam = bpy.data.objects.new(f"Cam_{prop_id}", cam_data)
    view_dir = Vector((0.85, -1.25, 0.46)).normalized()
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

    cols, rows = 3, 2
    imgs = []
    for p in cell_paths:
        im = bpy.data.images.load(str(p), check_existing=False)
        arr = np.empty(res_x * res_y * 4, dtype=np.float32)
        im.pixels.foreach_get(arr)
        imgs.append(arr.reshape(res_y, res_x, 4))
        bpy.data.images.remove(im)

    sheet = np.zeros((rows * res_y, cols * res_x, 4), dtype=np.float32)
    sheet[:] = imgs[0][0, 0]
    for idx, a in enumerate(imgs):
        rr = rows - 1 - (idx // cols)
        cc = idx % cols
        sheet[rr * res_y : (rr + 1) * res_y, cc * res_x : (cc + 1) * res_x] = a

    out_img = bpy.data.images.new("TokyoPropsPreview3x2", cols * res_x, rows * res_y, alpha=True)
    out_img.pixels.foreach_set(sheet.ravel())
    out_img.filepath_raw = str(out_path)
    out_img.file_format = "PNG"
    out_img.save()
    bpy.data.images.remove(out_img)


def main() -> None:
    OUT_BLEND_DIR.mkdir(parents=True, exist_ok=True)
    OUT_GLB_DIR.mkdir(parents=True, exist_ok=True)

    builders = [
        ("torii_neon_gate", build_torii_neon_gate),
        ("start_gantry_tokyo", build_start_gantry_tokyo),
        ("cyber_tower_a", build_cyber_tower_a),
        ("cyber_tower_b", build_cyber_tower_b),
        ("highway_lamp", build_highway_lamp),
        ("holo_billboard", build_holo_billboard),
    ]

    report: dict[str, dict] = {}
    cell_paths: list[Path] = []

    for prop_id, builder_fn in builders:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        sc = bpy.context.scene
        sc.unit_settings.system = "METRIC"
        sc.unit_settings.scale_length = 1.0

        col = bpy.data.collections.new(f"Prop_{prop_id}")
        sc.collection.children.link(col)

        extra_metrics: dict = {}
        res_built = builder_fn(col)
        if isinstance(res_built, tuple):
            mesh_objs, extra_metrics = res_built
        else:
            mesh_objs = res_built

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

        if prop_id == "torii_neon_gate":
            if extra_metrics["inner_clear_span_m"] < 25.0:
                raise RuntimeError(f"Torii gate span too narrow: {extra_metrics}")
            if extra_metrics["inner_ceiling_height_m"] < 12.5:
                raise RuntimeError(f"Torii gate ceiling too low: {extra_metrics}")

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
            "qa_warnings": qa["warnings"],
            **extra_metrics,
        }

    # Render EEVEE previews only after all 6 props pass QA and export
    for prop_id, info in report.items():
        bpy.ops.wm.open_mainfile(filepath=info["blend"])
        mesh_objs = [o for o in bpy.context.scene.objects if o.type == "MESH"]
        cell_png = OUT_BLEND_DIR / f"_tokyo_{prop_id}.png"
        render_eevee_prop(prop_id, mesh_objs, cell_png)
        cell_paths.append(cell_png)

    bpy.ops.wm.read_factory_settings(use_empty=True)
    preview_path = OUT_BLEND_DIR / "tokyo_props_preview.png"
    compose_props_sheet(cell_paths, preview_path)
    for cp in cell_paths:
        if cp.exists():
            cp.unlink()

    print("@@JSON@@" + json.dumps({"ok": True, "preview": str(preview_path), "props": report}, indent=2))


if __name__ == "__main__":
    main()
