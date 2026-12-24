import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { StandaloneErrorMessage } from "./error-message";

const broken = (message: string, digest?: string) => Object.assign(new Error(message), { digest });

const meta = {
  title: "Web/Pages/StandaloneErrorMessage",
  component: StandaloneErrorMessage,
  parameters: { layout: "fullscreen" },
  args: { error: broken("password=made-up", "1210434311") },
} satisfies Meta<typeof StandaloneErrorMessage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The number is all it says about the error, and both ways on are plain links. */
export const Light: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await expect(page.getByRole("alert")).toHaveTextContent("Something went wrong");
    await expect(page.getByText("1210434311")).toBeVisible();
    await expect(page.queryByText(/made-up/)).toBeNull();
    // By its words: Testing Library doesn't take an empty address for a link. Browsers do.
    await expect(page.getByText("Try again")).toHaveAttribute("href", "");
    await expect(page.getByRole("link", { name: "Go to the home page" })).toHaveAttribute(
      "href",
      "/",
    );
  },
};

export const Dark: Story = { globals: { theme: "dark" } };

/** An error in the browser has no number, so there's nothing to pass on. */
export const WithoutANumber: Story = {
  args: { error: broken("password=made-up") },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page.queryByText(/this code/)).toBeNull();
    await expect(page.queryByText(/made-up/)).toBeNull();
  },
};
