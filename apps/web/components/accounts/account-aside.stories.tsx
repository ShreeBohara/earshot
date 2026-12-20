import { bothThemes, bothThemesParameters } from "@earshot/ui/lib/story-themes";
import type { Meta, StoryObj } from "@storybook/react-vite";
import type { AccountCommitmentsView } from "@/lib/commitments/types";
import {
  ACME_OPEN,
  ASSUMED,
  LATER,
  NO_DATE,
  OVERDUE,
  THEIRS,
  THEIRS_OVERDUE,
  THIS_WEEK,
  TODAY,
} from "../commitments/fixtures";
import { AccountCommitments, AccountPeople } from "./account-aside";
import { ACME_ID, PEOPLE } from "./fixtures";

/** The account page's side column: its people, then its open commitments (Phase 7 WP4). */
function Aside({
  people,
  commitments,
}: {
  people: Parameters<typeof AccountPeople>[0]["people"];
  commitments: AccountCommitmentsView | null;
}) {
  return (
    <div className="flex max-w-72 flex-col gap-10">
      <AccountPeople people={people} />
      <AccountCommitments accountId={ACME_ID} view={commitments} />
    </div>
  );
}

const meta = {
  title: "Web/Accounts/Aside",
  component: Aside,
  decorators: [bothThemes],
  parameters: { ...bothThemesParameters, layout: "padded" },
  args: { people: PEOPLE, commitments: ACME_OPEN },
} satisfies Meta<typeof Aside>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Contacts with their titles and email domains; a contact may lack either. Its open commitments, overdue first. */
export const People: Story = {};

/** No contacts in the CRM, and nothing open. */
export const NoPeople: Story = {
  args: { people: [], commitments: { today: TODAY, open: [] } },
};

/** More open than the column lists: the first five, and the link to the rest. */
export const ManyCommitments: Story = {
  args: {
    commitments: {
      today: TODAY,
      open: [OVERDUE, THEIRS_OVERDUE, ASSUMED, THEIRS, THIS_WEEK, LATER, NO_DATE],
    },
  },
};
