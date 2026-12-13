/**
 * A REAL KiCad PROJECT CARRYING A MULTI-UNIT SYMBOL — the reachable case behind clause 3.
 *
 * The native fixture next door (`lm358.test-util.ts`) is the LM358 as its DATASHEET prints it, which
 * is the right anchor for what the part IS. It is not evidence that anything in this tree can
 * PRODUCE such a part, and until `kicad-import.ts` learned to read `lib_symbols` nothing could:
 * `EdaPin.sym` and `EdaPartParams.units` had no producer outside a test file, so every part any real
 * path could make was refused by `placeSymbolUnit` with `place-unit-has-no-pins`.
 *
 * These two documents are ordinary KiCad s-expressions in the same shape as `fixtures.test-util.ts`'s
 * divider, and they exercise the OTHER unit convention on purpose. KiCad's own `Amplifier_Operational
 * :LM358` puts the supply pins in a THIRD UNIT (`LM358_3_1`) rather than in the common body, which
 * `docs/records/findings/2026-09-02-a-flattened-lib-symbol-shorts-every-multi-unit-part.md` records and the
 * W13 brief does not. So the datasheet fixture covers "rails at unit 0, common to every unit" and
 * this one covers "rails as their own unit", and the model is the same rule either way: a placement
 * offers the pins of the body it shows, and `inSymbolBody` is the one predicate.
 *
 * The board deliberately states NO nets on its pads. A board that stated them would import as stored
 * `eda.net` nodes, and a document that already has those refuses a sheet placement — two accounts of
 * one fact. Here the pads carry footprint geometry and the schematic carries symbol geometry, which
 * is exactly the pair `EdaPin.pad` / `EdaPin.sym` was declared for.
 */

/**
 * TWO DUAL PARTS, ONE PER CONVENTION — which is why the file carries both.
 *
 * `Amplifier_Operational:LM358` is KiCad's own: amp A at unit 1, amp B at unit 2, and the supply
 * pins as a THIRD UNIT (`LM358_3_1`). `Comparator:LM393` is the other convention libraries use: two
 * units, and the supply pins in the COMMON body — unit 0, "common to every unit" — which is what the
 * datasheet fixture next door models and what the W13 brief describes.
 *
 * The unit COUNT is where the difference bites, and it is why the importer counts DISTINCT NON-ZERO
 * units rather than distinct units: the LM393 declares TWO placeable bodies, and counting the common
 * one would make it three — after which `placeSymbolUnit` would accept a unit 3 holding the two
 * rails and nothing else, "a placement that looks legal, draws two pins, and is a symbol nobody
 * ever drew".
 */
export const LM358_SCH = `
(kicad_sch (version 20231120) (generator commandagi)
  (title_block (title "Dual opamp"))
  (lib_symbols
    (symbol "Amplifier_Operational:LM358"
      (symbol "LM358_1_1"
        (polyline (pts (xy -5.08 5.08) (xy 5.08 0) (xy -5.08 -5.08) (xy -5.08 5.08)) (fill (type background)))
        (pin output line (at 5.08 0 0) (length 2.54) (name "~" (effects (font (size 1.27 1.27)))) (number "1" (effects (font (size 1.27 1.27)))))
        (pin input line (at -5.08 -2.54 180) (length 2.54) (name "-" (effects (font (size 1.27 1.27)))) (number "2" (effects (font (size 1.27 1.27)))))
        (pin input line (at -5.08 2.54 180) (length 2.54) (name "+" (effects (font (size 1.27 1.27)))) (number "3" (effects (font (size 1.27 1.27))))))
      (symbol "LM358_2_1"
        (polyline (pts (xy -5.08 5.08) (xy 5.08 0) (xy -5.08 -5.08) (xy -5.08 5.08)) (fill (type background)))
        (pin input line (at -5.08 2.54 180) (length 2.54) (name "+" (effects (font (size 1.27 1.27)))) (number "5" (effects (font (size 1.27 1.27)))))
        (pin input line (at -5.08 -2.54 180) (length 2.54) (name "-" (effects (font (size 1.27 1.27)))) (number "6" (effects (font (size 1.27 1.27)))))
        (pin output line (at 5.08 0 0) (length 2.54) (name "~" (effects (font (size 1.27 1.27)))) (number "7" (effects (font (size 1.27 1.27))))))
      (symbol "LM358_3_1"
        (pin power_in line (at 0 -7.62 90) (length 2.54) (name "V-" (effects (font (size 1.27 1.27)))) (number "4" (effects (font (size 1.27 1.27)))))
        (pin power_in line (at 0 7.62 270) (length 2.54) (name "V+" (effects (font (size 1.27 1.27)))) (number "8" (effects (font (size 1.27 1.27)))))))

    (symbol "Comparator:LM393"
      (pin power_in line (at 0 -7.62 90) (length 2.54) (name "V-" (effects (font (size 1.27 1.27)))) (number "4" (effects (font (size 1.27 1.27)))))
      (pin power_in line (at 0 7.62 270) (length 2.54) (name "V+" (effects (font (size 1.27 1.27)))) (number "8" (effects (font (size 1.27 1.27)))))
      (symbol "LM393_1_1"
        (polyline (pts (xy -5.08 5.08) (xy 5.08 0) (xy -5.08 -5.08) (xy -5.08 5.08)) (fill (type background)))
        (pin open_collector line (at 5.08 0 0) (length 2.54) (name "~" (effects (font (size 1.27 1.27)))) (number "1" (effects (font (size 1.27 1.27)))))
        (pin input line (at -5.08 -2.54 180) (length 2.54) (name "-" (effects (font (size 1.27 1.27)))) (number "2" (effects (font (size 1.27 1.27)))))
        (pin input line (at -5.08 2.54 180) (length 2.54) (name "+" (effects (font (size 1.27 1.27)))) (number "3" (effects (font (size 1.27 1.27))))))
      (symbol "LM393_2_1"
        (polyline (pts (xy -5.08 5.08) (xy 5.08 0) (xy -5.08 -5.08) (xy -5.08 5.08)) (fill (type background)))
        (pin input line (at -5.08 2.54 180) (length 2.54) (name "+" (effects (font (size 1.27 1.27)))) (number "5" (effects (font (size 1.27 1.27)))))
        (pin input line (at -5.08 -2.54 180) (length 2.54) (name "-" (effects (font (size 1.27 1.27)))) (number "6" (effects (font (size 1.27 1.27)))))
        (pin open_collector line (at 5.08 0 0) (length 2.54) (name "~" (effects (font (size 1.27 1.27)))) (number "7" (effects (font (size 1.27 1.27))))))))

  (symbol (lib_id "Amplifier_Operational:LM358") (at 88.9 88.9 0) (unit 1) (in_bom yes) (on_board yes) (uuid "u1a-uuid")
    (property "Reference" "U1" (at 88.9 81.28 0))
    (property "Value" "LM358" (at 88.9 83.82 0))
    (property "Footprint" "Package_DIP:DIP-8_W7.62mm" (at 88.9 88.9 0)))

  (symbol (lib_id "Amplifier_Operational:LM358") (at 116.84 88.9 0) (unit 2) (in_bom yes) (on_board yes) (uuid "u1b-uuid")
    (property "Reference" "U1" (at 116.84 81.28 0))
    (property "Value" "LM358" (at 116.84 83.82 0))
    (property "Footprint" "Package_DIP:DIP-8_W7.62mm" (at 116.84 88.9 0)))

  (symbol (lib_id "Comparator:LM393") (at 88.9 128.27 0) (unit 1) (in_bom yes) (on_board yes) (uuid "u2a-uuid")
    (property "Reference" "U2" (at 88.9 120.65 0))
    (property "Value" "LM393" (at 88.9 123.19 0))
    (property "Footprint" "Package_DIP:DIP-8_W7.62mm" (at 88.9 128.27 0)))

  (symbol (lib_id "Comparator:LM393") (at 116.84 128.27 0) (unit 2) (in_bom yes) (on_board yes) (uuid "u2b-uuid")
    (property "Reference" "U2" (at 116.84 120.65 0))
    (property "Value" "LM393" (at 116.84 123.19 0))
    (property "Footprint" "Package_DIP:DIP-8_W7.62mm" (at 116.84 128.27 0)))
)
`;

/**
 * The matching board: one DIP-8, eight pads, and NOT ONE `(net …)`.
 *
 * That absence is the fixture's whole point — see this file's header. It is also an ordinary state
 * for a board: a footprint placed before anything is routed has pads on no net.
 */
export const LM358_PCB = `
(kicad_pcb (version 20240108) (generator commandagi)
  (general (thickness 1.6))
  (paper "A4")
  (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))
  (net 0 "")
  (footprint "Package_DIP:DIP-8_W7.62mm" (layer "F.Cu") (uuid "fp-u1") (at 50 40)
    (property "Reference" "U1" (at 0 -1.65 0))
    (property "Value" "LM358" (at 0 1.65 0))
    (pad "1" thru_hole circle (at -3.81 -3.81) (size 1.6 1.6) (drill 0.8) (layers "*.Cu") (uuid "u1p1"))
    (pad "2" thru_hole circle (at -3.81 -1.27) (size 1.6 1.6) (drill 0.8) (layers "*.Cu") (uuid "u1p2"))
    (pad "3" thru_hole circle (at -3.81 1.27) (size 1.6 1.6) (drill 0.8) (layers "*.Cu") (uuid "u1p3"))
    (pad "4" thru_hole circle (at -3.81 3.81) (size 1.6 1.6) (drill 0.8) (layers "*.Cu") (uuid "u1p4"))
    (pad "5" thru_hole circle (at 3.81 3.81) (size 1.6 1.6) (drill 0.8) (layers "*.Cu") (uuid "u1p5"))
    (pad "6" thru_hole circle (at 3.81 1.27) (size 1.6 1.6) (drill 0.8) (layers "*.Cu") (uuid "u1p6"))
    (pad "7" thru_hole circle (at 3.81 -1.27) (size 1.6 1.6) (drill 0.8) (layers "*.Cu") (uuid "u1p7"))
    (pad "8" thru_hole circle (at 3.81 -3.81) (size 1.6 1.6) (drill 0.8) (layers "*.Cu") (uuid "u1p8")))
  (footprint "Package_DIP:DIP-8_W7.62mm" (layer "F.Cu") (uuid "fp-u2") (at 70 40)
    (property "Reference" "U2" (at 0 -1.65 0))
    (property "Value" "LM393" (at 0 1.65 0))
    (pad "1" thru_hole circle (at -3.81 -3.81) (size 1.6 1.6) (drill 0.8) (layers "*.Cu") (uuid "u2p1"))
    (pad "2" thru_hole circle (at -3.81 -1.27) (size 1.6 1.6) (drill 0.8) (layers "*.Cu") (uuid "u2p2"))
    (pad "3" thru_hole circle (at -3.81 1.27) (size 1.6 1.6) (drill 0.8) (layers "*.Cu") (uuid "u2p3"))
    (pad "4" thru_hole circle (at -3.81 3.81) (size 1.6 1.6) (drill 0.8) (layers "*.Cu") (uuid "u2p4"))
    (pad "5" thru_hole circle (at 3.81 3.81) (size 1.6 1.6) (drill 0.8) (layers "*.Cu") (uuid "u2p5"))
    (pad "6" thru_hole circle (at 3.81 1.27) (size 1.6 1.6) (drill 0.8) (layers "*.Cu") (uuid "u2p6"))
    (pad "7" thru_hole circle (at 3.81 -1.27) (size 1.6 1.6) (drill 0.8) (layers "*.Cu") (uuid "u2p7"))
    (pad "8" thru_hole circle (at 3.81 -3.81) (size 1.6 1.6) (drill 0.8) (layers "*.Cu") (uuid "u2p8")))
)
`;
