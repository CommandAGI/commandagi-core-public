// THE APP'S OWN DECLARATION — this app's row in the platform catalog, owned by the app.
//
// `packages/appkit/apps-registry/src/apps.ts` composes every applet's declaration into `APPS`; core holds the
// MODEL (`AppDef`), not the rows. No count here: this line said "51" for months while the registry
// held 69, and a census repeated in fifty headers is fifty things to get wrong.
// An app is added by adding a package, so the registry cannot drift from the package set.
//
// No imports on purpose: `as const` gives the literal types `AppDef` needs, and core types the object at
// the composition site. That is what keeps this a ZERO-dependency package and core → app-* a clean DAG
// rather than a cycle.
// Skills — the library of reusable know-how agents carry. A first-class surface, not a tab inside an
// agent, because a skill outlives the agent that equips it: it is scoped to a workspace, dropped into
// individual threads, forked and sold. Each one is a folder in Files (`skills/<slug>/SKILL.md`), so this
// app is a view over documents rather than the only door to them.
export const APP = {
  id: "skills",
  icon: "sparkles",
  href: "/app/skills",
  gate: { kind: "always" },
  category: "core",
  // The `skill` KIND is `SKILL.md` — matched by NAME, not by an invented extension
  // (packages/domain/core/src/file-kinds.ts). Claiming it is what makes opening one from the Drive a
  // NAVIGATION into this app instead of the generic text reader.
  //
  // Only the file, never `folder`. A skill's folder IS its package (scripts/, assets/), but `folder` is
  // already claimed natively by Files, Code and Cloud Architect, so claiming it here would put "Skills"
  // in the "Open with" menu of every directory in the drive to buy one convenience in one place.
  opens: [{ kind: "skill", capability: "own" }],
  // The folder under the first-party templates root holding this app's templates
  // (packages/domain/core/src/app-templates.ts; seeded from `templates/skills` by
  // commandagi drive push <env> templates --to cloud://home/user-commandagi/templates). Each entry is a DIRECTORY, not a file — a skill is a package whose
  // slug directory is what makes it installed, so a lone `SKILL.md` copied into `skills/` would
  // upsert-collide with the next one. That is what folder-copy templates exist for, and Skills is the
  // app that needed them: a blank `SKILL.md` is the least useful blank in the product, because a skill
  // IS its instructions and there is nothing to look at until somebody writes them.
  //
  // The create verb lands on the copied `SKILL.md` rather than on the directory, and it does so from
  // `opens` above — this app deliberately does not claim `folder`, so `templateLanding` resolves the one
  // file in the package that it does open. No second declaration says which file is the document.
  templates: "skills",
} as const;
