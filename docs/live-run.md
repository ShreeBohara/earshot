# The first real test

Two ways to try Earshot on real speech and a real model. In **Run A** you read a short script aloud on your Mac. In **Run B** GitHub plays synthetic speech through the app and counts the mistakes.

Both need a [Deepgram key](https://console.deepgram.com) and a [Groq key](https://console.groq.com/keys). The free plans are enough, and neither asks for a card. Never paste a key into a chat, a file, or an issue.

## Run A: read it yourself (about 10 minutes)

Find somewhere quiet. Any day works. Earshot opens in your default browser: Chrome, or one built on it, such as Comet, which the first run used.

1. **Start Earshot.** Open Terminal in the `earshot` folder and run:

   ```bash
   scripts/live start
   ```

   After a minute or two it says "Earshot is ready", and your browser opens on **Settings → Keys**, already signed in as a test user with made-up customers. Leave Terminal open. If you're ever signed out, press Enter there and the browser opens signed in again.

2. **Add your two keys,** unless they're still there from last time. (They belong to this copy's test user, so deleting `apps/web/.data/` means adding them again.) Choose Deepgram, paste its key, and click **Check and save**. Do the same for Groq. Each should show a green **Checked**.

3. **Open Capture** (top right). The page should show Deepgram Nova-3 and Groq. When it asks about a second witness, keep **Yes** and click **Save choice**. Under "Which account was this call with?", choose **Coastal Power Systems**. Then click **Start debrief** and allow the microphone.

4. **Read the four parts.** For each one, hold the space bar, read it in your normal voice, and let go. Look over its card before the next. There's no need to wait longer: in the first run the parts were 10 to 24 seconds apart, and Groq's free plan never slowed it down. **Hands-free** works too: choose it under "How do you want to talk?" before you start, and pause after each part. Earshot starts the next debrief the same way. Everything it hears then counts, so save "hello, is this on?" for another time. After part 4 it asks "All done?", and it stops listening if you say nothing for 10 seconds.

   > 1. Coastal Power Systems in Atlanta. Allen Foster, their COO, countersigned the site rollout this morning, so mark it closed won.
   > 2. The final amount on the Coastal rollout was eighty-one thousand five hundred after we dropped the training bundle.
   > 3. I promised Allen Foster an onboarding plan by the end of the week.
   > 4. That's everything.

   Your words appear on the left, and a card on the right a second or two after parts 1 to 3:

   | Part | The card should say |
   |---|---|
   | 1 | Coastal Power Systems, Site rollout: stage **closed won** |
   | 2 | The same deal: amount **$81,500** |
   | 3 | A commitment to send an onboarding plan, due **this Friday** (the Friday after, if you read it on a weekend). If it asks *which* Foster you meant, because three sound alike, pick **Allen Foster, Coastal Power Systems**. |
   | 4 | No card |

5. **Click End debrief** (it never ends by itself), then accept, edit, or reject each card, as you would after a real call. Nothing reaches a real CRM.

6. **Get the score.** Wait 20 seconds, open a second Terminal tab in the same folder, and run:

   ```bash
   scripts/live score
   ```

   It prints the words heard right, the suggestions right, asked, wrong and missed, the time from the end of your speech to the words and to the card, and the cost. It saves the same report in `apps/web/.data/live-run/`. The report never contains what you said, your keys, or any audio.

7. **Stop Earshot** with Ctrl+C in the first Terminal tab. To take your keys off this browser, click **Remove** beside each one in Settings → Keys first.

### If something goes wrong

| What you see | What to do |
|---|---|
| "Something is already running on port…" | If Earshot is open in another Terminal, press Ctrl+C there and start again. If another program has the port, do what the message says, and use the same port each time: the browser keeps your keys per port. |
| "Earshot needs Node 26" | Run `nvm install 26`, then start again. |
| The browser didn't open, or it asks for your email | Press Enter in Terminal for a new sign-in link. Each works once, for 5 minutes. No email is ever sent. |
| "Next.js's saved build files are damaged", or every page hangs | Press Ctrl+C, run `rm -rf apps/web/.next/dev`, and start again. The first pages take a minute or two to rebuild. Your debriefs and keys stay. |
| A key says **Rejected** | Copy it again, all of it. If it still fails, make a new key. |
| No words appear | Check that the browser may use the microphone (the icon beside the address), and that the right one is picked in the Mac's Sound settings. |
| "The model provider is limiting requests" | Groq's free limit. Earshot waits it out and carries on, so leave it a minute. A part that still gets no card counts as missed. |
| A card is wrong or missing | That's a result, not a failure. Carry on, and the score will show it. |
| "The last debrief isn't saved yet" | Click End debrief, wait 20 seconds, and score it again. |

## Run B: the automated run (about 45 minutes, nothing to do while it runs)

**Once, to set it up,** in the repository on GitHub:

1. **Settings → Environments → New environment,** named exactly `eval-live`.
2. In that environment, under **Deployment branches and tags**, choose **Selected branches and tags**, then **Add deployment branch or tag rule**, and enter `main`. Do this before adding a key: without it, a workflow on any branch could read them.
3. In the same environment, **Add environment secret** twice: `EVAL_DEEPGRAM_KEY` and `EVAL_GROQ_KEY`. The keys go here and nowhere else.
4. **Settings → Secrets and variables → Actions → Variables → New repository variable:** `EVAL_LIVE_ENABLED`, with the value `true`. This only allows runs. Nothing starts by itself.

**Each time:** **Actions → eval-live → Run workflow,** on `main`. Leave the boxes empty for the usual run: 8 scripts on Deepgram and Groq. Tick **Second witness on** to see how many wrong accounts it catches; the report then counts them before and after it. Leave **Choose each script's account before Start** ticked, since that's what a rep does. Untick it to see how Earshot does when they skip the question. The report's heading says which it was.

The report is at the bottom of the run's page. It gives p50 and p95 (the usual time, and the slow one in twenty) from the end of speech to the words and to the card, suggestions right, asked, wrong and missed, wrong accounts, words misheard, and the cost per debrief. The last table has the same four counts for each script, with the first run's in brackets, then every problem and why any answer was refused. A wrong suggestion doesn't fail the run. A red run means a debrief broke or a provider refused it, and the last table says why.

**Quote the bold line at the top,** the total without `d018`. That's Run A's script, and Earshot's prompt quotes how it was misheard. Every total so far leaves it out, so they can be compared.

**Earshot is now tuned on all 8 of these scripts.** On 2026-12-22 its rules for choosing the kind of card were written from their mistakes in Run B (ADR-0067). A better score on them shows those mistakes were fixed, not that Earshot does better on new debriefs. The same goes for the 7 in `next`, since a change to how a deal is found came from them (ADR-0070). Only the 7 in `holdout` are still new, and they're for the final check. With both kinds in one run, the report leads with the total for the scripts Earshot wasn't tuned on.

**Your keys stay out of the report.** Before anything is uploaded or shown on the page, the run reads all of it for the keys. If it finds one, the run fails, uploads nothing, and names the file but not the key. Replace that key at its provider.

On a paid Groq key, set the variable `EVAL_LIVE_GROQ_TPM` to your tokens-a-minute limit and the run stops waiting between turns.

## The quick check: Run B's words, without the audio (about 10 minutes)

To see whether a change to Earshot helped, there's no need to play the audio again. The quick check sends the same 8 scripts to the model as text, in the words Deepgram heard in Run B of 2026-12-22, and scores the suggestions as Run B does. It shows that run's score beside its own, so a difference comes from the code, the model chosen, or the model answering differently this time.

**Actions → eval-live → Run workflow,** on `main`, with **Quick check instead** ticked. The boxes for pairs, the second witness and the account don't apply. It needs only the key of the model it asks: the Groq one that's already there or, for a Claude model, `EVAL_ANTHROPIC_KEY`, added to the `eval-live` environment in the same way.

- **The model:** Earshot offers `gpt-oss-120b` and `claude-haiku-5-5`. `gpt-oss-20b`, the Groq model before, and `claude-sonnet-5-6` are there to compare, in this check only. So is **medium** effort, which lets the model reason for longer. Earshot sends Groq low, and sends Haiku none, so leave it at low for Haiku.
- **Repeat:** a model answers the same words differently each time, so one run can't tell a better model from a lucky one. Choose **3** and the report gives the average, with the lowest and highest run in brackets, and says which run each mistake came from. If two checks' brackets overlap, the difference may be luck.
- **Rules:** the name of a file in [packages/evals/rules](../packages/evals/rules/README.md) runs the check with those prompt rules in place of Earshot's. Empty means Earshot's own.
- **How long it took:** the last line gives the median and the longest answer, without the waits for the provider's limits. It's measured from GitHub's machine, not a rep's browser.
- **What it leaves out:** speech, the second witness, the recap, and how fast a card appears. Run B still has the last word.
- **What went wrong:** below the table, each turn with a problem shows the words the model was sent, the cards that came out, and any answer Groq refused, as the model wrote it, or what Claude said when it made no card call. `quick-report.json` has every turn. These scripts are made up and public, so their words can be shown. The product keeps only which field was refused and why.
- **Other scripts:** a script Run B didn't play has no earlier score. It's sent as written, as if every word had been heard right, so don't compare it with Run B's. Four sets have names. **`next`** is for choosing between models and rules. **`holdout`** is for the final check only: once something is changed because of it, it can't show how Earshot does on new debriefs. Each is every other one of the 14 scripts nobody had used on 2026-12-22, whatever is in them. **`fresh-a`** and **`fresh-b`** are eight more each, written on 2026-12-23 for one final check each, and only this check can play them. Don't read them, or change anything because of what's in them, until their check has run ([why](../packages/evals/debriefs/fresh/README.md)).
- **Groq's limits:** it waits for room in each minute, and waits out a refusal for going too fast, so neither can cost a suggestion. If the day's limit runs out it stops, says so, and the run is red. Two or three runs in a row don't fit one free day, and the estimate at the top of the page warns you.
- **Claude's limits:** they're far higher, so it only starts slowly and waits when Anthropic is busy. If the key's spend limit is reached, or Anthropic refuses the request, it stops and shows Anthropic's reason.
- **Claude's cost** (checked 2026-12-22): the estimate for three runs of the usual 8 scripts is at most 10 cents on Haiku and 93 on Sonnet at low effort. It's worked out from the tokens Anthropic reports, cached ones included. The budget is $1 unless `EVAL_LIVE_BUDGET_USD` says otherwise, and a check won't start if the estimate is higher. Sonnet at medium effort fits once, not two or three times.
- **The budget holds.** Before each request, retries and repeats included, the most it could cost has to fit in what's left, or it isn't sent and the check stops. That's about 13 cents on Sonnet and half a cent on Haiku, several times what one really costs, so a Sonnet check can stop with up to 13 cents unspent.
- **What it cost** is the log's last line and the report's, however the check ends. If a request was lost on the way, so nobody said what it used, the line adds the most it can have cost. If GitHub kills the job, the log's last `Request` line gives the most the check can have cost.

In a single run, a change of one or two suggestions may be chance. Choose **Repeat** 3 before you believe one.

## Reading the numbers

- **The first run** (2026-12-22): without `d018`, 13 of 24 right, 1 asked, 8 wrong and 6 missed. It was first reported as 12 right and 9 wrong, before a stage's capitals stopped counting. Every later run is shown beside it.
- **Capitals** don't count in a stage or a job title: "Head of operations" is as right as "head of operations". Names, companies, emails, dates and amounts must match exactly.
- **Asked** isn't wrong. Earshot found the right record and wanted you to confirm it. In Run B, with each account chosen, a perfect run gets all 27 suggestions right and asks about none, with the second witness on or off. Without an account, even a perfect run asks about some.
- **Cost and limits** (checked 2026-12-21):

  | | Run A | Run B |
  |---|---|---|
  | Cost at list price | About a cent | About 11 cents at most |
  | Groq's free day (100 requests, 200,000 tokens) | 5 requests | 39 requests, at most 152,000 tokens |
  | The second witness's own free day (100 requests) | 4 requests | 31 requests |
  | How many a day | About 10, on a day without Run B | One, with room for a few of Run A |

  The quick check (checked 2026-12-22) makes 31 requests, a few more if answers are refused, and uses at most 136,400 tokens, or more likely 60,000 to 80,000. That's about 4 cents on `gpt-oss-120b` and 2 on `gpt-oss-20b`. Groq counts each model's day apart, so a check of one takes nothing from the other's.

  Deepgram's free $200 credit covers all of it. Run B refuses to start if it might cost over $1.
