# NIST MBE PMI test models (a subset)

Three AP242 files of the NIST MBE PMI Validation and Conformance Testing Project, as NIST publishes them, unchanged:
the Combined Test Cases 1, 3 and 5 (CTC 01, CTC 03, CTC 05) with semantic PMI. What CommandAGI reads of them and
writes back is in `docs/engineering.md` § PMI in STEP.

- Source: the project, https://www.nist.gov/el/systems-integration-division-73400/mbe-pmi-validation-and-conformance-testing-project;
  its STEP files, https://www.nist.gov/document/nist-pmi-step-files (the archive `NIST-PMI-STEP-Files.zip` of
  2024-06-19, SHA-256 `8fa78429e6d8d9b0d7681d223b6aa9ec98c3772185c55b1a0e3679b21c181911`, read 2026-11-06).
- Terms (NIST's page): "The test cases, CAD models, and STEP files can be used without any restrictions." NIST asks
  that the use be acknowledged: these files are from the NIST MBE PMI Validation and Conformance Testing Project.
  Their use does not imply that NIST recommends or endorses CommandAGI.
- NIST's README in the archive: the files were made by several CAD systems, whose names were removed; they are not
  reference files without errors.

| file | SHA-256 | what it holds that the others do not |
|---|---|---|
| `nist_ctc_01_asme1_ap242-e1.stp` | `85a5752da05f53c456ca3a9e038c90358e1d5a3141d1f0d6e5f0970f2356e821` | an angular location, an all-around profile, limits (35.2/34.8), notes on edges |
| `nist_ctc_03_asme1_ap242-e2.stp` | `196b665776e759282f80fc8fb27d7bceb995df77cf78b7ce48347535a4d6cb5f` | datums that name their faces themselves, a flatness per rectangular unit area, `auxiliary` dimensions |
| `nist_ctc_05_asme1_ap242-e1.stp` | `59bbc09a34621c03106e4c1b2a5bc909fdb67463117c16c4965ee7a6fe5c1521` | common datums (A-B), circular and total runout, placed datum targets, `statistical` dimensions |

The other 13 AP242 files of the archive are not copied here (each is 0.7 to 6.1 MB); the round trip of all 16 with
semantic PMI is run with `packages/applets/3d-design/eval/scripts/step-pmi-roundtrip.ts <the unpacked folder>`.
