"use client";
import * as React from "react";
import { cn } from "../cn";
import { RemoteImage } from "./RemoteImage";
import { ditherAvatar } from "../../../../domain/world/avatars.js";

/**
 * A photo when there is one and it loads, else the generated avatar of `id` (or of `name` when no id is given): the same id always
 * gives the same two-colour picture, the accent on a panel (packages/domain/world/avatars.js, docs/regions.md § avatars).
 */
export function Avatar({
  name,
  id,
  src,
  size = 36,
  href,
  title,
  className,
}: {
  name: string;
  /** What the generated picture is made from: an account's or an agent's id. */
  id?: string;
  src?: string;
  size?: number;
  /** When set, the avatar becomes a link (e.g. to an agent or user channel page). */
  href?: string;
  title?: string;
  className?: string;
}) {
  const Tag = href ? "a" : "span";
  return (
    <Tag
      {...(href ? { href } : {})}
      title={title ?? name}
      className={cn(
        "rounded-pill inline-flex shrink-0 items-center justify-center overflow-hidden",
        href && "hover:ring-accent/40 cursor-pointer transition hover:opacity-90 hover:ring-2",
        className,
      )}
      style={{ width: size, height: size }}
    >
      <RemoteImage
        src={src}
        alt={name}
        className="h-full w-full object-cover"
        fallback={
          <span
            role="img"
            aria-label={name}
            data-avatar="generated"
            className="block h-full w-full"
            dangerouslySetInnerHTML={{ __html: ditherAvatar(id ?? name, { fg: "var(--accent)", bg: "var(--panel-3)", size: "100%" }) }}
          />
        }
      />
    </Tag>
  );
}
