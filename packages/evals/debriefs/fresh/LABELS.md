# What counts as a card, for labelling a debrief

The rules both readers of the fresh debriefs worked from. They're for people and models writing the expected cards of a script, not for the model Earshot asks. The examples are made up and come from no script.

Earshot listens to a sales rep's spoken debrief and suggests CRM updates, called cards. These rules say which cards a debrief should give. Go by the words and these rules only. Don't guess how a computer would do.

## Which turns

Each turn is judged by its own words, with two things known besides: when the rep is talking, and which company they have open. A turn can give no card, one, or several (five at most), in the order they're said.

## The six kinds

| Kind          | When                                                                                | Fields                                       |
| ------------- | ----------------------------------------------------------------------------------- | -------------------------------------------- |
| `note`        | Something about the customer worth keeping that no other card in the turn says      | `body`                                       |
| `task`        | Something the rep has to do                                                         | `title`, `dueDate`                           |
| `meeting`     | A meeting, call or visit that's set or agreed, or moved to a new time               | `title`, `date`, `time`, `attendees`         |
| `commitment`  | A promise made to someone on the other side, by the rep or by the customer          | `text`, `counterpart`, `dueDate`             |
| `contact`     | A new person, or something new about a person the CRM holds                         | `name`, `title`, `company`, `email`, `phone` |
| `deal_update` | A deal's stage, amount or close date is now different, or the rep says to change it | `stage`, `amount`, `closeDate`               |

**Close calls**

- **One thing said is one card.** Don't add a note that repeats another card.
- **Task or commitment?** "I need to", "I have to", "I owe her", "remind me to", "send him": a task. "I told her we'd", "I promised", "I said I'd": a commitment. "She'll send me", "he promised to": the customer's commitment.
- **Task or meeting?** A call or meeting that somebody wants or that still has to be arranged is a task to set it up, due on the day it's wanted for. Once a day is agreed, it's a meeting. A cancelled meeting is a note.
- **Notes: one for each record in a turn.** Several facts about the same customer in one turn are one note. A fact said as a sentence of its own is a note even when it's also the reason for another card. A reason given in passing ("since they liked the trial") isn't.
- **A deal's amount** is what the deal is worth now, or what the rep says to set it to. A budget, a wish, an offer nobody accepted, or somebody else's price isn't: that's a note.
- **A deal's stage** counts when it has happened or the rep says to set it. "Once they sign" or "not closed yet" doesn't.
- **A deal field the CRM already holds** and the rep only repeats ("keep it at contract sent") is not a change. Leave that field out.
- **A deal the CRM doesn't hold** can't be updated. What's said about it is a note.
- **A contact card needs something new:** a person the CRM doesn't hold, or a title, email, phone or company that differs from the CRM. Naming someone with the job the CRM already gives them isn't a card. A loose description of a job ("who answers their phones") isn't a new title.
- **Several changes to one deal, or several details of one person, in one turn** are one card.

**No card for**

- greetings, small talk, the drive, the rep's own feelings and errands
- "that's all", "next one", or saying which customer this is about
- something that won't happen, or that the rep decides against, unless it tells you something about the customer: then a note
- a thing the rep has already done, unless a colleague would want to know it: then a note
- what the rep takes back in the same turn: only the corrected version counts

## The record

Each card belongs to one record: a company, a person or a deal.

- **Note:** the company, unless it's only about the person.
- **Task, commitment or meeting:** the one person on the customer's side it's for or with, if the turn names them. If the turn names two or more of them, or none, the company.
- **Deal update:** the deal. "The deal" at a company with one deal is that deal.
- **Contact:** the person. For someone the CRM doesn't hold, the record is null.
- **If the turn names no record** ("they", "he"), it's the company being talked about.
- **A person the CRM doesn't hold** can't be the record of another card: use their company.
- Two records with names that sound alike are told apart by their spelling, and by the company said with them or being talked about.

`decision` is

- `linked`: the words make clear which CRM record it is
- `ask`: they really fit two or more CRM records. Give the likeliest as `id`
- `new`: a person or company the CRM doesn't hold; `id` is null

## The values

Every field has a `value` and a `quote`. The quote is the shortest run of the turn's own words the value comes from, copied character for character. Leave out a field the rep didn't mention.

- **Dates** are `YYYY-MM-DD`, worked out from the day of the call:
  - A weekday is the first one after today. "Next Friday" is the Friday of next week.
  - "End of the week" is Friday, and "end of the month" or "quarter" is its last day.
  - A day and month without a year is the next one to come.
  - A stretch of time ("this week", "early next week", "mid January", "sometime in March") is no date: leave it out.
  - A day belongs in a card only if it's when that thing is due, takes place, or closes.
- **Times** are `HH:MM` on a 24-hour clock. A bare hour is in the working day: "at 2" is 14:00. "In the morning" is no time.
- **Amounts** are whole US dollars.
- **Attendees:** the people said to be there, in one run of the turn's words.
- **Names, companies, emails and phones** exactly as said, without a possessive 's. A contact's `company` only when the turn says it.
- **A job title** as said, without "their", "the" or "new".
- **A stage** in the rep's words.
- Titles, bodies and other free text: a short plain sentence of your own.

`named` is how the turn names the card's record: `quote` (the shortest words that name it), `kind` (`company`, `contact` or `deal`), and `company` if a company is said with a person or deal. Leave `named` out for a contact card, and when the turn doesn't name the record.
