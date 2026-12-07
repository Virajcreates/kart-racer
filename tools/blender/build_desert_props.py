"""Deterministic Blender 5.3 builder, QA validator, and GLB exporter for 6 desert props.

Builds and exports to public/assets/props/:
1. sandstone_arch.glb         (Towering red-rock natural arch: >=25m inner span, >=12m inner ceiling)
2. desert_mesa.glb            (Layered terracotta/ochre flat-top canyon mesa / butte)
3. saguaro_cactus.glb         (Multi-arm stylized saguaro cactus with desert flower tips)
4. desert_palm.glb            (Curved segmented oasis date palm + emerald frond crown)
5. desert_boulder_cluster.glb (Faceted red-sandstone boulder cluster)
6. start_gantry_desert.glb    (Weathered timber & rally-steel truss + terracotta/gold banners + 3 light pods)

Constraints:
- Each GLB < 120 KB, < 1,500 tris, bottom-center origin (Z = 0), no Draco dependency
- Passes blender-asset-qa (profile="game") with zero errors
- Renders 3x2 studio EEVEE contact sheet to tools/blender/out/desert_props_preview.png

Usage:
  "C:/Program Files/Blender Foundation/Blender 5.3/blender.exe" -b --factory-startup --python-exit-code 1 -P tools/blender/build_desert_props.py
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

    def add_swept_tube(
        self,
        points: list[tuple[Vector, float, float]],
        ring_segs: int = 6,
        mat_idx: int = 0,
    ) -> None:
        """Closed-manifold swept tube with per-station (center, rx, ry_depth)."""
        rings: list[list[bmesh.types.BMVert]] = []
        n = len(points)
        for idx, (pos, rx, ry) in enumerate(points):
            if idx == 0:
                tan = (points[1][0] - pos).normalized()
            elif idx == n - 1:
                tan = (pos - points[idx - 1][0]).normalized()
            else:
                tan = (points[idx + 1][0] - points[idx - 1][0]).normalized()

            # Build frame around Y (road forward axis) so arch cross-section lies cleanly in XZ + Y
            forward_y = Vector((0.0, 1.0, 0.0))
            in_plane = tan.cross(forward_y)
            if in_plane.length < 1e-4:
                in_plane = Vector((1.0, 0.0, 0.0))
            in_plane.normalize()

            ring: list[bmesh.types.BMVert] = []
            for j in range(ring_segs):
                ang = (j / ring_segs) * math.tau
                ca, sa = math.cos(ang), math.sin(ang)
                world_pt = pos + in_plane * (ca * rx) + forward_y * (sa * ry)
                ring.append(self.bm.verts.new(world_pt))
            rings.append(ring)

        faces: list[bmesh.types.BMFace] = []
        for idx in range(n - 1):
            r0 = rings[idx]
            r1 = rings[idx + 1]
            for j in range(ring_segs):
                jn = (j + 1) % ring_segs
                faces.append(self.bm.faces.new([r0[j], r1[j], r1[jn], r0[jn]]))

        # Cap start & end rings cleanly
        faces.append(self.bm.faces.new(list(reversed(rings[0]))))
        faces.append(self.bm.faces.new(rings[-1]))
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
# 6 Desert Prop Builders
# ---------------------------------------------------------------------------

def build_sandstone_arch(collection: bpy.types.Collection) -> tuple[list[bpy.types.Object], dict]:
    """Natural red-rock sandstone arch spanning over 18m road.
    Requirements: inner clear span >= 25.0 m, inner ceiling height >= 12.0 m.
    """
    mat_terracotta = make_pbr_material("M_Arch_Terracotta", 0xB84A2E, roughness=0.90)
    mat_ochre = make_pbr_material("M_Arch_Ochre", 0xD97742, roughness=0.86)
    mat_cap = make_pbr_material("M_Arch_Cap", 0xE7A15E, roughness=0.82)

    mb = MeshBuilder([mat_terracotta, mat_ochre, mat_cap])

    # Swept main rock arch across X from -16.8m to +16.8m, crown center Z=16.8m
    # With radius rx <= 2.4m at legs and rx <= 1.8m at crown:
    # Inner leg faces sit at |x| >= 13.4m (clear span >= 26.8m!)
    # Lowest underside across |x| <= 12.0m is >= 12.8m!
    stations: list[tuple[Vector, float, float]] = []
    num_pts = 19
    for i in range(num_pts):
        u = i / (num_pts - 1)
        theta = math.pi * (1.0 - u)  # pi (left) -> 0 (right)
        cx = math.cos(theta) * 18.0
        cz = math.sin(theta) * 17.8 - 0.6
        if i == 0 or i == num_pts - 1:
            cz = -0.35  # bury ends slightly, then normalize min_z to 0
        # Slight organic wobble on crown/shoulders without encroaching inner clearance
        wobble_x = math.sin(u * math.tau * 2.0) * 0.35
        wobble_z = math.cos(u * math.tau * 1.5) * 0.25 if 0.15 < u < 0.85 else 0.0
        # Thicker at base, sculpted sandstone waist, chunky crown
        thickness = 2.6 - 0.75 * math.sin(theta) + 0.35 * math.cos(theta * 2.0)
        depth_y = 3.2 - 0.65 * math.sin(theta)
        stations.append((Vector((cx + wobble_x, 0.0, cz + wobble_z)), thickness, depth_y))

    mb.add_swept_tube(stations, ring_segs=7, mat_idx=0)

    # Stepped sandstone buttress strata overlapping each foot (well outside |x|=13.5m)
    for side in (-1.0, 1.0):
        bx = side * 17.9
        mb.add_cylinder(4.2, 3.6, 3.2, segments=8, center=(bx, 0.0, 1.5), rot_deg=(0.0, 0.0, 15.0 * side), mat_idx=0)
        mb.add_cylinder(3.4, 2.7, 2.8, segments=7, center=(bx - side * 0.4, 0.25, 4.1), rot_deg=(0.0, 0.0, -12.0 * side), mat_idx=1)
        mb.add_cylinder(2.6, 2.0, 2.4, segments=7, center=(bx - side * 0.9, -0.2, 6.2), rot_deg=(0.0, 0.0, 18.0 * side), mat_idx=2)

    # Caprock crown strata crest along top of arch (z >= 16.5m)
    mb.add_box((9.2, 3.8, 1.65), center=(0.0, 0.0, 18.6), rot_deg=(0.0, 2.5, 0.0), mat_idx=1)
    mb.add_box((5.4, 3.2, 1.15), center=(-1.4, 0.1, 19.7), rot_deg=(0.0, -3.0, 0.0), mat_idx=2)

    mb.bm.verts.ensure_lookup_table()
    min_z = min(v.co.z for v in mb.bm.verts)
    for v in mb.bm.verts:
        v.co.z -= min_z

    # Measure exact inner road clearance:
    # 1) Inner horizontal clear span near road height (z between 0.5m and 6.5m)
    low_left_x = max(v.co.x for v in mb.bm.verts if v.co.x < 0.0 and 0.5 <= v.co.z <= 6.5)
    low_right_x = min(v.co.x for v in mb.bm.verts if v.co.x > 0.0 and 0.5 <= v.co.z <= 6.5)
    inner_clear_span = low_right_x - low_left_x

    # 2) Minimum ceiling height over the 18m road corridor (|x| <= 9.5m, above road z > 4.0m)
    overhead_zs = [v.co.z for v in mb.bm.verts if abs(v.co.x) <= 9.5 and v.co.z > 4.0]
    inner_ceiling_h = min(overhead_zs) if overhead_zs else 0.0

    arch = mb.build_object("Sandstone_Arch", collection, flat_shading=True)
    return [arch], {
        "inner_clear_span_m": round(inner_clear_span, 2),
        "inner_ceiling_height_m": round(inner_ceiling_h, 2),
    }


def build_desert_mesa(collection: bpy.types.Collection) -> list[bpy.types.Object]:
    """Layered terracotta/ochre flat-top canyon mesa / butte formation (bottom Z=0)."""
    mat_base = make_pbr_material("M_Mesa_Base", 0xA8412A, roughness=0.92)
    mat_mid = make_pbr_material("M_Mesa_Mid", 0xD26A38, roughness=0.88)
    mat_cap = make_pbr_material("M_Mesa_Cap", 0xE69E5A, roughness=0.84)

    mb = MeshBuilder([mat_base, mat_mid, mat_cap])

    # Talus skirt base (Z = 0 .. 3.4)
    mb.add_cylinder(7.4, 5.2, 3.4, segments=9, center=(0.0, 0.0, 1.7), rot_deg=(0.0, 0.0, 12.0), mat_idx=0)
    # Main mid-cliff escarpment (Z = 2.8 .. 6.8)
    mb.add_cylinder(5.0, 4.1, 4.0, segments=8, center=(0.35, -0.25, 4.8), rot_deg=(0.0, 0.0, 28.0), mat_idx=1)
    # Secondary lower flanking buttress
    mb.add_cylinder(3.9, 2.7, 3.6, segments=7, center=(-3.1, 1.4, 2.3), rot_deg=(0.0, 0.0, -18.0), mat_idx=0)
    # Upper caprock slab (Z = 6.2 .. 8.8, flat top plateau)
    mb.add_cylinder(4.2, 3.7, 2.6, segments=8, center=(0.45, -0.30, 7.5), rot_deg=(0.0, 0.0, 44.0), mat_idx=2)
    # Top small spire terrace
    mb.add_cylinder(2.1, 1.8, 1.4, segments=7, center=(-0.6, 0.35, 9.1), rot_deg=(0.0, 0.0, 10.0), mat_idx=1)

    mb.bm.verts.ensure_lookup_table()
    min_z = min(v.co.z for v in mb.bm.verts)
    for v in mb.bm.verts:
        v.co.z -= min_z

    mesa = mb.build_object("Desert_Mesa", collection, flat_shading=True)
    return [mesa]


def build_saguaro_cactus(collection: bpy.types.Collection) -> list[bpy.types.Object]:
    """Stylized multi-arm saguaro cactus with tiny desert flower tips (bottom Z=0)."""
    mat_cactus = make_pbr_material("M_Saguaro_Green", 0x2F8545, roughness=0.72)
    mat_flower = make_pbr_material("M_Saguaro_Flower", 0xF43F5E, roughness=0.45)

    mb = MeshBuilder([mat_cactus, mat_flower])

    # Main ribbed column (Z = 0 .. 4.35)
    mb.add_cylinder(0.42, 0.36, 4.20, segments=8, center=(0.0, 0.0, 2.10), mat_idx=0)
    mb.add_icosphere(0.36, subdivisions=1, scale=(1.0, 1.0, 0.85), center=(0.0, 0.0, 4.12), mat_idx=0)

    # Right arm (base at Z=1.85, elbow out +X, rises to Z=3.65)
    mb.add_cylinder(0.24, 0.25, 0.96, segments=7, center=(0.56, 0.0, 1.90), rot_deg=(0.0, 82.0, 0.0), mat_idx=0)
    mb.add_icosphere(0.27, subdivisions=1, center=(0.98, 0.0, 1.96), mat_idx=0)
    mb.add_cylinder(0.25, 0.22, 1.68, segments=7, center=(1.00, 0.0, 2.82), rot_deg=(0.0, 0.0, 18.0), mat_idx=0)
    mb.add_icosphere(0.23, subdivisions=1, center=(1.00, 0.0, 3.60), mat_idx=0)

    # Left arm (base at Z=2.35, elbow out -X, rises to Z=3.95)
    mb.add_cylinder(0.22, 0.23, 0.86, segments=7, center=(-0.50, 0.05, 2.40), rot_deg=(0.0, -80.0, 0.0), mat_idx=0)
    mb.add_icosphere(0.25, subdivisions=1, center=(-0.88, 0.05, 2.46), mat_idx=0)
    mb.add_cylinder(0.23, 0.20, 1.48, segments=7, center=(-0.90, 0.05, 3.22), rot_deg=(0.0, 0.0, 22.0), mat_idx=0)
    mb.add_icosphere(0.21, subdivisions=1, center=(-0.90, 0.05, 3.90), mat_idx=0)

    # Tiny desert blossoms on crown & arm tips (peeking cleanly above cap domes)
    for fx, fy, fz in ((0.0, 0.0, 4.46), (1.00, 0.0, 3.84), (-0.90, 0.05, 4.12)):
        mb.add_cylinder(0.10, 0.19, 0.22, segments=6, center=(fx, fy, fz), rot_deg=(0.0, 0.0, 15.0), mat_idx=1)

    mb.bm.verts.ensure_lookup_table()
    min_z = min(v.co.z for v in mb.bm.verts)
    for v in mb.bm.verts:
        v.co.z -= min_z

    cactus = mb.build_object("Saguaro_Cactus", collection, sharp_angle_deg=42.0)
    return [cactus]


def build_desert_palm(collection: bpy.types.Collection) -> list[bpy.types.Object]:
    """Stylized oasis date palm with curved segmented trunk and emerald frond crown (2 mesh parts)."""
    mat_trunk = make_pbr_material("M_Palm_Trunk", 0x7C4D2B, roughness=0.88)
    mat_frond = make_pbr_material("M_Palm_Frond", 0x1E8F4E, roughness=0.62)
    mat_dates = make_pbr_material("M_Palm_Dates", 0xD97706, roughness=0.55)

    # 1. Curved segmented trunk
    mb_trunk = MeshBuilder([mat_trunk])
    segs = 7
    cur_pos = Vector((0.0, 0.0, 0.0))
    for i in range(segs):
        frac = i / segs
        r1 = 0.44 - frac * 0.18
        r2 = 0.40 - frac * 0.18
        seg_h = 0.96
        tilt_y = 6.0 + frac * 14.0
        tilt_x = 3.0 * math.sin(frac * math.pi)
        rot = Euler((math.radians(tilt_x), math.radians(tilt_y), 0.0), "XYZ").to_matrix()
        axis = rot @ Vector((0.0, 0.0, 1.0))
        center = cur_pos + axis * (seg_h * 0.46)
        mb_trunk.add_cylinder(
            r1,
            r2,
            seg_h,
            segments=7,
            center=(center.x, center.y, center.z),
            rot_deg=(tilt_x, tilt_y, i * 18.0),
            mat_idx=0,
        )
        cur_pos = cur_pos + axis * (seg_h * 0.86)

    mb_trunk.bm.verts.ensure_lookup_table()
    trunk_min_z = min(v.co.z for v in mb_trunk.bm.verts)
    for v in mb_trunk.bm.verts:
        v.co.z -= trunk_min_z
    cur_pos.z -= trunk_min_z

    trunk = mb_trunk.build_object("Palm_Trunk", collection, sharp_angle_deg=40.0)

    # 2. Crown hub + date clusters + 7 radiating drooping frond blades
    mb_crown = MeshBuilder([mat_frond, mat_dates])
    crown_center = cur_pos + Vector((0.0, 0.0, 0.08))
    mb_crown.add_icosphere(0.36, subdivisions=1, center=tuple(crown_center), mat_idx=0)

    # Amber date clusters tucked beneath fronds
    for k in range(3):
        ang = math.radians(k * 120.0 + 20.0)
        dx = crown_center.x + math.cos(ang) * 0.30
        dy = crown_center.y + math.sin(ang) * 0.30
        mb_crown.add_icosphere(0.18, subdivisions=1, scale=(0.85, 0.85, 1.25), center=(dx, dy, crown_center.z - 0.25), mat_idx=1)

    # 7 radiating drooping frond blades + 3 upper crown fronds
    frond_specs = [
        (0.0, 26.0, 2.75, 0.92),
        (51.4, 30.0, 2.65, 0.88),
        (102.8, 24.0, 2.80, 0.92),
        (154.2, 32.0, 2.60, 0.86),
        (205.6, 27.0, 2.75, 0.90),
        (257.0, 31.0, 2.65, 0.88),
        (308.4, 25.0, 2.75, 0.92),
        (25.0, -8.0, 2.05, 0.72),
        (145.0, -10.0, 2.05, 0.72),
        (265.0, -7.0, 2.05, 0.72),
    ]
    for yaw_deg, pitch_deg, length, width in frond_specs:
        rad_y = math.radians(yaw_deg)
        rot_m = Euler((0.0, 0.0, rad_y), "XYZ").to_matrix() @ Euler((math.radians(pitch_deg), 0.0, 0.0), "XYZ").to_matrix()
        # Offset blade center outward along +Y in rotated frame so base embeds cleanly in crown hub
        local_dir = rot_m @ Vector((0.0, 1.0, 0.0))
        blade_pos = crown_center + local_dir * (length * 0.46)
        eul = rot_m.to_euler("XYZ")
        mb_crown.add_tapered_box(
            (width, 0.10),
            (0.08, 0.05),
            length,
            center=(blade_pos.x, blade_pos.y, blade_pos.z),
            rot_deg=(math.degrees(eul.x), math.degrees(eul.y), math.degrees(eul.z)),
            mat_idx=0,
        )

    crown = mb_crown.build_object("Palm_Crown", collection, flat_shading=True)
    return [trunk, crown]


def build_desert_boulder_cluster(collection: bpy.types.Collection) -> list[bpy.types.Object]:
    """Faceted red-sandstone boulder cluster & rock outcrops (bottom Z=0)."""
    mat_rock_a = make_pbr_material("M_Boulder_Terracotta", 0xB84A2E, roughness=0.90)
    mat_rock_b = make_pbr_material("M_Boulder_Ochre", 0xD98245, roughness=0.86)

    mb = MeshBuilder([mat_rock_a, mat_rock_b])
    boulders = [
        (1.25, (1.15, 0.95, 0.85), (0.0, 0.0, 0.72), (6.0, -8.0, 15.0), 0, 0.22, 3),
        (0.95, (1.10, 0.88, 0.78), (1.05, 0.45, 0.55), (-12.0, 14.0, 40.0), 1, 0.18, 9),
        (0.82, (0.95, 1.05, 0.74), (-0.95, -0.35, 0.48), (10.0, 8.0, -25.0), 0, 0.16, 17),
        (0.62, (0.92, 0.85, 0.65), (0.25, -0.85, 0.36), (-8.0, -12.0, 70.0), 1, 0.12, 23),
    ]
    for rad, sc, pos, rot, m_idx, jit, seed in boulders:
        mb.add_icosphere(
            rad,
            subdivisions=2,
            scale=sc,
            center=pos,
            rot_deg=rot,
            mat_idx=m_idx,
            jitter_amp=jit,
            seed=seed,
        )

    mb.bm.verts.ensure_lookup_table()
    min_z = min(v.co.z for v in mb.bm.verts)
    for v in mb.bm.verts:
        v.co.z -= min_z

    cluster = mb.build_object("Desert_Boulder_Cluster", collection, flat_shading=True)
    return [cluster]


def build_start_gantry_desert(collection: bpy.types.Collection) -> list[bpy.types.Object]:
    """Weathered timber & desert-rally steel start/finish truss arch with 3 glowing light pods."""
    mat_timber = make_pbr_material("M_Desert_Timber", 0x6D4528, metallic=0.0, roughness=0.84)
    mat_steel = make_pbr_material("M_Desert_Steel", 0x334155, metallic=0.52, roughness=0.45)
    mat_gold = make_pbr_material("M_Desert_Gold", 0xF59E0B, metallic=0.25, roughness=0.36, coat_weight=0.25)
    mat_terra = make_pbr_material("M_Desert_Terra", 0xDC4E28, metallic=0.10, roughness=0.48)
    mat_lights = make_pbr_material(
        "M_Desert_Lights",
        0xFBBF24,
        metallic=0.1,
        roughness=0.2,
        emission_hex=0xFF8C1A,
        emission_strength=1.9,
    )

    mb = MeshBuilder([mat_timber, mat_steel, mat_gold, mat_terra, mat_lights])

    half_span = 10.10
    # Left & right weathered timber + steel anchor towers (Z = 0 .. 7.5)
    for side in (-1.0, 1.0):
        px = side * half_span
        mb.add_box((1.45, 1.45, 0.65), center=(px, 0.0, 0.325), mat_idx=1, bevel=0.03)
        mb.add_box((1.00, 1.00, 6.85), center=(px, 0.0, 3.95), mat_idx=0, bevel=0.03)
        for cz in (1.7, 4.1, 6.4):
            mb.add_box((1.18, 1.18, 0.25), center=(px, 0.0, cz), mat_idx=1, bevel=0.02)

    # Diagonal rally steel side braces
    for side in (-1.0, 1.0):
        px = side * half_span
        mb.add_strut((px, 0.0, 4.4), (px - side * 1.8, 0.0, 6.1), 0.14, segments=6, mat_idx=1)

    # Overhead truss span
    mb.add_box((21.6, 0.82, 0.36), center=(0.0, 0.0, 6.05), mat_idx=1, bevel=0.02)
    mb.add_box((21.8, 0.94, 0.44), center=(0.0, 0.0, 7.45), mat_idx=0, bevel=0.02)
    for seg in range(-4, 5):
        x0 = seg * 2.1
        x1 = (seg + 1) * 2.1 if seg % 2 == 0 else (seg - 1) * 2.1
        mb.add_strut((x0, 0.0, 6.10), (x1, 0.0, 7.40), 0.11, segments=6, mat_idx=1)

    # Checkered terracotta & gold desert rally banner blocks across top beam
    for k in range(7):
        bx = (k - 3) * 1.95
        mb.add_box((1.88, 1.02, 1.05), center=(bx, 0.0, 6.75), mat_idx=2 if k % 2 == 0 else 3, bevel=0.02)

    # 3 Race-start light pods suspended under gantry center
    for lx in (-2.2, 0.0, 2.2):
        mb.add_box((0.80, 0.70, 0.78), center=(lx, 0.0, 5.52), mat_idx=1, bevel=0.03)
        mb.add_cylinder(0.22, 0.22, 0.78, segments=10, center=(lx, 0.0, 5.52), rot_deg=(90.0, 0.0, 0.0), mat_idx=4)

    gantry = mb.build_object("Start_Gantry_Desert", collection, sharp_angle_deg=38.0)
    return [gantry]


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

    world = bpy.data.worlds.new(f"DesertPropWorld_{prop_id}")
    sc.world = world
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.065, 0.055, 0.048, 1.0)
        bg.inputs["Strength"].default_value = 0.8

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

    add_light("Key", 280.0 * (radius / 1.5) ** 2, (1.0, 0.94, 0.84), center + Vector((radius * 1.8, -radius * 1.8, radius * 1.6)), radius * 1.5)
    add_light("Fill", 125.0 * (radius / 1.5) ** 2, (0.76, 0.88, 1.0), center + Vector((-radius * 2.0, -radius * 1.2, radius * 1.0)), radius * 2.0)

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

    out_img = bpy.data.images.new("DesertPropsPreview3x2", cols * res_x, rows * res_y, alpha=True)
    out_img.pixels.foreach_set(sheet.ravel())
    out_img.filepath_raw = str(out_path)
    out_img.file_format = "PNG"
    out_img.save()
    bpy.data.images.remove(out_img)


def main() -> None:
    OUT_BLEND_DIR.mkdir(parents=True, exist_ok=True)
    OUT_GLB_DIR.mkdir(parents=True, exist_ok=True)

    builders = [
        ("sandstone_arch", build_sandstone_arch),
        ("desert_mesa", build_desert_mesa),
        ("saguaro_cactus", build_saguaro_cactus),
        ("desert_palm", build_desert_palm),
        ("desert_boulder_cluster", build_desert_boulder_cluster),
        ("start_gantry_desert", build_start_gantry_desert),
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

        if prop_id == "sandstone_arch":
            if extra_metrics["inner_clear_span_m"] < 25.0:
                raise RuntimeError(f"Sandstone arch span too narrow: {extra_metrics}")
            if extra_metrics["inner_ceiling_height_m"] < 12.0:
                raise RuntimeError(f"Sandstone arch ceiling too low: {extra_metrics}")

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
        cell_png = OUT_BLEND_DIR / f"_desert_{prop_id}.png"
        render_eevee_prop(prop_id, mesh_objs, cell_png)
        cell_paths.append(cell_png)

    bpy.ops.wm.read_factory_settings(use_empty=True)
    preview_path = OUT_BLEND_DIR / "desert_props_preview.png"
    compose_props_sheet(cell_paths, preview_path)
    for cp in cell_paths:
        if cp.exists():
            cp.unlink()

    print("@@JSON@@" + json.dumps({"ok": True, "preview": str(preview_path), "props": report}, indent=2))


if __name__ == "__main__":
    main()
