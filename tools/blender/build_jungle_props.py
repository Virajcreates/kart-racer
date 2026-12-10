"""Deterministic Blender 5.3 builder, QA validator, and GLB exporter for 6 jungle/temple props.

Builds and exports to public/assets/props/:
1. temple_arch.glb         (Moss-draped temple gateway: >=25m inner span, >=12m inner ceiling)
2. jungle_tree.glb         (Broad-canopy rainforest tree with buttress roots & layered crown)
3. stone_totem.glb         (Weathered stepped temple obelisk with glowing jade-gold runes)
4. ruin_pillar.glb         (Crumbled mossy temple column with carved base & hanging vines)
5. giant_fern_cluster.glb  (Stylized tropical fern & broadleaf undergrowth cluster)
6. start_gantry_jungle.glb (Carved temple stone/timber gantry + jade/gold banners + 3 light pods)

Constraints:
- Each GLB < 120 KB, < 1,500 tris, bottom-center origin (Z = 0), no Draco dependency
- Passes blender-asset-qa (profile="game") with zero errors
- Renders 3x2 studio EEVEE contact sheet to tools/blender/out/jungle_props_preview.png

Usage:
  "C:/Program Files/Blender Foundation/Blender 5.3/blender.exe" -b --factory-startup --python-exit-code 1 -P tools/blender/build_jungle_props.py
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
    roughness: float = 0.72,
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

    def add_icosphere(
        self,
        radius: float,
        subdivisions: int = 1,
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
            for v in verts:
                dir_v = v.co - cvec
                if dir_v.length > 1e-4:
                    dir_n = dir_v.normalized()
                    wave = (
                        math.sin(dir_n.x * 4.3 + seed) * math.cos(dir_n.y * 5.1 - seed * 0.7)
                        + 0.5 * math.sin(dir_n.z * 6.7 + seed * 1.3)
                    )
                    v.co = v.co + dir_n * (wave * jitter_amp)
        faces = list({f for v in verts for f in v.link_faces})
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
# 6 Jungle & Temple Prop Builders
# ---------------------------------------------------------------------------

def build_temple_arch(collection: bpy.types.Collection) -> tuple[list[bpy.types.Object], dict]:
    """Moss-draped ancient temple stone gateway spanning cleanly over 18m road.
    Requirements: inner clear span >= 25.0 m, inner ceiling height >= 12.0 m.
    """
    mat_basalt = make_pbr_material("M_Temple_Basalt", 0x3D4642, roughness=0.88)
    mat_stone = make_pbr_material("M_Temple_Sandstone", 0x6E6B58, roughness=0.84)
    mat_moss = make_pbr_material("M_Temple_Moss", 0x2F7A3E, roughness=0.76)
    mat_jade = make_pbr_material(
        "M_Temple_JadeRune",
        0x10B981,
        roughness=0.32,
        emission_hex=0x34D399,
        emission_strength=1.8,
    )

    mb = MeshBuilder([mat_basalt, mat_stone, mat_moss, mat_jade])

    # Massive stepped twin stone piers outside |x| >= 13.4m (inner span ~26.8m+)
    pier_x = 15.2
    for side in (-1.0, 1.0):
        px = side * pier_x
        # Stepped basalt foundation plinth (inner face at |x| = 15.2 - 1.8 = 13.4m -> span = 26.8m)
        mb.add_box((3.6, 4.4, 2.2), center=(px, 0.0, 1.1), mat_idx=0, bevel=0.06)
        # Main carved tapered shaft (Z = 2.0 to 12.6m)
        mb.add_tapered_box(
            (3.1, 10.6), (2.5, 10.6), 3.3,
            center=(px, 0.0, 7.3), rot_deg=(0.0, 0.0, 0.0), mat_idx=1, bevel=0.05
        )
        # Stepped corbel shoulder reaching slightly inward above 11.2m
        mb.add_box((4.4, 3.6, 1.5), center=(px - side * 0.9, 0.0, 12.65), mat_idx=0, bevel=0.05)
        # Temple spire finial atop each pier
        mb.add_cylinder(1.5, 0.65, 2.4, segments=4, center=(px, 0.0, 17.3), rot_deg=(0.0, 0.0, 45.0), mat_idx=1)
        mb.add_box((0.9, 0.9, 0.9), center=(px, 0.0, 18.85), rot_deg=(0.0, 0.0, 45.0), mat_idx=3)
        # Carved vertical jade rune inlaid stripe on front/back faces of each pier
        mb.add_box((0.55, 3.55, 6.2), center=(px, 0.0, 7.2), mat_idx=3)
        # Hanging vine clusters overlapping upper corbels
        mb.add_box((1.3, 2.8, 3.2), center=(px - side * 1.45, 0.0, 11.2), rot_deg=(4.0, 0.0, 0.0), mat_idx=2)

    # Overhead monolithic lintel beam: underside at Z = 13.3m (> 12.0m!), top at Z = 15.9m
    mb.add_box((35.2, 3.7, 2.6), center=(0.0, 0.0, 14.6), mat_idx=1, bevel=0.07)
    # Stepped Mayan/Khmer upper crown tiers above lintel
    mb.add_box((22.0, 3.1, 1.25), center=(0.0, 0.0, 16.45), mat_idx=0, bevel=0.05)
    mb.add_box((11.5, 2.5, 1.15), center=(0.0, 0.0, 17.55), mat_idx=1, bevel=0.05)
    # Central glowing carved temple keystone
    mb.add_box((2.4, 4.1, 2.2), center=(0.0, 0.0, 15.1), rot_deg=(0.0, 45.0, 0.0), mat_idx=3)

    # Moss & hanging jungle vine blocks draped across top & front lintel (embedded solidly into lintel)
    vine_specs = [
        (-8.8, 1.65, 13.7, 1.2, 0.65, 2.1),
        (-3.2, -1.65, 13.8, 1.4, 0.65, 1.9),
        (4.1, 1.68, 13.6, 1.3, 0.65, 2.2),
        (9.2, -1.65, 13.9, 1.1, 0.65, 1.8),
        (-6.2, 0.0, 16.05, 4.8, 3.9, 0.55),
        (5.4, 0.1, 16.08, 5.2, 3.9, 0.55),
    ]
    for vx, vy, vz, sx, sy, sz in vine_specs:
        mb.add_box((sx, sy, sz), center=(vx, vy, vz), mat_idx=2)

    mb.bm.verts.ensure_lookup_table()
    min_z = min(v.co.z for v in mb.bm.verts)
    for v in mb.bm.verts:
        v.co.z -= min_z

    low_left_x = max(v.co.x for v in mb.bm.verts if v.co.x < 0.0 and 0.5 <= v.co.z <= 8.0)
    low_right_x = min(v.co.x for v in mb.bm.verts if v.co.x > 0.0 and 0.5 <= v.co.z <= 8.0)
    inner_clear_span = low_right_x - low_left_x

    overhead_zs = [v.co.z for v in mb.bm.verts if abs(v.co.x) <= 9.5 and v.co.z > 4.0]
    inner_ceiling_h = min(overhead_zs) if overhead_zs else 0.0

    arch = mb.build_object("Temple_Arch", collection, sharp_angle_deg=36.0)
    return [arch], {
        "inner_clear_span_m": round(inner_clear_span, 2),
        "inner_ceiling_height_m": round(inner_ceiling_h, 2),
    }


def build_jungle_tree(collection: bpy.types.Collection) -> list[bpy.types.Object]:
    """Stylized broad-canopy rainforest tree with buttress roots & multi-tier emerald crown."""
    mat_bark = make_pbr_material("M_Jungle_Bark", 0x4A3423, roughness=0.90)
    mat_canopy_dark = make_pbr_material("M_Jungle_CanopyDark", 0x1F6E38, roughness=0.76)
    mat_canopy_bright = make_pbr_material("M_Jungle_CanopyBright", 0x39A84F, roughness=0.72)

    mb = MeshBuilder([mat_bark, mat_canopy_dark, mat_canopy_bright])

    # Flared buttress root fins hugging lower trunk
    for i in range(4):
        ang = (i / 4.0) * math.tau + 0.35
        dx, dy = math.cos(ang) * 0.95, math.sin(ang) * 0.95
        mb.add_strut((dx, dy, 0.22), (dx * 0.15, dy * 0.15, 2.35), radius=0.42, segments=6, mat_idx=0)

    # Curved tropical trunk stations climbing to ~8.8m
    trunk_pts = [
        (0.0, 0.0, 0.0, 0.85),
        (0.22, -0.14, 3.1, 0.68),
        (0.38, 0.18, 6.2, 0.52),
        (0.15, 0.32, 8.7, 0.38),
    ]
    for i in range(len(trunk_pts) - 1):
        x0, y0, z0, r0 = trunk_pts[i]
        x1, y1, z1, r1 = trunk_pts[i + 1]
        v0, v1 = Vector((x0, y0, z0)), Vector((x1, y1, z1))
        vec = v1 - v0
        mid = (v0 + v1) * 0.5
        quat = vec.normalized().to_track_quat("Z", "Y")
        rot = tuple(math.degrees(a) for a in quat.to_euler("XYZ"))
        mb.add_cylinder(r0, r1, vec.length + 0.4, segments=7, center=tuple(mid), rot_deg=rot, mat_idx=0)

    # Three diverging upper canopy boughs + layered lush emerald foliage cushions
    boughs = [
        ((0.15, 0.25, 7.6), (2.7, 1.35, 10.1), 4.1, 1.55, 1),
        ((0.18, 0.20, 7.8), (-2.6, 1.45, 10.4), 3.9, 1.50, 2),
        ((0.20, 0.15, 7.5), (0.3, -2.55, 9.8), 3.7, 1.45, 1),
        ((0.15, 0.28, 8.2), (0.1, 0.2, 11.4), 4.4, 1.75, 2),
    ]
    for idx, (p0, p1, cw, ch, cmat) in enumerate(boughs):
        mb.add_strut(p0, p1, radius=0.28, segments=6, mat_idx=0)
        mb.add_icosphere(
            1.0,
            subdivisions=1,
            scale=(cw, cw * 0.92, ch),
            center=(p1[0], p1[1], p1[2] + 0.35),
            rot_deg=(4.0 * (idx - 1), -3.0 * idx, idx * 28.0),
            mat_idx=cmat,
            jitter_amp=0.18,
            seed=idx + 11,
        )

    mb.bm.verts.ensure_lookup_table()
    min_z = min(v.co.z for v in mb.bm.verts)
    for v in mb.bm.verts:
        v.co.z -= min_z

    tree = mb.build_object("Jungle_Tree", collection, flat_shading=True)
    return [tree]


def build_stone_totem(collection: bpy.types.Collection) -> list[bpy.types.Object]:
    """Weathered stepped temple obelisk / idol statue with glowing jade-gold runes."""
    mat_basalt = make_pbr_material("M_Totem_Basalt", 0x424B46, roughness=0.88)
    mat_moss = make_pbr_material("M_Totem_Moss", 0x327B3E, roughness=0.78)
    mat_rune = make_pbr_material(
        "M_Totem_Rune",
        0xFBBF24,
        metallic=0.35,
        roughness=0.28,
        emission_hex=0x22C55E,
        emission_strength=2.2,
    )

    mb = MeshBuilder([mat_basalt, mat_moss, mat_rune])

    # Stepped temple base plinths
    mb.add_box((3.2, 3.2, 0.85), center=(0.0, 0.0, 0.425), mat_idx=0, bevel=0.05)
    mb.add_box((2.5, 2.5, 0.75), center=(0.0, 0.0, 1.2), mat_idx=0, bevel=0.05)

    # Monolith torso & carved idol mask blocks
    mb.add_tapered_box((1.95, 4.1), (1.55, 4.1), 1.95, center=(0.0, 0.0, 3.55), mat_idx=0, bevel=0.04)
    # Brow ridge & cheek reliefs on all 4 sides via crossed boxes
    mb.add_box((2.15, 2.15, 0.52), center=(0.0, 0.0, 4.75), mat_idx=0, bevel=0.03)
    mb.add_box((1.35, 2.12, 0.65), center=(0.0, 0.0, 3.65), mat_idx=0, bevel=0.03)
    # Glowing carved eyes/rune band intersecting monolith solidly
    mb.add_box((1.92, 1.92, 0.42), center=(0.0, 0.0, 4.28), mat_idx=2)
    mb.add_box((0.46, 2.02, 1.45), center=(0.0, 0.0, 2.75), mat_idx=2)

    # Stepped temple crown + jade pyramidion
    mb.add_box((2.35, 2.35, 0.55), center=(0.0, 0.0, 5.85), mat_idx=0, bevel=0.04)
    mb.add_cylinder(1.2, 0.28, 1.45, segments=4, center=(0.0, 0.0, 6.8), rot_deg=(0.0, 0.0, 45.0), mat_idx=2)

    # Moss cushions hugging base step & shoulder
    mb.add_box((1.35, 1.45, 0.45), center=(-0.65, 0.65, 1.65), rot_deg=(0.0, 0.0, 15.0), mat_idx=1)
    mb.add_box((1.15, 1.05, 0.35), center=(0.72, -0.55, 5.05), rot_deg=(0.0, 0.0, -12.0), mat_idx=1)

    mb.bm.verts.ensure_lookup_table()
    min_z = min(v.co.z for v in mb.bm.verts)
    for v in mb.bm.verts:
        v.co.z -= min_z

    totem = mb.build_object("Stone_Totem", collection, sharp_angle_deg=35.0)
    return [totem]


def build_ruin_pillar(collection: bpy.types.Collection) -> list[bpy.types.Object]:
    """Crumbled mossy temple column with carved base and hanging vine blocks."""
    mat_stone = make_pbr_material("M_Pillar_Stone", 0x696D61, roughness=0.86)
    mat_moss = make_pbr_material("M_Pillar_Moss", 0x358643, roughness=0.76)

    mb = MeshBuilder([mat_stone, mat_moss])

    # Carved square plinth + chamfered base collar
    mb.add_box((2.15, 2.15, 0.62), center=(0.0, 0.0, 0.31), mat_idx=0, bevel=0.04)
    mb.add_cylinder(0.88, 0.72, 0.52, segments=8, center=(0.0, 0.0, 0.85), mat_idx=0)
    # Main octagonal stacked drums (slightly offset weathered drums!)
    mb.add_cylinder(0.68, 0.66, 1.7, segments=8, center=(0.0, 0.0, 1.92), rot_deg=(0.0, 0.0, 12.0), mat_idx=0)
    mb.add_cylinder(0.66, 0.63, 1.6, segments=8, center=(0.04, -0.03, 3.5), rot_deg=(1.5, -1.8, 22.0), mat_idx=0)
    # Crumbled tilted upper drum & capital fragment
    mb.add_cylinder(0.63, 0.54, 1.15, segments=8, center=(-0.06, 0.05, 4.78), rot_deg=(-5.0, 6.5, 8.0), mat_idx=0)
    mb.add_box((1.15, 1.05, 0.42), center=(-0.1, 0.08, 5.42), rot_deg=(-6.0, 8.0, 18.0), mat_idx=0, bevel=0.03)

    # Moss crown + hanging vine drape touching column side solidly
    mb.add_icosphere(0.75, subdivisions=1, scale=(1.15, 1.05, 0.55), center=(-0.05, 0.05, 5.68), mat_idx=1)
    mb.add_box((0.46, 0.52, 2.45), center=(0.55, 0.25, 3.45), rot_deg=(2.0, -3.0, 15.0), mat_idx=1)
    mb.add_box((0.55, 0.45, 1.45), center=(-0.58, -0.22, 1.75), rot_deg=(0.0, 0.0, -10.0), mat_idx=1)

    mb.bm.verts.ensure_lookup_table()
    min_z = min(v.co.z for v in mb.bm.verts)
    for v in mb.bm.verts:
        v.co.z -= min_z

    pillar = mb.build_object("Ruin_Pillar", collection, sharp_angle_deg=38.0)
    return [pillar]


def build_giant_fern_cluster(collection: bpy.types.Collection) -> list[bpy.types.Object]:
    """Stylized tropical fern & broadleaf undergrowth cluster for dense low-cost instancing."""
    mat_fern_deep = make_pbr_material("M_Fern_Deep", 0x1D6834, roughness=0.72)
    mat_fern_lime = make_pbr_material("M_Fern_Lime", 0x4CB944, roughness=0.66)

    mb = MeshBuilder([mat_fern_deep, mat_fern_lime])

    # Central root tuft anchoring all fronds so there are zero detached islands
    mb.add_icosphere(0.55, subdivisions=1, scale=(1.25, 1.25, 0.72), center=(0.0, 0.0, 0.32), mat_idx=0)

    # 9 radial arching stylized broadleaf fronds (diamond/kite segments via tapered boxes)
    for i in range(9):
        ang = (i / 9.0) * math.tau + (0.18 if i % 2 else 0.0)
        outer_tier = i < 6
        pitch_deg = 24.0 if outer_tier else 48.0
        length = 2.05 if outer_tier else 1.45
        width = 0.72 if outer_tier else 0.56
        mat_idx = 0 if i % 2 == 0 else 1

        # Build arched blade in 2 connected overlapping tapered segments along local direction
        dir_xy = Vector((math.cos(ang), math.sin(ang), 0.0))
        rad_deg = math.degrees(ang)
        c1 = dir_xy * (length * 0.28) + Vector((0.0, 0.0, 0.35 + length * 0.16))
        mb.add_tapered_box(
            (0.24, 0.09),
            (width, 0.07),
            length * 0.56,
            center=tuple(c1),
            rot_deg=(pitch_deg, 0.0, rad_deg - 90.0),
            mat_idx=mat_idx,
        )
        c2 = dir_xy * (length * 0.72) + Vector((0.0, 0.0, 0.35 + length * (0.28 if outer_tier else 0.42)))
        mb.add_tapered_box(
            (width * 0.96, 0.07),
            (0.08, 0.04),
            length * 0.54,
            center=tuple(c2),
            rot_deg=(pitch_deg - 28.0, 0.0, rad_deg - 90.0),
            mat_idx=mat_idx,
        )

    mb.bm.verts.ensure_lookup_table()
    min_z = min(v.co.z for v in mb.bm.verts)
    for v in mb.bm.verts:
        v.co.z -= min_z

    fern = mb.build_object("Giant_Fern_Cluster", collection, flat_shading=True)
    return [fern]


def build_start_gantry_jungle(collection: bpy.types.Collection) -> list[bpy.types.Object]:
    """Ancient carved stone & timber temple gantry spanning 18m road with banners & 3 light pods."""
    mat_stone = make_pbr_material("M_JungleGantry_Stone", 0x4F564D, roughness=0.86)
    mat_timber = make_pbr_material("M_JungleGantry_Timber", 0x5C3D24, roughness=0.78)
    mat_jade = make_pbr_material("M_JungleGantry_Jade", 0x10B981, roughness=0.45)
    mat_gold = make_pbr_material("M_JungleGantry_Gold", 0xFBBF24, metallic=0.25, roughness=0.38)
    mat_lamp = make_pbr_material(
        "M_JungleGantry_Lamp",
        0x34D399,
        roughness=0.2,
        emission_hex=0x34D399,
        emission_strength=2.6,
    )

    mb = MeshBuilder([mat_stone, mat_timber, mat_jade, mat_gold, mat_lamp])

    span_x = 11.4  # Inner faces at |x| >= 10.3m over 18m track
    for side in (-1.0, 1.0):
        px = side * span_x
        # Carved temple plinth + tapered stone tower + mossy cap
        mb.add_box((2.2, 2.4, 1.0), center=(px, 0.0, 0.5), mat_idx=0, bevel=0.05)
        mb.add_tapered_box((1.75, 6.4), (1.4, 6.4), 1.85, center=(px, 0.0, 4.1), mat_idx=0, bevel=0.04)
        mb.add_box((2.35, 2.35, 0.65), center=(px, 0.0, 7.55), mat_idx=0, bevel=0.04)
        # Carved jungle vine wrap & corner diagonal timber brace
        mb.add_box((0.55, 2.0, 3.6), center=(px - side * 0.72, 0.0, 3.8), mat_idx=2)
        mb.add_strut((px - side * 0.65, 0.0, 5.2), (px - side * 2.5, 0.0, 6.95), radius=0.22, segments=6, mat_idx=1)

    # Heavy weathered timber & stone overhead arch bridge (underside >= 6.1m)
    mb.add_box((23.8, 1.65, 0.72), center=(0.0, 0.0, 6.85), mat_idx=1, bevel=0.04)
    mb.add_box((24.6, 1.85, 0.78), center=(0.0, 0.0, 7.55), mat_idx=0, bevel=0.04)
    mb.add_box((12.0, 1.45, 0.65), center=(0.0, 0.0, 8.22), mat_idx=2, bevel=0.03)

    # Jade / Gold temple checkered banner blocks along the crossbeam (11 segments, staggered depth avoids Z-fighting)
    banner_w = 19.6
    segs = 11
    cw = banner_w / segs
    for i in range(segs):
        cx = -banner_w * 0.5 + cw * (i + 0.5)
        mb.add_box((cw * 0.94, 0.52, 1.15), center=(cx, 0.92, 6.95), mat_idx=2 if i % 2 == 0 else 3)
        mb.add_box((cw * 0.94, 0.52, 1.15), center=(cx, -0.92, 6.95), mat_idx=2 if i % 2 == 0 else 3)

    # 3 Overhead carved temple start-light pods
    for lx in (-2.4, 0.0, 2.4):
        mb.add_box((0.86, 0.84, 0.86), center=(lx, 0.0, 5.95), mat_idx=0, bevel=0.04)
        mb.add_cylinder(0.24, 0.24, 0.92, segments=10, center=(lx, 0.0, 5.95), rot_deg=(90.0, 0.0, 0.0), mat_idx=4)

    mb.bm.verts.ensure_lookup_table()
    min_z = min(v.co.z for v in mb.bm.verts)
    for v in mb.bm.verts:
        v.co.z -= min_z

    gantry = mb.build_object("Start_Gantry_Jungle", collection, sharp_angle_deg=38.0)
    return [gantry]


def build_temple_brazier(collection: bpy.types.Collection) -> list[bpy.types.Object]:
    """Carved stone pedestal fire brazier with bronze basin & glowing amber flame core."""
    mat_basalt = make_pbr_material("M_Brazier_Basalt", 0x3A423D, roughness=0.88)
    mat_bronze = make_pbr_material("M_Brazier_Bronze", 0x9C6B32, metallic=0.65, roughness=0.38)
    mat_flame = make_pbr_material(
        "M_Brazier_Flame",
        0xFF8C1A,
        roughness=0.25,
        emission_hex=0xFF6B00,
        emission_strength=3.6,
    )

    mb = MeshBuilder([mat_basalt, mat_bronze, mat_flame])
    mb.add_box((1.35, 1.35, 0.42), center=(0.0, 0.0, 0.21), mat_idx=0, bevel=0.04)
    mb.add_cylinder(0.45, 0.34, 1.05, segments=6, center=(0.0, 0.0, 0.9), mat_idx=0)
    mb.add_cylinder(0.42, 0.78, 0.52, segments=8, center=(0.0, 0.0, 1.62), mat_idx=1)
    # Emissive geometric fire tongue & inner ember bed overlapping bowl center
    mb.add_cylinder(0.54, 0.08, 0.95, segments=6, center=(0.0, 0.0, 2.08), mat_idx=2)
    mb.add_cylinder(0.32, 0.05, 0.78, segments=5, center=(0.14, 0.08, 2.18), rot_deg=(8.0, -10.0, 22.0), mat_idx=2)

    mb.bm.verts.ensure_lookup_table()
    min_z = min(v.co.z for v in mb.bm.verts)
    for v in mb.bm.verts:
        v.co.z -= min_z

    brazier = mb.build_object("Temple_Brazier", collection, sharp_angle_deg=38.0)
    return [brazier]


def build_temple_ziggurat(collection: bpy.types.Collection) -> list[bpy.types.Object]:
    """Monumental 5-tier stepped ancient jungle temple ziggurat with carved stairways & jade beacon."""
    mat_basalt = make_pbr_material("M_Ziggurat_Basalt", 0x38413C, roughness=0.90)
    mat_sandstone = make_pbr_material("M_Ziggurat_Stone", 0x6A6653, roughness=0.84)
    mat_moss = make_pbr_material("M_Ziggurat_Moss", 0x2B723A, roughness=0.78)
    mat_jade = make_pbr_material(
        "M_Ziggurat_Beacon",
        0x34D399,
        roughness=0.22,
        emission_hex=0x10B981,
        emission_strength=3.2,
    )

    mb = MeshBuilder([mat_basalt, mat_sandstone, mat_moss, mat_jade])

    # 5 concentric stepped pyramid terraces climbing cleanly from Z = 0 to Z = 22.5m
    tiers = [
        (36.0, 4.5, 2.25, 0),
        (29.0, 4.2, 6.45, 1),
        (22.5, 4.2, 10.5, 0),
        (16.2, 4.2, 14.55, 1),
        (10.5, 3.8, 18.4, 0),
    ]
    for width, height, cz, m_idx in tiers:
        mb.add_box((width, width, height), center=(0.0, 0.0, cz), mat_idx=m_idx, bevel=0.14)

    # Grand ceremonial sloped staircase spines on 4 faces (rising from outer base to upper altar)
    for rot_z in (0.0, 90.0, 180.0, 270.0):
        rad = math.radians(rot_z)
        dir_x, dir_y = math.sin(rad), -math.cos(rad)
        for step in range(4):
            d = 14.5 - step * 3.1
            sz = 2.6 + step * 4.1
            mb.add_box(
                (5.2, 4.2, 4.0),
                center=(dir_x * d, dir_y * d, sz),
                rot_deg=(0.0, 0.0, rot_z),
                mat_idx=1 if step % 2 == 0 else 0,
                bevel=0.06,
            )

    # Lush moss terrace overgrowth patches intersecting terrace steps
    moss_patches = [
        (-13.5, 13.0, 4.5, 6.2, 5.4, 0.65),
        (11.0, -10.5, 8.6, 5.5, 4.8, 0.65),
        (-8.2, -7.8, 12.6, 4.6, 4.2, 0.65),
        (6.4, 6.2, 16.7, 3.8, 3.6, 0.65),
    ]
    for mx, my, mz, sx, sy, sz in moss_patches:
        mb.add_box((sx, sy, sz), center=(mx, my, mz), mat_idx=2)

    # Upper sanctuary shrine & glowing jade-gold beacon obelisk atop apex
    mb.add_box((7.2, 7.2, 3.2), center=(0.0, 0.0, 21.8), mat_idx=0, bevel=0.08)
    mb.add_box((4.4, 4.4, 1.4), center=(0.0, 0.0, 24.0), mat_idx=1, bevel=0.06)
    mb.add_cylinder(1.85, 0.35, 5.2, segments=4, center=(0.0, 0.0, 27.1), rot_deg=(0.0, 0.0, 45.0), mat_idx=3)

    mb.bm.verts.ensure_lookup_table()
    min_z = min(v.co.z for v in mb.bm.verts)
    for v in mb.bm.verts:
        v.co.z -= min_z

    zig = mb.build_object("Temple_Ziggurat", collection, sharp_angle_deg=36.0)
    return [zig]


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

    world = bpy.data.worlds.new(f"JunglePropWorld_{prop_id}")
    sc.world = world
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.042, 0.068, 0.052, 1.0)
        bg.inputs["Strength"].default_value = 0.85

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

    add_light("Key", 290.0 * (radius / 1.5) ** 2, (1.0, 0.95, 0.84), center + Vector((radius * 1.8, -radius * 1.8, radius * 1.6)), radius * 1.5)
    add_light("Fill", 130.0 * (radius / 1.5) ** 2, (0.70, 0.96, 0.85), center + Vector((-radius * 2.0, -radius * 1.2, radius * 1.0)), radius * 2.0)

    cam_data = bpy.data.cameras.new(f"Cam_{prop_id}")
    cam_data.lens = 45.0
    cam = bpy.data.objects.new(f"Cam_{prop_id}", cam_data)
    view_dir = Vector((0.85, -1.25, 0.48)).normalized()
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
    sheet[:] = imgs[0][0, 0]
    for idx, a in enumerate(imgs):
        rr = rows - 1 - (idx // cols)
        cc = idx % cols
        sheet[rr * res_y : (rr + 1) * res_y, cc * res_x : (cc + 1) * res_x] = a

    out_img = bpy.data.images.new("JunglePropsPreview3x2", cols * res_x, rows * res_y, alpha=True)
    out_img.pixels.foreach_set(sheet.ravel())
    out_img.filepath_raw = str(out_path)
    out_img.file_format = "PNG"
    out_img.save()
    bpy.data.images.remove(out_img)


def main() -> None:
    OUT_BLEND_DIR.mkdir(parents=True, exist_ok=True)
    OUT_GLB_DIR.mkdir(parents=True, exist_ok=True)

    builders = [
        ("temple_arch", build_temple_arch),
        ("jungle_tree", build_jungle_tree),
        ("stone_totem", build_stone_totem),
        ("ruin_pillar", build_ruin_pillar),
        ("giant_fern_cluster", build_giant_fern_cluster),
        ("start_gantry_jungle", build_start_gantry_jungle),
        ("temple_brazier", build_temple_brazier),
        ("temple_ziggurat", build_temple_ziggurat),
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

        if prop_id == "temple_arch":
            if extra_metrics["inner_clear_span_m"] < 25.0:
                raise RuntimeError(f"Temple arch span too narrow: {extra_metrics}")
            if extra_metrics["inner_ceiling_height_m"] < 12.0:
                raise RuntimeError(f"Temple arch ceiling too low: {extra_metrics}")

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
        cell_png = OUT_BLEND_DIR / f"_jungle_{prop_id}.png"
        render_eevee_prop(prop_id, mesh_objs, cell_png)
        cell_paths.append(cell_png)

    bpy.ops.wm.read_factory_settings(use_empty=True)
    preview_path = OUT_BLEND_DIR / "jungle_props_preview.png"
    compose_props_sheet(cell_paths, preview_path)
    for cp in cell_paths:
        if cp.exists():
            cp.unlink()

    print("@@JSON@@" + json.dumps({"ok": True, "preview": str(preview_path), "props": report}, indent=2))


if __name__ == "__main__":
    main()
