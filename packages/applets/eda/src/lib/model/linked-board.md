# Board links in 3D assemblies

`decodeLinkedBoard` runs a board in code (`.pcb.tsx`) with the schematic it names, or imports a `.kicad_pcb`, then projects the circuit into a 3D document. Pads, copper, and declared board layers use the same projection as the circuit editor. An unreadable schematic fails the load. Projection refusals remain warnings on the linked model.

The app composition passes this decoder through `ThreeDSurface` or `ThreeDScene` as `decodeDocument`. The CAD package owns the decoder port and does not depend on the EDA editor. Relative companion reads remain relative to the linked board, not the assembly file.

`linked-board.test.ts` opens a board in code and its schematic through the public linked-model resolver and checks that its pad features survive and its board meshes render at the assembly placement. Nested mesh bodies keep their material and UV data. This is file-boundary verification, not a browser or fabrication claim.

Footprint-only placements do not request a server rebuild. For boards with solid copper features, the linked loader merges the service's solid triangles with the locally rendered substrate and pad meshes. A server geometry error remains a load error; local board geometry does not hide it.

Nested board meshes carry their declared source materials into the parent assembly. Their new assembly identifiers must not lose the source document's substrate and pad colors. The linked-board regression checks every declared color after placement.
