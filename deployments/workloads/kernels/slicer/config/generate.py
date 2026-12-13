#!/usr/bin/env python3
"""Write the slicer's Creality Ender-3 V3 SE bundles (PLA and PETG) as PrusaSlicer configs, from pinned sources.

PrusaSlicer 2.9.2 ships no Ender-3 V3 SE preset. Creality's own presets for it are in OrcaSlicer (SoftFever/OrcaSlicer
v2.3.1, resources/profiles/Creality). This script resolves their inheritance parent-first and writes each value under
its PrusaSlicer name (ORCA_TO_PRUSA). A print or filament setting Orca does not give comes from PrusaSlicer 2.9.2's
generic presets (0.20mm QUALITY @MK3 print, Generic PLA / Generic PETG filament). The printer section comes from
Creality's preset only: no value of another printer is kept. Every download is checked against its pinned SHA256.

No machine parameter is invented here. Hardware validation by CommandAGI: NOT PERFORMED (a calibration coupon on one
unit is its own record, docs/commissioning.md).

    python3 -I generate.py            # writes ender3-v3-se-pla.ini and ender3-v3-se-petg.ini beside this file
"""
from pathlib import Path
import configparser
import hashlib
import json
import urllib.parse
import urllib.request

PRUSA_URL = 'https://raw.githubusercontent.com/prusa3d/PrusaSlicer/version_2.9.2/resources/profiles/PrusaResearch.ini'
PRUSA_SHA256 = '79b588aedd3dc198b03aaf2e2a0d747186425f1e121c0ef6deea772cba3f927f'
PRUSA_PRINT = '0.20mm QUALITY @MK3'
ORCA_BASE = 'https://raw.githubusercontent.com/SoftFever/OrcaSlicer/v2.3.1/resources/profiles/Creality/'
ORCA_SHA256 = {
    'machine/Creality Ender-3 V3 SE 0.4 nozzle': 'e479a1418175ca79c56298f29a44fb10007e72ea343c2f09545a853437d04c80',
    'machine/fdm_creality_common': '46930a11dd693f93ccb0e45dcdb9082ae4cf30e5b99c0efa026f065a060bda52',
    'machine/fdm_machine_common': 'da9b1986b000a7e09a6c4b76a1c961fd634cb311b4305afd74a472364d9a2df7',
    'process/0.20mm Standard @Creality Ender3V3SE 0.4': '8c65824be044d2c545ad20ad7739c05915744e219a7e79c2f0d437f603acd74b',
    'process/fdm_process_creality_common': '60bf4837d68ddffaba26cedc10703d3c056a392c07ded0d7a8d651a4e909ae68',
    'process/fdm_process_common': '75201a18b98a208f60b71529f3c4a9865981634e006568ad20e55b99cd423580',
    'filament/Creality Generic PLA @Ender-3V3-all': '50f7b7d8881199a2803ab043989813a31ab97762ded3af3d813595cb83df81d9',
    'filament/Creality Generic PLA': '295786d2f30b5c6fa9c20cbefaea4a26587ed3d3eed9982b79443007dadab3cb',
    'filament/fdm_filament_pla': 'c8ecad10a9c5303f7ad746f66edc750faff79cf0373b4967ea8b34563b74ca3a',
    'filament/fdm_filament_common': '52d25d9a09408ceb82224b84adb34cdf8d0d929abca6362758cb11f34f053538',
    'filament/Creality Generic PETG @Ender-3V3-all': '927d809300f834a2b8fa7126ea9de281f736929402690b366802769e0d278716',
    'filament/Creality Generic PETG': '517375c04d34c8cf5eac1267430a9052e5abe494b4b2fb2c474ac241c5dc52d4',
    'filament/fdm_filament_pet': '907c50980c0864a2542faba61cc7e713d6d6666c9ab91641671a5b81c2828d6d',
}
MACHINE = 'Creality Ender-3 V3 SE 0.4 nozzle'
PROCESS = '0.20mm Standard @Creality Ender3V3SE 0.4'
BUNDLES = {
    'ender3-v3-se-pla.ini': ('Creality Generic PLA @Ender-3V3-all', 'Generic PLA'),
    'ender3-v3-se-petg.ini': ('Creality Generic PETG @Ender-3V3-all', 'Generic PETG'),
}

# Orca's name → PrusaSlicer's name. A list value in Orca is per extruder: the first is this printer's one extruder.
ORCA_TO_PRUSA = {
    'machine': {
        'printable_height': 'max_print_height', 'nozzle_diameter': 'nozzle_diameter', 'gcode_flavor': 'gcode_flavor',
        'retraction_length': 'retract_length', 'retraction_speed': 'retract_speed', 'deretraction_speed': 'deretract_speed',
        'retraction_minimum_travel': 'retract_before_travel', 'retract_before_wipe': 'retract_before_wipe', 'z_hop': 'retract_lift',
        'retract_length_toolchange': 'retract_length_toolchange', 'max_layer_height': 'max_layer_height', 'min_layer_height': 'min_layer_height',
        'machine_max_acceleration_extruding': 'machine_max_acceleration_extruding', 'machine_max_acceleration_retracting': 'machine_max_acceleration_retracting',
        'machine_max_acceleration_travel': 'machine_max_acceleration_travel', 'machine_max_acceleration_x': 'machine_max_acceleration_x',
        'machine_max_acceleration_y': 'machine_max_acceleration_y', 'machine_max_acceleration_z': 'machine_max_acceleration_z',
        'machine_max_acceleration_e': 'machine_max_acceleration_e', 'machine_max_speed_x': 'machine_max_feedrate_x',
        'machine_max_speed_y': 'machine_max_feedrate_y', 'machine_max_speed_z': 'machine_max_feedrate_z', 'machine_max_speed_e': 'machine_max_feedrate_e',
        'machine_max_jerk_x': 'machine_max_jerk_x', 'machine_max_jerk_y': 'machine_max_jerk_y', 'machine_max_jerk_z': 'machine_max_jerk_z',
        'machine_max_jerk_e': 'machine_max_jerk_e', 'machine_start_gcode': 'start_gcode', 'machine_end_gcode': 'end_gcode',
        'change_filament_gcode': 'color_change_gcode', 'machine_pause_gcode': 'pause_print_gcode', 'layer_change_gcode': 'layer_gcode',
        'extruder_clearance_height_to_rod': 'extruder_clearance_height', 'extruder_clearance_radius': 'extruder_clearance_radius',
    },
    'process': {
        'layer_height': 'layer_height', 'initial_layer_print_height': 'first_layer_height', 'wall_loops': 'perimeters',
        'top_shell_layers': 'top_solid_layers', 'bottom_shell_layers': 'bottom_solid_layers', 'top_shell_thickness': 'top_solid_min_thickness',
        'bottom_shell_thickness': 'bottom_solid_min_thickness', 'sparse_infill_density': 'fill_density', 'line_width': 'extrusion_width',
        'outer_wall_line_width': 'external_perimeter_extrusion_width', 'inner_wall_line_width': 'perimeter_extrusion_width',
        'sparse_infill_line_width': 'infill_extrusion_width', 'internal_solid_infill_line_width': 'solid_infill_extrusion_width',
        'top_surface_line_width': 'top_infill_extrusion_width', 'initial_layer_line_width': 'first_layer_extrusion_width',
        'support_line_width': 'support_material_extrusion_width', 'support_threshold_angle': 'support_material_threshold',
        'support_top_z_distance': 'support_material_contact_distance', 'support_object_xy_distance': 'support_material_xy_spacing',
        'outer_wall_speed': 'external_perimeter_speed', 'inner_wall_speed': 'perimeter_speed', 'sparse_infill_speed': 'infill_speed',
        'internal_solid_infill_speed': 'solid_infill_speed', 'top_surface_speed': 'top_solid_infill_speed', 'gap_infill_speed': 'gap_fill_speed',
        'travel_speed': 'travel_speed', 'initial_layer_speed': 'first_layer_speed', 'bridge_speed': 'bridge_speed', 'support_speed': 'support_material_speed',
        'default_acceleration': 'default_acceleration', 'outer_wall_acceleration': 'external_perimeter_acceleration',
        'inner_wall_acceleration': 'perimeter_acceleration', 'top_surface_acceleration': 'top_solid_infill_acceleration',
        'travel_acceleration': 'travel_acceleration', 'initial_layer_acceleration': 'first_layer_acceleration',
        'elefant_foot_compensation': 'elefant_foot_compensation', 'bridge_flow': 'bridge_flow_ratio', 'brim_width': 'brim_width',
        'skirt_loops': 'skirts', 'skirt_distance': 'skirt_distance', 'skirt_height': 'skirt_height', 'seam_position': 'seam_position',
    },
    'filament': {
        'nozzle_temperature': 'temperature', 'nozzle_temperature_initial_layer': 'first_layer_temperature',
        'textured_plate_temp': 'bed_temperature', 'textured_plate_temp_initial_layer': 'first_layer_bed_temperature',
        'filament_diameter': 'filament_diameter', 'filament_density': 'filament_density', 'filament_type': 'filament_type',
        'filament_flow_ratio': 'extrusion_multiplier', 'filament_max_volumetric_speed': 'filament_max_volumetric_speed',
        'fan_min_speed': 'min_fan_speed', 'fan_max_speed': 'max_fan_speed', 'close_fan_the_first_x_layers': 'disable_fan_first_layers',
        'slow_down_layer_time': 'slowdown_below_layer_time', 'slow_down_min_speed': 'min_print_speed', 'overhang_fan_speed': 'bridge_fan_speed',
        'filament_cost': 'filament_cost', 'filament_start_gcode': 'start_filament_gcode', 'filament_end_gcode': 'end_filament_gcode',
    },
}
# Orca's placeholders in the custom G-code → PrusaSlicer's.
PLACEHOLDERS = {
    '[nozzle_temperature_initial_layer]': '[first_layer_temperature]',
    '[bed_temperature_initial_layer_single]': '[first_layer_bed_temperature]',
    '[bed_temperature_initial_layer]': '[first_layer_bed_temperature]',
}


def fetch(url, sha256):
    data = urllib.request.urlopen(url, timeout=30).read()
    if hashlib.sha256(data).hexdigest() != sha256:
        raise ValueError(f'{url}: the upstream file changed; review it before regenerating')
    return data


def orca(kind, name, get):
    """A preset with its parents merged, parent first."""
    key = f'{kind}/{name}'
    if key not in ORCA_SHA256:
        raise ValueError(f'{key} is not pinned')
    own = json.loads(get(ORCA_BASE + urllib.parse.quote(key) + '.json', ORCA_SHA256[key]))
    parent = own.pop('inherits', None)
    merged = orca(kind, parent, get) if parent else {}
    merged.update(own)
    return merged


def prusa_value(value):
    if isinstance(value, list):
        value = value[0] if value else ''
    value = str(value)
    for a, b in PLACEHOLDERS.items():
        value = value.replace(a, b)
    value = value.replace('\n', '\\n')
    # PrusaSlicer reads an unquoted value that starts with ';' without its ';': Creality's "; filament end gcode \n"
    # came out of the slicer as the text line "filament end gcode \n", sent to the printer as a command. Quoted, the
    # value is read whole, so the G-code gets a comment.
    return f'"{value}"' if value.startswith(';') else value


def generate(get=fetch):
    parser = configparser.ConfigParser(interpolation=None, strict=True)
    parser.read_string(get(PRUSA_URL, PRUSA_SHA256).decode())

    def resolve(kind, name, ancestors=()):
        section = f'{kind}:{name}'
        if section in ancestors:
            raise ValueError(f'preset inheritance cycle at {section}')
        own = dict(parser[section])
        result = {}
        for parent in own.pop('inherits', '').split(';'):
            if parent.strip():
                result.update(resolve(kind, parent.strip(), (*ancestors, section)))
        result.update(own)
        return result

    machine = orca('machine', MACHINE, get)
    process = orca('process', PROCESS, get)
    printer = {ORCA_TO_PRUSA['machine'][k]: prusa_value(v) for k, v in machine.items() if k in ORCA_TO_PRUSA['machine']}
    printer['bed_shape'] = ','.join(machine['printable_area'])
    # The firmware keeps its own limits; the slicer uses Creality's for its time estimate only.
    printer['machine_limits_usage'] = 'time_estimate_only'
    printer['printer_settings_id'] = MACHINE
    exports = {}
    for filename, (orca_filament, prusa_filament) in BUNDLES.items():
        values = resolve('print', PRUSA_PRINT)
        values.update({ORCA_TO_PRUSA['process'][k]: prusa_value(v) for k, v in process.items() if k in ORCA_TO_PRUSA['process']})
        values['support_material'] = '1' if prusa_value(process.get('enable_support', '0')) == '1' else '0'
        values['print_settings_id'] = PROCESS
        filament = resolve('filament', prusa_filament)
        orca_f = orca('filament', orca_filament, get)
        filament.update({ORCA_TO_PRUSA['filament'][k]: prusa_value(v) for k, v in orca_f.items() if k in ORCA_TO_PRUSA['filament']})
        filament['filament_settings_id'] = orca_filament
        values.update(filament)
        values.update(printer)
        # Selection and UI metadata are not print settings; the generic print preset's printer notes name another printer.
        for name in list(values):
            if name.startswith('compatible_') or name in ('renamed_from', 'alias', 'printer_model', 'printer_variant', 'printer_notes', 'inherits'):
                del values[name]
        header = (
            f'# Creality Ender-3 V3 SE, 0.4 mm nozzle, {orca_filament}. Written by config/generate.py.\n'
            f'# printer section: OrcaSlicer v2.3.1 "{MACHINE}" (Creality\'s preset; SHA256 pinned in generate.py)\n'
            f'# print section: OrcaSlicer v2.3.1 "{PROCESS}", the rest from PrusaSlicer 2.9.2 "{PRUSA_PRINT}" (SHA256 {PRUSA_SHA256})\n'
            f'# filament section: OrcaSlicer v2.3.1 "{orca_filament}", the rest from PrusaSlicer 2.9.2 "{prusa_filament}"\n'
            '# Hardware validation by CommandAGI: NOT PERFORMED (unvalidated on a unit)\n'
        )
        exports[filename] = header + ''.join(f'{key} = {values[key]}\n' for key in sorted(values))
    return exports


if __name__ == '__main__':
    for filename, content in generate().items():
        Path(__file__).with_name(filename).write_text(content)
        print(filename)
