import {
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxStatus,
} from "@earshot/ui/components/combobox";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen } from "storybook/test";

const ACCOUNTS = ["Acme Dynamics", "Atlas Freight", "Harborview Marine", "Summit Ridge Medical"];

function Example() {
  return (
    <Combobox items={ACCOUNTS} autoHighlight openOnInputClick>
      <ComboboxInput aria-label="Account" placeholder="Search accounts" />
      <ComboboxContent>
        <ComboboxStatus>Recent</ComboboxStatus>
        <ComboboxList>
          {(account: string) => (
            <ComboboxItem key={account} value={account}>
              {account}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}

const meta = {
  title: "Components/Combobox",
  component: Example,
  decorators: [
    (Story) => (
      <div className="h-64 w-72">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Example>;

export default meta;
type Story = StoryObj<typeof meta>;

/** By keyboard alone: type, and Enter takes the highlighted match. */
export const Playground: Story = {
  play: async ({ canvas, userEvent }) => {
    const input = canvas.getByRole("combobox", { name: "Account" });
    await userEvent.tab();
    await expect(input).toHaveFocus();
    await userEvent.keyboard("harb");
    await expect(await screen.findByRole("option", { name: "Harborview Marine" })).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await expect(input).toHaveValue("Harborview Marine");
  },
};

export const Open: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("combobox", { name: "Account" }));
    await expect(await screen.findAllByRole("option")).toHaveLength(4);
  },
};

export const OpenDark: Story = { ...Open, name: "Open (dark)", globals: { theme: "dark" } };
