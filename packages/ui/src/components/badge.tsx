"use client";

import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";

const badgeVariants = cva(
  // A badge rendered as a link or button is a target, so it grows to at least 24px.
  "group/badge inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-4xl border border-transparent px-2 py-0.5 text-xs font-medium whitespace-nowrap transition-all outline-none focus-visible:focus-ring motion-reduce:transition-none has-data-[icon=inline-end]:pe-1.5 has-data-[icon=inline-start]:ps-1.5 aria-invalid:border-destructive [a,button]:min-h-6 [a,button]:min-w-6 [&>svg]:pointer-events-none [&>svg]:size-3!",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground [a]:hover:bg-primary/80",
        secondary: "bg-secondary text-secondary-foreground [a]:hover:bg-secondary/80",
        destructive:
          "bg-state-failed-bg text-destructive [a]:hover:bg-[color-mix(in_oklab,var(--es-state-failed-bg),var(--destructive)_16%)]",
        outline: "border-border text-foreground [a]:hover:bg-muted",
        ghost: "hover:bg-muted",
        link: "text-primary underline-offset-4 hover:underline",
        // Earshot's state language (see StatePill). Never color alone: pills also carry a label.
        proposed: "border-state-proposed-border bg-state-proposed-bg text-state-proposed-text",
        conflict: "border-state-conflict-border bg-state-conflict-bg text-state-conflict-text",
        synced: "border-state-synced-border bg-state-synced-bg text-state-synced-text",
        failed: "border-state-failed-border bg-state-failed-bg text-state-failed-text",
        neutral: "bg-secondary text-secondary-foreground",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

function Badge({
  className,
  variant = "default",
  render,
  ...props
}: useRender.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">(
      {
        className: cn(badgeVariants({ variant }), className),
      },
      props,
    ),
    render,
    state: {
      slot: "badge",
      variant,
    },
  });
}

export { Badge, badgeVariants };
