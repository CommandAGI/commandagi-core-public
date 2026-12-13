# planning fixtures: the sources' own bytes

Fetched on 2026-11-26 and cut to the places the planning cases ask about (`ui/lib/__tests__/planning.test.ts`,
`tests/workbench/browser_matrix_planning.mjs`). Nothing in them is edited but the cut.

| file | source | the cut | licence |
|---|---|---|---|
| `portwatch-2026-11-26.json` | IMF PortWatch, `Daily_Chokepoints_Data` statistics query (`planning/ingest.ts` `portwatchQueryUrl("2026-11-26")`): each of the 28 chokepoints' mean daily transits, tankers, container ships and deadweight capacity from 2025-11-26 to 2026-11-22 | none: the whole answer | attribution; commercial reuse needs the IMF's permission (`docs/providers/imf-portwatch.md`) |
| `cenpop-texas.txt` | U.S. Census Bureau, `CenPop2020_Mean_TR.txt` (2020 Census Centers of Population by tract) | the header and the 2 529 tracts of 15 Texas counties: Travis, Williamson, Hays, Caldwell, Comal, Guadalupe, Bexar (Austin to San Antonio), Harris, Fort Bend, Galveston, Brazoria, Montgomery, Chambers, Liberty, Waller (Houston) | public domain (U.S. Government work) |
| `gppd-subset.csv` | WRI Global Power Plant Database v1.3.0, `output_database/global_power_plant_database.csv` | the header and the 109 U.S. plants in two boxes: 32.8–34.0 °N, 113.5–111.6 °W (Phoenix, with Palo Verde) and 29.0–30.6 °N, 96.3–94.6 °W (Houston) | CC BY 4.0 |

A test's numbers over a cut are the cut's: a catchment or a footprint that reaches past these counties counts fewer
people than the whole file would.
