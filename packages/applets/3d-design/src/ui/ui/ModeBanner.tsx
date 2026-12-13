import { Check, X } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslations } from "../../messages";

/**
 * The ephemeral-mode banner: a small pill floating at the top-center of the viewport while the editor is
 * in a transient mode (sketching, sculpting, painting, assembly, picking a sketch plane). Kept terse on
 * purpose — an icon, the mode name, and the confirm ✓ (and/or cancel ✕). No verbose "how to orbit" hint;
 * the affordances speak for themselves.
 *
 * The confirm ✓ is green at rest and deepens on hover and press; no background plate.
 */
export function ModeBanner({
  title,
  icon,
  onConfirm,
  onCancel,
  confirmTitle,
}: {
  title: string;
  /** A small leading glyph naming the mode (e.g. a Brush for Sculpt). */
  icon?: ReactNode;
  onConfirm?: () => void;
  onCancel?: () => void;
  confirmTitle?: string;
}) {
  const t = useTranslations("editors.3d-design.modeBanner");
  const confirmLabel = confirmTitle ?? t("done");
  return (
    <div className="threed-mode-banner cagi-stage-safe-center" role="status">
      {icon && <span className="threed-mode-banner-icon">{icon}</span>}
      <span className="threed-mode-banner-title">{title}</span>
      {onCancel && (
        <button
          type="button"
          className="threed-mode-banner-x"
          title={t("cancelTitle")}
          onClick={onCancel}
        >
          <X size={18} />
        </button>
      )}
      {onConfirm && (
        <button
          type="button"
          className="threed-mode-banner-ok"
          title={confirmLabel}
          aria-label={confirmLabel}
          onClick={onConfirm}
        >
          <Check size={26} strokeWidth={3} />
        </button>
      )}
    </div>
  );
}
