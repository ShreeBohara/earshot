import { notFound } from "next/navigation";

/**
 * For a page that only the people who work on Earshot need: call it first. It answers 404 on every
 * built copy, hosted or not, so nobody comes across one of these on a copy that others can reach.
 */
export function developmentOnly(): void {
  if (process.env.NODE_ENV !== "development") notFound();
}
