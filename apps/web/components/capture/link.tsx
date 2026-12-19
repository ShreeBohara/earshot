"use client";

import {
  type AnchorHTMLAttributes,
  type ComponentType,
  createContext,
  type ReactNode,
  use,
} from "react";

export interface CaptureLinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  href: string;
  className?: string;
  children: ReactNode;
}

/**
 * The link the capture components render. The app provides `next/link` (client navigation, so a
 * debrief survives following a link); without a provider, as in Storybook, it's a plain anchor.
 * Storybook can't load `next/link` outside Next. The account pages (Phase 7 WP3) use it too, with
 * an anchor's other attributes.
 */
export const CaptureLinkContext = createContext<ComponentType<CaptureLinkProps> | null>(null);

export function CaptureLink(props: CaptureLinkProps) {
  const Component = use(CaptureLinkContext);
  return Component ? <Component {...props} /> : <a {...props} />;
}
