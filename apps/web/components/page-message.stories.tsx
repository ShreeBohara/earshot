import { bothThemes, bothThemesParameters } from "@earshot/ui/lib/story-themes";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import NotFound from "@/app/not-found";
import { LoadingMessage } from "./loading-message";
import { PageMessage } from "./page-message";

const meta = {
  title: "Web/Pages/PageMessage",
  component: PageMessage,
  args: { title: "Account not found", children: "It isn’t in this workspace." },
} satisfies Meta<typeof PageMessage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** In a signed-in page, under the header. */
export const SignedIn: Story = {
  decorators: [bothThemes],
  parameters: { ...bothThemesParameters, layout: "padded" },
};

/** The whole page for an address with nothing at it. Nothing broke, so it isn't an alert. */
export const PageNotFound: Story = {
  render: () => <NotFound />,
  parameters: { layout: "fullscreen" },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
    await expect(page.queryByRole("alert")).toBeNull();
    await expect(page.getByRole("link", { name: "Go to the home page" })).toHaveAttribute(
      "href",
      "/",
    );
  },
};

export const PageNotFoundDark: Story = { ...PageNotFound, globals: { theme: "dark" } };

/** While a signed-in page reads its data. */
export const Loading: Story = {
  render: () => <LoadingMessage />,
  decorators: [bothThemes],
  parameters: { ...bothThemesParameters, layout: "padded" },
  play: async ({ canvasElement }) => {
    for (const status of within(canvasElement).getAllByRole("status"))
      await expect(status).toHaveTextContent("Loading…");
  },
};
