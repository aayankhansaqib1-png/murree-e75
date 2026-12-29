"""
E-75 // CHARRA PANI -> GHORA GALI (Murree Expressway)
Chunked 60 FPS Blender Asset & Map Pipeline

Builds and exports:
  1. public/models/e75_visual.glb      (Draco: Sequential 250m RoadChunk_0..26 slices containing
                                        Asphalt, F-Shape CenterBarrier, Corrugated W-Beam Guardrails,
                                        Stone Retaining Walls & 10m Roadside Embankments;
                                        plus separate road-clamped 2D heightfield E75_ValleyTerrain,
                                        Overpass, NHA Gantry + NHA_Sign_Face)
  2. public/models/e75_collider.glb    (Uncompressed split colliders: Collider_Road + Collider_Walls)
  3. public/models/e75_props.glb       (Draco: Fuller matte 8-13m Chir_Pine_Tall_A/B, Chir_Pine_Young_C,
                                        Deodar_Cedar_A, Hillside_Shrub_A, Cliff_Rock_A/B/C,
                                        Guardrail_Post, Delineators, AntiGlare_Blade, Median_Reflector,
                                        Highway_Lamp, Chevron_Board, Cats_Eye_Red, Cats_Eye_White)
  4. public/models/e75_placements.json (glTF Y-up transforms tagged with chunkIndex + full splinePoints)
  5. public/models/hero_car.glb        (Draco: Sculpted JDM widebody sports coupe)
"""

import json
import math
import os
import random
import bpy
from mathutils import Vector

WORKSPACE_DIR = r"c:\Users\Aayan\Desktop\muree-e75"
EXPORT_DIR = os.path.join(WORKSPACE_DIR, "public", "models")


# ---------------------------------------------------------------------------
# Shader / Material Helpers (Blender 4.x / 5.x compatible by node type)
# ---------------------------------------------------------------------------

def set_bsdf_input(bsdf, names, value):
    if isinstance(names, str):
        names = [names]
    for name in names:
        sock = bsdf.inputs.get(name)
        if sock is not None:
            sock.default_value = value
            return True
    return False


def make_pbr_material(
    name,
    base_color=(0.5, 0.5, 0.5, 1.0),
    metallic=0.0,
    roughness=0.5,
    coat_weight=0.0,
    coat_roughness=0.05,
    specular_ior_level=None,
    emission_color=None,
    emission_strength=0.0,
    alpha=1.0,
    transmission=0.0,
):
    mat = bpy.data.materials.get(name)
    if mat is None:
        mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    bsdf = next((n for n in nodes if n.type == "BSDF_PRINCIPLED"), None)
    if bsdf is None:
        bsdf = nodes.new("ShaderNodeBsdfPrincipled")
        out = next((n for n in nodes if n.type == "OUTPUT_MATERIAL"), None)
        if out:
            mat.node_tree.links.new(bsdf.outputs[0], out.inputs[0])

    rgba = (*base_color[:3], base_color[3] if len(base_color) > 3 else 1.0)
    set_bsdf_input(bsdf, ["Base Color"], rgba)
    set_bsdf_input(bsdf, ["Metallic"], metallic)
    set_bsdf_input(bsdf, ["Roughness"], roughness)
    set_bsdf_input(bsdf, ["Coat Weight", "Clearcoat"], coat_weight)
    set_bsdf_input(bsdf, ["Coat Roughness", "Clearcoat Roughness"], coat_roughness)
    if specular_ior_level is not None:
        set_bsdf_input(bsdf, ["Specular IOR Level", "Specular"], specular_ior_level)
    set_bsdf_input(bsdf, ["Alpha"], alpha)
    set_bsdf_input(bsdf, ["Transmission Weight", "Transmission"], transmission)

    if emission_color is not None:
        em_rgba = (*emission_color[:3], 1.0)
        set_bsdf_input(bsdf, ["Emission Color", "Emission"], em_rgba)
        set_bsdf_input(bsdf, ["Emission Strength"], emission_strength)
    else:
        set_bsdf_input(bsdf, ["Emission Color", "Emission"], (0.0, 0.0, 0.0, 1.0))
        set_bsdf_input(bsdf, ["Emission Strength"], 0.0)

    if alpha < 0.999:
        if hasattr(mat, "surface_render_method"):
            try:
                mat.surface_render_method = "BLENDED"
            except Exception:
                pass
        elif hasattr(mat, "blend_method"):
            mat.blend_method = "BLEND"

    return mat


def get_or_create_collection(name):
    col = bpy.data.collections.get(name)
    if col is None:
        col = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(col)
    return col


def clear_generated_objects():
    existing_spline = bpy.data.objects.get("E75_Spline")
    keep_spline = (
        existing_spline is not None
        and existing_spline.type == "CURVE"
        and not existing_spline.get("procedural_e75", False)
    )

    for obj in list(bpy.data.objects):
        if keep_spline and obj.name == "E75_Spline":
            continue
        bpy.data.objects.remove(obj, do_unlink=True)

    for mesh in list(bpy.data.meshes):
        if mesh.users == 0:
            bpy.data.meshes.remove(mesh)

    for curve in list(bpy.data.curves):
        if curve.users == 0:
            bpy.data.curves.remove(curve)


def create_mesh_object(
    name,
    verts,
    faces,
    uvs=None,
    loop_uvs=None,
    materials=None,
    mat_indices=None,
    custom_vert_normals=None,
    collection=None,
    smooth=True,
):
    mesh = bpy.data.meshes.new(name + "_Mesh")
    mesh.from_pydata(verts, [], faces)
    mesh.update()

    if materials:
        for m in materials:
            mesh.materials.append(m)

    if mat_indices is not None and len(mat_indices) == len(mesh.polygons):
        mesh.polygons.foreach_set("material_index", mat_indices)

    if loop_uvs is not None:
        uv_layer = mesh.uv_layers.new(name="UVMap")
        uv_layer.data.foreach_set("uv", loop_uvs)
    elif uvs is not None:
        uv_layer = mesh.uv_layers.new(name="UVMap")
        flat_uvs = []
        for poly in mesh.polygons:
            for loop_idx in poly.loop_indices:
                v_idx = mesh.loops[loop_idx].vertex_index
                u, v = uvs[v_idx]
                flat_uvs.extend((u, v))
        uv_layer.data.foreach_set("uv", flat_uvs)

    if smooth and len(mesh.polygons) > 0:
        mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))

    if custom_vert_normals is not None and len(custom_vert_normals) == len(verts):
        try:
            mesh.normals_split_custom_set_from_vertices(custom_vert_normals)
        except Exception as e:
            print(f"Note: custom normals on {name} skipped ({e})")

    mesh.update()

    obj = bpy.data.objects.new(name, mesh)
    if collection is not None:
        collection.objects.link(obj)
    else:
        bpy.context.scene.collection.objects.link(obj)
    return obj


# ---------------------------------------------------------------------------
# Multi-Octave Coherent & Ridged FBM Noise
# ---------------------------------------------------------------------------

def hash2(ix, iy):
    n = (ix * 374761393 + iy * 668265263) & 0xFFFFFFFF
    n = ((n ^ (n >> 13)) * 1274126177) & 0xFFFFFFFF
    return ((n ^ (n >> 16)) & 0xFFFFFF) / float(0xFFFFFF)


def value_noise_2d(x, y):
    ix = math.floor(x)
    iy = math.floor(y)
    fx = x - ix
    fy = y - iy
    ux = fx * fx * (3.0 - 2.0 * fx)
    uy = fy * fy * (3.0 - 2.0 * fy)
    a = hash2(ix, iy)
    b = hash2(ix + 1, iy)
    c = hash2(ix, iy + 1)
    d = hash2(ix + 1, iy + 1)
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy


def fbm_2d(x, y, octaves=4):
    val = 0.0
    amp = 0.5
    freq = 1.0
    norm = 0.0
    for _ in range(octaves):
        val += amp * value_noise_2d(x * freq, y * freq)
        norm += amp
        amp *= 0.5
        freq *= 2.07
    return val / norm


def ridged_fbm_2d(x, y, octaves=4):
    """Sharp Himalayan ridge & gully multi-fractal noise in [0, 1]."""
    val = 0.0
    amp = 0.5
    freq = 1.0
    norm = 0.0
    weight = 1.0
    for _ in range(octaves):
        n = value_noise_2d(x * freq, y * freq)
        signal = 1.0 - abs(2.0 * n - 1.0)
        signal = signal * signal * weight
        weight = max(0.25, min(1.0, signal * 1.6))
        val += signal * amp
        norm += amp
        amp *= 0.5
        freq *= 2.13
    return val / norm


def smoothstep(edge0, edge1, x):
    if edge1 <= edge0:
        return 0.0
    t = max(0.0, min(1.0, (x - edge0) / (edge1 - edge0)))
    return t * t * (3.0 - 2.0 * t)


# ---------------------------------------------------------------------------
# Fast 2D Spatial Hash of Road Corridor for Zero-Intrusion Mountain Clamping
# ---------------------------------------------------------------------------

class RoadSpatialIndex:
    def __init__(self, frames, cell_size=36.0):
        self.cell_size = cell_size
        self.frames = frames
        self.grid = {}
        self.pts = [
            (fr["pos"].x, fr["pos"].y, fr["pos"].z, i, fr["r2"].x, fr["r2"].y, fr["s"])
            for i, fr in enumerate(frames)
        ]
        for entry in self.pts:
            x, y = entry[0], entry[1]
            cx = int(math.floor(x / cell_size))
            cy = int(math.floor(y / cell_size))
            self.grid.setdefault((cx, cy), []).append(entry)

    def clamp_terrain_z(self, x, y, z, exclude_station=-999, station_exclusion_window=32, corridor_radius=54.0):
        """
        Ensures outer embankment terrain at (x, y) never pokes UP through any nearby switchback leg
        of the E-75 highway.
        """
        cx = int(math.floor(x / self.cell_size))
        cy = int(math.floor(y / self.cell_size))
        r_cells = int(math.ceil(corridor_radius / self.cell_size))
        max_allowed_z = z

        for dx in range(-r_cells, r_cells + 1):
            for dy in range(-r_cells, r_cells + 1):
                bucket = self.grid.get((cx + dx, cy + dy))
                if not bucket:
                    continue
                for rx, ry, rz, idx, _, _, _ in bucket:
                    if abs(idx - exclude_station) <= station_exclusion_window:
                        continue
                    dist = math.hypot(x - rx, y - ry)
                    if dist < corridor_radius:
                        t = smoothstep(11.5, corridor_radius, dist)
                        safe_ceiling = (rz - 3.2) * (1.0 - t) + z * t
                        if dist < 24.0:
                            hard_cap = rz - 2.6 - (24.0 - dist) * 0.35
                            safe_ceiling = min(safe_ceiling, hard_cap)
                        if safe_ceiling < max_allowed_z:
                            max_allowed_z = safe_ceiling
        return max_allowed_z

    def near_other_road(self, x, y, exclude_station, window=10, radius=16.0):
        """True if (x, y) lies within `radius` of any road station outside the local +-window stations."""
        cx = int(math.floor(x / self.cell_size))
        cy = int(math.floor(y / self.cell_size))
        r_cells = int(math.ceil(radius / self.cell_size))
        for dx in range(-r_cells, r_cells + 1):
            for dy in range(-r_cells, r_cells + 1):
                bucket = self.grid.get((cx + dx, cy + dy))
                if not bucket:
                    continue
                for rx, ry, _, idx, _, _, _ in bucket:
                    if abs(idx - exclude_station) <= window:
                        continue
                    if math.hypot(x - rx, y - ry) < radius:
                        return True
        return False

    def nearest_road_info(self, x, y):
        """
        Exact nearest road spline station lookup:
        returns (dist_2d, nearest_road_z, signed_side_m, nearest_s, nearest_idx)
        where signed_side_m > 0 is on the RIGHT (uphill cliff) side and < 0 is LEFT (downhill valley).
        """
        cx = int(math.floor(x / self.cell_size))
        cy = int(math.floor(y / self.cell_size))
        best_d2 = 1e18
        best_entry = None
        for r_ring in (2, 5, 10):
            for dx in range(-r_ring, r_ring + 1):
                for dy in range(-r_ring, r_ring + 1):
                    bucket = self.grid.get((cx + dx, cy + dy))
                    if not bucket:
                        continue
                    for entry in bucket:
                        ddx = x - entry[0]
                        ddy = y - entry[1]
                        d2 = ddx * ddx + ddy * ddy
                        if d2 < best_d2:
                            best_d2 = d2
                            best_entry = entry
            if best_entry is not None and best_d2 < (r_ring * self.cell_size * 0.72) ** 2:
                break

        if best_entry is None:
            # Coarse fallback across every 8th station + local refinement (for far 4km perimeter verts)
            n_pts = len(self.pts)
            best_i = 0
            for i in range(0, n_pts, 8):
                entry = self.pts[i]
                ddx = x - entry[0]
                ddy = y - entry[1]
                d2 = ddx * ddx + ddy * ddy
                if d2 < best_d2:
                    best_d2 = d2
                    best_entry = entry
                    best_i = i
            for i in range(max(0, best_i - 8), min(n_pts, best_i + 9)):
                entry = self.pts[i]
                ddx = x - entry[0]
                ddy = y - entry[1]
                d2 = ddx * ddx + ddy * ddy
                if d2 < best_d2:
                    best_d2 = d2
                    best_entry = entry

        rx, ry, rz, idx, r2x, r2y, s_val = best_entry
        side_m = (x - rx) * r2x + (y - ry) * r2y
        return math.sqrt(best_d2), rz, side_m, s_val, idx

    def min_dist_and_nearest_z(self, x, y):
        d, rz, _, _, _ = self.nearest_road_info(x, y)
        return d, rz


# ---------------------------------------------------------------------------
# 1. ROAD SPLINE & TOPOGRAPHY (6.5 km Charra Pani -> Ghora Gali)
# ---------------------------------------------------------------------------

def curve_lobe(s, s_start, s_end, peak_curvature, ramp_frac=0.28):
    if s <= s_start or s >= s_end:
        return 0.0
    L = s_end - s_start
    r = L * ramp_frac
    enter = smoothstep(s_start, s_start + r, s)
    leave = 1.0 - smoothstep(s_end - r, s_end, s)
    return peak_curvature * enter * leave


def resample_polyline(points, step=4.0):
    if len(points) < 2:
        return points
    cum = [0.0]
    for i in range(1, len(points)):
        cum.append(cum[-1] + (points[i] - points[i - 1]).length)
    total_len = cum[-1]
    out = []
    n_steps = int(round(total_len / step))
    j = 0
    for k in range(n_steps + 1):
        target = min(k * step, total_len)
        while j < len(cum) - 2 and cum[j + 1] < target:
            j += 1
        seg_len = cum[j + 1] - cum[j]
        t = (target - cum[j]) / seg_len if seg_len > 1e-8 else 0.0
        out.append(points[j].lerp(points[j + 1], t))
    return out


def build_or_evaluate_e75_spline(step=4.0):
    spline_obj = bpy.data.objects.get("E75_Spline")
    if spline_obj is not None and spline_obj.type == "CURVE" and not spline_obj.get("procedural_e75", False):
        print("Evaluating existing user E75_Spline curve...")
        depsgraph = bpy.context.evaluated_depsgraph_get()
        eval_obj = spline_obj.evaluated_get(depsgraph)
        mesh_tmp = eval_obj.to_mesh()
        mw = spline_obj.matrix_world
        raw_pts = [mw @ v.co for v in mesh_tmp.vertices]
        eval_obj.to_mesh_clear()
        if len(raw_pts) >= 4:
            origin = raw_pts[0].copy()
            norm_pts = [p - origin for p in raw_pts]
            pts = resample_polyline(norm_pts, step=step)
        else:
            spline_obj = None
    else:
        spline_obj = None

    if spline_obj is None:
        print("Procedurally generating 6.5 km Charra Pani -> Ghora Gali E-75 spline...")
        total_length = 6500.0
        ds = 1.0
        n_fine = int(total_length / ds)

        s_lobes = [
            (90.0, 340.0, 0.0022),
            (360.0, 620.0, -0.0068),
            (630.0, 910.0, 0.0074),
            (920.0, 1180.0, -0.0082),
            (1190.0, 1470.0, 0.0066),
            (1480.0, 1740.0, -0.0076),
            (1750.0, 2040.0, 0.0058),
            # Hairpin 1: Charra Pani Ridge Switchback
            (2110.0, 2325.0, 0.0168),
            (2360.0, 2630.0, -0.0072),
            (2650.0, 2940.0, 0.0065),
            (2960.0, 3260.0, -0.0088),
            (3280.0, 3570.0, 0.0084),
            (3590.0, 3880.0, -0.0069),
            (3900.0, 4210.0, 0.0075),
            (4230.0, 4440.0, -0.0052),
            # Hairpin 2: Lower Ghora Gali Switchback
            (4480.0, 4705.0, -0.0172),
            (4740.0, 5020.0, 0.0078),
            (5040.0, 5340.0, -0.0085),
            (5360.0, 5650.0, 0.0072),
            (5670.0, 5970.0, -0.0081),
            (5990.0, 6270.0, 0.0064),
            (6285.0, 6475.0, -0.0038),
        ]

        x, y, z, theta = 0.0, 0.0, 0.0, 0.0
        fine_pts = [Vector((0.0, 0.0, 0.0))]

        for step_i in range(1, n_fine + 1):
            s = step_i * ds
            kappa = 0.0
            for s0, s1, k_peak in s_lobes:
                if s0 < s < s1:
                    kappa += curve_lobe(s, s0, s1, k_peak)
            kappa += 0.00085 * math.sin(s * 0.0095) + 0.00045 * math.cos(s * 0.017)

            theta += kappa * ds
            dx = -math.sin(theta) * ds
            dy = -math.cos(theta) * ds

            base_grade = 0.056 + 0.011 * math.sin(s * 0.0018 - 0.5) + 0.0045 * math.sin(s * 0.0073)
            end_ease = 0.044 + (base_grade - 0.044) * smoothstep(0.0, 140.0, s) * (
                1.0 - 0.25 * smoothstep(6350.0, 6500.0, s)
            )
            grade = max(0.040, min(0.072, end_ease))
            dz = grade * ds

            x += dx
            y += dy
            z += dz
            fine_pts.append(Vector((x, y, z)))

        pts = resample_polyline(fine_pts, step=step)

    origin = pts[0].copy()
    pts = [p - origin for p in pts]

    # 18 passes of Z-elevation smoothing
    zs = [p.z for p in pts]
    n = len(zs)
    for _ in range(18):
        new_zs = zs[:]
        for i in range(1, n - 1):
            new_zs[i] = 0.25 * zs[i - 1] + 0.50 * zs[i] + 0.25 * zs[i + 1]
        zs = new_zs
    zs[0] = 0.0
    for i in range(n):
        pts[i].z = zs[i]

    if bpy.data.objects.get("E75_Spline") is None:
        curve_data = bpy.data.curves.new("E75_Spline_Curve", type="CURVE")
        curve_data.dimensions = "3D"
        poly = curve_data.splines.new("POLY")
        poly.points.add(len(pts) - 1)
        for idx, p in enumerate(pts):
            poly.points[idx].co = (p.x, p.y, p.z, 1.0)
        curve_obj = bpy.data.objects.new("E75_Spline", curve_data)
        curve_obj["procedural_e75"] = True
        bpy.context.scene.collection.objects.link(curve_obj)

    world_up = Vector((0.0, 0.0, 1.0))
    tangents_3d = []
    forwards_2d = []
    rights_2d = []
    dists = [0.0]

    for i in range(n):
        if i > 0:
            dists.append(dists[-1] + (pts[i] - pts[i - 1]).length)
        i_prev = max(0, i - 1)
        i_next = min(n - 1, i + 1)
        t3 = (pts[i_next] - pts[i_prev]).normalized()
        tangents_3d.append(t3)
        f2 = Vector((t3.x, t3.y, 0.0))
        if f2.length < 1e-6:
            f2 = Vector((0.0, -1.0, 0.0))
        else:
            f2.normalize()
        forwards_2d.append(f2)
        rights_2d.append(f2.cross(world_up).normalized())

    # Macro-smoothed horizontal lateral vector r_macro so 180m/240m mountain cross-sections NEVER fold on hairpins!
    macro_f = [f.copy() for f in forwards_2d]
    for _ in range(380):
        nxt = [macro_f[0]]
        for i in range(1, n - 1):
            v = macro_f[i - 1] * 0.25 + macro_f[i] * 0.50 + macro_f[i + 1] * 0.25
            if v.length > 1e-6:
                v.normalize()
            nxt.append(v)
        nxt.append(macro_f[-1])
        macro_f = nxt
    rights_macro = [f.cross(world_up).normalized() for f in macro_f]

    curvatures = [0.0] * n
    for i in range(1, n - 1):
        ds_local = max(0.5, dists[i + 1] - dists[i - 1])
        df = forwards_2d[i + 1] - forwards_2d[i - 1]
        curvatures[i] = df.dot(rights_2d[i]) / ds_local
    curvatures[0] = curvatures[1]
    curvatures[-1] = curvatures[-2]

    smooth_curv = curvatures[:]
    for _ in range(10):
        tmp = smooth_curv[:]
        for i in range(1, n - 1):
            tmp[i] = 0.25 * smooth_curv[i - 1] + 0.50 * smooth_curv[i] + 0.25 * smooth_curv[i + 1]
        smooth_curv = tmp

    max_bank_rad = math.radians(4.5)
    ref_curv = 0.0155
    frames = []

    for i in range(n):
        ratio = max(-1.0, min(1.0, smooth_curv[i] / ref_curv))
        beta = ratio * max_bank_rad
        r2 = rights_2d[i]
        t3 = tangents_3d[i]
        r_bank = (r2 * math.cos(beta) - world_up * math.sin(beta)).normalized()
        u_bank = r_bank.cross(t3).normalized()
        if u_bank.z < 0.0:
            u_bank = -u_bank
        frames.append({
            "pos": pts[i],
            "s": dists[i],
            "t3": t3,
            "f2": forwards_2d[i],
            "r2": r2,
            "r_macro": rights_macro[i],
            "r_bank": r_bank,
            "u_bank": u_bank,
            "curv": smooth_curv[i],
            "bank": beta,
        })

    print(f"Spline ready: {n} stations | Length: {dists[-1]:.1f} m | Climb: +{pts[-1].z:.1f} m")
    return frames


def road_surface_point(frame, u):
    crown = -0.012 * max(0.0, abs(u) - 0.45)
    return frame["pos"] + frame["r_bank"] * u + frame["u_bank"] * crown


# ---------------------------------------------------------------------------
# 2. SWEPT HIGHWAY, 24-SEG SCULPTED MOUNTAINS, STONE RETAINING WALLS & 8x8KM VISTA
# ---------------------------------------------------------------------------

def add_oriented_box(verts, uvs, faces, mat_indices, origin, ax_x, ax_y, ax_z, x0, x1, y0, y1, z0, z1, mat_idx=0):
    base = len(verts)
    pts = [
        origin + ax_x * x0 + ax_y * y0 + ax_z * z0,
        origin + ax_x * x1 + ax_y * y0 + ax_z * z0,
        origin + ax_x * x1 + ax_y * y1 + ax_z * z0,
        origin + ax_x * x0 + ax_y * y1 + ax_z * z0,
        origin + ax_x * x0 + ax_y * y0 + ax_z * z1,
        origin + ax_x * x1 + ax_y * y0 + ax_z * z1,
        origin + ax_x * x1 + ax_y * y1 + ax_z * z1,
        origin + ax_x * x0 + ax_y * y1 + ax_z * z1,
    ]
    for k, p in enumerate(pts):
        verts.append((p.x, p.y, p.z))
        uvs.append(((k % 4) * 0.25, 0.0 if k < 4 else 1.0))

    for q in ((0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7), (4, 5, 6, 7), (3, 2, 1, 0)):
        faces.append(tuple(base + i for i in q))
        mat_indices.append(mat_idx)


def frame_at(frames, s):
    """Interpolated road frame at arbitrary distance s (meters) along the E-75 spline."""
    n = len(frames)
    s = max(0.0, min(frames[-1]["s"] - 1e-4, s))
    i = max(0, min(n - 2, int(s / 4.0)))
    while i < n - 2 and frames[i + 1]["s"] < s:
        i += 1
    while i > 0 and frames[i]["s"] > s:
        i -= 1
    f0, f1 = frames[i], frames[i + 1]
    t = max(0.0, min(1.0, (s - f0["s"]) / max(1e-6, f1["s"] - f0["s"])))
    return {
        "pos": f0["pos"].lerp(f1["pos"], t),
        "s": s,
        "t3": f0["t3"].lerp(f1["t3"], t).normalized(),
        "f2": f0["f2"].lerp(f1["f2"], t).normalized(),
        "r2": f0["r2"].lerp(f1["r2"], t).normalized(),
        "r_bank": f0["r_bank"].lerp(f1["r_bank"], t).normalized(),
        "u_bank": f0["u_bank"].lerp(f1["u_bank"], t).normalized(),
        "curv": f0["curv"] + (f1["curv"] - f0["curv"]) * t,
        "bank": f0["bank"] + (f1["bank"] - f0["bank"]) * t,
        "i": i,
    }


def sweep_profile(frames, profile, point_fn, verts, uvs, faces, mat_idx, mat_slot=0,
                  hard=(), closed=False, flip=False, v_len=4.0):
    """
    Sweeps a 2D cross-section along every road station.
    - Vertices are duplicated at `hard` profile indices so creases (lips, chamfers) stay razor crisp
      while each smooth run (e.g. the W-beam waves) shades smoothly.
    - UV u = normalized profile arc length, v = road distance / v_len (seamless along the highway).
    """
    m = len(profile)
    pairs = [(j, j + 1) for j in range(m - 1)]
    if closed:
        pairs.append((m - 1, 0))
    lens = [math.hypot(profile[b][0] - profile[a][0], profile[b][1] - profile[a][1]) for a, b in pairs]
    total = sum(lens) if sum(lens) > 1e-9 else 1.0
    hard = set(hard)

    runs = [[0]]
    for p_i in range(1, len(pairs)):
        if pairs[p_i][0] in hard:
            runs.append([p_i])
        else:
            runs[-1].append(p_i)
    if closed and 0 not in hard and len(runs) > 1:
        runs[0] = runs[-1] + runs[0]
        runs.pop()

    u_start = []
    acc = 0.0
    for L in lens:
        u_start.append(acc)
        acc += L / total

    n = len(frames)
    for run in runs:
        chain = [pairs[run[0]][0]] + [pairs[p][1] for p in run]
        chain_u = [u_start[run[0]]]
        for p in run:
            chain_u.append(chain_u[-1] + lens[p] / total)
        cl = len(chain)
        base = len(verts)
        for fr in frames:
            v_coord = fr["s"] / v_len
            for c_k, c in enumerate(chain):
                pt = point_fn(fr, profile[c])
                verts.append((pt.x, pt.y, pt.z))
                uvs.append((chain_u[c_k], v_coord))
        for i in range(n - 1):
            r0 = base + i * cl
            r1 = base + (i + 1) * cl
            for j in range(cl - 1):
                a, b, c, d = r0 + j, r0 + j + 1, r1 + j + 1, r1 + j
                faces.append((a, d, c, b) if flip else (a, b, c, d))
                mat_idx.append(mat_slot)


def wbeam_profile():
    """
    Authentic corrugated double-wave W-beam steel guardrail cross-section (0.33 m tall, mounted 0.455-0.785 m).
    (d, h): d = offset TOWARD the road from the rail plane, h = height above asphalt.
    Front face: bottom return lip -> lower crest -> centre valley -> upper crest -> top return lip,
    then a 4.5 mm back sheet so the rail is a closed, watertight steel strip.
    """
    front = [(-0.050, 0.452)]
    for k in range(13):
        t = k / 12.0
        front.append((0.042 * math.cos(4.0 * math.pi * (t - 0.25)), 0.455 + 0.330 * t))
    front.append((-0.050, 0.788))
    back = [(d - 0.0045, h) for (d, h) in reversed(front)]
    loop = front + back
    m_front = len(front)
    hard = (0, m_front - 1, m_front, len(loop) - 1)
    return loop, hard


# Lateral sample distances (meters beyond the asphalt edge) for the 10 m roadside embankments.
# Strictly capped at 10.0 m (<= 18.5 m from centerline << hairpin R_min ~57 m) so it NEVER folds across curves!
CHUNK_SIZE = 250.0

R_D = [0.0, 0.85, 1.8, 3.3, 5.2, 7.5, 10.0]
L_D = [0.0, 0.85, 1.8, 3.3, 5.2, 7.5, 10.0]

# (dist beyond asphalt edge, base height offset, ridged-noise amplitude)
RIGHT_BASE = [
    (0.0, 0.0, 0.0), (0.85, -0.12, 0.0), (1.8, 0.55, 0.15),
    (3.3, 2.35, 0.55), (5.2, 4.15, 0.95), (7.5, 5.45, 1.25), (10.0, 5.85, 1.35),
]
LEFT_BASE = [
    (0.0, 0.0, 0.0), (0.85, -0.16, 0.0), (1.8, -0.55, 0.12),
    (3.3, -1.95, 0.45), (5.2, -3.95, 0.85), (7.5, -6.35, 1.15), (10.0, -8.85, 1.30),
]


def interp_base(table, d):
    for j in range(len(table) - 1):
        d0, z0, a0 = table[j]
        d1, z1, a1 = table[j + 1]
        if d <= d1:
            t = max(0.0, min(1.0, (d - d0) / (d1 - d0))) if d1 > d0 else 0.0
            return z0 + (z1 - z0) * t, a0 + (a1 - a0) * t
    return table[-1][1], table[-1][2]


def rocky_terrain_dz(x, y, base_dz, amp, dist, is_right):
    """Multi-layer ridged Himalayan rock terrain with erosion gullies and sharp stepped strata ledges."""
    if amp <= 1e-4:
        return base_dz
    so = 31.7 if is_right else 11.3
    ridge = ridged_fbm_2d(x * 0.014 + so, y * 0.014 - so * 0.6, octaves=4)
    crag = ridged_fbm_2d(x * 0.042 - 12.4 + so, y * 0.042 + 23.1, octaves=3)
    broad = fbm_2d(x * 0.006 + 8.8, y * 0.006 - 14.6 + so, octaves=3) - 0.47
    gully = smoothstep(0.52, 0.72, fbm_2d(x * 0.022 + 3.3, y * 0.022 - 9.1, octaves=3))
    raw = base_dz + amp * ((ridge - 0.44) * 1.25 + (crag - 0.5) * 0.55 + broad * 0.75) - amp * 0.40 * gully

    ledge_h = 1.4 + 1.2 * fbm_2d(x * 0.008 + 2.0, y * 0.008 - 5.0, octaves=2)
    q = raw / ledge_h
    fq = math.floor(q)
    stepped = (fq + smoothstep(0.42, 1.0, q - fq)) * ledge_h
    terr_w = (0.55 if is_right else 0.35) * smoothstep(1.5, 6.0, dist)
    return raw + (stepped - raw) * terr_w


def sample_corridor(grids, dists, fi, dist):
    """Bilinear sample of the 10 m roadside embankment grid at station float index fi and lateral distance dist."""
    n = len(grids)
    i0 = max(0, min(n - 2, int(fi)))
    ti = max(0.0, min(1.0, fi - i0))
    dist = max(dists[0], min(dists[-1], dist))
    k = 0
    while k < len(dists) - 2 and dists[k + 1] < dist:
        k += 1
    tk = max(0.0, min(1.0, (dist - dists[k]) / max(1e-6, dists[k + 1] - dists[k])))
    p00 = grids[i0][k]
    p01 = grids[i0][k + 1]
    p10 = grids[i0 + 1][k]
    p11 = grids[i0 + 1][k + 1]
    return p00.lerp(p01, tk).lerp(p10.lerp(p11, tk), ti)


def compute_chunk_ranges(frames, chunk_size=CHUNK_SIZE):
    """
    Partitions station indices [0..n-1] into sequential 250 m chunks sharing exact boundary
    station indices so adjacent RoadChunk_k / RoadChunk_{k+1} objects are 100% watertight.
    """
    n = len(frames)
    total_s = frames[-1]["s"]
    num_chunks = max(1, int(math.ceil(total_s / chunk_size)))
    ranges = []
    i_start = 0
    for c in range(num_chunks):
        s_end = (c + 1) * chunk_size
        if c == num_chunks - 1:
            i_end = n - 1
        else:
            i_end = i_start
            while i_end < n - 1 and frames[i_end]["s"] < s_end:
                i_end += 1
        if i_end > i_start:
            ranges.append((c, i_start, i_end))
        i_start = i_end
    return ranges


def build_nonuniform_axis(lo_core, hi_core, center, half_span, core_step=18.0, outer_steps=20):
    """Builds a sorted 1D axis dense inside [lo_core, hi_core] and smoothly expanding to center +- half_span."""
    lo_edge = min(center - half_span, lo_core - 300.0)
    hi_edge = max(center + half_span, hi_core + 300.0)

    # Smooth power-curved outer wings (smaller steps near highway, wider near 4.2 km perimeter)
    left_wing = []
    for k in range(outer_steps, 0, -1):
        t = k / float(outer_steps)
        left_wing.append(lo_core - (lo_core - lo_edge) * (t ** 1.85))

    n_core = max(8, int(round((hi_core - lo_core) / core_step)))
    core = [lo_core + (hi_core - lo_core) * (k / float(n_core)) for k in range(n_core + 1)]

    right_wing = []
    for k in range(1, outer_steps + 1):
        t = k / float(outer_steps)
        right_wing.append(hi_core + (hi_edge - hi_core) * (t ** 1.85))

    return left_wing + core + right_wing


def _find_bracket(arr, val):
    lo, hi = 0, len(arr) - 2
    if val <= arr[0]:
        return 0, 0.0
    if val >= arr[-1]:
        return hi, 1.0
    while lo <= hi:
        mid = (lo + hi) >> 1
        if arr[mid] <= val <= arr[mid + 1]:
            span = arr[mid + 1] - arr[mid]
            return mid, (val - arr[mid]) / span if span > 1e-9 else 0.0
        if val < arr[mid]:
            hi = mid - 1
        else:
            lo = mid + 1
    idx = max(0, min(len(arr) - 2, lo))
    span = arr[idx + 1] - arr[idx]
    return idx, max(0.0, min(1.0, (val - arr[idx]) / span if span > 1e-9 else 0.0))


def build_valley_terrain(frames, spatial_idx, col_visual, mats):
    """
    Generates a SEPARATE clean 2D heightfield terrain grid (`E75_ValleyTerrain`) spanning 8.4 x 8.4 km
    around and below the E-75 highway:
      - Dense ~18 m spacing across the highway corridor, expanding smoothly to 8.4 km perimeter.
      - Mathematically clamped AT LEAST 2.5 m BELOW the nearest road spline point whenever a vertex
        is within 18 m of the road centerline, PLUS slope-capped out to 42 m and triangle-verified
        across all 1,629 road stations so mountains NEVER clip onto the road anywhere.
      - Also generates 2,150+ warm amber/gold valley village lights and returns `sample_valley_z(x, y)`
        so outer trees & rocks sit flush on `E75_ValleyTerrain`.
    """
    xs = [fr["pos"].x for fr in frames]
    ys = [fr["pos"].y for fr in frames]
    min_x, max_x = min(xs), max(xs)
    min_y, max_y = min(ys), max(ys)
    cx = 0.5 * (min_x + max_x)
    cy = 0.5 * (min_y + max_y)

    half_span = 4200.0
    # Dense ~18 m grid in the highway corridor bounding box, smooth expansion to 8.4 km vista
    grid_x = build_nonuniform_axis(min_x - 180.0, max_x + 180.0, cx, half_span, core_step=18.0, outer_steps=20)
    grid_y = build_nonuniform_axis(min_y - 180.0, max_y + 180.0, cy, half_span, core_step=18.0, outer_steps=20)
    nx = len(grid_x)
    ny = len(grid_y)

    z_grid = [[0.0] * nx for _ in range(ny)]
    d_grid = [[0.0] * nx for _ in range(ny)]

    for gy, wy in enumerate(grid_y):
        for gx, wx in enumerate(grid_x):
            d_road, near_rz, side_m, _, _ = spatial_idx.nearest_road_info(wx, wy)
            d_grid[gy][gx] = d_road

            # Macro 8.4 km Himalayan ranges & deep Islamabad/Barakahu valley basin
            rx = (wx - cx) / half_span
            ry = (wy - cy) / half_span
            rad = math.hypot(rx, ry)

            macro_ridge = ridged_fbm_2d(wx * 0.00055 + 3.7, wy * 0.00055 - 8.2, octaves=5)
            med_spurs = ridged_fbm_2d(wx * 0.0018 - 11.1, wy * 0.0018 + 6.4, octaves=4)
            fine_crag = ridged_fbm_2d(wx * 0.0075 + 5.2, wy * 0.0075 - 3.9, octaves=3)
            valley_hills = fbm_2d(wx * 0.0011 + 1.9, wy * 0.0011 + 4.5, octaves=3)

            west_massif = smoothstep(-0.15, 0.75, (cx - wx) / 2400.0) * 340.0
            outer_bowl = smoothstep(0.32, 1.05, rad)

            macro_z = (
                -285.0
                + valley_hills * 135.0
                + med_spurs * 165.0
                + west_massif * (0.45 + 0.75 * macro_ridge)
                + outer_bowl * (360.0 + 680.0 * macro_ridge)
            )

            # Local Himalayan cliff (right side: side_m > 0) vs deep pine ravine (left side: side_m < 0)
            side_t = smoothstep(-14.0, 14.0, side_m)  # 0 on left ravine, 1 on right cliff
            d_eff = max(0.0, d_road - 18.0)

            right_local_z = (
                near_rz
                - 1.0
                + d_eff * 0.62
                + (med_spurs - 0.35) * min(55.0, d_eff * 0.34)
                + (fine_crag - 0.45) * min(16.0, d_eff * 0.14)
            )
            left_local_z = (
                near_rz
                - 7.5
                - d_eff * 0.78
                + (med_spurs - 0.45) * min(42.0, d_eff * 0.25)
                + (fine_crag - 0.50) * min(10.0, d_eff * 0.09)
            )
            local_z = left_local_z * (1.0 - side_t) + right_local_z * side_t

            # Smooth blend from local mountain slopes near highway to macro Himalayan basin/ranges
            w_local = 1.0 - smoothstep(130.0, 420.0, d_road)
            vz = macro_z * (1.0 - w_local) + local_z * w_local

            # CRITICAL ROAD-CLEARANCE CLAMP:
            # Every vertex within 18.0 m of road centerline is clamped >= 2.5 m BELOW nearest road spline point!
            if d_road <= 18.0:
                vz = min(vz, near_rz - 2.65)
            elif d_road <= 46.0:
                # Slope-cap transition zone so diagonal triangle edges across the 18 m boundary stay below asphalt
                ramp_cap = near_rz - 2.65 + (d_road - 18.0) * 0.46
                vz = min(vz, ramp_cap)

            z_grid[gy][gx] = vz

    # Exact post-grid triangle clearance pass across ALL 1,629 road stations (left edge, center, right edge)
    # Guarantees that even diagonal triangle faces spanning across a road bend NEVER rise near the asphalt!
    def eval_cell_tri_z(ix, iy, tx, ty):
        z00 = z_grid[iy][ix]
        z10 = z_grid[iy][ix + 1]
        z01 = z_grid[iy + 1][ix]
        z11 = z_grid[iy + 1][ix + 1]
        # Quad split (00, 10, 11) and (00, 11, 01)
        if tx >= ty:
            return z00 + (z10 - z00) * tx + (z11 - z10) * ty
        return z00 + (z11 - z01) * tx + (z01 - z00) * ty

    for _pass in range(2):
        for fr in frames:
            for u_off in (-8.5, -4.25, 0.0, 4.25, 8.5):
                pt = road_surface_point(fr, u_off)
                ix, tx = _find_bracket(grid_x, pt.x)
                iy, ty = _find_bracket(grid_y, pt.y)
                z_tri = eval_cell_tri_z(ix, iy, tx, ty)
                if z_tri > pt.z - 2.15:
                    ceiling = pt.z - 2.60
                    for dy in (0, 1):
                        for dx in (0, 1):
                            if z_grid[iy + dy][ix + dx] > ceiling:
                                z_grid[iy + dy][ix + dx] = ceiling

    # Verify clearance mathematically over every single road sample!
    max_delta = -1e9
    clip_count = 0
    for fr in frames:
        for u_off in (-8.5, -4.25, 0.0, 4.25, 8.5):
            pt = road_surface_point(fr, u_off)
            ix, tx = _find_bracket(grid_x, pt.x)
            iy, ty = _find_bracket(grid_y, pt.y)
            delta = eval_cell_tri_z(ix, iy, tx, ty) - pt.z
            if delta > max_delta:
                max_delta = delta
            if delta > -1.0:
                clip_count += 1

    print(
        f"E75_ValleyTerrain ({nx}x{ny} = {nx * ny} verts) road clearance verified: "
        f"max(terrain_z - road_z) = {max_delta:+.2f} m | clips = {clip_count}"
    )
    assert max_delta < -1.0, f"Terrain clearance check failed: max_delta={max_delta}"

    # Build triangulated Blender mesh (`E75_ValleyTerrain`) matching our exact diagonal split!
    v_verts, v_uvs, v_faces = [], [], []
    for gy, wy in enumerate(grid_y):
        for gx, wx in enumerate(grid_x):
            v_verts.append((wx, wy, z_grid[gy][gx]))
            v_uvs.append((wx / 80.0, wy / 80.0))

    for gy in range(ny - 1):
        r0 = gy * nx
        r1 = (gy + 1) * nx
        for gx in range(nx - 1):
            # Consistent CCW upward triangles: (00, 10, 11) and (00, 11, 01)
            v_faces.append((r0 + gx, r0 + gx + 1, r1 + gx + 1))
            v_faces.append((r0 + gx, r1 + gx + 1, r1 + gx))

    create_mesh_object(
        "E75_ValleyTerrain", v_verts, v_faces, uvs=v_uvs,
        materials=[mats["cliff_rock"]], collection=col_visual, smooth=True,
    )

    def sample_valley_z(px, py):
        ix, tx = _find_bracket(grid_x, px)
        iy, ty = _find_bracket(grid_y, py)
        return eval_cell_tri_z(ix, iy, tx, ty)

    # Scatter 2,150+ distant warm amber/gold hillside village & Islamabad valley lights on lower ridges & valley floor
    rng = random.Random(75999)
    village_lights = []
    candidate_cells = []
    for gy in range(4, ny - 4, 3):
        for gx in range(4, nx - 4, 3):
            wx, wy = grid_x[gx], grid_y[gy]
            vz = z_grid[gy][gx]
            d_road = d_grid[gy][gx]
            if 220.0 < d_road < 3400.0 and vz < 185.0:
                candidate_cells.append((wx, wy, vz))

    rng.shuffle(candidate_cells)
    clusters = candidate_cells[:22]

    target_lights = 2150
    attempts = 0
    while len(village_lights) < target_lights and attempts < target_lights * 6:
        attempts += 1
        if clusters and rng.random() < 0.82:
            c_wx, c_wy, _ = rng.choice(clusters)
            spread = rng.choice([110.0, 220.0, 420.0])
            lx = c_wx + rng.gauss(0.0, spread)
            ly = c_wy + rng.gauss(0.0, spread)
        else:
            lx = cx + rng.uniform(-3600.0, 3600.0)
            ly = cy + rng.uniform(-3600.0, 3600.0)

        if abs(lx - cx) > half_span * 0.94 or abs(ly - cy) > half_span * 0.94:
            continue
        d_road, near_rz = spatial_idx.min_dist_and_nearest_z(lx, ly)
        if d_road < 185.0:
            continue
        lz = sample_valley_z(lx, ly) + 2.2
        if lz > near_rz + 65.0 and d_road < 1400.0:
            continue

        intensity = round(rng.uniform(0.45, 1.35), 2)
        village_lights.append([round(lx, 1), round(lz, 1), round(-ly, 1), intensity])

    print(f"Built 8.4x8.4 km E75_ValleyTerrain + {len(village_lights)} hillside village lights")
    return sample_valley_z, village_lights


def build_visual_highway_and_mountains(frames, spatial_idx, col_visual, mats):
    """
    1. Builds the separate road-clamped 2D heightfield `E75_ValleyTerrain`.
    2. Precomputes the retaining wall profile and strictly 10 m-wide left/right roadside embankments
       (using pure local `fr["r2"]` so embankments NEVER self-intersect or fold across curves).
    3. Slices ALL swept road, center barrier, W-beam guardrails, retaining walls, and 10 m embankments
       into sequential 250 m chunk objects named `RoadChunk_0`, `RoadChunk_1`, ... in `e75_visual.glb`.
    """
    n = len(frames)
    world_up = Vector((0.0, 0.0, 1.0))

    # ---- A. Separate 2D Heightfield Terrain (`E75_ValleyTerrain`) ----
    sample_valley_z, village_lights = build_valley_terrain(frames, spatial_idx, col_visual, mats)

    # ---- B. Precompute Retaining Wall Heights & 10 m Swept Roadside Embankment Grids ----
    wall_heights = []
    for fr in frames:
        s = fr["s"]
        cut_signal = math.sin(s * 0.011 + 0.4) + 0.55 * math.cos(s * 0.027) - fr["curv"] * 45.0
        gate = smoothstep(-0.15, 0.32, cut_signal)
        if abs(s - 250.0) < 22.0:
            gate *= smoothstep(10.0, 22.0, abs(s - 250.0))
        if abs(s - 1800.0) < 24.0:
            gate *= smoothstep(12.0, 24.0, abs(s - 1800.0))
        wh = 0.35 + gate * (3.4 + 1.35 * fbm_2d(s * 0.02, 3.1, octaves=2))
        wall_heights.append(wh)

    left_grid, right_grid = [], []
    left_skirt, right_skirt = [], []
    for i, fr in enumerate(frames):
        edge_l = road_surface_point(fr, -8.5)
        edge_r = road_surface_point(fr, 8.5)
        wh = wall_heights[i]

        # Strictly 10 m wide on LEFT using pure local fr["r2"] (never bends into road!)
        row_l = []
        for d in L_D:
            if d <= 1e-6:
                row_l.append(edge_l.copy())
                continue
            base_dz, amp = interp_base(LEFT_BASE, d)
            xy = edge_l - fr["r2"] * d
            z = edge_l.z + rocky_terrain_dz(xy.x, xy.y, base_dz, amp, d, False)
            row_l.append(Vector((xy.x, xy.y, z)))
        left_grid.append(row_l)
        lp_out = row_l[-1]
        z_vl = sample_valley_z(lp_out.x, lp_out.y)
        left_skirt.append(Vector((lp_out.x, lp_out.y, min(lp_out.z - 2.5, z_vl - 2.2))))

        # Strictly 10 m wide on RIGHT using pure local fr["r2"]
        row_r = []
        for d in R_D:
            if d <= 1e-6:
                row_r.append(edge_r.copy())
                continue
            base_dz, amp = interp_base(RIGHT_BASE, d)
            xy = edge_r + fr["r2"] * d
            dz = rocky_terrain_dz(xy.x, xy.y, base_dz, amp, d, True)
            if wh > 1.0 and 1.4 <= d <= 4.5:
                dz = max(dz, wh * (0.92 if d < 1.8 else 0.97))
            z = edge_r.z + dz
            row_r.append(Vector((xy.x, xy.y, z)))
        right_grid.append(row_r)
        rp_out = row_r[-1]
        z_vr = sample_valley_z(rp_out.x, rp_out.y)
        right_skirt.append(Vector((rp_out.x, rp_out.y, min(rp_out.z - 3.0, z_vr - 2.2))))

    # ---- C. Slice Road, Barriers, Guardrails, Retaining Walls & 10 m Embankments into 250 m Chunks ----
    asphalt_u = [-8.5, -7.5, -4.25, -0.45, 0.0, 0.45, 4.25, 7.5, 8.5]
    m_cols = len(asphalt_u)

    f_prof = [
        (-0.345, -0.05), (-0.345, 0.075), (-0.318, 0.098), (-0.215, 0.255), (-0.205, 0.272),
        (-0.118, 0.782), (-0.102, 0.812), (-0.072, 0.825),
        (0.072, 0.825), (0.102, 0.812), (0.118, 0.782),
        (0.205, 0.272), (0.215, 0.255), (0.318, 0.098), (0.345, 0.075), (0.345, -0.05),
    ]
    f_hard = (1, 3, 5, 7, 8, 10, 12, 14)
    rail_prof = [(-0.052, 0.822), (-0.052, 0.905), (0.052, 0.905), (0.052, 0.822)]
    wb_loop, wb_hard = wbeam_profile()
    rw_prof = [(8.92, -0.35), (9.32, 1.00), (9.30, 1.04), (9.95, 1.04), (10.20, -0.20)]
    rwp_n = len(rw_prof)

    # Material slots inside every RoadChunk_k:
    # 0: Mat_E75_Asphalt, 1: Barrier_Concrete, 2: Guardrail_Steel,
    # 3: Mat_Stone_Masonry, 4: Mat_Concrete_Structure, 5: Mat_Himalayan_Mountain
    chunk_mats = [
        mats["asphalt"],
        mats["barrier_concrete"],
        mats["guardrail_steel"],
        mats["stone_masonry"],
        mats["concrete"],
        mats["cliff_rock"],
    ]

    chunk_ranges = compute_chunk_ranges(frames, CHUNK_SIZE)
    l_cols = len(L_D) + 1  # +1 for outer terrain-tuck skirt
    r_cols = len(R_D) + 1  # +1 for outer terrain-tuck skirt

    def barrier_pt(fr, p):
        return road_surface_point(fr, 0.0) + fr["r_bank"] * p[0] + fr["u_bank"] * p[1]

    for chunk_idx, i_start, i_end in chunk_ranges:
        sub_frames = frames[i_start:i_end + 1]
        sn = len(sub_frames)
        c_verts, c_uvs, c_faces, c_mats = [], [], [], []

        # 1) Asphalt (slot 0)
        a_base = len(c_verts)
        for fr in sub_frames:
            v_coord = fr["s"] / 12.0
            for u in asphalt_u:
                pt = road_surface_point(fr, u)
                c_verts.append((pt.x, pt.y, pt.z))
                c_uvs.append(((u + 8.5) / 17.0, v_coord))
        for i in range(sn - 1):
            r0 = a_base + i * m_cols
            r1 = a_base + (i + 1) * m_cols
            for j in range(m_cols - 1):
                c_faces.append((r0 + j, r0 + j + 1, r1 + j + 1, r1 + j))
                c_mats.append(0)

        # 2) Center Jersey Barrier (slot 1) + Top Steel Mounting Rail (slot 2)
        sweep_profile(sub_frames, f_prof, barrier_pt, c_verts, c_uvs, c_faces, c_mats, 1,
                      hard=f_hard, closed=False, flip=False, v_len=4.0)
        sweep_profile(sub_frames, rail_prof, barrier_pt, c_verts, c_uvs, c_faces, c_mats, 2,
                      hard=(0, 1, 2, 3), closed=True, flip=False, v_len=4.0)

        # 3) Left & Right Corrugated W-Beam Guardrails (slot 2)
        for side_sign in (-1.0, 1.0):
            def rail_pt(fr, p, side_sign=side_sign):
                toward = fr["r_bank"] * (-side_sign)
                return road_surface_point(fr, side_sign * 8.38) + toward * p[0] + fr["u_bank"] * p[1]

            sweep_profile(sub_frames, wb_loop, rail_pt, c_verts, c_uvs, c_faces, c_mats, 2,
                          hard=wb_hard, closed=True, flip=(side_sign < 0), v_len=4.0)

        # 4) Murree Stone Retaining Wall + Concrete Coping (slots 3 & 4)
        rw_base = len(c_verts)
        for k_sub, fr in enumerate(sub_frames):
            gi = i_start + k_sub
            wh = wall_heights[gi]
            edge_pt = road_surface_point(fr, 8.5)
            for k, (u_pos, h_unit) in enumerate(rw_prof):
                hz = h_unit * wh if h_unit > 0 else h_unit
                pt = edge_pt + fr["r2"] * (u_pos - 8.5) + world_up * hz
                c_verts.append((pt.x, pt.y, pt.z))
                c_uvs.append((k * 0.5, fr["s"] / 3.0))
        for i in range(sn - 1):
            gi = i_start + i
            if wall_heights[gi] < 0.65 and wall_heights[gi + 1] < 0.65:
                continue
            r0 = rw_base + i * rwp_n
            r1 = rw_base + (i + 1) * rwp_n
            for j in range(rwp_n - 1):
                c_faces.append((r0 + j, r0 + j + 1, r1 + j + 1, r1 + j))
                c_mats.append(4 if j in (1, 2) else 3)
        for gi in range(i_start, i_end):
            if gi >= 4 and gi <= n - 5 and gi % 4 == 0 and wall_heights[gi] >= 2.2:
                fr = frames[gi]
                add_oriented_box(c_verts, c_uvs, c_faces, c_mats, road_surface_point(fr, 8.5),
                                 fr["r2"], fr["f2"], world_up, 0.34, 0.85, -0.35, 0.35, -0.2, wall_heights[gi] * 0.96, 3)

        # 5) 10 m Left & Right Swept Roadside Embankments + Skirt + Under-Roadbed Apron (slot 5)
        l_base = len(c_verts)
        for k_sub, fr in enumerate(sub_frames):
            gi = i_start + k_sub
            # Skirt -> outer 10m -> ... -> road edge (increasing u)
            sp = left_skirt[gi]
            c_verts.append((sp.x, sp.y, sp.z))
            c_uvs.append((-(8.5 + L_D[-1] + 2.5) / 16.0, fr["s"] / 16.0))
            for k in range(len(L_D) - 1, -1, -1):
                p = left_grid[gi][k]
                c_verts.append((p.x, p.y, p.z))
                c_uvs.append((-(8.5 + L_D[k]) / 16.0, fr["s"] / 16.0))
        for i in range(sn - 1):
            r0 = l_base + i * l_cols
            r1 = l_base + (i + 1) * l_cols
            for j in range(l_cols - 1):
                c_faces.append((r0 + j, r0 + j + 1, r1 + j + 1, r1 + j))
                c_mats.append(5)

        r_base = len(c_verts)
        for k_sub, fr in enumerate(sub_frames):
            gi = i_start + k_sub
            # Road edge -> outer 10m -> skirt (increasing u)
            for k in range(len(R_D)):
                p = right_grid[gi][k]
                c_verts.append((p.x, p.y, p.z))
                c_uvs.append(((8.5 + R_D[k]) / 16.0, fr["s"] / 16.0))
            sp = right_skirt[gi]
            c_verts.append((sp.x, sp.y, sp.z))
            c_uvs.append(((8.5 + R_D[-1] + 2.5) / 16.0, fr["s"] / 16.0))
        for i in range(sn - 1):
            r0 = r_base + i * r_cols
            r1 = r_base + (i + 1) * r_cols
            for j in range(r_cols - 1):
                c_faces.append((r0 + j, r0 + j + 1, r1 + j + 1, r1 + j))
                c_mats.append(5)

        # Sealed under-roadbed rock apron
        u_base = len(c_verts)
        for k_sub, fr in enumerate(sub_frames):
            gi = i_start + k_sub
            lp = left_grid[gi][1]
            rp = right_grid[gi][1]
            c_verts.append((lp.x, lp.y, lp.z - 3.2))
            c_uvs.append((-(8.5 + L_D[1]) / 16.0, fr["s"] / 16.0))
            c_verts.append((rp.x, rp.y, rp.z - 3.2))
            c_uvs.append(((8.5 + R_D[1]) / 16.0, fr["s"] / 16.0))
        for i in range(sn - 1):
            b0 = u_base + i * 2
            b1 = u_base + (i + 1) * 2
            c_faces.append((b0 + 1, b0, b1, b1 + 1))
            c_mats.append(5)

        create_mesh_object(
            f"RoadChunk_{chunk_idx}", c_verts, c_faces, uvs=c_uvs,
            materials=chunk_mats, mat_indices=c_mats,
            collection=col_visual, smooth=True,
        )

    print(f"Built {len(chunk_ranges)} sequential 250 m chunks: RoadChunk_0 .. RoadChunk_{len(chunk_ranges) - 1} (10 m embankments)")

    # ---- D. Overpass (1.8 km) & NHA Gantry + Sign (250 m) ----
    build_overpass(frames[min(n - 2, int(round(1800.0 / 4.0)))], col_visual, mats)
    build_nha_gantry(frames[min(n - 2, int(round(250.0 / 4.0)))], col_visual, mats)

    return left_grid, right_grid, wall_heights, sample_valley_z, village_lights, len(chunk_ranges)


def build_overpass(fr, col_visual, mats):
    pos = fr["pos"]
    ax_x, ax_y, ax_z = fr["r2"], fr["f2"], Vector((0.0, 0.0, 1.0))
    verts, uvs, faces, mat_idx = [], [], [], []

    add_oriented_box(verts, uvs, faces, mat_idx, pos, ax_x, ax_y, ax_z, -10.4, -9.1, -1.3, 1.3, -4.0, 6.2, 0)
    add_oriented_box(verts, uvs, faces, mat_idx, pos, ax_x, ax_y, ax_z, 9.1, 10.4, -1.3, 1.3, -1.0, 6.2, 0)
    add_oriented_box(verts, uvs, faces, mat_idx, pos, ax_x, ax_y, ax_z, -0.32, 0.32, -0.9, 0.9, 0.8, 5.85, 0)
    for px in (-9.75, 0.0, 9.75):
        add_oriented_box(verts, uvs, faces, mat_idx, pos, ax_x, ax_y, ax_z, px - 1.1, px + 1.1, -1.5, 1.5, 5.45, 5.85, 0)

    add_oriented_box(verts, uvs, faces, mat_idx, pos, ax_x, ax_y, ax_z, -11.2, 11.2, -1.45, 1.45, 5.85, 6.45, 0)
    add_oriented_box(verts, uvs, faces, mat_idx, pos, ax_x, ax_y, ax_z, -11.2, 11.2, -1.52, -1.32, 6.45, 7.35, 0)
    add_oriented_box(verts, uvs, faces, mat_idx, pos, ax_x, ax_y, ax_z, -11.2, 11.2, 1.32, 1.52, 6.45, 7.35, 0)

    for sx in range(-10, 11, 2):
        add_oriented_box(verts, uvs, faces, mat_idx, pos, ax_x, ax_y, ax_z, sx - 0.05, sx + 0.05, -1.42, -1.32, 7.35, 8.75, 1)
        add_oriented_box(verts, uvs, faces, mat_idx, pos, ax_x, ax_y, ax_z, sx - 0.05, sx + 0.05, 1.32, 1.42, 7.35, 8.75, 1)
    add_oriented_box(verts, uvs, faces, mat_idx, pos, ax_x, ax_y, ax_z, -11.4, 11.4, -1.68, 1.68, 8.75, 8.98, 1)

    for step_k in range(10):
        z_bot = step_k * 0.58
        y_s0 = 1.5 + step_k * 0.85
        add_oriented_box(verts, uvs, faces, mat_idx, pos, ax_x, ax_y, ax_z, 9.2, 10.7, y_s0, y_s0 + 0.95, z_bot, z_bot + 0.62, 0)
        add_oriented_box(verts, uvs, faces, mat_idx, pos, ax_x, ax_y, ax_z, -10.7, -9.2, -y_s0 - 0.95, -y_s0, z_bot - 1.2, z_bot + 0.62, 0)

    for lx in (-4.4, 4.4):
        add_oriented_box(verts, uvs, faces, mat_idx, pos, ax_x, ax_y, ax_z, lx - 0.6, lx + 0.6, -0.18, 0.18, 5.79, 5.85, 2)

    create_mesh_object(
        "E75_Overpass", verts, faces, uvs=uvs,
        materials=[mats["concrete"], mats["galvanized_steel"], mats["lamp_emissive"]],
        mat_indices=mat_idx, collection=col_visual, smooth=False,
    )


def build_nha_gantry(fr, col_visual, mats):
    pos = fr["pos"]
    ax_x, ax_y, ax_z = fr["r2"], fr["f2"], Vector((0.0, 0.0, 1.0))
    verts, uvs, faces, mat_idx = [], [], [], []

    for sx in (-9.4, 9.4):
        add_oriented_box(verts, uvs, faces, mat_idx, pos, ax_x, ax_y, ax_z, sx - 0.45, sx + 0.45, -0.65, 0.65, -1.5, 0.55, 1)
        for sy in (-0.42, 0.42):
            add_oriented_box(verts, uvs, faces, mat_idx, pos, ax_x, ax_y, ax_z, sx - 0.11, sx + 0.11, sy - 0.11, sy + 0.11, 0.55, 7.65, 0)
        for hz in (1.6, 2.8, 4.0, 5.2, 6.4, 7.5):
            add_oriented_box(verts, uvs, faces, mat_idx, pos, ax_x, ax_y, ax_z, sx - 0.08, sx + 0.08, -0.42, 0.42, hz - 0.06, hz + 0.06, 0)

    for sy in (-0.44, 0.44):
        for hz in (5.75, 7.45):
            add_oriented_box(verts, uvs, faces, mat_idx, pos, ax_x, ax_y, ax_z, -9.55, 9.55, sy - 0.08, sy + 0.08, hz - 0.08, hz + 0.08, 0)

    for k in range(-5, 6):
        tx = k * 1.9
        for sy in (-0.44, 0.44):
            add_oriented_box(verts, uvs, faces, mat_idx, pos, ax_x, ax_y, ax_z, tx - 0.05, tx + 0.05, sy - 0.05, sy + 0.05, 5.75, 7.45, 0)
        for hz in (5.75, 7.45):
            add_oriented_box(verts, uvs, faces, mat_idx, pos, ax_x, ax_y, ax_z, tx - 0.05, tx + 0.05, -0.44, 0.44, hz - 0.05, hz + 0.05, 0)

    add_oriented_box(verts, uvs, faces, mat_idx, pos, ax_x, ax_y, ax_z, -5.6, 5.6, -0.56, -0.46, 5.25, 7.85, 0)
    for lx in (-3.6, 0.0, 3.6):
        add_oriented_box(verts, uvs, faces, mat_idx, pos, ax_x, ax_y, ax_z, lx - 0.06, lx + 0.06, -1.18, -0.50, 7.76, 7.84, 0)
        add_oriented_box(verts, uvs, faces, mat_idx, pos, ax_x, ax_y, ax_z, lx - 0.34, lx + 0.34, -1.28, -0.98, 7.70, 7.82, 0)
        add_oriented_box(verts, uvs, faces, mat_idx, pos, ax_x, ax_y, ax_z, lx - 0.28, lx + 0.28, -1.24, -1.02, 7.66, 7.70, 2)

    create_mesh_object(
        "E75_NHA_Gantry", verts, faces, uvs=uvs,
        materials=[mats["galvanized_steel"], mats["concrete"], mats["lamp_emissive"]],
        mat_indices=mat_idx, collection=col_visual, smooth=False,
    )

    y_face = -0.585
    bl = pos + ax_x * (-5.50) + ax_y * y_face + ax_z * 5.30
    br = pos + ax_x * (+5.50) + ax_y * y_face + ax_z * 5.30
    tr = pos + ax_x * (+5.50) + ax_y * y_face + ax_z * 7.80
    tl = pos + ax_x * (-5.50) + ax_y * y_face + ax_z * 7.80

    create_mesh_object(
        "NHA_Sign_Face",
        [(bl.x, bl.y, bl.z), (br.x, br.y, br.z), (tr.x, tr.y, tr.z), (tl.x, tl.y, tl.z)],
        [(0, 1, 2, 3)],
        uvs=[(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)],
        materials=[mats["nha_sign"]],
        collection=col_visual,
        smooth=False,
    )


# ---------------------------------------------------------------------------
# 3. UPGRADE 3.1: SPLIT COLLIDER (Collider_Road friction=1.0 + Collider_Walls friction=0.0)
# ---------------------------------------------------------------------------

def build_split_physics_colliders(frames, col_collider):
    """
    Exports TWO separate clean triangulated colliders in e75_collider.glb:
      - Collider_Road: exact drivable asphalt surface (friction 1.0)
      - Collider_Walls: 2.4 m smooth vertical barrier walls on outer guardrails, center median,
                        and stage ends (friction 0.0, restitution 0.05) so guardrail scrapes glide cleanly!
    """
    n = len(frames)

    # 1. Collider_Road (left & right carriageway drivable tarmac strips, slightly extended 15cm under barriers so zero seam gap)
    road_u = [-8.55, -6.30, -4.25, -2.20, -0.25, 0.25, 2.20, 4.25, 6.30, 8.55]
    rc = len(road_u)
    r_verts = []
    r_tris = []

    for fr in frames:
        for u in road_u:
            pt = road_surface_point(fr, max(-8.5, min(8.5, u)))
            r_verts.append((pt.x, pt.y, pt.z))

    for i in range(n - 1):
        row0 = i * rc
        row1 = (i + 1) * rc
        for j in range(rc - 1):
            a, b, c, d = row0 + j, row0 + j + 1, row1 + j + 1, row1 + j
            r_tris.append((a, b, c))
            r_tris.append((a, c, d))

    create_mesh_object("Collider_Road", r_verts, r_tris, collection=col_collider, smooth=False)

    # 2. Collider_Walls (3 smooth closed 2.4m tall barrier tubes: left guardrail, center Jersey barrier, right guardrail + end walls)
    w_verts = []
    w_tris = []

    wall_loops = [
        # Left outer barrier box
        [(-8.72, -0.45), (-8.72, 2.45), (-8.36, 2.45), (-8.36, -0.45)],
        # Center median barrier box
        [(-0.36, -0.35), (-0.36, 2.45), (0.36, 2.45), (0.36, -0.35)],
        # Right outer barrier box
        [(8.36, -0.45), (8.36, 2.45), (8.72, 2.45), (8.72, -0.45)],
    ]

    for loop in wall_loops:
        lm = len(loop)
        v_start = len(w_verts)
        for fr in frames:
            ub = fr["u_bank"]
            for u, h_rel in loop:
                u_clamp = max(-8.5, min(8.5, u))
                surf = road_surface_point(fr, u_clamp)
                pt = surf + fr["r_bank"] * (u - u_clamp) + ub * h_rel
                w_verts.append((pt.x, pt.y, pt.z))

        for i in range(n - 1):
            r0 = v_start + i * lm
            r1 = v_start + (i + 1) * lm
            for j in range(lm):
                jn = (j + 1) % lm
                a, b, c, d = r0 + j, r0 + jn, r1 + jn, r1 + j
                w_tris.append((a, b, c))
                w_tris.append((a, c, d))

    # Transverse start & finish end-walls so car can't drive off ends of the 6.5 km stage
    for end_idx in (0, n - 1):
        fr = frames[end_idx]
        b_idx = len(w_verts)
        p0 = road_surface_point(fr, -8.7)
        p1 = road_surface_point(fr, 8.7)
        ub = fr["u_bank"]
        f2 = fr["f2"] * (-0.35 if end_idx == 0 else 0.35)
        pts = [
            p0 - ub * 0.4, p1 - ub * 0.4, p1 + ub * 2.5, p0 + ub * 2.5,
            p0 + f2 - ub * 0.4, p1 + f2 - ub * 0.4, p1 + f2 + ub * 2.5, p0 + f2 + ub * 2.5,
        ]
        for p in pts:
            w_verts.append((p.x, p.y, p.z))
        for q in ((0, 1, 2, 3), (5, 4, 7, 6), (0, 3, 7, 4), (1, 5, 6, 2), (3, 2, 6, 7)):
            w_tris.append((b_idx + q[0], b_idx + q[1], b_idx + q[2]))
            w_tris.append((b_idx + q[0], b_idx + q[2], b_idx + q[3]))

    create_mesh_object("Collider_Walls", w_verts, w_tris, collection=col_collider, smooth=False)
    print(f"Built split colliders: Collider_Road ({len(r_tris)} tris) + Collider_Walls ({len(w_tris)} tris)")


# ---------------------------------------------------------------------------
# 4. UPGRADE 2, 3 & 4 PROPS:
#    - 4 Real 3D Mesh Trees + 1 Volumetric 3D Shrub (Murree_Pine_Needles + Murree_Pine_Bark)
#    - Guardrail_Post (I-beam + spacer + hex bolt), Guardrail_Reflector_L/R
#    - AntiGlare_Blade (curved ribbed E-75 vane), Median_Reflector
#    - 3 Sculpted Angular 3D Cliff Boulders (Cliff_Rock_A, Cliff_Rock_B, Cliff_Rock_C)
# ---------------------------------------------------------------------------

def append_tapered_limb(verts, faces, loop_uvs, mat_idx, normals, pts_radii, sides=6, mat_slot=0, uv_v_scale=2.5):
    """Appends an organic curved 3D woody trunk or limb with seamless bark UVs."""
    start_v = len(verts)
    n_rings = len(pts_radii)
    world_up = Vector((0.0, 0.0, 1.0))

    arc = [0.0]
    for i in range(1, n_rings):
        arc.append(arc[-1] + (pts_radii[i][0] - pts_radii[i - 1][0]).length)
    total_arc = max(0.2, arc[-1])

    for r_i, (center, rad) in enumerate(pts_radii):
        if r_i == 0:
            tang = (pts_radii[1][0] - center).normalized()
        elif r_i == n_rings - 1:
            tang = (center - pts_radii[r_i - 1][0]).normalized()
        else:
            tang = (pts_radii[r_i + 1][0] - pts_radii[r_i - 1][0]).normalized()

        ref = Vector((1.0, 0.0, 0.0)) if abs(tang.dot(world_up)) > 0.92 else world_up
        ax1 = tang.cross(ref).normalized()
        ax2 = tang.cross(ax1).normalized()

        for k in range(sides):
            ang = (2.0 * math.pi * k) / sides
            # Subtle organic bark fluting near trunk base
            flute = 1.0 + (0.06 * math.sin(ang * 3.0 + r_i) if rad > 0.16 else 0.0)
            nrm = (ax1 * math.cos(ang) + ax2 * math.sin(ang)).normalized()
            p = center + nrm * (rad * flute)
            verts.append((p.x, p.y, p.z))
            normals.append((nrm.x, nrm.y, nrm.z))

    for r_i in range(n_rings - 1):
        b0 = start_v + r_i * sides
        b1 = start_v + (r_i + 1) * sides
        v0 = (arc[r_i] / total_arc) * uv_v_scale
        v1 = (arc[r_i + 1] / total_arc) * uv_v_scale
        for k in range(sides):
            kn = (k + 1) % sides
            u0 = k / float(sides)
            u1 = (k + 1) / float(sides)
            faces.append((b0 + k, b0 + kn, b1 + kn, b1 + k))
            loop_uvs.extend([u0, v0, u1, v0, u1, v1, u0, v1])
            mat_idx.append(mat_slot)


def append_sculpted_pine_bough(
    verts, faces, loop_uvs, mat_idx, normals,
    anchor, out_dir, length, width, thickness, droop, tip_curl, roll_rad,
    crown_center, mat_slot=1,
):
    """
    Appends a closed, volumetric 3D sculpted evergreen conifer bough pad (20 tris):
    - Arched upper needle ridge, drooping feathered left/right side margins, and tucked 3D underside
      so it reads as lush solid evergreen foliage from highway level, below, and above (never flat cards
      and never stacked smooth cones).
    - Blended outward-spherical + local-bough vertex normals for soft midnight moonlight shading.
    """
    world_up = Vector((0.0, 0.0, 1.0))
    fwd = out_dir.normalized()
    side = fwd.cross(world_up)
    side = Vector((1.0, 0.0, 0.0)) if side.length < 1e-4 else side.normalized()
    up_loc = side.cross(fwd).normalized()

    cr, sr = math.cos(roll_rad), math.sin(roll_rad)
    side_r = (side * cr + up_loc * sr).normalized()
    up_r = (up_loc * cr - side * sr).normalized()

    base_v = len(verts)
    # 3 diamond cross-section rings + 1 tapered bough apex tip
    ring_specs = (
        # (frac_len, half_width_frac, top_h_frac, bot_h_frac, edge_droop_frac)
        (0.00, 0.28, 0.56, -0.34, -0.10),
        (0.36, 0.54, 0.46, -0.30, -0.22),
        (0.74, 0.36, 0.26, -0.18, -0.16),
    )

    def bough_center_at(f):
        dz = -(f * f) * droop + (f * f * f) * tip_curl
        return anchor + fwd * (f * length) + up_r * dz

    def calc_normal(pt, local_dir):
        g_nrm = (pt - crown_center) + Vector((0.0, 0.0, 1.8))
        g_nrm = g_nrm.normalized() if g_nrm.length > 1e-4 else world_up
        l_nrm = local_dir.normalized() if local_dir.length > 1e-4 else up_r
        nrm = (g_nrm * 0.52 + l_nrm * 0.48).normalized()
        return (nrm.x, nrm.y, nrm.z)

    # Ring vertices: [top, right, bottom, left] per ring (4 verts * 3 rings = 12 verts)
    for f, hw_f, top_f, bot_f, edge_dr in ring_specs:
        c = bough_center_at(f)
        hw = width * hw_f
        pt_top = c + up_r * (thickness * top_f)
        pt_rgt = c + side_r * hw + up_r * (thickness * edge_dr)
        pt_bot = c + up_r * (thickness * bot_f)
        pt_lft = c - side_r * hw + up_r * (thickness * edge_dr)

        for pt, ldir in (
            (pt_top, up_r),
            (pt_rgt, side_r * 0.8 + up_r * 0.3),
            (pt_bot, -up_r * 0.7 + fwd * 0.25),
            (pt_lft, -side_r * 0.8 + up_r * 0.3),
        ):
            verts.append((pt.x, pt.y, pt.z))
            normals.append(calc_normal(pt, ldir))

    # Apex tip vertex (index base_v + 12)
    tip_pt = bough_center_at(1.0)
    verts.append((tip_pt.x, tip_pt.y, tip_pt.z))
    normals.append(calc_normal(tip_pt, fwd * 0.7 + up_r * 0.5))
    tip_idx = base_v + 12

    # Back cap closing the inner base so there are zero hollow back holes
    faces.append((base_v + 0, base_v + 3, base_v + 2, base_v + 1))
    loop_uvs.extend([0.5, 0.0, 0.0, 0.1, 0.5, 0.2, 1.0, 0.1])
    mat_idx.append(mat_slot)

    # 2 quad strips connecting rings 0->1 and 1->2 (8 quads)
    for r_i in range(2):
        r0 = base_v + r_i * 4
        r1 = base_v + (r_i + 1) * 4
        v0 = ring_specs[r_i][0]
        v1 = ring_specs[r_i + 1][0]
        for k in range(4):
            kn = (k + 1) % 4
            u0 = k * 0.25
            u1 = (k + 1) * 0.25
            # Outward winding: (r0+k, r1+k, r1+kn, r0+kn)
            faces.append((r0 + k, r1 + k, r1 + kn, r0 + kn))
            loop_uvs.extend([u0, v0, u0, v1, u1, v1, u1, v0])
            mat_idx.append(mat_slot)

    # 4 tapered triangles closing ring 2 -> tip_idx
    r2 = base_v + 8
    for k in range(4):
        kn = (k + 1) % 4
        u0 = k * 0.25
        u1 = (k + 1) * 0.25
        faces.append((r2 + k, tip_idx, r2 + kn))
        loop_uvs.extend([u0, 0.74, 0.5, 1.0, u1, 0.74])
        mat_idx.append(mat_slot)


def eval_polyline(pts_radii, frac):
    idx_f = max(0.0, min(1.0, frac)) * (len(pts_radii) - 1)
    i0 = min(len(pts_radii) - 2, int(idx_f))
    t = idx_f - i0
    p = pts_radii[i0][0].lerp(pts_radii[i0 + 1][0], t)
    r = pts_radii[i0][1] + (pts_radii[i0 + 1][1] - pts_radii[i0][1]) * t
    return p, r


def _build_full_evergreen_pine(
    name, H, base_radius, start_frac, n_tiers, base_spread, droop_amt, lean_xy, seed, col_props, mats,
    deodar_style=False,
):
    """
    Shared procedural builder for fuller, realistic 8-13 m Himalayan Pines & Deodar Cedars:
      - Bushy layered evergreen branches starting low at `start_frac` (~22%-25% of trunk height)
      - 5 to 7 dense overlapping 3D branch tiers tapering naturally to a full conical evergreen crown
      - Strictly matte dark forest-green materials (Matte_Pine_Foliage_Dark + Matte_Pine_Foliage_Mid,
        roughness=0.92, metallic=0.0, NO clearcoat) so leaves never reflect blinding white light.
    """
    rng = random.Random(seed)
    verts, faces, loop_uvs, mat_idx, normals = [], [], [], [], []
    crown_center = Vector((lean_xy[0] * 0.5, lean_xy[1] * 0.5, H * 0.56))

    # Tapered organic bark trunk (sunk 0.45 m below origin so slopes never show floating bases)
    trunk = [
        (Vector((0.0, 0.0, -0.45)), base_radius * 1.18),
        (Vector((lean_xy[0] * 0.12, lean_xy[1] * 0.12, H * 0.14)), base_radius * 0.90),
        (Vector((lean_xy[0] * 0.38, lean_xy[1] * 0.38, H * 0.38)), base_radius * 0.66),
        (Vector((lean_xy[0] * 0.72, lean_xy[1] * 0.72, H * 0.64)), base_radius * 0.42),
        (Vector((lean_xy[0] * 0.92, lean_xy[1] * 0.92, H * 0.86)), base_radius * 0.20),
        (Vector((lean_xy[0], lean_xy[1], H * 0.97)), 0.032),
    ]
    append_tapered_limb(verts, faces, loop_uvs, mat_idx, normals, trunk, sides=6, mat_slot=0, uv_v_scale=3.2)

    # 5-7 dense overlapping conical evergreen branch tiers starting low at ~22%-25% H
    for ti in range(n_tiers):
        tf = ti / float(max(1, n_tiers - 1))  # 0.0 (bottom tier) -> 1.0 (top tier)
        hf = start_frac + (0.91 - start_frac) * tf
        bp, br = eval_polyline(trunk, hf)

        # Natural full conical taper with slight organic fullness in lower-mid crown
        cone_env = (1.0 - 0.76 * (tf ** 1.05)) * (1.0 + 0.08 * math.sin(tf * math.pi))
        tier_len = base_spread * cone_env
        n_boughs = max(4, int(round(7.5 - 3.0 * tf)))
        az_offset = ti * 0.82 + rng.uniform(-0.18, 0.18)

        for bi in range(n_boughs):
            az = az_offset + (2.0 * math.pi * bi) / float(n_boughs) + rng.uniform(-0.16, 0.16)
            blen = tier_len * rng.uniform(0.88, 1.14)
            # Lower tiers sweep slightly downward/outward; upper tiers angle upward into the conical crown
            if deodar_style:
                pitch = -0.14 + 0.42 * tf + rng.uniform(-0.06, 0.06)
            else:
                pitch = -0.05 + 0.46 * tf + rng.uniform(-0.07, 0.07)

            bdir = Vector((math.cos(az), math.sin(az), pitch)).normalized()
            anchor = bp + Vector((math.cos(az) * (br * 0.45), math.sin(az) * (br * 0.45), rng.uniform(-0.14, 0.14)))
            b_width = blen * rng.uniform(0.56, 0.70)
            b_thick = max(0.38, blen * rng.uniform(0.28, 0.36))
            b_droop = blen * droop_amt * (1.12 - 0.45 * tf)
            b_curl = blen * (0.14 if deodar_style else 0.18) * (1.0 - 0.3 * tf)

            # Alternate dark inner-tier matte green (slot 1) and mid-forest matte green (slot 2) for rich depth
            m_slot = 1 if (ti < 2 or (bi + ti) % 3 == 0) else 2

            append_sculpted_pine_bough(
                verts, faces, loop_uvs, mat_idx, normals,
                anchor=anchor,
                out_dir=bdir,
                length=blen,
                width=b_width,
                thickness=b_thick,
                droop=b_droop,
                tip_curl=b_curl,
                roll_rad=rng.uniform(-0.22, 0.22),
                crown_center=crown_center,
                mat_slot=m_slot,
            )

            # Add feathery interlocking lateral sub-bough on lower & mid tiers so canopy is dense & continuous
            if tf < 0.72 and (bi % 2 == 0 or ti < 2):
                side_sign = 1.0 if ((bi + ti) % 2 == 0) else -1.0
                sub_az = az + side_sign * rng.uniform(0.42, 0.58)
                sub_dir = Vector((math.cos(sub_az), math.sin(sub_az), pitch + 0.08)).normalized()
                sub_anchor = anchor + bdir * (blen * 0.32) + Vector((0.0, 0.0, 0.10))
                sub_len = blen * rng.uniform(0.58, 0.72)
                append_sculpted_pine_bough(
                    verts, faces, loop_uvs, mat_idx, normals,
                    anchor=sub_anchor,
                    out_dir=sub_dir,
                    length=sub_len,
                    width=sub_len * 0.68,
                    thickness=max(0.32, sub_len * 0.32),
                    droop=sub_len * droop_amt * 0.85,
                    tip_curl=sub_len * 0.16,
                    roll_rad=side_sign * 0.24,
                    crown_center=crown_center,
                    mat_slot=2 if m_slot == 1 else 1,
                )

    # Full conical evergreen apex spire (5 upward-tapered interlocking crown shoots)
    top_p, _ = eval_polyline(trunk, 0.90)
    for k in range(5):
        az = (2.0 * math.pi * k) / 5.0 + rng.uniform(-0.15, 0.15)
        cd = Vector((math.cos(az) * 0.42, math.sin(az) * 0.42, 0.90)).normalized()
        spire_len = max(1.15, H * 0.125) * rng.uniform(0.90, 1.12)
        append_sculpted_pine_bough(
            verts, faces, loop_uvs, mat_idx, normals,
            anchor=top_p + Vector((0.0, 0.0, -0.25 + k * 0.08)),
            out_dir=cd,
            length=spire_len,
            width=spire_len * 0.56,
            thickness=spire_len * 0.34,
            droop=spire_len * 0.08,
            tip_curl=spire_len * 0.06,
            roll_rad=rng.uniform(-0.20, 0.20),
            crown_center=crown_center,
            mat_slot=2,
        )

    obj = create_mesh_object(
        name, verts, faces, loop_uvs=loop_uvs,
        materials=[mats["murree_bark"], mats["pine_matte_dark"], mats["pine_matte_mid"]],
        mat_indices=mat_idx, custom_vert_normals=normals, collection=col_props, smooth=True,
    )
    tri_count = sum(len(p.vertices) - 2 for p in obj.data.polygons)
    print(f"Built {name} (H={H:.1f}m, {n_tiers} tiers from {int(start_frac*100)}% H): {tri_count} tris")
    return obj


def build_chir_pine_tall_a(col_props, mats):
    """Chir_Pine_Tall_A (12.2 m): Full 7-tier Himalayan pine starting bushy branches at 25% H."""
    return _build_full_evergreen_pine(
        "Chir_Pine_Tall_A", H=12.2, base_radius=0.28, start_frac=0.25, n_tiers=7,
        base_spread=3.35, droop_amt=0.22, lean_xy=(0.24, -0.14), seed=75111,
        col_props=col_props, mats=mats, deodar_style=False,
    )


def build_chir_pine_tall_b(col_props, mats):
    """Chir_Pine_Tall_B (10.8 m): Full 6-tier slightly curved Himalayan pine starting at 24% H."""
    return _build_full_evergreen_pine(
        "Chir_Pine_Tall_B", H=10.8, base_radius=0.26, start_frac=0.24, n_tiers=6,
        base_spread=3.10, droop_amt=0.24, lean_xy=(-0.30, 0.18), seed=75222,
        col_props=col_props, mats=mats, deodar_style=False,
    )


def build_chir_pine_young_c(col_props, mats):
    """Chir_Pine_Young_C (8.8 m): Bushy 5-tier younger Himalayan pine starting at 22% H."""
    return _build_full_evergreen_pine(
        "Chir_Pine_Young_C", H=8.8, base_radius=0.21, start_frac=0.22, n_tiers=5,
        base_spread=2.70, droop_amt=0.19, lean_xy=(0.12, 0.10), seed=75333,
        col_props=col_props, mats=mats, deodar_style=False,
    )


def build_deodar_cedar_a(col_props, mats):
    """Deodar_Cedar_A (11.6 m): Wide 7-tier drooping Himalayan Deodar Cedar starting at 22% H."""
    return _build_full_evergreen_pine(
        "Deodar_Cedar_A", H=11.6, base_radius=0.27, start_frac=0.22, n_tiers=7,
        base_spread=3.65, droop_amt=0.30, lean_xy=(-0.15, -0.12), seed=75444,
        col_props=col_props, mats=mats, deodar_style=True,
    )


def build_hillside_shrub_a(col_props, mats):
    """
    Hillside_Shrub_A (~2.2 m wide, 1.5 m tall):
    Dense volumetric multi-bough matte dark forest-green mountain scrub (~220 tris).
    """
    rng = random.Random(75555)
    verts, faces, loop_uvs, mat_idx, normals = [], [], [], [], []
    crown_center = Vector((0.0, 0.0, 0.38))

    for k in range(7):
        az = (2.0 * math.pi * k) / 7.0 + rng.uniform(-0.20, 0.20)
        pitch = rng.uniform(0.18, 0.45)
        d = Vector((math.cos(az), math.sin(az), pitch)).normalized()
        append_sculpted_pine_bough(
            verts, faces, loop_uvs, mat_idx, normals,
            anchor=Vector((0.0, 0.0, 0.10)),
            out_dir=d,
            length=rng.uniform(0.95, 1.28),
            width=rng.uniform(0.68, 0.88),
            thickness=rng.uniform(0.45, 0.60),
            droop=0.22,
            tip_curl=0.10,
            roll_rad=rng.uniform(-0.25, 0.25),
            crown_center=crown_center,
            mat_slot=1 if k % 2 == 0 else 2,
        )

    for k in range(4):
        az = (2.0 * math.pi * k) / 4.0 + 0.45
        d = Vector((math.cos(az) * 0.55, math.sin(az) * 0.55, 0.82)).normalized()
        append_sculpted_pine_bough(
            verts, faces, loop_uvs, mat_idx, normals,
            anchor=Vector((0.0, 0.0, 0.28)),
            out_dir=d,
            length=rng.uniform(0.75, 0.98),
            width=0.62,
            thickness=0.45,
            droop=0.10,
            tip_curl=0.05,
            roll_rad=rng.uniform(-0.25, 0.25),
            crown_center=crown_center,
            mat_slot=2,
        )

    obj = create_mesh_object(
        "Hillside_Shrub_A", verts, faces, loop_uvs=loop_uvs,
        materials=[mats["murree_bark"], mats["pine_matte_dark"], mats["pine_matte_mid"]],
        mat_indices=mat_idx, custom_vert_normals=normals, collection=col_props, smooth=True,
    )
    print(f"Built Hillside_Shrub_A: {sum(len(p.vertices)-2 for p in obj.data.polygons)} tris")
    return obj


# ---- UPGRADE 3 PROPS: Guardrail_Post, Delineators, AntiGlare_Blade, Median_Reflector ----

def build_guardrail_post_prop(col_props, mats):
    """
    Galvanized steel W-section I-beam support post + offset blockout spacer + hex washer bolt head.
    Local +X faces TOWARD the road, origin (0,0,0) aligns directly with the W-beam rail anchor (u = +-8.38 m).
    """
    verts, uvs, faces, mat_idx = [], [], [], []
    ax_x, ax_y, ax_z = Vector((1.0, 0.0, 0.0)), Vector((0.0, 1.0, 0.0)), Vector((0.0, 0.0, 1.0))
    orig = Vector((0.0, 0.0, 0.0))

    # W150x13 steel I-beam post: front flange, central web, rear flange (sunk -0.38m into shoulder)
    add_oriented_box(verts, uvs, faces, mat_idx, orig, ax_x, ax_y, ax_z, -0.165, -0.148, -0.068, 0.068, -0.38, 0.825, 0)
    add_oriented_box(verts, uvs, faces, mat_idx, orig, ax_x, ax_y, ax_z, -0.282, -0.165, -0.009, 0.009, -0.38, 0.825, 0)
    add_oriented_box(verts, uvs, faces, mat_idx, orig, ax_x, ax_y, ax_z, -0.300, -0.282, -0.068, 0.068, -0.38, 0.825, 0)

    # Offset steel C-spacer blockout behind W-beam sheet (x = -0.148 .. -0.045, z = 0.475 .. 0.768)
    add_oriented_box(verts, uvs, faces, mat_idx, orig, ax_x, ax_y, ax_z, -0.148, -0.045, -0.052, -0.036, 0.475, 0.768, 0)
    add_oriented_box(verts, uvs, faces, mat_idx, orig, ax_x, ax_y, ax_z, -0.148, -0.045, 0.036, 0.052, 0.475, 0.768, 0)
    add_oriented_box(verts, uvs, faces, mat_idx, orig, ax_x, ax_y, ax_z, -0.062, -0.045, -0.052, 0.052, 0.475, 0.768, 0)

    # Backing washer plate & protruding hex carriage bolt head inside W-beam center trough (z = 0.620 m)
    add_oriented_box(verts, uvs, faces, mat_idx, orig, ax_x, ax_y, ax_z, -0.043, -0.031, -0.034, 0.034, 0.586, 0.654, 0)
    add_oriented_box(verts, uvs, faces, mat_idx, orig, ax_x, ax_y, ax_z, -0.031, -0.015, -0.017, 0.017, 0.603, 0.637, 0)

    return create_mesh_object(
        "Guardrail_Post", verts, faces, uvs=uvs,
        materials=[mats["guardrail_steel"]], mat_indices=mat_idx, collection=col_props, smooth=False,
    )


def build_guardrail_reflector_prop(name, front_mat, back_mat, col_props, mats):
    """
    Crisp rectangular retro-reflective guardrail delineator tab seated inside the W-beam center valley (h=0.62m).
    Local +X points toward the road so tab protrudes cleanly into the trough without floating.
    """
    verts, uvs, faces, mat_idx = [], [], [], []
    ax_x, ax_y, ax_z = Vector((1.0, 0.0, 0.0)), Vector((0.0, 1.0, 0.0)), Vector((0.0, 0.0, 1.0))
    orig = Vector((0.0, 0.0, 0.0))

    # Steel mounting bracket seated in trough
    add_oriented_box(verts, uvs, faces, mat_idx, orig, ax_x, ax_y, ax_z, -0.046, -0.004, -0.012, 0.012, 0.568, 0.672, 0)
    # Front emissive reflector face (-Y_local) & reverse emissive face (+Y_local)
    add_oriented_box(verts, uvs, faces, mat_idx, orig, ax_x, ax_y, ax_z, -0.036, 0.004, -0.018, -0.011, 0.574, 0.666, 1)
    add_oriented_box(verts, uvs, faces, mat_idx, orig, ax_x, ax_y, ax_z, -0.036, 0.004, 0.011, 0.018, 0.574, 0.666, 2)

    return create_mesh_object(
        name, verts, faces, uvs=uvs,
        materials=[mats["guardrail_steel"], front_mat, back_mat],
        mat_indices=mat_idx, collection=col_props, smooth=False,
    )


def build_antiglare_blade_prop(col_props, mats):
    """
    Curved E-75 dark-green semi-gloss anti-glare vane with central stiffening rib and galvanized steel base clamp.
    Pivot Z=0 sits directly on top of the 0.905 m center barrier galvanized mounting rail.
    """
    verts, uvs, faces, mat_idx = [], [], [], []
    ax_x, ax_y, ax_z = Vector((1.0, 0.0, 0.0)), Vector((0.0, 1.0, 0.0)), Vector((0.0, 0.0, 1.0))
    orig = Vector((0.0, 0.0, 0.0))

    # Galvanized base clamp saddle + twin anchor bolts
    add_oriented_box(verts, uvs, faces, mat_idx, orig, ax_x, ax_y, ax_z, -0.062, 0.062, -0.065, 0.065, -0.025, 0.024, 1)

    # Angled 24-deg curved aerodynamic anti-glare paddle (5 height stations x 5 profile points)
    ang = math.radians(24.0)
    b_dir = Vector((math.cos(ang), math.sin(ang), 0.0))
    n_dir = Vector((-math.sin(ang), math.cos(ang), 0.0))

    h_levels = [0.018, 0.16, 0.32, 0.46, 0.53]
    u_prof = [(-1.0, -0.010), (-0.35, -0.016), (0.0, 0.018), (0.35, -0.016), (1.0, -0.010)]
    cols = len(u_prof)

    # Front & back shells of ribbed curved vane
    for shell_sign in (1.0, -1.0):
        s_base = len(verts)
        for r_i, hz in enumerate(h_levels):
            taper = 1.0 - 0.24 * smoothstep(0.32, 0.53, hz)
            hw = 0.098 * taper
            for c_i, (uf, camber) in enumerate(u_prof):
                thick = 0.008 * shell_sign
                p = b_dir * (uf * hw) + n_dir * (camber + thick) + ax_z * hz
                verts.append((p.x, p.y, p.z))
                uvs.append(((c_i / float(cols - 1)), r_i / float(len(h_levels) - 1)))
        for r_i in range(len(h_levels) - 1):
            r0 = s_base + r_i * cols
            r1 = s_base + (r_i + 1) * cols
            for c_i in range(cols - 1):
                a, b, c, d = r0 + c_i, r0 + c_i + 1, r1 + c_i + 1, r1 + c_i
                faces.append((a, b, c, d) if shell_sign > 0 else (a, d, c, b))
                mat_idx.append(0)

    return create_mesh_object(
        "AntiGlare_Blade", verts, faces, uvs=uvs,
        materials=[mats["antiglare_green"], mats["guardrail_steel"]],
        mat_indices=mat_idx, collection=col_props, smooth=True,
    )


def build_median_reflector_prop(col_props, mats):
    """Emissive amber/white dual-carriageway median barrier reflector mounted every 16 m along F-shape waist."""
    verts, uvs, faces, mat_idx = [], [], [], []
    ax_x, ax_y, ax_z = Vector((1.0, 0.0, 0.0)), Vector((0.0, 1.0, 0.0)), Vector((0.0, 0.0, 1.0))
    orig = Vector((0.0, 0.0, 0.0))

    # Bracket spanning across upper F-shape concrete face at h = 0.56 m
    add_oriented_box(verts, uvs, faces, mat_idx, orig, ax_x, ax_y, ax_z, -0.172, 0.172, -0.025, 0.025, 0.52, 0.61, 0)
    # Left & Right protruding reflector ears (amber facing oncoming, white reverse)
    for sx in (-0.185, 0.155):
        add_oriented_box(verts, uvs, faces, mat_idx, orig, ax_x, ax_y, ax_z, sx, sx + 0.030, -0.032, -0.018, 0.528, 0.602, 1)
        add_oriented_box(verts, uvs, faces, mat_idx, orig, ax_x, ax_y, ax_z, sx, sx + 0.030, 0.018, 0.032, 0.528, 0.602, 2)

    return create_mesh_object(
        "Median_Reflector", verts, faces, uvs=uvs,
        materials=[mats["guardrail_steel"], mats["reflector_amber"], mats["catseye_white"]],
        mat_indices=mat_idx, collection=col_props, smooth=False,
    )


# ---- UPGRADE 4 PROPS: 3 Distinct Angular 3D Cliff Boulders & Rock Outcrops ----

def build_cliff_rock_prop(name, rx, ry, rz, seed, n_cuts, col_props, mats):
    """
    Sculpts an angular 3D Himalayan cliff boulder / rock-face outcrop (~520-620 tris) using pure bmesh:
    carves sharp planar cleavage fracture faces + horizontal sedimentary strata steps, and extends
    roots below Z=0 so outcrops embed into steep cliffs with zero underside gaps.
    """
    import bmesh as _bm
    rng = random.Random(seed)
    bm = _bm.new()
    _bm.ops.create_icosphere(bm, subdivisions=3, radius=1.0)
    bm.edges.ensure_lookup_table()
    sub_edges = [e for idx, e in enumerate(bm.edges) if (idx * 7 + seed) % 13 < 3]
    _bm.ops.subdivide_edges(bm, edges=sub_edges, cuts=1)
    _bm.ops.triangulate(bm, faces=bm.faces[:])

    planes = []
    for _ in range(n_cuts):
        az = rng.uniform(0.0, math.pi * 2.0)
        el = rng.uniform(-0.35, 0.82)
        nrm = Vector((math.cos(el) * math.cos(az), math.cos(el) * math.sin(az), math.sin(el))).normalized()
        dist = rng.uniform(0.60, 0.86)
        planes.append((nrm, dist))

    strata_tilt = Vector((rng.uniform(-0.18, 0.18), rng.uniform(-0.18, 0.18), 1.0)).normalized()

    for v in bm.verts:
        p = v.co.copy()
        for pn, pd in planes:
            dot = p.dot(pn)
            if dot > pd:
                p -= pn * ((dot - pd) * 0.88)

        crag = ridged_fbm_2d(p.x * 2.1 + seed * 0.13, p.y * 2.1 - p.z * 1.7, octaves=3)
        strata_h = p.dot(strata_tilt) * 3.4
        step_shelf = (math.floor(strata_h) + smoothstep(0.26, 0.88, strata_h - math.floor(strata_h))) / 3.4
        p += strata_tilt * ((step_shelf - p.dot(strata_tilt)) * 0.36)
        p *= 0.84 + 0.34 * crag

        vx = p.x * rx
        vy = p.y * ry
        vz = p.z * rz + rz * 0.38
        if vz < -0.75:
            vz = -0.75
        v.co = Vector((vx, vy, vz))

    mesh = bpy.data.meshes.new(name + "_Mesh")
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    col_props.objects.link(obj)
    mesh.materials.append(mats["cliff_rock"])

    uv_layer = obj.data.uv_layers.new(name="UVMap")
    flat_uvs = []
    for poly in obj.data.polygons:
        poly.use_smooth = False
        nrm = poly.normal
        for loop_i in poly.loop_indices:
            co = obj.data.vertices[obj.data.loops[loop_i].vertex_index].co
            if abs(nrm.z) > 0.65:
                u, v_uv = co.x * 0.35 + 0.5, co.y * 0.35 + 0.5
            elif abs(nrm.x) > abs(nrm.y):
                u, v_uv = co.y * 0.35 + 0.5, co.z * 0.35 + 0.5
            else:
                u, v_uv = co.x * 0.35 + 0.5, co.z * 0.35 + 0.5
            flat_uvs.extend((u, v_uv))
    uv_layer.data.foreach_set("uv", flat_uvs)
    obj.data.update()

    tris = sum(len(p.vertices) - 2 for p in obj.data.polygons)
    print(f"Built {name}: {tris} tris")
    return obj


def build_highway_lamp_prop(col_props, mats):
    verts, uvs, faces, mat_idx = [], [], [], []
    ax_x, ax_y, ax_z = Vector((1.0, 0.0, 0.0)), Vector((0.0, 1.0, 0.0)), Vector((0.0, 0.0, 1.0))
    orig = Vector((0.0, 0.0, 0.0))

    add_oriented_box(verts, uvs, faces, mat_idx, orig, ax_x, ax_y, ax_z, -0.22, 0.22, -0.22, 0.22, 0.0, 0.35, 0)
    sides = 8
    spine = [
        (0.00, 0.35, 0.115), (0.00, 3.50, 0.095), (0.04, 6.80, 0.078),
        (0.28, 8.15, 0.065), (0.85, 8.95, 0.055), (1.60, 9.28, 0.048), (2.25, 9.35, 0.042),
    ]
    ring_start = len(verts)
    prev_x, prev_z = spine[0][0], spine[0][1]
    for s_idx, (sx, sz, rad) in enumerate(spine):
        if s_idx == 0:
            tx, tz = 0.0, 1.0
        else:
            dx, dz = sx - prev_x, sz - prev_z
            dl = math.hypot(dx, dz)
            tx, tz = dx / dl, dz / dl
        nx, nz = -tz, tx
        prev_x, prev_z = sx, sz
        for k in range(sides):
            ang = (2.0 * math.pi * k) / sides
            ca, sa = math.cos(ang), math.sin(ang)
            verts.append((sx + nx * (ca * rad), sa * rad, sz + nz * (ca * rad)))
            uvs.append((k / float(sides), s_idx / float(len(spine) - 1)))

    for r_i in range(len(spine) - 1):
        b0 = ring_start + r_i * sides
        b1 = ring_start + (r_i + 1) * sides
        for k in range(sides):
            kn = (k + 1) % sides
            faces.append((b0 + k, b0 + kn, b1 + kn, b1 + k))
            mat_idx.append(0)

    add_oriented_box(verts, uvs, faces, mat_idx, orig, ax_x, ax_y, ax_z, 2.05, 2.82, -0.20, 0.20, 9.29, 9.43, 0)
    add_oriented_box(verts, uvs, faces, mat_idx, orig, ax_x, ax_y, ax_z, 2.14, 2.76, -0.16, 0.16, 9.23, 9.29, 1)

    return create_mesh_object(
        "Highway_Lamp", verts, faces, uvs=uvs,
        materials=[mats["guardrail_steel"], mats["lamp_emissive"]],
        mat_indices=mat_idx, collection=col_props, smooth=True,
    )


def build_chevron_board_prop(col_props, mats):
    verts, uvs, faces, mat_idx = [], [], [], []
    ax_x, ax_y, ax_z = Vector((1.0, 0.0, 0.0)), Vector((0.0, 1.0, 0.0)), Vector((0.0, 0.0, 1.0))
    orig = Vector((0.0, 0.0, 0.0))

    add_oriented_box(verts, uvs, faces, mat_idx, orig, ax_x, ax_y, ax_z, -0.04, 0.04, -0.04, 0.04, 0.0, 2.05, 0)
    add_oriented_box(verts, uvs, faces, mat_idx, orig, ax_x, ax_y, ax_z, -0.48, 0.48, -0.025, 0.025, 1.39, 2.17, 1)

    for cx_shift in (-0.18, 0.16):
        x_tail = cx_shift - 0.16
        x_tip = cx_shift + 0.14
        w = 0.13
        z_bot, z_mid, z_top = 1.45, 1.78, 2.11
        for y_sign in (-1.0, 1.0):
            y_plane = y_sign * 0.030
            b = len(verts)
            pts = [
                (x_tail, y_plane, z_top), (x_tail + w, y_plane, z_top),
                (x_tip + w, y_plane, z_mid), (x_tip, y_plane, z_mid),
                (x_tail + w, y_plane, z_bot), (x_tail, y_plane, z_bot),
            ]
            for px, py, pz in pts:
                verts.append((px, py, pz))
                uvs.append((0.5, 0.5))
            if y_sign < 0:
                faces.append((b + 0, b + 3, b + 2, b + 1))
                faces.append((b + 3, b + 5, b + 4, b + 2))
            else:
                faces.append((b + 1, b + 2, b + 3, b + 0))
                faces.append((b + 2, b + 4, b + 5, b + 3))
            mat_idx.extend((2, 2))

    return create_mesh_object(
        "Chevron_Board", verts, faces, uvs=uvs,
        materials=[mats["guardrail_steel"], mats["sign_yellow"], mats["sign_black"]],
        mat_indices=mat_idx, collection=col_props, smooth=False,
    )


def build_cats_eye_prop(name, lens_mat, col_props, mats):
    verts = [
        (-0.075, -0.065, 0.0), (0.075, -0.065, 0.0), (0.075, 0.065, 0.0), (-0.075, 0.065, 0.0),
        (-0.052, -0.036, 0.028), (0.052, -0.036, 0.028), (0.052, 0.036, 0.028), (-0.052, 0.036, 0.028),
        (-0.044, -0.056, 0.007), (0.044, -0.056, 0.007), (0.040, -0.040, 0.025), (-0.040, -0.040, 0.025),
        (0.044, 0.056, 0.007), (-0.044, 0.056, 0.007), (-0.040, 0.040, 0.025), (0.040, 0.040, 0.025),
    ]
    uvs = [(0.5, 0.5)] * len(verts)
    faces = [
        (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7),
        (4, 5, 6, 7), (8, 9, 10, 11), (12, 13, 14, 15),
    ]
    mat_idx = [0, 0, 0, 0, 0, 1, 1]
    return create_mesh_object(name, verts, faces, uvs=uvs, materials=[mats["guardrail_steel"], lens_mat], mat_indices=mat_idx, collection=col_props, smooth=False)


def blender_to_gltf_pos(v):
    return [round(float(v.x), 3), round(float(v.z), 3), round(float(-v.y), 3)]


def forward_to_gltf_yaw(f_blender):
    return round(float(math.atan2(f_blender.x, -f_blender.y)), 4)


def x_axis_to_gltf_yaw(dir_blender):
    return round(float(math.atan2(dir_blender.y, dir_blender.x)), 4)


def generate_placements_json(
    frames, spatial_idx, left_grid, right_grid, wall_heights, sample_valley_z, village_lights, num_chunks
):
    rng = random.Random(75075)
    n = len(frames)
    total_s = frames[-1]["s"]

    def chunk_for_s(s_val):
        return int(min(num_chunks - 1, max(0, int(s_val // CHUNK_SIZE))))

    def sample_ground_at(fi, dist, is_left):
        """
        Samples exact surface position on the 10 m swept embankment (for dist <= 10 m)
        or on the separate 2D heightfield `E75_ValleyTerrain` (for dist > 10 m).
        """
        if dist <= 10.0:
            p = sample_corridor(left_grid if is_left else right_grid, L_D if is_left else R_D, fi, dist)
            return p, False
        i0 = max(0, min(n - 2, int(fi)))
        ti = max(0.0, min(1.0, fi - i0))
        fr0, fr1 = frames[i0], frames[i0 + 1]
        pos = fr0["pos"].lerp(fr1["pos"], ti)
        r2 = fr0["r2"].lerp(fr1["r2"], ti).normalized()
        sign = -1.0 if is_left else 1.0
        xy = pos + r2 * (sign * (8.5 + dist))
        z = sample_valley_z(xy.x, xy.y)
        return Vector((xy.x, xy.y, z)), True

    chir_tall_a = []
    chir_tall_b = []
    chir_young_c = []
    deodar_cedar_a = []
    hillside_shrub_a = []

    guardrail_posts = []
    guardrail_refl_l = []
    guardrail_refl_r = []
    antiglare_blades = []
    median_reflectors = []

    cliff_rock_a = []
    cliff_rock_b = []
    cliff_rock_c = []

    streetlamps = []
    chevrons = []
    cats_red = []
    cats_white = []

    # 1. 2,350+ Fuller 8-13 m Matte Himalayan Pines & Deodar Cedars anchored to 10 m embankment + E75_ValleyTerrain
    target_trees = 2400
    for _ in range(target_trees):
        fi = rng.uniform(1.5, n - 2.5)
        i0 = int(fi)
        is_left = rng.random() < 0.58

        if is_left:
            dist = 3.2 + math.pow(rng.random(), 1.40) * 195.0
        else:
            min_d = 4.6 if wall_heights[i0] > 1.2 else 3.6
            dist = min_d + math.pow(rng.random(), 1.32) * (155.0 - min_d)

        p_surf, on_valley = sample_ground_at(fi, dist, is_left)
        d_road, _, _, near_s, _ = spatial_idx.nearest_road_info(p_surf.x, p_surf.y)
        # Never allow any tree within 11.5 m of ANY road centerline (including hairpin legs)
        if d_road < 11.6:
            continue
        if on_valley and d_road < 19.2:
            # Keep valley-grid trees outside the 18 m road-clamped trough so they sit cleanly on real slopes
            continue

        p_anchored = Vector((p_surf.x, p_surf.y, p_surf.z - 0.28))
        # Clamp scale to 0.88..1.05 so final heights stay strictly 8 m to 13 m!
        scale = round(rng.uniform(0.88, 1.05), 3)
        tilt = [round(rng.uniform(-0.065, 0.065), 4), round(rng.uniform(-0.065, 0.065), 4)]
        c_idx = chunk_for_s(near_s)
        entry = {
            "position": blender_to_gltf_pos(p_anchored),
            "yaw": round(rng.uniform(-math.pi, math.pi), 4),
            "scale": scale,
            "tilt": tilt,
            "chunkIndex": c_idx,
        }

        pick = rng.random()
        if pick < 0.30:
            chir_tall_a.append(entry)
        elif pick < 0.55:
            chir_tall_b.append(entry)
        elif pick < 0.78:
            chir_young_c.append(entry)
        else:
            deodar_cedar_a.append(entry)

        # Cluster Hillside_Shrub_A at near-highway tree bases
        if dist < 34.0 and rng.random() < 0.46:
            b_dist = max(2.2, dist + rng.uniform(-1.3, 1.3))
            bp, b_on_v = sample_ground_at(fi, b_dist, is_left)
            bd, _, _, b_near_s, _ = spatial_idx.nearest_road_info(bp.x, bp.y)
            if bd >= 10.6 and (not b_on_v or bd >= 19.0):
                hillside_shrub_a.append({
                    "position": blender_to_gltf_pos(Vector((bp.x, bp.y, bp.z - 0.12))),
                    "yaw": round(rng.uniform(-math.pi, math.pi), 4),
                    "scale": round(rng.uniform(0.82, 1.28), 3),
                    "tilt": [round(rng.uniform(-0.08, 0.08), 4), round(rng.uniform(-0.08, 0.08), 4)],
                    "chunkIndex": chunk_for_s(b_near_s),
                })

    # 2. Additional dense Hillside_Shrub_A scrub along the 10 m embankments & retaining wall tops
    for _ in range(960):
        fi = rng.uniform(1.5, n - 2.5)
        i0 = int(fi)
        is_left = rng.random() < 0.55
        dist = rng.uniform(1.75, 9.6)
        p_b, _ = sample_ground_at(fi, dist, is_left)
        if not is_left:
            wh = wall_heights[i0]
            if wh > 1.4 and dist < 2.6:
                p_b = Vector((p_b.x, p_b.y, max(p_b.z, road_surface_point(frames[i0], 8.5).z + wh * 0.96)))

        bd, _, _, b_near_s, _ = spatial_idx.nearest_road_info(p_b.x, p_b.y)
        if bd < 10.2:
            continue

        hillside_shrub_a.append({
            "position": blender_to_gltf_pos(Vector((p_b.x, p_b.y, p_b.z - 0.10))),
            "yaw": round(rng.uniform(-math.pi, math.pi), 4),
            "scale": round(rng.uniform(0.80, 1.30), 3),
            "tilt": [round(rng.uniform(-0.09, 0.09), 4), round(rng.uniform(-0.09, 0.09), 4)],
            "chunkIndex": chunk_for_s(b_near_s),
        })

    # 3. 540+ Instanced 3D Cliff Rock Outcrops embedded along 10 m embankments & outer slopes
    rock_pools = [cliff_rock_a, cliff_rock_b, cliff_rock_c]
    for r_idx in range(560):
        fi = rng.uniform(1.5, n - 2.5)
        i0 = int(fi)
        is_left = rng.random() >= 0.68
        if not is_left:
            wh = wall_heights[i0]
            min_d = 2.6 if wh > 1.4 else 2.2
            dist = min_d + math.pow(rng.random(), 1.35) * 20.0
        else:
            dist = 2.6 + math.pow(rng.random(), 1.35) * 16.0

        p_r, on_valley = sample_ground_at(fi, dist, is_left)
        if not is_left and not on_valley and wall_heights[i0] > 1.4 and dist < 3.4:
            p_r = Vector((p_r.x, p_r.y, max(p_r.z, road_surface_point(frames[i0], 8.5).z + wall_heights[i0] * 0.95)))

        rd, _, _, r_near_s, _ = spatial_idx.nearest_road_info(p_r.x, p_r.y)
        if rd < 11.2 or (on_valley and rd < 19.5):
            continue

        p_embed = Vector((p_r.x, p_r.y, p_r.z - 0.35))
        rock_pools[r_idx % 3].append({
            "position": blender_to_gltf_pos(p_embed),
            "yaw": round(rng.uniform(-math.pi, math.pi), 4),
            "scale": round(rng.uniform(0.75, 1.75), 3),
            "tilt": [round(rng.uniform(-0.20, 0.20), 4), round(rng.uniform(-0.20, 0.20), 4)],
            "chunkIndex": chunk_for_s(r_near_s),
        })

    # 4. Guardrail_Post every 2.5 m behind BOTH left & right W-beam guardrails
    s_post = 2.0
    while s_post < total_s - 2.0:
        fr = frame_at(frames, s_post)
        c_idx = chunk_for_s(s_post)
        for side_sign in (-1.0, 1.0):
            p_rail = road_surface_point(fr, side_sign * 8.38)
            toward = fr["r2"] * (-side_sign)
            guardrail_posts.append({
                "position": blender_to_gltf_pos(p_rail),
                "yaw": x_axis_to_gltf_yaw(toward),
                "scale": 1.0,
                "chunkIndex": c_idx,
            })
        s_post += 2.5

    # 5. Retro-reflective Guardrail Delineator Tabs every 12 m along W-beam trough
    s_del = 6.0
    while s_del < total_s - 6.0:
        fr = frame_at(frames, s_del)
        c_idx = chunk_for_s(s_del)
        p_l = road_surface_point(fr, -8.38)
        guardrail_refl_l.append({
            "position": blender_to_gltf_pos(p_l),
            "yaw": x_axis_to_gltf_yaw(fr["r2"]),
            "scale": 1.0,
            "chunkIndex": c_idx,
        })
        p_r = road_surface_point(fr, 8.38)
        guardrail_refl_r.append({
            "position": blender_to_gltf_pos(p_r),
            "yaw": x_axis_to_gltf_yaw(-fr["r2"]),
            "scale": 1.0,
            "chunkIndex": c_idx,
        })
        s_del += 12.0

    # 6. E-75 Dark-Green AntiGlare_Blade every 1.2 m along center barrier mounting rail (h=0.902m)
    s_ag = 1.2
    while s_ag < total_s - 1.2:
        lamp_rem = (s_ag - 16.0) % 48.0
        if lamp_rem < 0.45 or lamp_rem > 47.55:
            s_ag += 1.2
            continue
        fr = frame_at(frames, s_ag)
        p_top = road_surface_point(fr, 0.0) + fr["u_bank"] * 0.902
        antiglare_blades.append({
            "position": blender_to_gltf_pos(p_top),
            "yaw": x_axis_to_gltf_yaw(fr["r2"]),
            "scale": 1.0,
            "chunkIndex": chunk_for_s(s_ag),
        })
        s_ag += 1.2

    # 7. Emissive Amber/White Median Reflectors every 16 m along F-shape concrete divider
    s_mr = 8.0
    while s_mr < total_s - 8.0:
        fr = frame_at(frames, s_mr)
        p_med = road_surface_point(fr, 0.0)
        median_reflectors.append({
            "position": blender_to_gltf_pos(p_med),
            "yaw": x_axis_to_gltf_yaw(fr["r2"]),
            "scale": 1.0,
            "chunkIndex": chunk_for_s(s_mr),
        })
        s_mr += 16.0

    # 8. Streetlamps every 48 m along median
    overpass_i = int(round(1800.0 / 4.0))
    gantry_i = int(round(250.0 / 4.0))
    for i in range(4, n - 4, 12):
        if abs(i - overpass_i) <= 3 or abs(i - gantry_i) <= 2:
            continue
        fr = frames[i]
        c_idx = chunk_for_s(fr["s"])
        base_med = road_surface_point(fr, 0.0) + Vector((0.0, 0.0, 0.89))
        for sign_r in (-1.0, 1.0):
            arm_dir = fr["r2"] * sign_r
            bulb = base_med + arm_dir * 2.45 + Vector((0.0, 0.0, 9.22))
            streetlamps.append({
                "position": blender_to_gltf_pos(base_med),
                "yaw": x_axis_to_gltf_yaw(arm_dir),
                "scale": 1.0,
                "bulb": blender_to_gltf_pos(bulb),
                "chunkIndex": c_idx,
            })

    # 9. Chevron Boards on outside of sharp bends
    for i in range(6, n - 6, 4):
        fr = frames[i]
        k = fr["curv"]
        if abs(k) < 0.0056:
            continue
        if k > 0.0:
            p_chev = road_surface_point(fr, -8.82)
            yaw = x_axis_to_gltf_yaw(fr["r2"])
        else:
            p_chev = road_surface_point(fr, 8.82)
            yaw = x_axis_to_gltf_yaw(-fr["r2"])
        chevrons.append({
            "position": blender_to_gltf_pos(p_chev),
            "yaw": yaw,
            "scale": 1.0,
            "chunkIndex": chunk_for_s(fr["s"]),
        })

    # 10. Cat's Eyes every 16 m
    for i in range(2, n - 2, 4):
        fr = frames[i]
        c_idx = chunk_for_s(fr["s"])
        yaw_road = forward_to_gltf_yaw(fr["f2"])
        for u_red in (-7.65, 7.65):
            cats_red.append({
                "position": blender_to_gltf_pos(road_surface_point(fr, u_red)),
                "yaw": yaw_road,
                "scale": 1.0,
                "chunkIndex": c_idx,
            })
        for u_white in (-4.25, -0.68, 0.68, 4.25):
            cats_white.append({
                "position": blender_to_gltf_pos(road_surface_point(fr, u_white)),
                "yaw": yaw_road,
                "scale": 1.0,
                "chunkIndex": c_idx,
            })

    # 11. Uphill & Downhill Spawns + Exact Road Centerline `splinePoints` + `splineSamples`
    fr_up = frames[12]
    p_up = road_surface_point(fr_up, -4.25) + Vector((0.0, 0.0, 0.05))
    uphill_spawn = {
        "position": blender_to_gltf_pos(p_up),
        "yaw": forward_to_gltf_yaw(fr_up["f2"]),
        "pitch": round(float(math.asin(max(-0.3, min(0.3, fr_up["t3"].z)))), 4),
    }

    fr_dn = frames[n - 16]
    p_dn = road_surface_point(fr_dn, 4.25) + Vector((0.0, 0.0, 0.05))
    downhill_spawn = {
        "position": blender_to_gltf_pos(p_dn),
        "yaw": forward_to_gltf_yaw(-fr_dn["f2"]),
        "pitch": round(float(math.asin(max(-0.3, min(0.3, -fr_dn["t3"].z)))), 4),
    }

    # Full exact road centerline points array in glTF Y-up coordinates for Three.js behind-car chunk culling
    spline_points = [blender_to_gltf_pos(fr["pos"]) for fr in frames]

    spline_samples = []
    for i in range(0, n, 2):
        fr = frames[i]
        grade_pct = round(float(fr["t3"].z / max(0.2, math.hypot(fr["t3"].x, fr["t3"].y)) * 100.0), 2)
        pos_g = blender_to_gltf_pos(fr["pos"])
        yaw_up = forward_to_gltf_yaw(fr["f2"])
        spline_samples.append([pos_g[0], pos_g[1], pos_g[2], round(fr["s"], 1), grade_pct, yaw_up])

    placements = {
        "chunkSize": int(CHUNK_SIZE),
        "chunkCount": num_chunks,
        "uphillSpawn": uphill_spawn,
        "downhillSpawn": downhill_spawn,
        "splinePoints": spline_points,
        "chir_pine_tall_a": chir_tall_a,
        "chir_pine_tall_b": chir_tall_b,
        "chir_pine_young_c": chir_young_c,
        "deodar_cedar_a": deodar_cedar_a,
        "hillside_shrub_a": hillside_shrub_a,
        "guardrail_post": guardrail_posts,
        "guardrail_reflector_l": guardrail_refl_l,
        "guardrail_reflector_r": guardrail_refl_r,
        "antiglare_blade": antiglare_blades,
        "median_reflector": median_reflectors,
        "cliff_rock_a": cliff_rock_a,
        "cliff_rock_b": cliff_rock_b,
        "cliff_rock_c": cliff_rock_c,
        "highway_lamp": streetlamps,
        "chevron_board": chevrons,
        "cats_eye_red": cats_red,
        "cats_eye_white": cats_white,
        "villageLights": village_lights,
        "splineSamples": spline_samples,
    }

    os.makedirs(EXPORT_DIR, exist_ok=True)
    with open(os.path.join(EXPORT_DIR, "e75_placements.json"), "w", encoding="utf-8") as f:
        json.dump(placements, f, separators=(",", ":"))

    n_trees = len(chir_tall_a) + len(chir_tall_b) + len(chir_young_c) + len(deodar_cedar_a)
    n_rocks = len(cliff_rock_a) + len(cliff_rock_b) + len(cliff_rock_c)
    print(
        f"Exported e75_placements.json ({num_chunks} chunks @ {int(CHUNK_SIZE)}m, "
        f"splinePoints={len(spline_points)}): trees={n_trees} (A={len(chir_tall_a)}, B={len(chir_tall_b)}, "
        f"C={len(chir_young_c)}, Deodar={len(deodar_cedar_a)}), shrubs={len(hillside_shrub_a)}, "
        f"rocks={n_rocks}, posts={len(guardrail_posts)}, blades={len(antiglare_blades)}, "
        f"lamps={len(streetlamps)}, cats_eyes={len(cats_red)+len(cats_white)}"
    )


# ---------------------------------------------------------------------------
# 5. SCULPTED HERO CAR (hero_car.glb - Preserved Cleanly)
# ---------------------------------------------------------------------------

def arch_flare_offset(y, z):
    flare = 0.0
    for axle_y, amp, rad in ((-1.36, 0.085, 0.50), (1.34, 0.105, 0.53)):
        dy = (y - axle_y) / rad
        dz = (z - 0.38) / 0.44
        r2 = dy * dy + dz * dz
        if r2 < 1.0:
            w = 1.0 - r2
            flare += amp * w * w
    return flare


def build_hero_car(col_car, mats):
    stations = [
        (-2.24, 0.15, 0.58, 0.25, 0.74, 0.42, 0.70, 0.45, 0.48, 0.46),
        (-2.12, 0.14, 0.74, 0.30, 0.85, 0.51, 0.82, 0.54, 0.62, 0.56),
        (-1.82, 0.14, 0.84, 0.36, 0.89, 0.62, 0.85, 0.66, 0.68, 0.68),
        (-1.36, 0.15, 0.86, 0.40, 0.90, 0.71, 0.86, 0.75, 0.70, 0.77),
        (-0.92, 0.14, 0.86, 0.41, 0.89, 0.77, 0.85, 0.81, 0.71, 0.83),
        (-0.55, 0.14, 0.85, 0.41, 0.88, 0.80, 0.84, 1.04, 0.66, 1.07),
        (-0.18, 0.14, 0.85, 0.41, 0.87, 0.82, 0.84, 1.21, 0.58, 1.25),
        (0.32,  0.14, 0.86, 0.42, 0.88, 0.84, 0.85, 1.20, 0.57, 1.24),
        (0.84,  0.15, 0.88, 0.44, 0.91, 0.87, 0.88, 1.07, 0.59, 1.10),
        (1.34,  0.17, 0.88, 0.46, 0.91, 0.89, 0.87, 0.93, 0.63, 0.94),
        (1.82,  0.21, 0.85, 0.49, 0.88, 0.88, 0.83, 0.90, 0.62, 0.90),
        (2.16,  0.26, 0.79, 0.52, 0.83, 0.85, 0.78, 0.87, 0.58, 0.87),
        (2.24,  0.30, 0.72, 0.54, 0.76, 0.82, 0.71, 0.83, 0.50, 0.83),
    ]

    ring_n = 14
    b_verts, b_uvs, b_faces = [], [], []
    for st in stations:
        y, zb, wb, zm, wm, zs, ws, zp, wp, zr = st
        arch_lift = 0.0
        for ay in (-1.36, 1.34):
            d = abs(y - ay) / 0.44
            if d < 1.0:
                arch_lift = max(arch_lift, 0.30 * math.sqrt(max(0.0, 1.0 - d * d)))
        zb_out = zb + arch_lift
        fl_b = arch_flare_offset(y, zb_out)
        fl_m = arch_flare_offset(y, zm + arch_lift * 0.45)
        fl_s = arch_flare_offset(y, zs)

        ring = [
            (0.0, y, zr),
            (+(wp * 0.55), y, zr - 0.015),
            (+wp, y, zp),
            (+(ws + fl_s), y, zs),
            (+(wm + fl_m), y, max(zm, zb_out + 0.08)),
            (+(wb + fl_b), y, zb_out),
            (+(wb * 0.55), y, zb),
            (0.0, y, zb),
            (-(wb * 0.55), y, zb),
            (-(wb + fl_b), y, zb_out),
            (-(wm + fl_m), y, max(zm, zb_out + 0.08)),
            (-(ws + fl_s), y, zs),
            (-wp, y, zp),
            (-(wp * 0.55), y, zr - 0.015),
        ]
        for k, pt in enumerate(ring):
            b_verts.append(pt)
            b_uvs.append((k / float(ring_n), (y + 2.3) / 4.6))

    num_st = len(stations)
    for i in range(num_st - 1):
        r0 = i * ring_n
        r1 = (i + 1) * ring_n
        for k in range(ring_n):
            kn = (k + 1) % ring_n
            b_faces.append((r0 + k, r0 + kn, r1 + kn, r1 + k))

    nose_center = len(b_verts)
    b_verts.append((0.0, -2.27, 0.29))
    b_uvs.append((0.5, 0.0))
    for k in range(ring_n):
        b_faces.append(((k + 1) % ring_n, k, nose_center))

    tail_center = len(b_verts)
    b_verts.append((0.0, 2.25, 0.57))
    b_uvs.append((0.5, 1.0))
    last_r = (num_st - 1) * ring_n
    for k in range(ring_n):
        b_faces.append((last_r + k, last_r + (k + 1) % ring_n, tail_center))

    paint_obj = create_mesh_object("Paint_Body", b_verts, b_faces, uvs=b_uvs, materials=[mats["car_paint"]], collection=col_car, smooth=True)
    subsurf = paint_obj.modifiers.new(name="SmoothCoupe", type="SUBSURF")
    subsurf.levels = 1
    subsurf.render_levels = 1

    g_verts, g_uvs, g_faces = [], [], []
    def add_quad(p0, p1, p2, p3):
        idx = len(g_verts)
        g_verts.extend([p0, p1, p2, p3])
        g_uvs.extend([(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)])
        g_faces.append((idx, idx + 1, idx + 2, idx + 3))

    add_quad((-0.66, -0.89, 0.80), (0.66, -0.89, 0.80), (0.55, -0.19, 1.22), (-0.55, -0.19, 1.22))
    add_quad((0.54, 0.34, 1.20), (-0.54, 0.34, 1.20), (-0.58, 1.18, 0.96), (0.58, 1.18, 0.96))
    add_quad((0.83, -0.78, 0.81), (0.84, 0.78, 0.87), (0.57, 0.45, 1.19), (0.57, -0.18, 1.19))
    add_quad((-0.84, 0.78, 0.87), (-0.83, -0.78, 0.81), (-0.57, -0.18, 1.19), (-0.57, 0.45, 1.19))
    create_mesh_object("Car_Glass", g_verts, g_faces, uvs=g_uvs, materials=[mats["car_glass"]], collection=col_car, smooth=True)

    a_verts, a_uvs, a_faces, a_mats = [], [], [], []
    ax_x, ax_y, ax_z = Vector((1.0, 0.0, 0.0)), Vector((0.0, 1.0, 0.0)), Vector((0.0, 0.0, 1.0))
    orig = Vector((0.0, 0.0, 0.0))

    add_oriented_box(a_verts, a_uvs, a_faces, a_mats, orig, ax_x, ax_y, ax_z, -0.88, 0.88, -2.31, -1.90, 0.125, 0.152, 0)
    for sx in (-0.89, 0.86):
        add_oriented_box(a_verts, a_uvs, a_faces, a_mats, orig, ax_x, ax_y, ax_z, sx, sx + 0.03, -2.29, -1.98, 0.125, 0.27, 0)
    for rx in (-0.38, 0.38):
        add_oriented_box(a_verts, a_uvs, a_faces, a_mats, orig, ax_x, ax_y, ax_z, rx - 0.012, rx + 0.012, -2.27, -2.14, 0.145, 0.25, 1)
    add_oriented_box(a_verts, a_uvs, a_faces, a_mats, orig, ax_x, ax_y, ax_z, -0.58, 0.58, -2.27, -2.12, 0.15, 0.35, 0)

    add_oriented_box(a_verts, a_uvs, a_faces, a_mats, orig, ax_x, ax_y, ax_z, 0.85, 0.95, -0.88, 0.86, 0.115, 0.145, 0)
    add_oriented_box(a_verts, a_uvs, a_faces, a_mats, orig, ax_x, ax_y, ax_z, -0.95, -0.85, -0.88, 0.86, 0.115, 0.145, 0)
    for ay in (-1.36, 1.34):
        add_oriented_box(a_verts, a_uvs, a_faces, a_mats, orig, ax_x, ax_y, ax_z, -0.68, 0.68, ay - 0.37, ay + 0.37, 0.16, 0.66, 0)

    add_oriented_box(a_verts, a_uvs, a_faces, a_mats, orig, ax_x, ax_y, ax_z, -0.84, 0.84, 1.95, 2.30, 0.19, 0.24, 0)
    for fx in (-0.72, -0.36, 0.0, 0.36, 0.72):
        add_oriented_box(a_verts, a_uvs, a_faces, a_mats, orig, ax_x, ax_y, ax_z, fx - 0.015, fx + 0.015, 2.02, 2.32, 0.15, 0.30, 0)

    for ux in (-0.46, 0.46):
        add_oriented_box(a_verts, a_uvs, a_faces, a_mats, orig, ax_x, ax_y, ax_z, ux - 0.018, ux + 0.018, 1.94, 2.12, 0.81, 1.165, 0)
    wing_pivot = Vector((0.0, 2.08, 1.16))
    wing_up = Vector((0.0, 0.16, 0.987)).normalized()
    wing_fwd = Vector((0.0, 0.987, -0.16)).normalized()
    add_oriented_box(a_verts, a_uvs, a_faces, a_mats, wing_pivot, ax_x, wing_fwd, wing_up, -0.88, 0.88, -0.16, 0.16, -0.016, 0.016, 0)
    for ex in (-0.895, 0.875):
        add_oriented_box(a_verts, a_uvs, a_faces, a_mats, orig, ax_x, ax_y, ax_z, ex, ex + 0.02, 1.89, 2.27, 1.06, 1.24, 0)
    for mx_s in (-1.0, 1.0):
        add_oriented_box(a_verts, a_uvs, a_faces, a_mats, orig, ax_x, ax_y, ax_z, mx_s * 0.82, mx_s * 0.97, -0.68, -0.53, 0.83, 0.91, 0)

    for ex_x in (-0.51, 0.51):
        sides = 12
        b_e = len(a_verts)
        for y_e, r_out in ((2.08, 0.058), (2.33, 0.062), (2.33, 0.048), (2.12, 0.048)):
            for k in range(sides):
                ang = (2.0 * math.pi * k) / sides
                a_verts.append((ex_x + math.cos(ang) * r_out, y_e, 0.255 + math.sin(ang) * r_out))
                a_uvs.append((k / float(sides), 0.5))
        for ring_i in range(3):
            r0 = b_e + ring_i * sides
            r1 = b_e + (ring_i + 1) * sides
            for k in range(sides):
                kn = (k + 1) % sides
                a_faces.append((r0 + k, r0 + kn, r1 + kn, r1 + k))
                a_mats.append(1)

    create_mesh_object("Car_Aero_Trim", a_verts, a_faces, uvs=a_uvs, materials=[mats["carbon_trim"], mats["alloy_metal"]], mat_indices=a_mats, collection=col_car, smooth=False)

    i_verts, i_uvs, i_faces, i_mats = [], [], [], []
    add_oriented_box(i_verts, i_uvs, i_faces, i_mats, orig, ax_x, ax_y, ax_z, -0.70, 0.70, -0.80, 0.65, 0.24, 0.30, 0)
    add_oriented_box(i_verts, i_uvs, i_faces, i_mats, orig, ax_x, ax_y, ax_z, -0.14, 0.14, -0.80, 0.65, 0.30, 0.50, 0)
    add_oriented_box(i_verts, i_uvs, i_faces, i_mats, orig, ax_x, ax_y, ax_z, -0.72, 0.72, -0.88, -0.52, 0.58, 0.77, 0)
    add_oriented_box(i_verts, i_uvs, i_faces, i_mats, orig, ax_x, ax_y, ax_z, -0.54, -0.18, -0.68, -0.46, 0.75, 0.85, 0)
    add_oriented_box(i_verts, i_uvs, i_faces, i_mats, orig, ax_x, ax_y, ax_z, -0.50, -0.22, -0.465, -0.45, 0.76, 0.83, 1)
    for seat_x in (-0.36, 0.36):
        add_oriented_box(i_verts, i_uvs, i_faces, i_mats, orig, ax_x, ax_y, ax_z, seat_x - 0.21, seat_x + 0.21, -0.12, 0.34, 0.30, 0.42, 0)
        add_oriented_box(i_verts, i_uvs, i_faces, i_mats, orig, ax_x, ax_y, ax_z, seat_x - 0.20, seat_x + 0.20, 0.26, 0.40, 0.40, 1.02, 0)
    add_oriented_box(i_verts, i_uvs, i_faces, i_mats, orig, ax_x, ax_y, ax_z, -0.40, -0.32, -0.52, -0.33, 0.70, 0.76, 0)
    sw_c = Vector((-0.36, -0.32, 0.74))
    sw_seg, sw_tube, R_maj, R_min = 12, 6, 0.165, 0.018
    sw_base = len(i_verts)
    for m_i in range(sw_seg):
        a_m = (2.0 * math.pi * m_i) / sw_seg
        cx_dir = Vector((math.cos(a_m), 0.0, math.sin(a_m)))
        ring_c = sw_c + Vector((cx_dir.x * R_maj, -cx_dir.z * 0.04, cx_dir.z * R_maj))
        for t_i in range(sw_tube):
            a_t = (2.0 * math.pi * t_i) / sw_tube
            pt = ring_c + cx_dir * (math.cos(a_t) * R_min) + Vector((0.0, math.sin(a_t) * R_min, 0.0))
            i_verts.append((pt.x, pt.y, pt.z))
            i_uvs.append((m_i / float(sw_seg), t_i / float(sw_tube)))
    for m_i in range(sw_seg):
        mn = (m_i + 1) % sw_seg
        for t_i in range(sw_tube):
            tn = (t_i + 1) % sw_tube
            i_faces.append((sw_base + m_i * sw_tube + t_i, sw_base + mn * sw_tube + t_i, sw_base + mn * sw_tube + tn, sw_base + m_i * sw_tube + tn))
            i_mats.append(0)
    create_mesh_object("Car_Interior", i_verts, i_faces, uvs=i_uvs, materials=[mats["carbon_trim"], mats["dash_glow"]], mat_indices=i_mats, collection=col_car, smooth=True)

    hl_v, hl_uv, hl_f, hl_m = [], [], [], []
    for s_sign in (-1.0, 1.0):
        x0, x1 = min(s_sign * 0.44, s_sign * 0.80), max(s_sign * 0.44, s_sign * 0.80)
        add_oriented_box(hl_v, hl_uv, hl_f, hl_m, orig, ax_x, ax_y, ax_z, x0, x1, -2.23, -2.08, 0.43, 0.485, 0)
        add_oriented_box(hl_v, hl_uv, hl_f, hl_m, orig, ax_x, ax_y, ax_z, min(s_sign * 0.62, s_sign * 0.83), max(s_sign * 0.62, s_sign * 0.83), -2.18, -2.02, 0.48, 0.52, 0)
    create_mesh_object("Headlights_Emissive", hl_v, hl_f, uvs=hl_uv, materials=[mats["headlights"]], collection=col_car, smooth=False)

    tl_v, tl_uv, tl_f, tl_m = [], [], [], []
    add_oriented_box(tl_v, tl_uv, tl_f, tl_m, orig, ax_x, ax_y, ax_z, -0.76, 0.76, 2.21, 2.265, 0.72, 0.755, 0)
    for s_sign in (-1.0, 1.0):
        x0, x1 = min(s_sign * 0.50, s_sign * 0.80), max(s_sign * 0.50, s_sign * 0.80)
        add_oriented_box(tl_v, tl_uv, tl_f, tl_m, orig, ax_x, ax_y, ax_z, x0, x1, 2.18, 2.268, 0.66, 0.72, 0)
    create_mesh_object("Taillights_Emissive", tl_v, tl_f, uvs=tl_uv, materials=[mats["taillights"]], collection=col_car, smooth=False)

    bl_v, bl_uv, bl_f, bl_m = [], [], [], []
    for s_sign in (-1.0, 1.0):
        for bx in (0.34, 0.58):
            cx = s_sign * bx
            add_oriented_box(bl_v, bl_uv, bl_f, bl_m, orig, ax_x, ax_y, ax_z, cx - 0.08, cx + 0.08, 2.22, 2.275, 0.67, 0.76, 0)
    add_oriented_box(bl_v, bl_uv, bl_f, bl_m, orig, ax_x, ax_y, ax_z, -0.06, 0.06, 2.27, 2.315, 0.22, 0.28, 0)
    create_mesh_object("Brakelights_Emissive", bl_v, bl_f, uvs=bl_uv, materials=[mats["brakelights"]], collection=col_car, smooth=False)

    wheel_specs = [
        ("Wheel_FL", Vector((+0.84, -1.36, 0.345)), +1.0, 0.275),
        ("Wheel_FR", Vector((-0.84, -1.36, 0.345)), -1.0, 0.275),
        ("Wheel_RL", Vector((+0.86, +1.34, 0.345)), +1.0, 0.305),
        ("Wheel_RR", Vector((-0.86, +1.34, 0.345)), -1.0, 0.305),
    ]
    for w_name, hub_pos, out_sign, tire_width in wheel_specs:
        build_wheel_assembly(w_name, hub_pos, out_sign, 0.345, tire_width, col_car, mats)


def build_wheel_assembly(name, hub_pos, out_sign, radius, width, col_car, mats):
    verts, uvs, faces, mat_idx = [], [], [], []
    hw = width * 0.5
    seg = 28
    rim_r = radius * 0.68

    tire_prof = [
        (-hw * 0.88, rim_r), (-hw, rim_r + 0.032), (-hw * 0.96, radius - 0.018),
        (-hw * 0.78, radius), (hw * 0.78, radius), (hw * 0.96, radius - 0.018),
        (hw, rim_r + 0.032), (hw * 0.88, rim_r),
    ]
    tp_n = len(tire_prof)
    t_start = len(verts)
    for k in range(seg):
        ang = (2.0 * math.pi * k) / seg
        ca, sa = math.cos(ang), math.sin(ang)
        for p_i, (px, pr) in enumerate(tire_prof):
            verts.append((px, ca * pr, sa * pr))
            uvs.append((p_i / float(tp_n - 1), k / float(seg)))
    for k in range(seg):
        kn = (k + 1) % seg
        r0 = t_start + k * tp_n
        r1 = t_start + kn * tp_n
        for j in range(tp_n - 1):
            faces.append((r0 + j, r1 + j, r1 + j + 1, r0 + j + 1))
            mat_idx.append(0)

    rim_prof = [(-hw * 0.88, rim_r), (hw * 0.88, rim_r), (hw * 0.90, rim_r - 0.022), (-hw * 0.75, rim_r - 0.026)]
    rp_n = len(rim_prof)
    r_start = len(verts)
    for k in range(seg):
        ang = (2.0 * math.pi * k) / seg
        ca, sa = math.cos(ang), math.sin(ang)
        for p_i, (px, pr) in enumerate(rim_prof):
            verts.append((px, ca * pr, sa * pr))
            uvs.append((p_i / 3.0, k / float(seg)))
    for k in range(seg):
        kn = (k + 1) % seg
        r0 = r_start + k * rp_n
        r1 = r_start + kn * rp_n
        for j in range(rp_n):
            jn = (j + 1) % rp_n
            faces.append((r0 + j, r1 + j, r1 + jn, r0 + jn))
            mat_idx.append(1)

    ax_x, ax_y, ax_z, zero = Vector((1.0, 0.0, 0.0)), Vector((0.0, 1.0, 0.0)), Vector((0.0, 0.0, 1.0)), Vector((0.0, 0.0, 0.0))
    hx0, hx1 = min(out_sign * hw * 0.25, out_sign * hw * 0.62), max(out_sign * hw * 0.25, out_sign * hw * 0.62)
    add_oriented_box(verts, uvs, faces, mat_idx, zero, ax_x, ax_y, ax_z, hx0, hx1, -0.065, 0.065, -0.065, 0.065, 1)

    for sp in range(8):
        ang = (2.0 * math.pi * sp) / 8
        dir_r = Vector((0.0, math.cos(ang), math.sin(ang)))
        dir_t = Vector((0.0, -math.sin(ang), math.cos(ang)))
        spoke_tilt = (dir_r + ax_x * (out_sign * 0.16)).normalized()
        spoke_nrm = dir_t.cross(spoke_tilt).normalized()
        add_oriented_box(verts, uvs, faces, mat_idx, zero + ax_x * (out_sign * hw * 0.50), spoke_nrm, dir_t, spoke_tilt, -0.014, 0.014, -0.019, 0.019, 0.055, rim_r - 0.015, 1)

    rotor_r = rim_r * 0.80
    rx_min, rx_max = min(out_sign * hw * 0.05, out_sign * hw * 0.20), max(out_sign * hw * 0.05, out_sign * hw * 0.20)
    rot_seg = 20
    b_rot = len(verts)
    for rx in (rx_min, rx_max):
        for k in range(rot_seg):
            ang = (2.0 * math.pi * k) / rot_seg
            verts.append((rx, math.cos(ang) * rotor_r, math.sin(ang) * rotor_r))
            uvs.append((0.5 + 0.5 * math.cos(ang), 0.5 + 0.5 * math.sin(ang)))
    c_in = len(verts); verts.append((rx_min, 0.0, 0.0)); uvs.append((0.5, 0.5))
    c_out = len(verts); verts.append((rx_max, 0.0, 0.0)); uvs.append((0.5, 0.5))
    for k in range(rot_seg):
        kn = (k + 1) % rot_seg
        faces.extend([(b_rot + kn, b_rot + k, c_in), (b_rot + rot_seg + k, b_rot + rot_seg + kn, c_out), (b_rot + k, b_rot + kn, b_rot + rot_seg + kn, b_rot + rot_seg + k)])
        mat_idx.extend([2, 2, 2])

    cx_0, cx_1 = min(out_sign * (-hw * 0.02), out_sign * (hw * 0.28)), max(out_sign * (-hw * 0.02), out_sign * (hw * 0.28))
    add_oriented_box(verts, uvs, faces, mat_idx, zero, ax_x, ax_y, ax_z, cx_0, cx_1, 0.08, rotor_r + 0.022, -0.065, 0.095, 3)

    wheel_obj = create_mesh_object(name, verts, faces, uvs=uvs, materials=[mats["tire_rubber"], mats["alloy_metal"], mats["galvanized_steel"], mats["caliper_gold"]], mat_indices=mat_idx, collection=col_car, smooth=True)
    wheel_obj.location = hub_pos
    return wheel_obj


# ---------------------------------------------------------------------------
# glTF Export Helper
# ---------------------------------------------------------------------------

def export_collection_glb(col, filename, use_draco=True):
    os.makedirs(EXPORT_DIR, exist_ok=True)
    filepath = os.path.join(EXPORT_DIR, filename)

    bpy.ops.object.select_all(action="DESELECT")
    for obj in col.objects:
        obj.hide_viewport = False
        obj.hide_set(False)
        obj.select_set(True)

    if len(col.objects) > 0:
        bpy.context.view_layer.objects.active = col.objects[0]

    kwargs = {
        "filepath": filepath,
        "export_format": "GLB",
        "use_selection": True,
        "export_yup": True,
        "export_apply": True,
        "export_texcoords": True,
        "export_normals": True,
        "export_materials": "EXPORT",
        "export_draco_mesh_compression_enable": bool(use_draco),
    }
    if use_draco:
        kwargs["export_draco_mesh_compression_level"] = 6
        kwargs["export_draco_position_quantization"] = 14
        kwargs["export_draco_normal_quantization"] = 10
        kwargs["export_draco_texcoord_quantization"] = 12

    bpy.ops.export_scene.gltf(**kwargs)
    size_kb = os.path.getsize(filepath) / 1024.0
    print(f"Exported {filename} ({'Draco' if use_draco else 'Uncompressed'}): {size_kb:.1f} KB")
    return filepath


def main():
    clear_generated_objects()

    col_visual = get_or_create_collection("Col_E75_Visual")
    col_collider = get_or_create_collection("Col_E75_Collider")
    col_props = get_or_create_collection("Col_E75_Props")
    col_car = get_or_create_collection("Col_Hero_Car")

    mats = {
        "asphalt": make_pbr_material("Mat_E75_Asphalt", (0.032, 0.034, 0.040), metallic=0.0, roughness=0.28, coat_weight=0.60, coat_roughness=0.08),
        "barrier_concrete": make_pbr_material("Barrier_Concrete", (0.34, 0.35, 0.37), metallic=0.0, roughness=0.52, coat_weight=0.55, coat_roughness=0.18),
        "concrete": make_pbr_material("Mat_Concrete_Structure", (0.32, 0.33, 0.35), metallic=0.0, roughness=0.76),
        "stone_masonry": make_pbr_material("Mat_Stone_Masonry", (0.16, 0.165, 0.175), metallic=0.02, roughness=0.82),
        "antiglare_green": make_pbr_material("Mat_AntiGlare_Green", (0.025, 0.155, 0.075), metallic=0.04, roughness=0.22, coat_weight=0.85, coat_roughness=0.10),
        "guardrail_steel": make_pbr_material("Guardrail_Steel", (0.56, 0.59, 0.63), metallic=0.88, roughness=0.20, coat_weight=0.75, coat_roughness=0.12),
        "galvanized_steel": make_pbr_material("Mat_Galvanized_Steel", (0.48, 0.51, 0.55), metallic=0.84, roughness=0.32),
        "cliff_rock": make_pbr_material("Mat_Himalayan_Mountain", (0.048, 0.056, 0.052), metallic=0.0, roughness=0.88, coat_weight=0.0),
        "nha_sign": make_pbr_material("Mat_NHA_Sign_Face", (0.02, 0.24, 0.11), metallic=0.1, roughness=0.32),
        # Strictly matte dark forest-green foliage & bark (roughness=0.92, metallic=0.0, NO clearcoat/gloss):
        "murree_bark": make_pbr_material("Murree_Pine_Bark", (0.11, 0.068, 0.042), metallic=0.0, roughness=0.92, coat_weight=0.0, specular_ior_level=0.12),
        "pine_matte_dark": make_pbr_material("Matte_Pine_Foliage_Dark", (0.018, 0.056, 0.024), metallic=0.0, roughness=0.92, coat_weight=0.0, specular_ior_level=0.08),
        "pine_matte_mid": make_pbr_material("Matte_Pine_Foliage_Mid", (0.030, 0.084, 0.036), metallic=0.0, roughness=0.92, coat_weight=0.0, specular_ior_level=0.08),
        "lamp_emissive": make_pbr_material("Mat_Lamp_Emissive", (1.0, 0.82, 0.52), metallic=0.0, roughness=0.15, emission_color=(1.0, 0.78, 0.44), emission_strength=9.0),
        "reflector_amber": make_pbr_material("Mat_Reflector_Amber", (1.0, 0.62, 0.05), metallic=0.1, roughness=0.12, emission_color=(1.0, 0.58, 0.04), emission_strength=6.0),
        "sign_yellow": make_pbr_material("Mat_Sign_Yellow", (0.95, 0.72, 0.04), metallic=0.15, roughness=0.26, emission_color=(0.95, 0.70, 0.04), emission_strength=0.45),
        "sign_black": make_pbr_material("Mat_Sign_Black", (0.02, 0.02, 0.025), metallic=0.05, roughness=0.55),
        "catseye_red": make_pbr_material("Mat_CatsEye_Red", (1.0, 0.06, 0.04), metallic=0.1, roughness=0.12, emission_color=(1.0, 0.08, 0.03), emission_strength=6.5),
        "catseye_white": make_pbr_material("Mat_CatsEye_White", (0.95, 0.96, 1.0), metallic=0.1, roughness=0.12, emission_color=(0.95, 0.96, 1.0), emission_strength=5.5),
        "car_paint": make_pbr_material("Mat_Car_MidnightBlue", (0.032, 0.062, 0.135), metallic=0.88, roughness=0.16, coat_weight=1.0, coat_roughness=0.03),
        "car_glass": make_pbr_material("Mat_Car_TintedGlass", (0.02, 0.03, 0.045), metallic=0.1, roughness=0.05, coat_weight=1.0, coat_roughness=0.02, alpha=0.38, transmission=0.62),
        "carbon_trim": make_pbr_material("Mat_Car_Carbon", (0.035, 0.037, 0.042), metallic=0.25, roughness=0.32, coat_weight=0.45, coat_roughness=0.12),
        "alloy_metal": make_pbr_material("Mat_Car_Alloy", (0.64, 0.67, 0.72), metallic=0.94, roughness=0.20),
        "tire_rubber": make_pbr_material("Mat_Car_Tire", (0.028, 0.029, 0.032), metallic=0.0, roughness=0.76),
        "caliper_gold": make_pbr_material("Mat_Car_Caliper", (0.86, 0.56, 0.06), metallic=0.72, roughness=0.25),
        "dash_glow": make_pbr_material("Mat_Car_DashGlow", (1.0, 0.68, 0.25), metallic=0.0, roughness=0.2, emission_color=(1.0, 0.68, 0.25), emission_strength=2.5),
        "headlights": make_pbr_material("Mat_Headlights_Emissive", (0.92, 0.97, 1.0), metallic=0.0, roughness=0.08, emission_color=(0.88, 0.96, 1.0), emission_strength=10.0),
        "taillights": make_pbr_material("Mat_Taillights_Emissive", (1.0, 0.04, 0.02), metallic=0.0, roughness=0.12, emission_color=(1.0, 0.04, 0.02), emission_strength=5.5),
        "brakelights": make_pbr_material("Mat_Brakelights_Emissive", (0.55, 0.02, 0.01), metallic=0.0, roughness=0.12, emission_color=(1.0, 0.06, 0.02), emission_strength=0.4),
    }

    frames = build_or_evaluate_e75_spline(step=4.0)
    spatial_idx = RoadSpatialIndex(frames, cell_size=36.0)

    left_grid, right_grid, wall_heights, sample_valley_z, village_lights, num_chunks = build_visual_highway_and_mountains(
        frames, spatial_idx, col_visual, mats
    )
    build_split_physics_colliders(frames, col_collider)

    # Fuller Matte 8-13 m Himalayan Pines, Deodar Cedar & Mountain Shrub
    build_chir_pine_tall_a(col_props, mats)
    build_chir_pine_tall_b(col_props, mats)
    build_chir_pine_young_c(col_props, mats)
    build_deodar_cedar_a(col_props, mats)
    build_hillside_shrub_a(col_props, mats)

    # Guardrail Posts, Delineator Tabs, Anti-Glare Blades & Median Reflectors
    build_guardrail_post_prop(col_props, mats)
    build_guardrail_reflector_prop("Guardrail_Reflector_L", mats["reflector_amber"], mats["catseye_white"], col_props, mats)
    build_guardrail_reflector_prop("Guardrail_Reflector_R", mats["catseye_red"], mats["catseye_white"], col_props, mats)
    build_antiglare_blade_prop(col_props, mats)
    build_median_reflector_prop(col_props, mats)

    # 3 Sculpted Angular 3D Cliff Boulders / Rock-Face Outcrops
    build_cliff_rock_prop("Cliff_Rock_A", rx=2.6, ry=2.1, rz=2.4, seed=8101, n_cuts=9, col_props=col_props, mats=mats)
    build_cliff_rock_prop("Cliff_Rock_B", rx=1.9, ry=2.8, rz=3.3, seed=8202, n_cuts=11, col_props=col_props, mats=mats)
    build_cliff_rock_prop("Cliff_Rock_C", rx=3.2, ry=2.3, rz=1.9, seed=8303, n_cuts=10, col_props=col_props, mats=mats)

    # Highway Lamps, Chevrons & Cat's Eyes
    build_highway_lamp_prop(col_props, mats)
    build_chevron_board_prop(col_props, mats)
    build_cats_eye_prop("Cats_Eye_Red", mats["catseye_red"], col_props, mats)
    build_cats_eye_prop("Cats_Eye_White", mats["catseye_white"], col_props, mats)

    generate_placements_json(
        frames, spatial_idx, left_grid, right_grid, wall_heights, sample_valley_z, village_lights, num_chunks
    )

    build_hero_car(col_car, mats)

    export_collection_glb(col_visual, "e75_visual.glb", use_draco=True)
    export_collection_glb(col_collider, "e75_collider.glb", use_draco=False)
    export_collection_glb(col_props, "e75_props.glb", use_draco=True)
    export_collection_glb(col_car, "hero_car.glb", use_draco=True)

    for obj in col_collider.objects:
        obj.hide_set(True)
    for obj in col_props.objects:
        obj.hide_set(True)
    bpy.ops.object.select_all(action="DESELECT")
    print("ALL WET-MIDNIGHT ENVIRONMENT OVERHAUL ASSETS EXPORTED SUCCESSFULLY!")


if __name__ == "__main__":
    main()
