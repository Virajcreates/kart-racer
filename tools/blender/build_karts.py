"""Deterministic Blender 5.3 builder, QA validator, and GLB exporter for 4 arcade karts.

Builds Apex, Nova, Vex, and Aegis with:
- Grounded Z=0 contact, ~1.5m x 2.5m footprint, +Y forward (exports to Three.js -Z forward)
- Exact named hierarchy:
  Kart_Body, Driver_Root, Wheel_FL, Wheel_FR, Wheel_RL, Wheel_RR, Exhaust_L, Exhaust_R
- 2,500-5,500 tris per kart, < 450 KB uncompressed binary GLB (no Draco WASM dependency)
- blender-asset-qa validation + EEVEE 2x2 studio contact sheet at tools/blender/out/karts_preview.png

Usage:
  blender -b --factory-startup --python-exit-code 1 -P tools/blender/build_karts.py
"""

from __future__ import annotations

import json
import math
import os
import struct
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector

REPO_ROOT = Path(__file__).resolve().parents[2]
QA_SCRIPTS_DIR = REPO_ROOT / ".agents" / "skills" / "blender-asset-qa" / "scripts"
OUT_BLEND_DIR = REPO_ROOT / "tools" / "blender" / "out"
OUT_GLB_DIR = REPO_ROOT / "public" / "assets" / "karts"

if str(QA_SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(QA_SCRIPTS_DIR))

import qa_check  # noqa: E402


# ---------------------------------------------------------------------------
# Color & Material Helpers (sRGB hex -> linear RGBA for Principled BSDF)
# ---------------------------------------------------------------------------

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
    metallic: float = 0.2,
    roughness: float = 0.35,
    coat_weight: float = 0.0,
    coat_roughness: float = 0.12,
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
        bsdf.inputs["Coat Roughness"].default_value = coat_roughness
    if emission_hex is not None and emission_strength > 0.0:
        bsdf.inputs["Emission Color"].default_value = hex_rgba(emission_hex)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


# ---------------------------------------------------------------------------
# BMesh Solid Primitives & Cleanup (strictly manifold, quad/tri, UV-mapped)
# ---------------------------------------------------------------------------

class MeshBuilder:
    """Accumulates clean closed-manifold BMesh parts with material slots."""

    def __init__(self, materials: list[bpy.types.Material]) -> None:
        self.bm = bmesh.new()
        self.materials = materials

    def _finish_part(
        self,
        verts: list[bmesh.types.BMVert],
        faces: list[bmesh.types.BMFace],
        mat_idx: int,
        *,
        bevel_width: float = 0.0,
        bevel_segments: int = 1,
        bevel_angle_deg: float = 35.0,
    ) -> None:
        for f in faces:
            f.material_index = mat_idx
            f.smooth = True

        # Collect edges belonging to this newly added part
        face_set = set(faces)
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

        # Ensure all faces stay valid & quads/tris only (no n-gons)
        self.bm.faces.ensure_lookup_table()
        part_faces_now = [f for f in self.bm.faces if f.material_index == mat_idx]
        # Note: other parts may share mat_idx; check all faces globally at finalize()
        _ = face_set, part_faces_now

    def add_box(
        self,
        size: tuple[float, float, float],
        center: tuple[float, float, float] = (0.0, 0.0, 0.0),
        rot_deg: tuple[float, float, float] = (0.0, 0.0, 0.0),
        mat_idx: int = 0,
        bevel: float = 0.0,
        bevel_segments: int = 1,
    ) -> None:
        sx, sy, sz = size
        xform = (
            Matrix.Translation(center)
            @ Euler([math.radians(a) for a in rot_deg], "XYZ").to_matrix().to_4x4()
            @ Matrix.Diagonal((sx, sy, sz, 1.0))
        )
        ret = bmesh.ops.create_cube(self.bm, size=1.0, matrix=xform)
        verts = ret["verts"]
        faces = list({f for v in verts for f in v.link_faces})
        self._finish_part(
            verts,
            faces,
            mat_idx,
            bevel_width=bevel,
            bevel_segments=bevel_segments,
        )

    def add_tapered_box(
        self,
        back_size: tuple[float, float],
        front_size: tuple[float, float],
        length: float,
        center: tuple[float, float, float] = (0.0, 0.0, 0.0),
        rot_deg: tuple[float, float, float] = (0.0, 0.0, 0.0),
        z_offset_front: float = 0.0,
        x_offset_front: float = 0.0,
        mat_idx: int = 0,
        bevel: float = 0.0,
        bevel_segments: int = 1,
    ) -> None:
        """Create a 6-sided tapered prism along local Y (from -length/2 to +length/2)."""
        bw, bh = back_size[0] * 0.5, back_size[1] * 0.5
        fw, fh = front_size[0] * 0.5, front_size[1] * 0.5
        hy = length * 0.5

        pts = [
            Vector((-bw, -hy, -bh)),
            Vector((bw, -hy, -bh)),
            Vector((bw, -hy, bh)),
            Vector((-bw, -hy, bh)),
            Vector((-fw + x_offset_front, hy, -fh + z_offset_front)),
            Vector((fw + x_offset_front, hy, -fh + z_offset_front)),
            Vector((fw + x_offset_front, hy, fh + z_offset_front)),
            Vector((-fw + x_offset_front, hy, fh + z_offset_front)),
        ]
        xform = (
            Matrix.Translation(center)
            @ Euler([math.radians(a) for a in rot_deg], "XYZ").to_matrix().to_4x4()
        )
        vs = [self.bm.verts.new(xform @ p) for p in pts]
        quads = [
            (0, 3, 2, 1),  # back -Y
            (4, 5, 6, 7),  # front +Y
            (0, 1, 5, 4),  # bottom -Z
            (3, 7, 6, 2),  # top +Z
            (0, 4, 7, 3),  # left -X
            (1, 2, 6, 5),  # right +X
        ]
        faces = [self.bm.faces.new([vs[i] for i in q]) for q in quads]
        self._finish_part(
            vs, faces, mat_idx, bevel_width=bevel, bevel_segments=bevel_segments
        )

    def add_loft(
        self,
        sections: list[tuple[float, float, float, float, float]],
        *,
        center: tuple[float, float, float] = (0.0, 0.0, 0.0),
        rot_deg: tuple[float, float, float] = (0.0, 0.0, 0.0),
        mat_idx: int = 0,
        bevel: float = 0.0,
    ) -> None:
        """Create a closed multi-section loft along Y.

        Each section: (y, half_w, z_bottom, z_top, top_w_ratio)
        """
        xform = (
            Matrix.Translation(center)
            @ Euler([math.radians(a) for a in rot_deg], "XYZ").to_matrix().to_4x4()
        )
        rings: list[list[bmesh.types.BMVert]] = []
        for y, hw, zb, zt, twr in sections:
            thw = hw * twr
            pts = [
                Vector((-hw, y, zb)),
                Vector((hw, y, zb)),
                Vector((thw, y, zt)),
                Vector((-thw, y, zt)),
            ]
            rings.append([self.bm.verts.new(xform @ p) for p in pts])

        faces: list[bmesh.types.BMFace] = []
        # Back cap
        r0 = rings[0]
        faces.append(self.bm.faces.new([r0[0], r0[3], r0[2], r0[1]]))
        # Side spans
        for i in range(len(rings) - 1):
            a, b = rings[i], rings[i + 1]
            for k in range(4):
                kn = (k + 1) % 4
                faces.append(self.bm.faces.new([a[k], a[kn], b[kn], b[k]]))
        # Front cap
        rn = rings[-1]
        faces.append(self.bm.faces.new([rn[0], rn[1], rn[2], rn[3]]))

        all_vs = [v for r in rings for v in r]
        self._finish_part(all_vs, faces, mat_idx, bevel_width=bevel, bevel_segments=1)

    def add_cylinder(
        self,
        radius1: float,
        radius2: float,
        depth: float,
        segments: int = 12,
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
        verts = ret["verts"]
        faces = list({f for v in verts for f in v.link_faces})
        self._finish_part(verts, faces, mat_idx, bevel_width=bevel, bevel_segments=1)

    def add_uv_sphere(
        self,
        radius: float,
        u_segments: int = 14,
        v_segments: int = 10,
        scale: tuple[float, float, float] = (1.0, 1.0, 1.0),
        center: tuple[float, float, float] = (0.0, 0.0, 0.0),
        rot_deg: tuple[float, float, float] = (0.0, 0.0, 0.0),
        mat_idx: int = 0,
    ) -> None:
        xform = (
            Matrix.Translation(center)
            @ Euler([math.radians(a) for a in rot_deg], "XYZ").to_matrix().to_4x4()
            @ Matrix.Diagonal((scale[0], scale[1], scale[2], 1.0))
        )
        ret = bmesh.ops.create_uvsphere(
            self.bm,
            u_segments=u_segments,
            v_segments=v_segments,
            radius=radius,
            matrix=xform,
        )
        verts = ret["verts"]
        faces = list({f for v in verts for f in v.link_faces})
        self._finish_part(verts, faces, mat_idx, bevel_width=0.0)

    def add_icosphere(
        self,
        radius: float,
        subdivisions: int = 2,
        scale: tuple[float, float, float] = (1.0, 1.0, 1.0),
        center: tuple[float, float, float] = (0.0, 0.0, 0.0),
        rot_deg: tuple[float, float, float] = (0.0, 0.0, 0.0),
        mat_idx: int = 0,
    ) -> None:
        xform = (
            Matrix.Translation(center)
            @ Euler([math.radians(a) for a in rot_deg], "XYZ").to_matrix().to_4x4()
            @ Matrix.Diagonal((scale[0], scale[1], scale[2], 1.0))
        )
        ret = bmesh.ops.create_icosphere(
            self.bm,
            subdivisions=subdivisions,
            radius=radius,
            matrix=xform,
        )
        verts = ret["verts"]
        faces = list({f for v in verts for f in v.link_faces})
        self._finish_part(verts, faces, mat_idx, bevel_width=0.0)

    def add_capsule_limb(
        self,
        p0: tuple[float, float, float],
        p1: tuple[float, float, float],
        r0: float,
        r1: float,
        segments: int = 8,
        mat_idx: int = 0,
    ) -> None:
        """Create a cylinder with spherical end-caps connecting p0 to p1 cleanly."""
        v0, v1 = Vector(p0), Vector(p1)
        vec = v1 - v0
        length = vec.length
        if length < 1e-4:
            return
        mid = (v0 + v1) * 0.5
        quat = vec.normalized().to_track_quat("Z", "Y")
        rot_deg = tuple(math.degrees(a) for a in quat.to_euler("XYZ"))
        self.add_cylinder(
            r0, r1, length, segments=segments, center=tuple(mid), rot_deg=rot_deg, mat_idx=mat_idx
        )
        self.add_icosphere(r0 * 1.02, subdivisions=1, center=p0, mat_idx=mat_idx)
        self.add_icosphere(r1 * 1.02, subdivisions=1, center=p1, mat_idx=mat_idx)

    def add_torus_ring(
        self,
        major_radius: float,
        minor_radius: float,
        major_segs: int = 16,
        minor_segs: int = 6,
        center: tuple[float, float, float] = (0.0, 0.0, 0.0),
        rot_deg: tuple[float, float, float] = (0.0, 0.0, 0.0),
        mat_idx: int = 0,
    ) -> None:
        """Manifold closed torus solid for steering wheels & rims."""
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
                faces.append(
                    self.bm.faces.new([r_cur[j], r_nxt[j], r_nxt[jn], r_cur[jn]])
                )
        all_vs = [v for r in rings for v in r]
        self._finish_part(all_vs, faces, mat_idx, bevel_width=0.0)

    def build_object(
        self,
        name: str,
        collection: bpy.types.Collection,
        location: tuple[float, float, float] = (0.0, 0.0, 0.0),
        sharp_angle_deg: float = 40.0,
    ) -> bpy.types.Object:
        """Finalize BMesh cleanup, box-UV unwrap, sharp edges, and create Blender object."""
        # Cleanup topology
        bmesh.ops.remove_doubles(self.bm, verts=self.bm.verts[:], dist=1e-4)
        bmesh.ops.dissolve_degenerate(self.bm, dist=1e-4, edges=self.bm.edges[:])

        loose_v = [v for v in self.bm.verts if not v.link_faces]
        if loose_v:
            bmesh.ops.delete(self.bm, geom=loose_v, context="VERTS")

        # Eliminate n-gons (>4 verts) cleanly while keeping quads intact
        ngons = [f for f in self.bm.faces if len(f.verts) > 4]
        if ngons:
            bmesh.ops.triangulate(self.bm, faces=ngons)

        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces[:])

        # Box-projected UVs in [0.02, 0.98] so zero faces have zero UV area
        uv_layer = self.bm.loops.layers.uv.verify()
        self.bm.verts.ensure_lookup_table()
        if self.bm.verts:
            xs = [v.co.x for v in self.bm.verts]
            ys = [v.co.y for v in self.bm.verts]
            zs = [v.co.z for v in self.bm.verts]
            span = max(
                max(xs) - min(xs),
                max(ys) - min(ys),
                max(zs) - min(zs),
                0.25,
            )
            cx = (max(xs) + min(xs)) * 0.5
            cy = (max(ys) + min(ys)) * 0.5
            cz = (max(zs) + min(zs)) * 0.5
        else:
            span, cx, cy, cz = 1.0, 0.0, 0.0, 0.0

        for f in self.bm.faces:
            f.smooth = True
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

        # Assign materials
        for mat in self.materials:
            mesh.materials.append(mat)

        # Mark crisp edges > sharp_angle_deg and apply Weighted Normal modifier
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

        wn = ob.modifiers.new("WeightedNormal", "WEIGHTED_NORMAL")
        wn.mode = "FACE_AREA"
        wn.keep_sharp = True
        wn.weight = 50
        return ob


# ---------------------------------------------------------------------------
# Shared Wheel & Driver Builders
# ---------------------------------------------------------------------------

def build_wheel_object(
    name: str,
    collection: bpy.types.Collection,
    axle_center: tuple[float, float, float],
    radius: float,
    width: float,
    tire_mat: bpy.types.Material,
    rim_mat: bpy.types.Material,
    is_left: bool,
    style: str,
) -> bpy.types.Object:
    """Build a wheel centered at (0,0,0) in local space, positioned at axle_center."""
    mb = MeshBuilder([tire_mat, rim_mat])
    # Tire carcass: cylinder along X (rot_deg=(0, 90, 0)), beveled sidewalls
    tire_segs = 16
    mb.add_cylinder(
        radius,
        radius,
        width * 0.92,
        segments=tire_segs,
        center=(0.0, 0.0, 0.0),
        rot_deg=(0.0, 90.0, 0.0),
        mat_idx=0,
        bevel=0.025,
    )

    # Outer & inner rim dish overlapping slightly along X
    sign = -1.0 if is_left else 1.0
    rim_r = radius * 0.56
    mb.add_cylinder(
        rim_r,
        rim_r,
        width * 0.96,
        segments=12,
        center=(0.0, 0.0, 0.0),
        rot_deg=(0.0, 90.0, 0.0),
        mat_idx=1,
        bevel=0.012,
    )

    # Style-specific hubcap detail on outer wheel face
    hub_x = sign * (width * 0.44)
    if style == "apex":
        # 5-spoke F1 racing star + center-lock nut
        for k in range(5):
            ang = k * (360.0 / 5.0)
            mb.add_box(
                (0.04, 0.045, rim_r * 1.75),
                center=(hub_x, 0.0, 0.0),
                rot_deg=(ang, 0.0, 0.0),
                mat_idx=1,
                bevel=0.006,
            )
        mb.add_cylinder(
            rim_r * 0.34,
            rim_r * 0.25,
            0.055,
            segments=8,
            center=(hub_x + sign * 0.018, 0.0, 0.0),
            rot_deg=(0.0, 90.0 * sign, 0.0),
            mat_idx=1,
        )
    elif style == "nova":
        # Sleek turbine dish ring
        mb.add_torus_ring(
            rim_r * 0.72,
            0.024,
            major_segs=14,
            minor_segs=6,
            center=(hub_x + sign * 0.01, 0.0, 0.0),
            rot_deg=(0.0, 90.0, 0.0),
            mat_idx=1,
        )
        mb.add_cylinder(
            rim_r * 0.32,
            rim_r * 0.22,
            0.05,
            segments=10,
            center=(hub_x + sign * 0.015, 0.0, 0.0),
            rot_deg=(0.0, 90.0 * sign, 0.0),
            mat_idx=1,
        )
    elif style == "vex":
        # Chunky 4-bar drift spokes + lug cap
        for k in range(2):
            mb.add_box(
                (0.045, 0.06, rim_r * 1.8),
                center=(hub_x, 0.0, 0.0),
                rot_deg=(k * 90.0 + 45.0, 0.0, 0.0),
                mat_idx=1,
                bevel=0.008,
            )
        mb.add_cylinder(
            rim_r * 0.36,
            rim_r * 0.32,
            0.055,
            segments=6,
            center=(hub_x + sign * 0.015, 0.0, 0.0),
            rot_deg=(0.0, 90.0 * sign, 0.0),
            mat_idx=1,
        )
    elif style == "kaze":
        # 6-spoke JDM cyber-drift star + glowing amber rim lip ring + center-lock
        for k in range(3):
            mb.add_box(
                (0.042, 0.044, rim_r * 1.82),
                center=(hub_x, 0.0, 0.0),
                rot_deg=(k * 60.0, 0.0, 0.0),
                mat_idx=1,
                bevel=0.006,
            )
        mb.add_torus_ring(
            rim_r * 0.92,
            0.022,
            major_segs=14,
            minor_segs=6,
            center=(hub_x + sign * 0.006, 0.0, 0.0),
            rot_deg=(0.0, 90.0, 0.0),
            mat_idx=1,
        )
        mb.add_cylinder(
            rim_r * 0.30,
            rim_r * 0.22,
            0.052,
            segments=8,
            center=(hub_x + sign * 0.016, 0.0, 0.0),
            rot_deg=(0.0, 90.0 * sign, 0.0),
            mat_idx=1,
        )
    else:  # aegis
        # Heavy armored hexagon hub plate
        mb.add_cylinder(
            rim_r * 0.85,
            rim_r * 0.76,
            0.06,
            segments=6,
            center=(hub_x + sign * 0.012, 0.0, 0.0),
            rot_deg=(0.0, 90.0 * sign, 0.0),
            mat_idx=1,
            bevel=0.01,
        )

    return mb.build_object(name, collection, location=axle_center, sharp_angle_deg=38.0)


def build_driver_object(
    collection: bpy.types.Collection,
    seat_origin: tuple[float, float, float],
    suit_mat: bpy.types.Material,
    helmet_mat: bpy.types.Material,
    visor_mat: bpy.types.Material,
    style: str,
) -> bpy.types.Object:
    """Build Driver_Root with origin at seat_origin so local Z-roll leans the driver.

    Materials: [0]=Suit, [1]=Helmet, [2]=Visor
    Hands reach forward to grip steering wheel at world ~(±0.13, +0.34, 0.68).
    """
    mb = MeshBuilder([suit_mat, helmet_mat, visor_mat])
    ox, oy, oz = seat_origin

    # Pelvis / lower waist anchored into seat cushion (extends down -0.05 below origin)
    mb.add_tapered_box(
        (0.34, 0.14),
        (0.30, 0.14),
        0.24,
        center=(0.0, 0.02, 0.03),
        mat_idx=0,
        bevel=0.025,
    )

    # Stylized racing torso (broad heroic shoulders, slight forward racing lean)
    torso_w = 0.44 if style == "aegis" else 0.38
    mb.add_tapered_box(
        (0.30, 0.24),
        (torso_w, 0.24),
        0.38,
        center=(0.0, 0.03, 0.22),
        rot_deg=(78.0, 0.0, 0.0),
        mat_idx=0,
        bevel=0.035,
    )

    # Chest plate / jacket collar accent
    mb.add_box(
        (torso_w * 0.78, 0.18, 0.16),
        center=(0.0, 0.07, 0.28),
        rot_deg=(-12.0, 0.0, 0.0),
        mat_idx=1,
        bevel=0.022,
    )

    # Aegis bulky armored pauldrons
    if style == "aegis":
        for side in (-1.0, 1.0):
            mb.add_tapered_box(
                (0.18, 0.16),
                (0.14, 0.12),
                0.22,
                center=(side * 0.25, 0.03, 0.36),
                rot_deg=(12.0, side * -18.0, 0.0),
                mat_idx=1,
                bevel=0.02,
            )

    # Steering wheel target in Driver_Root local space:
    # World wheel center ~(0.0, 0.34, 0.67), tilted -28 deg around X
    grip_y = (0.34 - oy) - 0.02
    grip_z = (0.67 - oz)
    for side in (-1.0, 1.0):
        sh = (side * (torso_w * 0.46), 0.04, 0.34)
        el = (side * 0.24, grip_y * 0.48, 0.22)
        ha = (side * 0.135, grip_y, grip_z)
        mb.add_capsule_limb(sh, el, 0.058, 0.048, segments=8, mat_idx=0)
        mb.add_capsule_limb(el, ha, 0.046, 0.042, segments=8, mat_idx=0)
        # Gloved hand gripping steering wheel
        mb.add_icosphere(0.055, subdivisions=1, center=ha, mat_idx=1)

    # Neck collar
    mb.add_cylinder(
        0.085, 0.078, 0.12, segments=10, center=(0.0, 0.05, 0.42), mat_idx=0
    )

    # Helmet head center
    hc = (0.0, 0.06, 0.57)
    if style == "apex":
        # Sleek aerodynamic teardrop F1 helmet + wrap-around gold visor + rear aero fin
        mb.add_uv_sphere(
            0.20, u_segments=14, v_segments=10, scale=(0.94, 1.06, 0.96), center=hc, mat_idx=1
        )
        # Swept rear aero tail fin
        mb.add_tapered_box(
            (0.08, 0.06),
            (0.14, 0.14),
            0.24,
            center=(0.0, -0.11, 0.61),
            rot_deg=(12.0, 0.0, 0.0),
            mat_idx=1,
            bevel=0.015,
        )
        # Sleek wrap-around gold mirror visor (proud of helmet surface)
        mb.add_uv_sphere(
            0.198,
            u_segments=14,
            v_segments=8,
            scale=(0.99, 0.88, 0.36),
            center=(0.0, 0.115, 0.58),
            mat_idx=2,
        )
    elif style == "nova":
        # Sleek futuristic oval pilot helmet + full-face glowing cyan visor + twin comms pods
        mb.add_uv_sphere(
            0.20, u_segments=14, v_segments=10, scale=(0.92, 1.08, 0.96), center=hc, mat_idx=1
        )
        # Glowing wrap-around panoramic visor dome
        mb.add_uv_sphere(
            0.198,
            u_segments=14,
            v_segments=8,
            scale=(0.97, 0.86, 0.50),
            center=(0.0, 0.125, 0.575),
            mat_idx=2,
        )
        # Side comms aero fins
        for side in (-1.0, 1.0):
            mb.add_tapered_box(
                (0.04, 0.08),
                (0.04, 0.12),
                0.16,
                center=(side * 0.19, -0.02, 0.58),
                rot_deg=(18.0, 0.0, 0.0),
                mat_idx=2,
                bevel=0.008,
            )
    elif style == "vex":
        # Angular punk helmet + twin horns/mohawk spikes + jagged lime visor
        mb.add_icosphere(
            0.202, subdivisions=2, scale=(0.96, 1.04, 0.96), center=hc, mat_idx=1
        )
        # Wide angular wrap-around punk visor
        mb.add_uv_sphere(
            0.20,
            u_segments=12,
            v_segments=6,
            scale=(1.02, 0.88, 0.34),
            center=(0.0, 0.12, 0.57),
            rot_deg=(-6.0, 0.0, 0.0),
            mat_idx=2,
        )
        # Twin swept punk horns
        for side in (-1.0, 1.0):
            mb.add_cylinder(
                0.045,
                0.010,
                0.20,
                segments=6,
                center=(side * 0.12, -0.02, 0.75),
                rot_deg=(-38.0, side * 18.0, 0.0),
                mat_idx=2,
            )
        # Center mohawk spike fin
        mb.add_tapered_box(
            (0.035, 0.10),
            (0.025, 0.05),
            0.20,
            center=(0.0, 0.02, 0.76),
            rot_deg=(-20.0, 0.0, 0.0),
            mat_idx=2,
            bevel=0.005,
        )
    elif style == "kaze":
        # Street-samurai kabuto-inspired aero helmet + sharp glowing gold visor + samurai V-crest
        mb.add_uv_sphere(
            0.20, u_segments=14, v_segments=10, scale=(0.95, 1.06, 0.96), center=hc, mat_idx=1
        )
        # Flared kabuto neck/cheek side guards
        for side in (-1.0, 1.0):
            mb.add_tapered_box(
                (0.055, 0.16),
                (0.045, 0.12),
                0.22,
                center=(side * 0.185, -0.01, 0.54),
                rot_deg=(12.0, side * -16.0, 0.0),
                mat_idx=1,
                bevel=0.01,
            )
        # Sharp glowing amber-gold samurai visor slit
        mb.add_box(
            (0.27, 0.12, 0.062),
            center=(0.0, 0.215, 0.575),
            rot_deg=(-6.0, 0.0, 0.0),
            mat_idx=2,
            bevel=0.008,
        )
        # Glowing gold Kuwagata samurai brow V-crest
        for side in (-1.0, 1.0):
            mb.add_tapered_box(
                (0.036, 0.055),
                (0.014, 0.022),
                0.21,
                center=(side * 0.10, 0.13, 0.74),
                rot_deg=(-22.0, side * -32.0, 0.0),
                mat_idx=2,
                bevel=0.004,
            )
    else:  # aegis
        # Tactical armored helmet + brow shield + glowing emerald tactical slit visor
        mb.add_uv_sphere(
            0.205, u_segments=12, v_segments=8, scale=(1.02, 1.02, 0.98), center=hc, mat_idx=1
        )
        # Armored brow plate
        mb.add_box(
            (0.30, 0.14, 0.075),
            center=(0.0, 0.19, 0.65),
            rot_deg=(10.0, 0.0, 0.0),
            mat_idx=0,
            bevel=0.014,
        )
        # Tactical slit visor (proud of helmet surface)
        mb.add_box(
            (0.28, 0.12, 0.07),
            center=(0.0, 0.225, 0.575),
            mat_idx=2,
            bevel=0.01,
        )
        # Side tactical ear-pods
        for side in (-1.0, 1.0):
            mb.add_cylinder(
                0.065,
                0.055,
                0.07,
                segments=8,
                center=(side * 0.198, 0.04, 0.56),
                rot_deg=(0.0, 90.0 * side, 0.0),
                mat_idx=0,
            )

    return mb.build_object(
        "Driver_Root", collection, location=seat_origin, sharp_angle_deg=38.0
    )


# ---------------------------------------------------------------------------
# Shared Cockpit / Suspension / Steering Helpers on Kart_Body
# ---------------------------------------------------------------------------

def add_common_cockpit_and_axles(
    mb: MeshBuilder,
    *,
    mat_chassis: int = 2,
    mat_trim: int = 1,
) -> None:
    """Bucket seat, steering column + wheel, and suspension axles touching all 4 wheels."""
    # Bucket seat (sits cleanly under Driver_Root origin (0, -0.08, 0.44))
    mb.add_box(
        (0.42, 0.42, 0.10), center=(0.0, -0.08, 0.37), mat_idx=mat_chassis, bevel=0.02
    )
    mb.add_tapered_box(
        (0.42, 0.10),
        (0.36, 0.10),
        0.42,
        center=(0.0, -0.27, 0.56),
        rot_deg=(72.0, 0.0, 0.0),
        mat_idx=mat_chassis,
        bevel=0.02,
    )

    # Steering column + racing steering wheel (matches driver hand positions)
    mb.add_capsule_limb(
        (0.0, 0.56, 0.35),
        (0.0, 0.34, 0.67),
        0.036,
        0.030,
        segments=8,
        mat_idx=mat_chassis,
    )
    mb.add_torus_ring(
        0.135,
        0.026,
        major_segs=14,
        minor_segs=6,
        center=(0.0, 0.34, 0.67),
        rot_deg=(62.0, 0.0, 0.0),
        mat_idx=mat_chassis,
    )
    # Center wheel hub badge + 3 spokes connecting hub to rim (no floating rim!)
    mb.add_cylinder(
        0.048,
        0.048,
        0.04,
        segments=8,
        center=(0.0, 0.34, 0.67),
        rot_deg=(62.0, 0.0, 0.0),
        mat_idx=mat_trim,
    )
    wheel_rot = Euler((math.radians(62.0), 0.0, 0.0), "XYZ").to_matrix()
    wheel_center = Vector((0.0, 0.34, 0.67))
    for ang_deg in (0.0, 120.0, 240.0):
        ang = math.radians(ang_deg)
        spoke_dir = wheel_rot @ Vector((math.cos(ang), math.sin(ang), 0.0))
        p_in = wheel_center + spoke_dir * 0.03
        p_out = wheel_center + spoke_dir * 0.132
        mb.add_capsule_limb(tuple(p_in), tuple(p_out), 0.016, 0.014, segments=6, mat_idx=mat_chassis)

    # Front wishbone suspension arms connecting chassis (X=±0.26) into wheel hubs (X=±0.66)
    for side in (-1.0, 1.0):
        mb.add_box(
            (0.42, 0.09, 0.055),
            center=(side * 0.46, 0.78, 0.28),
            mat_idx=mat_chassis,
            bevel=0.01,
        )
        mb.add_box(
            (0.36, 0.06, 0.045),
            center=(side * 0.44, 0.66, 0.32),
            rot_deg=(0.0, 0.0, side * -18.0),
            mat_idx=mat_chassis,
            bevel=0.008,
        )
    # Rear heavy axle beam connecting chassis into rear wheel hubs (X=±0.72)
    mb.add_cylinder(
        0.055,
        0.055,
        1.48,
        segments=8,
        center=(0.0, -0.72, 0.30),
        rot_deg=(0.0, 90.0, 0.0),
        mat_idx=mat_chassis,
    )


# ---------------------------------------------------------------------------
# 4 Kart Specifications
# ---------------------------------------------------------------------------

def build_apex(collection: bpy.types.Collection) -> list[bpy.types.Object]:
    """Apex (Crimson/Gold): Swept F1 speedster, twin turbo intakes, sharp rear wing."""
    mat_primary = make_pbr_material(
        "M_Apex_Crimson", 0xFF3B30, metallic=0.22, roughness=0.30, coat_weight=0.45
    )
    mat_trim = make_pbr_material(
        "M_Apex_Gold", 0xFFD60A, metallic=0.65, roughness=0.25, coat_weight=0.25
    )
    mat_chassis = make_pbr_material(
        "M_Apex_Carbon", 0x1E222B, metallic=0.45, roughness=0.52
    )
    mat_glow = make_pbr_material(
        "M_Apex_Glow",
        0xFFD60A,
        metallic=0.3,
        roughness=0.25,
        emission_hex=0xFFAA00,
        emission_strength=1.5,
    )
    mat_tire = make_pbr_material("M_Apex_Tire", 0x15171D, metallic=0.0, roughness=0.86)
    mat_suit = make_pbr_material("M_Apex_Suit", 0xB91C1C, metallic=0.06, roughness=0.62)
    mat_helmet = make_pbr_material(
        "M_Apex_Helmet", 0xF8FAFC, metallic=0.2, roughness=0.24, coat_weight=0.5
    )
    mat_visor = make_pbr_material(
        "M_Apex_Visor",
        0xFFD60A,
        metallic=0.72,
        roughness=0.10,
        emission_hex=0xFFB800,
        emission_strength=0.45,
    )

    mb = MeshBuilder([mat_primary, mat_trim, mat_chassis, mat_glow])

    # Floor pan undertray (overlaps with tub & rear)
    mb.add_box((0.92, 1.82, 0.07), center=(0.0, -0.08, 0.19), mat_idx=2, bevel=0.015)

    # Swept F1 monocoque + tapered nosecone
    mb.add_loft(
        [
            (-0.96, 0.44, 0.21, 0.56, 0.85),
            (-0.42, 0.46, 0.21, 0.46, 0.90),
            (0.32, 0.34, 0.21, 0.48, 0.82),
            (0.86, 0.22, 0.21, 0.38, 0.72),
            (1.26, 0.10, 0.21, 0.29, 0.65),
        ],
        mat_idx=0,
        bevel=0.025,
    )

    # Gold nose racing stripe (recessed slightly into nosecone so no coplanar overlap)
    mb.add_tapered_box(
        (0.20, 0.05),
        (0.10, 0.05),
        0.74,
        center=(0.0, 0.86, 0.385),
        rot_deg=(-12.0, 0.0, 0.0),
        mat_idx=1,
        bevel=0.008,
    )

    # Wide swept F1 front aero wing + upturned endplates (extended slightly past wing edge)
    mb.add_box((1.48, 0.30, 0.06), center=(0.0, 1.12, 0.20), mat_idx=1, bevel=0.014)
    for side in (-1.0, 1.0):
        mb.add_box(
            (0.06, 0.36, 0.18),
            center=(side * 0.74, 1.11, 0.27),
            mat_idx=0,
            bevel=0.01,
        )

    # Twin turbo sidepods + forward air intakes
    for side in (-1.0, 1.0):
        mb.add_tapered_box(
            (0.28, 0.28),
            (0.30, 0.30),
            0.96,
            center=(side * 0.50, -0.10, 0.34),
            mat_idx=0,
            bevel=0.025,
        )
        # Turbo intake scoop lip (gold) + dark intake throat
        mb.add_box(
            (0.24, 0.14, 0.24),
            center=(side * 0.50, 0.34, 0.36),
            mat_idx=1,
            bevel=0.016,
        )
        mb.add_box(
            (0.16, 0.08, 0.16),
            center=(side * 0.50, 0.39, 0.36),
            mat_idx=2,
            bevel=0.008,
        )
        # Side skirt accent strip
        mb.add_box(
            (0.08, 0.84, 0.06),
            center=(side * 0.62, -0.12, 0.24),
            mat_idx=1,
            bevel=0.01,
        )

    # Rear engine cover + gold airbox spine
    mb.add_tapered_box(
        (0.56, 0.34),
        (0.36, 0.36),
        0.58,
        center=(0.0, -0.76, 0.48),
        mat_idx=0,
        bevel=0.025,
    )
    mb.add_box((0.12, 0.44, 0.14), center=(0.0, -0.62, 0.66), mat_idx=1, bevel=0.015)

    # Sharp rear F1 wing on dual pylons + endplates
    for side in (-1.0, 1.0):
        mb.add_box(
            (0.06, 0.18, 0.38),
            center=(side * 0.24, -0.96, 0.72),
            rot_deg=(12.0, 0.0, 0.0),
            mat_idx=2,
            bevel=0.01,
        )
        mb.add_box(
            (0.06, 0.38, 0.26),
            center=(side * 0.72, -1.04, 0.90),
            mat_idx=0,
            bevel=0.012,
        )
    mb.add_box(
        (1.44, 0.32, 0.07),
        center=(0.0, -1.04, 0.91),
        rot_deg=(8.0, 0.0, 0.0),
        mat_idx=1,
        bevel=0.014,
    )

    # Dual angled exhaust pipes + glowing inner nozzle rings
    exhaust_tips = []
    for side in (-1.0, 1.0):
        mb.add_cylinder(
            0.095,
            0.075,
            0.34,
            segments=10,
            center=(side * 0.24, -1.06, 0.42),
            rot_deg=(76.0, 0.0, 0.0),
            mat_idx=2,
        )
        mb.add_cylinder(
            0.072,
            0.072,
            0.06,
            segments=10,
            center=(side * 0.24, -1.21, 0.45),
            rot_deg=(76.0, 0.0, 0.0),
            mat_idx=3,
        )
        exhaust_tips.append((side * 0.24, -1.25, 0.46))

    add_common_cockpit_and_axles(mb, mat_chassis=2, mat_trim=1)
    body_obj = mb.build_object("Kart_Body", collection, sharp_angle_deg=38.0)

    driver_obj = build_driver_object(
        collection, (0.0, -0.08, 0.44), mat_suit, mat_helmet, mat_visor, "apex"
    )
    wheels = [
        build_wheel_object("Wheel_FL", collection, (-0.74, 0.78, 0.28), 0.28, 0.25, mat_tire, mat_trim, True, "apex"),
        build_wheel_object("Wheel_FR", collection, (0.74, 0.78, 0.28), 0.28, 0.25, mat_tire, mat_trim, False, "apex"),
        build_wheel_object("Wheel_RL", collection, (-0.80, -0.72, 0.30), 0.30, 0.30, mat_tire, mat_trim, True, "apex"),
        build_wheel_object("Wheel_RR", collection, (0.80, -0.72, 0.30), 0.30, 0.30, mat_tire, mat_trim, False, "apex"),
    ]
    return [body_obj, driver_obj, *wheels], exhaust_tips


def build_nova(collection: bpy.types.Collection) -> tuple[list[bpy.types.Object], list[tuple[float, float, float]]]:
    """Nova (Cyan/White): Sleek sci-fi interceptor hull, glowing cyan strips, twin emitter fins."""
    mat_primary = make_pbr_material(
        "M_Nova_White", 0xE8F4FC, metallic=0.18, roughness=0.28, coat_weight=0.45
    )
    mat_trim = make_pbr_material(
        "M_Nova_Cyan", 0x0EA5E9, metallic=0.25, roughness=0.30, coat_weight=0.3
    )
    mat_chassis = make_pbr_material(
        "M_Nova_Titanium", 0x1A2233, metallic=0.52, roughness=0.45
    )
    mat_glow = make_pbr_material(
        "M_Nova_Glow",
        0x00F5FF,
        metallic=0.1,
        roughness=0.2,
        emission_hex=0x00E5FF,
        emission_strength=1.9,
    )
    mat_tire = make_pbr_material("M_Nova_Tire", 0x141822, metallic=0.0, roughness=0.84)
    mat_suit = make_pbr_material("M_Nova_Suit", 0x0F172A, metallic=0.15, roughness=0.52)
    mat_helmet = make_pbr_material(
        "M_Nova_Helmet", 0xF1F5F9, metallic=0.22, roughness=0.22, coat_weight=0.5
    )
    mat_visor = make_pbr_material(
        "M_Nova_Visor",
        0x00E5FF,
        metallic=0.35,
        roughness=0.12,
        emission_hex=0x00F0FF,
        emission_strength=1.5,
    )

    mb = MeshBuilder([mat_primary, mat_trim, mat_chassis, mat_glow])

    # Dark titanium lower keel
    mb.add_box((0.88, 1.88, 0.08), center=(0.0, -0.04, 0.19), mat_idx=2, bevel=0.02)

    # Sleek ice-white interceptor main fuselage
    mb.add_loft(
        [
            (-1.02, 0.44, 0.21, 0.52, 0.80),
            (-0.42, 0.46, 0.21, 0.46, 0.86),
            (0.32, 0.34, 0.21, 0.46, 0.78),
            (0.88, 0.24, 0.22, 0.38, 0.65),
            (1.30, 0.08, 0.23, 0.30, 0.55),
        ],
        mat_idx=0,
        bevel=0.03,
    )

    # Glowing cyan dorsal energy strip + nose core
    mb.add_tapered_box(
        (0.14, 0.04),
        (0.06, 0.04),
        0.82,
        center=(0.0, 0.84, 0.39),
        rot_deg=(-11.0, 0.0, 0.0),
        mat_idx=3,
        bevel=0.006,
    )

    # Twin forward catamaran interceptor winglets
    for side in (-1.0, 1.0):
        mb.add_tapered_box(
            (0.24, 0.08),
            (0.10, 0.06),
            0.54,
            center=(side * 0.44, 0.94, 0.25),
            rot_deg=(0.0, 0.0, side * -12.0),
            mat_idx=1,
            bevel=0.015,
        )

    # Sleek side pods with glowing cyan energy strips
    for side in (-1.0, 1.0):
        mb.add_tapered_box(
            (0.24, 0.24),
            (0.22, 0.20),
            1.02,
            center=(side * 0.48, -0.10, 0.33),
            mat_idx=0,
            bevel=0.028,
        )
        mb.add_box(
            (0.07, 0.90, 0.06),
            center=(side * 0.59, -0.10, 0.34),
            mat_idx=3,
            bevel=0.01,
        )

    # Rear sci-fi reactor cowling + twin canted emitter fins
    mb.add_tapered_box(
        (0.56, 0.32),
        (0.42, 0.34),
        0.54,
        center=(0.0, -0.78, 0.45),
        mat_idx=2,
        bevel=0.025,
    )
    for side in (-1.0, 1.0):
        mb.add_tapered_box(
            (0.07, 0.34),
            (0.06, 0.22),
            0.46,
            center=(side * 0.42, -0.86, 0.72),
            rot_deg=(18.0, side * 26.0, 0.0),
            mat_idx=1,
            bevel=0.012,
        )
        # Glowing cyan emitter leading edge (proud of fin surface)
        mb.add_box(
            (0.055, 0.28, 0.065),
            center=(side * 0.48, -0.87, 0.86),
            rot_deg=(18.0, side * 26.0, 0.0),
            mat_idx=3,
            bevel=0.008,
        )

    # Twin plasma exhaust thrusters
    exhaust_tips = []
    for side in (-1.0, 1.0):
        mb.add_cylinder(
            0.10,
            0.08,
            0.30,
            segments=12,
            center=(side * 0.26, -1.08, 0.42),
            rot_deg=(84.0, 0.0, 0.0),
            mat_idx=2,
        )
        mb.add_cylinder(
            0.078,
            0.078,
            0.06,
            segments=12,
            center=(side * 0.26, -1.21, 0.43),
            rot_deg=(84.0, 0.0, 0.0),
            mat_idx=3,
        )
        exhaust_tips.append((side * 0.26, -1.25, 0.43))

    add_common_cockpit_and_axles(mb, mat_chassis=2, mat_trim=1)
    body_obj = mb.build_object("Kart_Body", collection, sharp_angle_deg=38.0)

    driver_obj = build_driver_object(
        collection, (0.0, -0.08, 0.44), mat_suit, mat_helmet, mat_visor, "nova"
    )
    wheels = [
        build_wheel_object("Wheel_FL", collection, (-0.74, 0.78, 0.28), 0.28, 0.25, mat_tire, mat_trim, True, "nova"),
        build_wheel_object("Wheel_FR", collection, (0.74, 0.78, 0.28), 0.28, 0.25, mat_tire, mat_trim, False, "nova"),
        build_wheel_object("Wheel_RL", collection, (-0.80, -0.72, 0.30), 0.30, 0.30, mat_tire, mat_trim, True, "nova"),
        build_wheel_object("Wheel_RR", collection, (0.80, -0.72, 0.30), 0.30, 0.30, mat_tire, mat_trim, False, "nova"),
    ]
    return [body_obj, driver_obj, *wheels], exhaust_tips


def build_vex(collection: bpy.types.Collection) -> tuple[list[bpy.types.Object], list[tuple[float, float, float]]]:
    """Vex (Violet/Lime): Compact aggressive drift buggy, flared fenders, rear mine rack."""
    mat_primary = make_pbr_material(
        "M_Vex_Violet", 0xA855F7, metallic=0.22, roughness=0.34, coat_weight=0.35
    )
    mat_trim = make_pbr_material(
        "M_Vex_Lime", 0xA3E635, metallic=0.18, roughness=0.32, coat_weight=0.25
    )
    mat_chassis = make_pbr_material(
        "M_Vex_Charcoal", 0x1D1E26, metallic=0.45, roughness=0.55
    )
    mat_glow = make_pbr_material(
        "M_Vex_Glow",
        0xA3E635,
        metallic=0.15,
        roughness=0.25,
        emission_hex=0x84CC16,
        emission_strength=1.7,
    )
    mat_tire = make_pbr_material("M_Vex_Tire", 0x14151A, metallic=0.0, roughness=0.88)
    mat_suit = make_pbr_material("M_Vex_Suit", 0x3B0764, metallic=0.05, roughness=0.62)
    mat_helmet = make_pbr_material(
        "M_Vex_Helmet", 0x1E1B2E, metallic=0.25, roughness=0.30, coat_weight=0.35
    )
    mat_visor = make_pbr_material(
        "M_Vex_Visor",
        0xA3E635,
        metallic=0.3,
        roughness=0.14,
        emission_hex=0xA3E635,
        emission_strength=1.4,
    )

    mb = MeshBuilder([mat_primary, mat_trim, mat_chassis, mat_glow])

    # Compact buggy belly chassis
    mb.add_box((0.94, 1.76, 0.08), center=(0.0, -0.06, 0.21), mat_idx=2, bevel=0.018)

    # Stubby aggressive buggy nose + body
    mb.add_loft(
        [
            (-0.92, 0.48, 0.23, 0.56, 0.88),
            (-0.36, 0.48, 0.23, 0.46, 0.90),
            (0.34, 0.34, 0.23, 0.48, 0.86),
            (0.84, 0.28, 0.24, 0.40, 0.80),
            (1.10, 0.20, 0.24, 0.32, 0.72),
        ],
        mat_idx=0,
        bevel=0.025,
    )

    # Front bash-bar & lime skid plate
    mb.add_box((0.76, 0.16, 0.08), center=(0.0, 1.12, 0.25), mat_idx=1, bevel=0.015)
    for side in (-1.0, 1.0):
        mb.add_capsule_limb(
            (side * 0.22, 0.96, 0.33),
            (side * 0.24, 1.12, 0.26),
            0.032,
            0.030,
            segments=6,
            mat_idx=2,
        )

    # Wide flared drift fenders (front & rear arches)
    for side in (-1.0, 1.0):
        # Side rocker step
        mb.add_box(
            (0.24, 0.90, 0.18),
            center=(side * 0.50, -0.05, 0.30),
            mat_idx=0,
            bevel=0.02,
        )
        mb.add_box(
            (0.06, 0.80, 0.06),
            center=(side * 0.61, -0.05, 0.26),
            mat_idx=1,
            bevel=0.01,
        )
        # Flared rear fender arch + sturdy mount bracket
        mb.add_tapered_box(
            (0.32, 0.10),
            (0.28, 0.10),
            0.54,
            center=(side * 0.68, -0.72, 0.61),
            rot_deg=(0.0, side * 14.0, 0.0),
            mat_idx=0,
            bevel=0.018,
        )
        mb.add_box(
            (0.08, 0.44, 0.05),
            center=(side * 0.82, -0.72, 0.60),
            mat_idx=1,
            bevel=0.008,
        )
        # Flared front fender eyebrow + chassis mount bracket (above steering envelope)
        mb.add_tapered_box(
            (0.28, 0.08),
            (0.24, 0.08),
            0.40,
            center=(side * 0.54, 0.72, 0.54),
            rot_deg=(-8.0, side * 14.0, 0.0),
            mat_idx=0,
            bevel=0.015,
        )
        mb.add_capsule_limb(
            (side * 0.28, 0.66, 0.40),
            (side * 0.50, 0.70, 0.53),
            0.035,
            0.030,
            segments=6,
            mat_idx=2,
        )

    # Rear hazard mine rack + mounted shock-mine canisters
    mb.add_box((0.80, 0.34, 0.16), center=(0.0, -0.84, 0.58), mat_idx=2, bevel=0.018)
    for side in (-1.0, 1.0):
        mb.add_box(
            (0.07, 0.38, 0.24),
            center=(side * 0.38, -0.88, 0.72),
            rot_deg=(-18.0, 0.0, 0.0),
            mat_idx=1,
            bevel=0.012,
        )
        # Hazard mine puck on rack
        mb.add_cylinder(
            0.12,
            0.10,
            0.10,
            segments=8,
            center=(side * 0.18, -0.92, 0.74),
            rot_deg=(28.0, 0.0, 0.0),
            mat_idx=3,
        )
    # Crossbar connecting rear mine rack rails
    mb.add_box((0.82, 0.08, 0.08), center=(0.0, -0.96, 0.82), mat_idx=0, bevel=0.012)

    # Short-chop upturned exhaust stacks
    exhaust_tips = []
    for side in (-1.0, 1.0):
        mb.add_cylinder(
            0.09,
            0.08,
            0.34,
            segments=8,
            center=(side * 0.28, -1.04, 0.46),
            rot_deg=(62.0, 0.0, 0.0),
            mat_idx=2,
        )
        mb.add_cylinder(
            0.07,
            0.07,
            0.06,
            segments=8,
            center=(side * 0.28, -1.17, 0.53),
            rot_deg=(62.0, 0.0, 0.0),
            mat_idx=3,
        )
        exhaust_tips.append((side * 0.28, -1.21, 0.55))

    add_common_cockpit_and_axles(mb, mat_chassis=2, mat_trim=1)
    body_obj = mb.build_object("Kart_Body", collection, sharp_angle_deg=36.0)

    driver_obj = build_driver_object(
        collection, (0.0, -0.08, 0.44), mat_suit, mat_helmet, mat_visor, "vex"
    )
    wheels = [
        build_wheel_object("Wheel_FL", collection, (-0.74, 0.78, 0.28), 0.28, 0.26, mat_tire, mat_trim, True, "vex"),
        build_wheel_object("Wheel_FR", collection, (0.74, 0.78, 0.28), 0.28, 0.26, mat_tire, mat_trim, False, "vex"),
        build_wheel_object("Wheel_RL", collection, (-0.80, -0.72, 0.30), 0.30, 0.32, mat_tire, mat_trim, True, "vex"),
        build_wheel_object("Wheel_RR", collection, (0.80, -0.72, 0.30), 0.30, 0.32, mat_tire, mat_trim, False, "vex"),
    ]
    return [body_obj, driver_obj, *wheels], exhaust_tips


def build_aegis(collection: bpy.types.Collection) -> tuple[list[bpy.types.Object], list[tuple[float, float, float]]]:
    """Aegis (Emerald/Silver): Armored cyber-tank kart, heavy front bumper, roll-cage."""
    mat_primary = make_pbr_material(
        "M_Aegis_Emerald", 0x10B981, metallic=0.26, roughness=0.34, coat_weight=0.35
    )
    mat_trim = make_pbr_material(
        "M_Aegis_Silver", 0xCBD5E1, metallic=0.62, roughness=0.28, coat_weight=0.2
    )
    mat_chassis = make_pbr_material(
        "M_Aegis_ArmorDark", 0x1E293B, metallic=0.50, roughness=0.50
    )
    mat_glow = make_pbr_material(
        "M_Aegis_Glow",
        0x34D399,
        metallic=0.1,
        roughness=0.2,
        emission_hex=0x10B981,
        emission_strength=1.6,
    )
    mat_tire = make_pbr_material("M_Aegis_Tire", 0x12151C, metallic=0.0, roughness=0.88)
    mat_suit = make_pbr_material("M_Aegis_Suit", 0x065F46, metallic=0.14, roughness=0.55)
    mat_helmet = make_pbr_material(
        "M_Aegis_Helmet", 0xCBD5E1, metallic=0.45, roughness=0.30, coat_weight=0.3
    )
    mat_visor = make_pbr_material(
        "M_Aegis_Visor",
        0x34D399,
        metallic=0.35,
        roughness=0.12,
        emission_hex=0x10B981,
        emission_strength=1.5,
    )

    mb = MeshBuilder([mat_primary, mat_trim, mat_chassis, mat_glow])

    # Heavy armored underplate
    mb.add_box((1.06, 1.94, 0.10), center=(0.0, -0.02, 0.21), mat_idx=2, bevel=0.02)

    # Broad cyber-tank armored hull
    mb.add_loft(
        [
            (-1.02, 0.54, 0.22, 0.62, 0.90),
            (-0.42, 0.56, 0.22, 0.50, 0.92),
            (0.32, 0.36, 0.22, 0.52, 0.88),
            (0.84, 0.34, 0.23, 0.46, 0.85),
            (1.10, 0.30, 0.24, 0.38, 0.80),
        ],
        mat_idx=0,
        bevel=0.03,
    )

    # Heavy beveled front ramming bumper guard
    mb.add_tapered_box(
        (1.44, 0.22),
        (1.22, 0.18),
        0.28,
        center=(0.0, 1.12, 0.32),
        mat_idx=1,
        bevel=0.025,
    )
    # Glowing emerald bumper vents
    for side in (-1.0, 1.0):
        mb.add_box(
            (0.24, 0.08, 0.08),
            center=(side * 0.34, 1.24, 0.32),
            mat_idx=3,
            bevel=0.01,
        )

    # Heavy side armor skirts + silver trim rails
    for side in (-1.0, 1.0):
        mb.add_tapered_box(
            (0.26, 0.30),
            (0.24, 0.28),
            1.02,
            center=(side * 0.52, -0.06, 0.36),
            mat_idx=0,
            bevel=0.024,
        )
        mb.add_box(
            (0.08, 0.88, 0.10),
            center=(side * 0.64, -0.06, 0.36),
            mat_idx=1,
            bevel=0.014,
        )

    # Bulky armored roll-cage behind & framing cockpit
    for side in (-1.0, 1.0):
        mb.add_box(
            (0.09, 0.12, 0.52),
            center=(side * 0.44, -0.44, 0.72),
            rot_deg=(12.0, 0.0, 0.0),
            mat_idx=1,
            bevel=0.015,
        )
        mb.add_box(
            (0.072, 0.44, 0.10),
            center=(side * 0.44, -0.68, 0.92),
            rot_deg=(-18.0, 0.0, 0.0),
            mat_idx=1,
            bevel=0.014,
        )
    # Top armored roll-bar arch + rear shield core
    mb.add_box((1.00, 0.14, 0.11), center=(0.0, -0.48, 0.98), mat_idx=1, bevel=0.018)
    mb.add_box((0.46, 0.26, 0.22), center=(0.0, -0.78, 0.66), mat_idx=2, bevel=0.02)
    mb.add_cylinder(
        0.14,
        0.12,
        0.10,
        segments=8,
        center=(0.0, -0.90, 0.68),
        rot_deg=(90.0, 0.0, 0.0),
        mat_idx=3,
    )

    # Twin square-beveled armored exhaust vents
    exhaust_tips = []
    for side in (-1.0, 1.0):
        mb.add_box(
            (0.18, 0.32, 0.16),
            center=(side * 0.34, -1.04, 0.42),
            mat_idx=2,
            bevel=0.02,
        )
        mb.add_box(
            (0.12, 0.06, 0.10),
            center=(side * 0.34, -1.19, 0.42),
            mat_idx=3,
            bevel=0.01,
        )
        exhaust_tips.append((side * 0.34, -1.23, 0.42))

    add_common_cockpit_and_axles(mb, mat_chassis=2, mat_trim=1)
    body_obj = mb.build_object("Kart_Body", collection, sharp_angle_deg=36.0)

    driver_obj = build_driver_object(
        collection, (0.0, -0.08, 0.44), mat_suit, mat_helmet, mat_visor, "aegis"
    )
    wheels = [
        build_wheel_object("Wheel_FL", collection, (-0.74, 0.78, 0.28), 0.28, 0.27, mat_tire, mat_trim, True, "aegis"),
        build_wheel_object("Wheel_FR", collection, (0.74, 0.78, 0.28), 0.28, 0.27, mat_tire, mat_trim, False, "aegis"),
        build_wheel_object("Wheel_RL", collection, (-0.80, -0.72, 0.30), 0.30, 0.33, mat_tire, mat_trim, True, "aegis"),
        build_wheel_object("Wheel_RR", collection, (0.80, -0.72, 0.30), 0.30, 0.33, mat_tire, mat_trim, False, "aegis"),
    ]
    return [body_obj, driver_obj, *wheels], exhaust_tips


# ---------------------------------------------------------------------------
# Export, GLB Verification, & EEVEE 2x2 Contact Sheet
# ---------------------------------------------------------------------------

def build_kaze(collection: bpy.types.Collection) -> tuple[list[bpy.types.Object], list[tuple[float, float, float]]]:
    """Kaze (Obsidian/Electric Amber): JDM cyber-drift coupe, wide rear fenders, ducktail spoiler."""
    mat_primary = make_pbr_material(
        "M_Kaze_Obsidian", 0x141824, metallic=0.20, roughness=0.62, coat_weight=0.14
    )
    mat_trim = make_pbr_material(
        "M_Kaze_Amber",
        0xF59E0B,
        metallic=0.55,
        roughness=0.24,
        coat_weight=0.35,
        emission_hex=0xD97706,
        emission_strength=0.22,
    )
    mat_chassis = make_pbr_material(
        "M_Kaze_Carbon", 0x1E222E, metallic=0.45, roughness=0.50
    )
    mat_glow = make_pbr_material(
        "M_Kaze_Glow",
        0xFBBF24,
        metallic=0.25,
        roughness=0.22,
        emission_hex=0xF59E0B,
        emission_strength=1.8,
    )
    mat_rim = make_pbr_material(
        "M_Kaze_Rim",
        0xF59E0B,
        metallic=0.52,
        roughness=0.22,
        emission_hex=0xF59E0B,
        emission_strength=0.55,
    )
    mat_tire = make_pbr_material("M_Kaze_Tire", 0x12141A, metallic=0.0, roughness=0.86)
    mat_suit = make_pbr_material("M_Kaze_Suit", 0x1A1F2E, metallic=0.08, roughness=0.58)
    mat_helmet = make_pbr_material(
        "M_Kaze_Helmet", 0x141824, metallic=0.22, roughness=0.42, coat_weight=0.28
    )
    mat_visor = make_pbr_material(
        "M_Kaze_Visor",
        0xFBBF24,
        metallic=0.65,
        roughness=0.12,
        emission_hex=0xF59E0B,
        emission_strength=1.4,
    )

    mb = MeshBuilder([mat_primary, mat_trim, mat_chassis, mat_glow])

    # Carbon floor pan undertray
    mb.add_box((1.06, 1.92, 0.075), center=(0.0, -0.04, 0.19), mat_idx=2, bevel=0.014)

    # Low-slung JDM cyber-drift coupe fastback body
    mb.add_loft(
        [
            (-1.02, 0.44, 0.20, 0.68, 0.92),
            (-0.42, 0.46, 0.20, 0.62, 0.96),
            (0.32, 0.36, 0.20, 0.60, 0.88),
            (0.88, 0.25, 0.20, 0.58, 0.82),
            (1.22, 0.14, 0.20, 0.54, 0.72),
        ],
        mat_idx=0,
        bevel=0.025,
    )

    # Aggressive front chin splitter + electric amber lip + side drift canards
    mb.add_box((1.42, 0.30, 0.055), center=(0.0, 1.12, 0.185), mat_idx=2, bevel=0.012)
    mb.add_box((1.36, 0.11, 0.048), center=(0.0, 1.24, 0.195), mat_idx=1, bevel=0.008)
    for side in (-1.0, 1.0):
        mb.add_box(
            (0.06, 0.24, 0.16),
            center=(side * 0.71, 1.10, 0.245),
            rot_deg=(0.0, side * -12.0, 0.0),
            mat_idx=1,
            bevel=0.008,
        )
        # Dual glowing amber cyber-headlight slash bars anchored cleanly into nosecone
        mb.add_box(
            (0.24, 0.14, 0.065),
            center=(side * 0.34, 1.01, 0.275),
            rot_deg=(12.0, 0.0, side * -16.0),
            mat_idx=3,
            bevel=0.008,
        )

    # Center hood power dome & twin glowing amber cyber-vents
    mb.add_tapered_box(
        (0.38, 0.08),
        (0.26, 0.06),
        0.72,
        center=(0.0, 0.74, 0.415),
        rot_deg=(-12.0, 0.0, 0.0),
        mat_idx=2,
        bevel=0.012,
    )
    for side in (-1.0, 1.0):
        mb.add_box(
            (0.065, 0.40, 0.045),
            center=(side * 0.24, 0.76, 0.395),
            rot_deg=(-12.0, 0.0, 0.0),
            mat_idx=3,
            bevel=0.006,
        )

    # Electric amber-gold aero side skirts + upturned drift blades
    for side in (-1.0, 1.0):
        mb.add_box(
            (0.18, 1.08, 0.09),
            center=(side * 0.60, -0.02, 0.23),
            mat_idx=1,
            bevel=0.014,
        )
        mb.add_box(
            (0.065, 0.36, 0.17),
            center=(side * 0.70, -0.34, 0.29),
            rot_deg=(0.0, side * -10.0, 0.0),
            mat_idx=1,
            bevel=0.008,
        )

    # Muscular flared JDM widebody rear fenders + amber accent trim
    for side in (-1.0, 1.0):
        mb.add_tapered_box(
            (0.30, 0.34),
            (0.24, 0.28),
            0.70,
            center=(side * 0.56, -0.68, 0.43),
            mat_idx=0,
            bevel=0.025,
        )
        mb.add_box(
            (0.08, 0.44, 0.05),
            center=(side * 0.70, -0.68, 0.49),
            mat_idx=1,
            bevel=0.008,
        )

    # Rear coupe deck + sharp upturned JDM ducktail drift spoiler + dual amber tailbars
    mb.add_tapered_box(
        (0.76, 0.34),
        (0.64, 0.28),
        0.50,
        center=(0.0, -0.74, 0.515),
        mat_idx=0,
        bevel=0.022,
    )
    mb.add_tapered_box(
        (1.30, 0.09),
        (1.36, 0.07),
        0.34,
        center=(0.0, -1.03, 0.70),
        rot_deg=(-36.0, 0.0, 0.0),
        mat_idx=0,
        bevel=0.014,
    )
    # Amber ducktail gurney lip + side end-tabs
    mb.add_box(
        (1.32, 0.075, 0.075),
        center=(0.0, -1.115, 0.845),
        rot_deg=(-36.0, 0.0, 0.0),
        mat_idx=1,
        bevel=0.008,
    )
    for side in (-1.0, 1.0):
        mb.add_box(
            (0.06, 0.28, 0.20),
            center=(side * 0.695, -1.04, 0.725),
            rot_deg=(-20.0, 0.0, 0.0),
            mat_idx=1,
            bevel=0.008,
        )
        # Rear JDM cyber taillight bar
        mb.add_box(
            (0.32, 0.08, 0.065),
            center=(side * 0.36, -1.00, 0.46),
            mat_idx=3,
            bevel=0.008,
        )

    # Rear carbon diffuser + dual angled JDM titanium/amber blast-pipe exhausts
    mb.add_box((0.92, 0.22, 0.12), center=(0.0, -0.96, 0.22), mat_idx=2, bevel=0.012)
    exhaust_tips = []
    for side in (-1.0, 1.0):
        mb.add_cylinder(
            0.09,
            0.078,
            0.34,
            segments=10,
            center=(side * 0.26, -1.05, 0.38),
            rot_deg=(72.0, 0.0, side * 8.0),
            mat_idx=2,
        )
        mb.add_cylinder(
            0.070,
            0.070,
            0.06,
            segments=10,
            center=(side * 0.28, -1.21, 0.43),
            rot_deg=(72.0, 0.0, side * 8.0),
            mat_idx=3,
        )
        exhaust_tips.append((side * 0.28, -1.25, 0.44))

    add_common_cockpit_and_axles(mb, mat_chassis=2, mat_trim=1)
    body_obj = mb.build_object("Kart_Body", collection, sharp_angle_deg=38.0)

    driver_obj = build_driver_object(
        collection, (0.0, -0.08, 0.44), mat_suit, mat_helmet, mat_visor, "kaze"
    )
    wheels = [
        build_wheel_object("Wheel_FL", collection, (-0.74, 0.78, 0.28), 0.28, 0.25, mat_tire, mat_rim, True, "kaze"),
        build_wheel_object("Wheel_FR", collection, (0.74, 0.78, 0.28), 0.28, 0.25, mat_tire, mat_rim, False, "kaze"),
        build_wheel_object("Wheel_RL", collection, (-0.80, -0.72, 0.30), 0.30, 0.30, mat_tire, mat_rim, True, "kaze"),
        build_wheel_object("Wheel_RR", collection, (0.80, -0.72, 0.30), 0.30, 0.30, mat_tire, mat_rim, False, "kaze"),
    ]
    return [body_obj, driver_obj, *wheels], exhaust_tips


def add_exhaust_empties(
    collection: bpy.types.Collection,
    tips: list[tuple[float, float, float]],
) -> list[bpy.types.Object]:
    empties = []
    for name, loc in zip(("Exhaust_L", "Exhaust_R"), tips):
        em = bpy.data.objects.new(name, None)
        em.empty_display_type = "PLAIN_AXES"
        em.empty_display_size = 0.14
        em.location = loc
        em.scale = (1.0, 1.0, 1.0)
        collection.objects.link(em)
        empties.append(em)
    return empties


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
    node_names = [n.get("name") for n in doc.get("nodes", [])]
    return {
        "kb": round(glb_path.stat().st_size / 1024.0, 2),
        "tris": tris,
        "meshes": len(doc.get("meshes", [])),
        "materials": len(doc.get("materials", [])),
        "nodes": node_names,
        "extensions": doc.get("extensionsUsed", []),
    }


def render_eevee_view(
    kart_id: str,
    mesh_objs: list[bpy.types.Object],
    out_path: Path,
    res_x: int = 640,
    res_y: int = 480,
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

    # Studio view transform
    try:
        sc.view_settings.view_transform = "AgX"
    except TypeError:
        pass

    # Clean dark-slate studio world lighting
    world = bpy.data.worlds.new(f"StudioWorld_{kart_id}")
    sc.world = world
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.045, 0.055, 0.085, 1.0)
        bg.inputs["Strength"].default_value = 0.75

    temp_objs: list[bpy.types.Object] = []

    # Ground shadow catcher pad
    bm_g = bmesh.new()
    bmesh.ops.create_grid(bm_g, x_segments=1, y_segments=1, size=6.0)
    g_mesh = bpy.data.meshes.new(f"StudioFloor_{kart_id}")
    bm_g.to_mesh(g_mesh)
    bm_g.free()
    g_mat = make_pbr_material(f"M_StudioFloor_{kart_id}", 0x1E2534, metallic=0.05, roughness=0.72)
    g_mesh.materials.append(g_mat)
    g_obj = bpy.data.objects.new(f"StudioFloor_{kart_id}", g_mesh)
    g_obj.location = (0.0, 0.0, -0.002)
    sc.collection.objects.link(g_obj)
    temp_objs.append(g_obj)

    # 3-point studio lighting (Key, Fill, Rim)
    def add_light(name: str, ltype: str, energy: float, color: tuple[float, float, float], loc: tuple[float, float, float], target: tuple[float, float, float], size: float = 2.0) -> None:
        ld = bpy.data.lights.new(name, type=ltype)
        ld.energy = energy
        ld.color = color
        if ltype == "AREA":
            ld.size = size
        lo = bpy.data.objects.new(name, ld)
        lo.location = loc
        direction = Vector(target) - Vector(loc)
        lo.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        sc.collection.objects.link(lo)
        temp_objs.append(lo)

    add_light("KeyLight", "AREA", 240.0, (1.0, 0.96, 0.90), (3.2, 3.6, 3.4), (0.0, 0.0, 0.45), size=2.4)
    add_light("FillLight", "AREA", 110.0, (0.72, 0.86, 1.0), (-3.5, 2.2, 2.2), (0.0, 0.0, 0.45), size=3.0)
    add_light("RimLight", "AREA", 200.0, (0.85, 0.95, 1.0), (-1.4, -3.6, 2.6), (0.0, 0.0, 0.55), size=2.0)

    # Hero 3/4 front-right camera
    bpy.context.view_layer.update()
    cam_data = bpy.data.cameras.new(f"StudioCam_{kart_id}")
    cam_data.lens = 45.0
    cam = bpy.data.objects.new(f"StudioCam_{kart_id}", cam_data)
    cam_pos = Vector((2.35, 2.55, 1.38))
    target = Vector((0.0, 0.02, 0.44))
    cam.location = cam_pos
    cam.rotation_euler = (target - cam_pos).to_track_quat("-Z", "Y").to_euler()
    sc.collection.objects.link(cam)
    sc.camera = cam
    temp_objs.append(cam)

    r.filepath = str(out_path)
    bpy.ops.render.render(write_still=True)

    for ob in temp_objs:
        bpy.data.objects.remove(ob, do_unlink=True)
    bpy.data.worlds.remove(world)


def compose_contact_sheet(cell_paths: list[Path], out_path: Path, res_x: int = 640, res_y: int = 480) -> None:
    import numpy as np

    imgs = []
    for p in cell_paths:
        im = bpy.data.images.load(str(p), check_existing=False)
        arr = np.empty(res_x * res_y * 4, dtype=np.float32)
        im.pixels.foreach_get(arr)
        imgs.append(arr.reshape(res_y, res_x, 4))
        bpy.data.images.remove(im)

    sheet = np.zeros((res_y * 2, res_x * 2, 4), dtype=np.float32)
    # Top row: Apex (0), Nova (1); Bottom row: Vex (2), Aegis (3)
    # Note: Blender image rows are bottom-up
    placements = [(1, 0), (1, 1), (0, 0), (0, 1)]
    for idx, (rr, cc) in enumerate(placements):
        sheet[rr * res_y : (rr + 1) * res_y, cc * res_x : (cc + 1) * res_x] = imgs[idx]

    out_img = bpy.data.images.new("KartsPreview2x2", res_x * 2, res_y * 2, alpha=True)
    out_img.pixels.foreach_set(sheet.ravel())
    out_img.filepath_raw = str(out_path)
    out_img.file_format = "PNG"
    out_img.save()
    bpy.data.images.remove(out_img)


def main() -> None:
    OUT_BLEND_DIR.mkdir(parents=True, exist_ok=True)
    OUT_GLB_DIR.mkdir(parents=True, exist_ok=True)

    all_builders = {
        "apex": build_apex,
        "nova": build_nova,
        "vex": build_vex,
        "aegis": build_aegis,
        "kaze": build_kaze,
    }

    only_target: str | None = None
    if "--only" in sys.argv:
        idx = sys.argv.index("--only")
        if idx + 1 < len(sys.argv):
            only_target = sys.argv[idx + 1].strip().lower()
            if only_target not in all_builders:
                raise ValueError(f"Unknown --only kart '{only_target}'. Valid: {list(all_builders)}")

    builders = (
        {only_target: all_builders[only_target]}
        if only_target
        else {k: all_builders[k] for k in ("apex", "nova", "vex", "aegis")}
    )

    report: dict[str, dict] = {}
    cell_paths: list[Path] = []
    required_nodes = {
        "Kart_Body",
        "Driver_Root",
        "Wheel_FL",
        "Wheel_FR",
        "Wheel_RL",
        "Wheel_RR",
        "Exhaust_L",
        "Exhaust_R",
    }

    for kart_id, builder_fn in builders.items():
        bpy.ops.wm.read_factory_settings(use_empty=True)
        sc = bpy.context.scene
        sc.unit_settings.system = "METRIC"
        sc.unit_settings.scale_length = 1.0

        col = bpy.data.collections.new(f"Kart_{kart_id.capitalize()}")
        sc.collection.children.link(col)

        mesh_objs, exhaust_tips = builder_fn(col)
        empties = add_exhaust_empties(col, exhaust_tips)
        all_objs = [*mesh_objs, *empties]

        # Save .blend before export
        blend_path = OUT_BLEND_DIR / f"{kart_id}.blend"
        bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))

        # Run blender-asset-qa on all mesh objects
        qa = qa_check.run(objects=[o.name for o in mesh_objs], profile="game")
        total_tris = sum(m["tris"] for m in qa["objects"].values())
        nonmanif = sum(m["nonmanifold_edges"] for m in qa["objects"].values())
        flipped = sum(m["inside_out_islands"] for m in qa["objects"].values())
        inconsist = sum(m["inconsistent_normals_edges"] for m in qa["objects"].values())

        if not qa["pass"]:
            raise RuntimeError(f"QA failed for {kart_id}: {qa['errors']}")
        if nonmanif > 0 or flipped > 0 or inconsist > 0:
            raise RuntimeError(
                f"Topology error on {kart_id}: nonmanif={nonmanif}, flipped={flipped}, inconsist={inconsist}"
            )
        if not (2500 <= total_tris <= 5500):
            raise RuntimeError(
                f"Triangle count out of 2500-5500 budget for {kart_id}: {total_tris}"
            )

        # Compute world bounding box
        bpy.context.view_layer.update()
        pts = [o.matrix_world @ Vector(c) for o in mesh_objs for c in o.bound_box]
        dims = (
            round(max(p.x for p in pts) - min(p.x for p in pts), 3),
            round(max(p.y for p in pts) - min(p.y for p in pts), 3),
            round(max(p.z for p in pts) - min(p.z for p in pts), 3),
        )

        # Render studio EEVEE preview
        if only_target:
            cell_png = OUT_BLEND_DIR / f"{kart_id}_preview.png"
            render_eevee_view(kart_id, mesh_objs, cell_png, res_x=960, res_y=720)
        else:
            cell_png = OUT_BLEND_DIR / f"_cell_{kart_id}.png"
            render_eevee_view(kart_id, mesh_objs, cell_png)
            cell_paths.append(cell_png)

        # Export clean GLB (NO Draco dependency, Y-up, modifiers applied)
        for o in sc.objects:
            o.select_set(o in all_objs)
        bpy.context.view_layer.objects.active = mesh_objs[0]

        glb_path = OUT_GLB_DIR / f"{kart_id}.glb"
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
            raise RuntimeError(f"GLB export failed for {kart_id}")

        summary = inspect_glb(glb_path)
        missing_nodes = sorted(required_nodes - set(summary["nodes"]))
        if missing_nodes:
            raise RuntimeError(f"Missing required GLB nodes in {kart_id}: {missing_nodes}")
        if summary["kb"] >= 450.0:
            raise RuntimeError(f"GLB exceeds 450 KB for {kart_id}: {summary['kb']} KB")

        report[kart_id] = {
            "blend": str(blend_path),
            "glb": str(glb_path),
            "kb": summary["kb"],
            "qa_tris": total_tris,
            "glb_tris": summary["tris"],
            "materials": summary["materials"],
            "dimensions_m": dims,
            "ground_z": qa["ground_z"],
            "qa_pass": qa["pass"],
            "qa_errors": qa["errors"],
            "qa_warnings": qa["warnings"],
            "nodes": summary["nodes"],
        }

    if not only_target:
        # Compose 2x2 studio contact sheet
        bpy.ops.wm.read_factory_settings(use_empty=True)
        preview_path = OUT_BLEND_DIR / "karts_preview.png"
        compose_contact_sheet(cell_paths, preview_path)
        for cp in cell_paths:
            if cp.exists():
                cp.unlink()
    else:
        preview_path = OUT_BLEND_DIR / f"{only_target}_preview.png"

    print("@@JSON@@" + json.dumps({"ok": True, "preview": str(preview_path), "karts": report}, indent=2))


if __name__ == "__main__":
    main()
