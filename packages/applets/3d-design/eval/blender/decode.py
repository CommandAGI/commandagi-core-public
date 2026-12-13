"""Decode only, never bake an unsupported modifier into a claimed editable graph."""
import json
import math
import os
import sys
sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
from sandbox import lock_execution
lock_execution()  # TSYNC: every Blender startup thread is sealed before opening uploaded bytes.
import bpy

MAX_VERTICES = 100_000
MAX_FACES = 100_000
MAX_OBJECTS = 64
MAX_OUTPUT = 4 * 1024 * 1024


def refuse(message):
    raise ValueError(message)


def mesh_data(mesh):
    if not 3 <= len(mesh.vertices) <= MAX_VERTICES or not 1 <= len(mesh.polygons) <= MAX_FACES:
        refuse('mesh exceeds the supported geometry bounds')
    if mesh.shape_keys or mesh.uv_layers or mesh.color_attributes:
        refuse('shape keys, UV maps and vertex colors require an explicit attribute remap')
    if mesh.has_custom_normals:
        refuse('custom split normals require an explicit normal remap')
    for name in ('crease_edge', 'crease_vert', 'bevel_weight_edge', 'bevel_weight_vert'):
        attr = mesh.attributes.get(name)
        if attr and any(item.value != 0 for item in attr.data):
            refuse('creased or weighted edges are not supported')
    if any(len(p.vertices) > 256 for p in mesh.polygons):
        refuse('polygon has too many corners')
    shades = {p.use_smooth for p in mesh.polygons}
    if len(shades) != 1 or any(p.material_index != 0 for p in mesh.polygons):
        refuse('mixed face shading and material assignments require an explicit attribute remap')
    mesh.calc_loop_triangles()
    return {'normals': [float(c) for v in mesh.vertices for c in v.normal], 'triangles': [list(t.vertices) for t in mesh.loop_triangles], 'positions': [float(c) for v in mesh.vertices for c in v.co],
            'polygons': [list(p.vertices) for p in mesh.polygons],
            'smooth': next(iter(shades))}


def modifier_data(mod):
    if mod.show_viewport != mod.show_render:
        refuse('different viewport and render modifier stacks are not supported')
    if not mod.show_viewport:
        refuse('disabled Blender modifiers cannot be silently discarded')
    if hasattr(mod, 'vertex_group') and mod.vertex_group:
        refuse('weighted modifier vertex groups are not supported')
    if mod.type == 'SUBSURF':
        if mod.subdivision_type != 'CATMULL_CLARK' or mod.boundary_smooth != 'ALL':
            refuse('only Catmull-Clark with all-boundary smoothing is supported')
        if mod.levels != mod.render_levels:
            refuse('different viewport and render subdivision levels are not supported')
        return {'kind': 'subdivide', 'levels': mod.levels, 'limitSurface': mod.use_limit_surface}
    # Blender blends toward incident edge MIDPOINTS; native smoothing blends toward neighbors.
    # The equivalent native interpolation factor is therefore half the source factor.
    if mod.type == 'SMOOTH':
        if not (mod.use_x and mod.use_y and mod.use_z):
            refuse('axis-selective smoothing is not supported')
        return {'kind': 'smooth', 'iterations': mod.iterations, 'factor': mod.factor / 2,
                'preserveBoundary': False}
    if mod.type == 'DISPLACE':
        if mod.texture or mod.direction != 'NORMAL' or mod.space != 'LOCAL':
            refuse('only untextured displacement along local normals is supported')
        return {'kind': 'displace', 'distance': mod.strength * (1 - mod.mid_level), 'normalWeighting': 'angle'}
    if mod.type == 'SOLIDIFY':
        if (mod.solidify_mode != 'EXTRUDE' or mod.offset != 0 or mod.use_even_offset or
                mod.use_quality_normals or not mod.use_rim or mod.use_rim_only or
                mod.thickness_clamp != 0 or mod.material_offset != 0 or mod.material_offset_rim != 0):
            refuse('only centered, unclamped simple solidify with a filled rim is supported')
        return {'kind': 'solidify', 'thickness': mod.thickness, 'normalWeighting': 'angle'}
    refuse('unsupported editable Blender modifier: ' + mod.type)


def material_data(obj):
    if len(obj.material_slots) > 1:
        refuse('multiple Blender material slots require an explicit assignment remap')
    mat = obj.active_material
    if not mat:
        return {'color': [0.8, 0.8, 0.8], 'roughness': 0.5, 'metalness': 0}
    if mat.use_nodes:
        nodes = list(mat.node_tree.nodes)
        if len(nodes) != 2 or {n.type for n in nodes} != {'BSDF_PRINCIPLED', 'OUTPUT_MATERIAL'}:
            refuse('only a constant Principled material is supported')
        shader = next(n for n in nodes if n.type == 'BSDF_PRINCIPLED')
        if len(mat.node_tree.links) != 1 or mat.node_tree.links[0].from_node != shader:
            refuse('unsupported material node links')
        # Advanced lobes cannot be dropped while claiming the source material was preserved.
        for name in ('Transmission Weight', 'Coat Weight', 'Sheen Weight', 'Subsurface Weight'):
            if shader.inputs[name].default_value != 0:
                refuse('advanced Principled material lobes are not supported')
        if any(shader.inputs['Emission Color'].default_value[:3]) and shader.inputs['Emission Strength'].default_value != 0:
            refuse('emissive materials require an explicit emission conversion')
        color = list(shader.inputs['Base Color'].default_value)
        alpha = shader.inputs['Alpha'].default_value
        roughness = shader.inputs['Roughness'].default_value
        metalness = shader.inputs['Metallic'].default_value
    else:
        color = list(mat.diffuse_color)
        alpha = color[3]
        roughness = mat.roughness
        metalness = mat.metallic
    if alpha != 1 or color[3] != 1:
        refuse('transparent Blender materials are not supported')
    return {'color': color[:3], 'roughness': roughness, 'metalness': metalness}


def decode(path):
    bpy.ops.wm.open_mainfile(filepath=path, load_ui=False, use_scripts=False)
    if bpy.data.version[:2] > (4,0):
        refuse('Blender files newer than4.0 require a matching decoder version')
    if bpy.data.texts:
        refuse('embedded Python text requires an explicit script conversion')
    if bpy.data.libraries or any(image.filepath or image.packed_file for image in bpy.data.images):
        refuse('external or packed image/library assets are not supported')
    if bpy.data.actions or any(obj.animation_data or obj.constraints for obj in bpy.data.objects):
        refuse('animated or constrained Blender scenes require an explicit motion conversion')
    scene = bpy.context.scene
    if scene.unit_settings.system == 'NONE':
        refuse('set Blender scene units before import; unitless files have no declared physical scale')
    scale = scene.unit_settings.scale_length * 1000
    if not math.isfinite(scale) or scale <= 0:
        refuse('invalid Blender unit scale')
    objects = [o for o in scene.objects if o.type == 'MESH']
    if not 1 <= len(objects) <= MAX_OBJECTS:
        refuse('scene must contain between one and64 mesh objects')
    warnings = ['Unsupported non-mesh scene object omitted: ' + o.name for o in scene.objects if o.type != 'MESH']
    result = []
    deps = bpy.context.evaluated_depsgraph_get()
    for obj in objects:
        if obj.parent or obj.hide_viewport or obj.hide_render or obj.hide_get() or obj.vertex_groups:
            refuse('parented, hidden, or vertex-group-bound meshes require an explicit conversion')
        source = mesh_data(obj.data)
        if source['smooth'] and obj.modifiers:
            warnings.append('Smooth shading is recomputed by native mesh operators: ' + obj.name)
        if obj.active_material:
            warnings.append('Material converted to native base color, roughness and metalness: ' + obj.name)
        mods = [{'name': m.name, 'modifier': modifier_data(m)} for m in obj.modifiers]
        evaluated = obj.evaluated_get(deps)
        output = evaluated.to_mesh()
        try:
            reference = mesh_data(output)
        finally:
            evaluated.to_mesh_clear()
        result.append({'name': obj.name, 'mesh': source, 'modifiers': mods,
                       'matrix': [float(obj.matrix_world[row][col]) for col in range(4) for row in range(4)],
                       'material': material_data(obj), 'evaluated': reference})
    return {'schema': 'commandagi.blender-scene.v1', 'blenderVersion': list(bpy.app.version),
            'unitScaleMm': scale, 'objects': result, 'warnings': warnings}


try:
    directory = sys.argv[sys.argv.index('--') + 1]
    payload = json.dumps(decode(os.path.join(directory, 'input.blend')), allow_nan=False, separators=(',', ':'))
    if len(payload.encode('utf8')) > MAX_OUTPUT:
        refuse('decoded Blender scene exceeds the output budget')
    with open(os.path.join(directory, 'output.json'), 'x') as file:
        file.write(payload)
except Exception as error:
    # Bounded public diagnostic, never include Python traceback/native paths from untrusted contents.
    print('BLENDER_IMPORT_REFUSED ' + str(error).replace('\n', ' ')[:400], flush=True)
    raise SystemExit(2)
