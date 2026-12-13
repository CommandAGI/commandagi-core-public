"use client";
// A SELECTED LINK IN PROPERTIES (graph/link.ts): the file it names, whether that file was read, and the parameters the
// linked drawing declares, each with the value this link gives it. Presentational: a change is a callback that edits
// the link's `inputs`, and so the `<link>` in the code.
import { ParametersPanel, type PanelParameter } from "@commandagi/appkit-ui";
import { FieldRow, IconAction, InspectorSection, KitIcon } from "@commandagi/appkit-ui/studio/creative";
import { useTranslations } from "../../messages.js";

export function LinkSection({
  src,
  missing,
  params,
  canEdit,
  onParam,
  onReadAgain,
}: {
  /** The file the link names, as the code writes it. */
  src: string;
  /** The file could not be read, or is not a drawing in code. */
  missing: boolean;
  params: PanelParameter[];
  canEdit: boolean;
  onParam: (name: string, value: number) => void;
  /** Read the linked file again (it changed in another editor). */
  onReadAgain: () => void;
}) {
  const t = useTranslations("editors.draw.properties");
  return (
    <InspectorSection title={t("sections.link")} id="link">
      <FieldRow label={t("fields.file")}>
        <span className="text-text-soft min-w-0 flex-1 truncate text-right text-[11.5px]" title={src} data-link-src={src}>
          {src}
        </span>
        <IconAction label={t("link.readAgain")} onClick={onReadAgain} data-read-again="">
          <KitIcon.Reset size={13} />
        </IconAction>
      </FieldRow>
      {missing && (
        <div className="text-warning pb-1 text-[11px]" role="status" data-link-missing="">
          {t("link.missing")}
        </div>
      )}
      {canEdit && <ParametersPanel params={params} onChange={onParam} className="pt-1" />}
    </InspectorSection>
  );
}
