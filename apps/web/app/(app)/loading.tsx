import { LoadingMessage } from "@/components/loading-message";

/**
 * While a signed-in page reads its data. The header is already there.
 *
 * It starts the answer, with status 200, before the page has run. So a page that then finds nothing
 * or breaks shows its message with that status, not with a 404 or a 500, and one that sends people
 * elsewhere does it from their browser.
 */
export default function Loading() {
  return <LoadingMessage />;
}
