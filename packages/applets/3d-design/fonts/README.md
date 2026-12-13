# Sketch text typefaces

The typefaces a 3D sketch's text is drawn in (`src/ui/model/sketch/fonts.ts`). Each is shipped with its licence beside it;
none is fetched from a CDN. The bundle serves this folder at `<app base>/3d-design/fonts/` (`packages/appkit/workbench/apps.json`).

- `liberation-sans.ttf`: Liberation Sans Regular, version 1.07.4, unmodified; https://github.com/liberationfonts/liberation-fonts
  (the copy `packages/applets/paint/fonts/` ships). SIL Open Font License 1.1 (`liberation-sans.LICENSE`).
- `noto-serif.ttf`: Noto Serif Regular, version 2.015, subset to Latin (ASCII, Latin-1 and common punctuation, ° ± × ⌀)
  with fontTools `pyftsubset`; https://github.com/notofonts/latin-greek-cyrillic (from `@expo-google-fonts/noto-serif` 0.4.2).
  SIL Open Font License 1.1 (`noto-serif.LICENSE`); no Reserved Font Name.
- `noto-sans-mono.ttf`: Noto Sans Mono Regular, version 2.014, subset to the same Latin set;
  https://github.com/notofonts/latin-greek-cyrillic (from `@expo-google-fonts/noto-sans-mono` 0.4.2). SIL Open Font
  License 1.1 (`noto-sans-mono.LICENSE`); no Reserved Font Name.
