import { bothThemes, bothThemesParameters } from "@earshot/ui/lib/story-themes";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { AccountCommitments, AccountPeople } from "./account-aside";
import { PEOPLE } from "./fixtures";

/** The account page's side column: its people, then the commitments slot WP4 fills. */
function Aside({ people }: { people: Parameters<typeof AccountPeople>[0]["people"] }) {
  return (
    <div className="flex max-w-72 flex-col gap-10">
      <AccountPeople people={people} />
      <AccountCommitments />
    </div>
  );
}

const meta = {
  title: "Web/Accounts/Aside",
  component: Aside,
  decorators: [bothThemes],
  parameters: { ...bothThemesParameters, layout: "padded" },
  args: { people: PEOPLE },
} satisfies Meta<typeof Aside>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Contacts with their titles and email domains; a contact may lack either. */
export const People: Story = {};

/** No contacts in the CRM. */
export const NoPeople: Story = { args: { people: [] } };
