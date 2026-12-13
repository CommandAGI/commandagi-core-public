/**
 * HIDDEN ITEMS — the Unix/Finder dot rule, written once.
 *
 * A name beginning with `.` is not shown by default. That is the whole idea, and it is deliberately
 * shallow: hidden-ness is a **rendering** decision made by the surface doing the rendering, not a
 * property of a node, not something a provider declares, and not anything the VFS kernel knows about.
 * There is no flag on the wire and nothing to keep in sync — a surface that wants to hide dotfiles
 * calls this on the name it already has.
 *
 * It lives here only so the surfaces agree on the rule. They used to each spell
 * `name.startsWith(".")` inline, and the disagreement was in WHO bothered: the Drive browser hid
 * dotfiles, while the Code Explorer tree, the asset library and the recents rails did not — so
 * `.commandagi`, `.view.json` and `.origin.json` (data the platform addresses by name) read as browsable
 * documents in some panes of the same app and not others.
 *
 * The shell is the deliberate exception, and stays one: `ls` implements `-a`/`-A` and glob's
 * leading-dot rule itself, because that is POSIX behaviour a user types, not a display preference. It
 * imports this so the two can't drift on what "hidden" means, and owns its own flags.
 */

/** Whether a file/folder NAME is hidden — i.e. begins with a dot. Takes a bare name, not a path. */
export function isHiddenName(name: string): boolean {
  return name.startsWith(".");
}
