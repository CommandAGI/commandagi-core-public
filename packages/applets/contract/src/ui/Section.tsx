import type { ReactNode } from "react";
import { InspectorSection } from "@commandagi/appkit-ui/studio/creative";

/** A titled block of the editor's page. */
export function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="mt-6">
      <h2 className="text-text-strong text-sm font-medium">{title}</h2>
      {description ? <p className="text-muted mt-0.5 text-xs">{description}</p> : null}
      <div className="mt-2">{children}</div>
    </section>
  );
}

/**
 * A titled block of a right-dock panel: the kit's section (docs/regions.md § property rows: the dock's inset, a
 * chevron and the title), its description the first line under the title.
 */
export function DockSection({ title, description, id, children }: { title: string; description?: string; id?: string; children: ReactNode }) {
  return (
    <InspectorSection title={title} id={id}>
      {description ? <p className="text-muted pb-2 text-[11px] leading-snug">{description}</p> : null}
      <div className="text-[12px] leading-snug">{children}</div>
    </InspectorSection>
  );
}
