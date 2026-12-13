// REAL KiCad s-expression fixtures, shared by the import/export/container tests.
//
// These are the same documents the circuit-graph tests were written against, so the assertions run over
// `computeNetlist`'s actual union-find across pin tips rather than a mock netlist — a fixture that was
// hand-written to match the code under test proves nothing about a real file.

/** A two-resistor divider: VCC → R1 → OUT → R2 → GND. `Device:R` presents pin tips at (x, y∓2.54). */
export const SCH_TEXT = `
(kicad_sch (version 20231120) (generator commandagi)
  (title_block (title "Divider"))
  (lib_symbols
    (symbol "Device:R"
      (symbol "R_0_1"
        (rectangle (start -1.016 -2.54) (end 1.016 2.54) (fill (type none))))
      (symbol "R_1_1"
        (pin passive line (at 0 3.81 270) (length 1.27) (name "~" (effects (font (size 1.27 1.27)))) (number "1" (effects (font (size 1.27 1.27)))))
        (pin passive line (at 0 -3.81 90) (length 1.27) (name "~" (effects (font (size 1.27 1.27)))) (number "2" (effects (font (size 1.27 1.27)))))))
    (symbol "power:VCC" (power)
      (symbol "VCC_0_1"
        (pin power_in line (at 0 0 90) (length 0) (name "VCC" (effects (font (size 1.27 1.27)))) (number "1" (effects (font (size 1.27 1.27)))))))
    (symbol "power:GND" (power)
      (symbol "GND_0_1"
        (pin power_in line (at 0 0 270) (length 0) (name "GND" (effects (font (size 1.27 1.27)))) (number "1" (effects (font (size 1.27 1.27))))))))

  (symbol (lib_id "Device:R") (at 100 100 0) (unit 1) (in_bom yes) (on_board yes) (uuid "r1-uuid")
    (property "Reference" "R1" (at 102 100 0))
    (property "Value" "10k" (at 102 102 0))
    (property "Footprint" "Resistor_SMD:R_0805_2012Metric" (at 100 100 0)))

  (symbol (lib_id "Device:R") (at 100 110 0) (unit 1) (in_bom yes) (on_board yes) (uuid "r2-uuid")
    (property "Reference" "R2" (at 102 110 0))
    (property "Value" "4k7" (at 102 112 0))
    (property "Footprint" "Resistor_SMD:R_0805_2012Metric" (at 100 110 0)))

  (symbol (lib_id "power:VCC") (at 100 96.19 0) (unit 1) (in_bom no) (on_board no) (uuid "pwr1-uuid")
    (property "Reference" "#PWR01" (at 100 96 0))
    (property "Value" "VCC" (at 100 95 0)))

  (symbol (lib_id "power:GND") (at 100 113.81 0) (unit 1) (in_bom no) (on_board no) (uuid "pwr2-uuid")
    (property "Reference" "#PWR02" (at 100 114 0))
    (property "Value" "GND" (at 100 115 0)))

  (wire (pts (xy 100 103.81) (xy 100 106.19)) (uuid "w1"))
  (label "OUT" (at 100 105 0) (effects (font (size 1.27 1.27))))
)
`;

/** The matching board: R1 + a decoupling cap whose two pads both sit on GND + an unconnected test point. */
export const PCB_TEXT = `
(kicad_pcb (version 20240108) (generator commandagi)
  (general (thickness 1.6))
  (paper "A4")
  (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))
  (setup (pad_to_mask_clearance 0.05))
  (net 0 "")
  (net 1 "VCC")
  (net 2 "OUT")
  (net 3 "GND")
  (footprint "Resistor_SMD:R_0805_2012Metric" (layer "F.Cu") (uuid "fp-r1") (at 50 40)
    (property "Reference" "R1" (at 0 -1.65 0))
    (property "Value" "10k" (at 0 1.65 0))
    (fp_line (start -1.6 -0.7) (end 1.6 -0.7) (stroke (width 0.12) (type solid)) (layer "F.SilkS"))
    (pad "1" smd roundrect (at -0.9375 0) (size 1.025 1.4) (layers "F.Cu") (roundrect_rratio 0.25) (net 1 "VCC") (uuid "p11"))
    (pad "2" smd roundrect (at 0.9375 0) (size 1.025 1.4) (layers "F.Cu") (roundrect_rratio 0.25) (net 2 "OUT") (uuid "p12")))
  (footprint "Capacitor_SMD:C_0603" (layer "B.Cu") (uuid "fp-c1") (at 56 40)
    (property "Reference" "C1" (at 0 -1.65 0))
    (property "Value" "100n" (at 0 1.65 0))
    (pad "1" smd roundrect (at -0.8 0) (size 1 1) (layers "B.Cu") (net 3 "GND") (uuid "p21"))
    (pad "2" smd roundrect (at 0.8 0) (size 1 1) (layers "B.Cu") (net 3 "GND") (uuid "p22")))
  (footprint "TestPoint:TP" (layer "F.Cu") (uuid "fp-tp1") (at 60 40)
    (property "Reference" "TP1" (at 0 -1 0))
    (pad "1" smd circle (at 0 0) (size 1 1) (layers "F.Cu") (uuid "p31")))
  (gr_line (start 45 35) (end 65 35) (stroke (width 0.1) (type default)) (layer "Edge.Cuts") (uuid "e1"))
  (segment (start 50.9375 40) (end 55.2 40) (width 0.25) (layer "F.Cu") (net 2) (uuid "t1"))
  (via (at 55.2 40) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu") (net 2) (uuid "v1"))
)
`;

/** A board that DOES state a cross-section, with one layer whose thickness is left unstated. */
export const PCB_WITH_STACKUP = `
(kicad_pcb (version 20240108) (generator commandagi)
  (general (thickness 1.6))
  (layers (0 "F.Cu" signal) (31 "B.Cu" signal))
  (setup
    (stackup
      (layer "F.Cu" (type "copper") (thickness 0.035))
      (layer "dielectric 1" (type "core") (thickness 1.51) (material "FR4") (epsilon_r 4.5) (loss_tangent 0.02))
      (layer "B.Cu" (type "copper"))))
  (net 0 "")
  (footprint "Resistor_SMD:R_0805_2012Metric" (layer "F.Cu") (uuid "fp-r9") (at 10 10)
    (property "Reference" "R9" (at 0 -1.65 0))
    (pad "1" smd rect (at -0.9 0) (size 1 1.4) (layers "F.Cu") (uuid "q1"))
    (pad "2" smd rect (at 0.9 0) (size 1 1.4) (layers "F.Cu") (uuid "q2")))
)
`;
