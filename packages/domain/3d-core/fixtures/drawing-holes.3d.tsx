// The part of the drawing's golden test (drawing-render.test.ts, fixtures/drawing-holes.svg): a 60 × 40 × 12 block
// with what a shop must read right from a sheet. Rebuilt on the kernel by the 3D service's engineering test
// (`tsx scripts/engineering.test.ts --write-fixture` writes fixtures/drawing-holes.json). The top view looks at the
// top face, so a callout from the bottom says FAR SIDE.
//   a blind reamed hole from the top, and a pattern's copy of it  2× Ø5 +0.01/0 ↧6 (the copy from the feature)
//   two counterbores drilled from the bottom                       2× Ø4.5 THRU CBORE Ø8 ↧4 FAR SIDE
//   a pocket cut by a cylinder                                     Ø10 ↧2 FAR SIDE, read from its circles
//   a pocket a notch cuts into, so its rim is arcs                 Ø14 ↧1
//   two opposed cut recesses and a bore through the web            Ø4 THRU CBORE Ø8 ↧3 and Ø8 ↧3 FAR SIDE
//   a 0.3 edge break round the top face                            a note, never a countersink on the holes' rims
export default () => (
  <part name="Hole block">
    <box id="block" center={[0, 0, 6]} size={[60, 40, 12]} operation="new" />
    <cylinder id="pocket" center={[-18, -10, -1]} axis={[0, 0, 1]} radius={5} height={3} operation="cut" />
    <hole
      id="seat"
      name="reamed seat"
      face={{ kind: "face", select: { normal: [0, 0, 1], farthest: [0, 0, 1] } }}
      positions={[[-18, 8, 12]]}
      diameter={5}
      through={false}
      depth={6}
      tolerance={{ upper: 0.01, lower: 0 }}
    />
    <linearPattern id="seats" name="second seat" seedFeature="seat" direction={[1, 0, 0]} spacing={12} count={2} />
    <hole
      id="cbore"
      name="M4 from below"
      face={{ kind: "face", select: { normal: [0, 0, -1], farthest: [0, 0, -1] } }}
      positions={[[18, 8, 0], [18, -8, 0]]}
      diameter={4.5}
      through={true}
      style="counterbore"
      headDiameter={8}
      headDepth={4}
    />
    <cylinder id="wafer" name="wafer pocket" center={[6, -8, 11]} axis={[0, 0, 1]} radius={7} height={2} operation="cut" />
    <box id="notch" name="tweezer notch" center={[6, -15.5, 11.5]} size={[4, 4, 3]} operation="cut" />
    <cylinder id="bearingTop" name="bearing pocket, top" center={[-6, -8, 9]} axis={[0, 0, 1]} radius={4} height={4} operation="cut" />
    <cylinder id="bearingBottom" name="bearing pocket, bottom" center={[-6, -8, -1]} axis={[0, 0, 1]} radius={4} height={4} operation="cut" />
    <cylinder id="web" name="bore through the web" center={[-6, -8, -1]} axis={[0, 0, 1]} radius={2} height={14} operation="cut" />
    <chamfer id="edgebreak" name="0.3 edge break" edges={[{ kind: "edge", select: { ofFace: { normal: [0, 0, 1], farthest: [0, 0, 1] } } }]} distance={0.3} />
    <body id="block" name="Hole block" engineering={{ partNumber: "FX-0002", material: "6061-T6" }} />
    <sheet
      id="sheet1"
      size="A3"
      scale={2}
      views={[{ id: "front", view: "front" }, { id: "top", view: "top" }, { id: "right", view: "right" }]}
      title={{ drawnBy: "fixture", date: "2026-10-21", tolerance: "ISO 2768-mK" }}
    />
  </part>
);
