# Tributary

Many AIs, one answer. Connect the AI providers you use, and Tributary splits each request into parts, gives every
part to whichever model you've rated best at that kind of work, runs them side by side, and combines the results.

It's a desktop app for Windows, macOS and Linux, on x64 and 64-bit ARM. Get it from the
[Releases page](https://github.com/nimblebrisk/tributary/releases), which says which file you need and how to open it the
first time.

## Run it from source

You need [Node.js](https://nodejs.org) 22.12 or newer.

```sh
npm install
npm run dev
```

Once the packages are installed, `node --run dev` does the same thing without npm.

| Command | What it does |
|---|---|
| `npm run dev` | Starts the app and reloads it as you edit |
| `npm test` | Runs the tests (no API keys or internet needed) |
| `npm run test:agents` | Checks that the installed opencode and Kilo stay within bounds |
| `npm run typecheck` | Checks types |
| `npm run dist` | Builds installers for the system you're on, into `dist/`. On a Mac, this needs Apple's Command Line Tools |

## Make a release

1. Run `node scripts/update-prices.mjs`, change `version` in `package.json` and `package-lock.json`, and commit.
2. Push a tag with the same version, such as `v0.2.0`.
3. GitHub tests the app on Windows, macOS and Linux, builds the installers, and opens each finished app to check that it
   works, including when an AI never answers. Then it puts the installers in a draft release. Pictures of each window are kept with the run for five days.
4. Look it over and publish the draft from the Releases page. People who already have the app are then told about it,
   unless you mark it as a pre-release.

The same run has the real opencode and Kilo edit files on each system, and has small real AIs answer together and describe a
picture. Those don't hold up the installers, so look at how they went before you publish.

To build and check without making a release, start **Release** by hand from the Actions page. The ARM
versions for Windows and Linux are built but not opened.

Nothing is signed with a paid certificate, so Windows and macOS warn people the first time. A certificate would be set
up in `electron-builder.yml`. Until then, macOS may also ask for permission to use saved keys after each update, the first
time one is needed. Choose **Always Allow** so it doesn't ask every time you open the app.

The licences of everything included are in the app's `licenses` folder, inside `resources`.

## How a request flows

1. **Plan.** The lead model splits the request into up to six tasks, each labelled with a kind of work: coding,
   reasoning, math, writing, knowledge or quick jobs. Simple requests stay whole. If the lead's plan can't be used, it's
   asked once more, and then the next-best model at reasoning gets a turn.
2. **Assign.** Each task goes to the highest-rated model for its kind of work. Ties go to whoever has less to do.
3. **Work.** Independent tasks run at the same time. If a model fails, the next best takes over. If a model
   *declines* a task, that is shown and not passed to another provider. An online model or agent that sends nothing for
   four minutes counts as failed, and anyone who just had a problem is skipped for two minutes.
4. **Check.** When a task changes files, the next-best model for that kind of work looks for mistakes. If it finds one,
   the task goes back once to be fixed and is checked again. The task shows the outcome, and you still decide what to save.
5. **Combine.** The lead writes the final answer from the results.

Checking adds one request to a task, or three if something is sent back. It needs a second model rated 3 or
higher for that kind of work, and it can miss mistakes or report ones that aren't there. Very small local models start
below 3, because the one tested missed most mistakes. Turn checking off under **Team > Strengths**.

## Ratings

Each model starts with a rating from 1 to 5 for each kind of work, which you can change under **Team > Strengths**. They're
worked out from two sets of public results, with no adjustments by hand:

- [Arena](https://arena.ai), where people choose between two anonymous answers.
- [Epoch AI](https://epoch.ai/benchmarks), which runs tests with right and wrong answers.

A 5 means level with the best, and a 3 or more is needed to check others' work. A version too new to have results starts
with those of the version before it, and other unknown models get a guess from their name and size. **Team > Strengths**
says which. Quick jobs are always rated by size, because neither source measures speed.

Run `node scripts/update-ratings.mjs` to work them out again from the latest results. Teams you've already set up keep
their ratings until you choose **Use suggested ratings**. Both sources are shared under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The ratings in `src/shared/model-ratings.json` are converted
from their scores, and neither Arena nor Epoch AI endorses them.

## Conversations

- **Edit** a message or **try again** to get a new answer. Everything after that message is removed, and Tributary asks
  first if that loses anything. Changes already saved to a folder stay there.
- **Attach** up to 10 images or text files to a message by choosing, dropping or pasting them. Images are shrunk to 2000
  pixels and saved again without hidden details such as where a photo was taken. Text files can be up to 400 KB. PDFs
  and other documents aren't supported yet.
- When there are images, tasks go only to models that can see them, as far as their provider says. A model that can't is
  told an image's name instead.
- **Rename** a conversation with its pencil or by double-clicking it, and search titles, messages and answers with Ctrl+F or Cmd+F.
- **Zoom** with Ctrl or Cmd and + or -. Ctrl+0 or Cmd+0 goes back to the normal size.
- **On a touchscreen**, buttons and menus are bigger, and the ones that usually wait for the mouse are always shown.
- You get a notification when an answer is ready and Tributary isn't the window you're using.

## Working with files

Attach a folder from the message box, and the AIs can list, search, read, edit and create text files in it. They edit a
**draft**: nothing in the folder changes until you've seen the differences and chosen **Save to folder**. You can undo a
save afterwards. If you've edited one of the files in the meantime, saving or undoing stops without changing anything.

- They can't delete files, run commands, or open anything outside the folder, including through links.
- Secrets are off limits: `.env` files, private keys, password files and `.git`. This goes by file name, so a password
  typed into an ordinary file can still be read. Files listed in `.gitignore` aren't shown to them either, though an AI
  that knows the name of one can open it.
- Files must be plain UTF-8 text, up to 1 MB each.
- Unsaved changes carry over when you ask a follow-up.

## Coding agents

Tributary can also give tasks to coding agents installed on your computer, over the
[Agent Client Protocol](https://agentclientprotocol.com). Add them under **Team**. They use their own accounts and models.

| | opencode and Kilo | Any other agent |
|---|---|---|
| Set up by | Being installed (opencode 2, Kilo 7) | Entering its start command |
| Runs commands or uses the web | No | Tributary can't prevent it |
| Opens files outside your folder | No | Tributary can't prevent it |

With [Node.js](https://nodejs.org), `npm install -g @opencode/cli @kilocode/cli` installs both. In Windows PowerShell, type
`npm.cmd` instead of `npm`. The older `opencode-ai` package is version 1, which Tributary can't use.

- An agent works on a temporary copy of your folder, without secrets, ignored files or agent settings such as
  `opencode.json` and `.claude`. Its edits come back to you for review like any others.
- Only text edits come back. Other files it makes are left out, and files it deletes are kept. You're told about both.
- opencode and Kilo are held to rules that Tributary writes into the copy, and get no work unless they've loaded them.
  Other major versions are refused, since the rules may not work there. To support a new one, update
  `src/main/agents/known.ts` and run `npm run test:agents`, which has a scripted model try to break out.
- Kilo normally copies each session to your Kilo account if you're signed in. Tributary turns that off for its own work.
- Folders with more than 100 MB of readable files are too big to copy.

## Costs and the spending limit

Each answer shows roughly what it cost, and Team > Spending adds up the month. If you set a monthly limit there, paid
AIs stop once it's reached and free ones carry on.

- **Where prices come from:** `src/shared/model-prices.json`, made from [models.dev](https://models.dev) (MIT licence,
  © 2025 models.dev) by `node scripts/update-prices.mjs`. Prices change, so run it before each release. If a provider
  says what it charged, as OpenRouter and opencode do, that is used instead.
- **These are estimates.** They leave out discounts, taxes and extra services. If you stop an answer, the tokens are
  worked out from its length. The provider's bill is what counts, so set a limit there too if you need a firm one.
- **The limit is checked before each request**, so requests already running can take you slightly over. It covers only
  what this app uses. In coding agents it's checked between tasks, not during them.
- **Unknown costs** aren't added up. That covers custom servers, custom agents, models missing from the list, and paid
  models in Kilo, which reports only its last step. They stop at the limit too, because they may not be free.
- The monthly record is `spending.json` in the app's data folder. Deleting a conversation doesn't change it.

## Where things are

```
src/shared/              Types, provider list and the messages between the two halves of the app
  ratings.ts             Starting ratings, from model-ratings.json
src/main/                Runs in Node: keys, storage, network
  orchestrator/          plan.ts, route.ts, run.ts, check.ts, prompts.ts
  providers/             One adapter per API style
  notify.ts              Notifications when an answer is ready
  files/                 attachments.ts checks files sent with a message, folder.ts touches the disk, draft.ts holds unsaved edits, tools.ts is what AIs can call,
                         workspace.ts makes the copies that coding agents work on
  agents/                Finding and starting coding agents, and the rules they're held to
src/preload/             The only bridge between the window and src/main
src/renderer/            The interface (React)
  files.ts               Prepares attached files, and shrinks images
  lens.ts                The glass: bends whatever is behind an element
  motion.tsx             Helpers for movement. Curves and most animations are in styles.css
scripts/                 update-ratings.mjs makes model-ratings.json
```

**Animations** stop when your system is set to reduce motion, and nothing moves while the app is idle.

**Adding a provider.** If it speaks the OpenAI Chat Completions format, add an entry to `src/shared/providers.ts` and
its name to `ProviderKindSchema` in `src/shared/types.ts`. Otherwise also write an adapter that implements `Provider`
(see `providers/ollama.ts`) and return it from `providers/index.ts`.

**Renaming the app.** Change `src/shared/brand.ts`, `package.json`, `electron-builder.yml`, and the title in
`src/renderer/index.html`. `APP_ID` in `brand.ts` must match `appId` in `electron-builder.yml`.

## Local models

Tributary asks Ollama for a 16,384-token context, because Ollama's usual 4,096 fills up after a file or two. That takes
more memory; to change it, edit `CONTEXT` in `src/main/providers/ollama.ts`. Working with files needs a model that supports
tools, and very small models make mistakes with them.

## Privacy

- API keys are encrypted using the system's keychain. The interface never receives them. If a system has no secure
  storage, keys are kept in memory only and forgotten when the app closes.
- Conversations are stored on your computer, unencrypted, in the app's data folder. They include the before and after
  text of any files that were changed. Attached files are kept beside them, and deleted along with the conversation.
- The app asks GitHub whether there's a newer version when it opens, and once a day. Nothing about you is included,
  though GitHub sees your internet address, as any website does. Click the version number in the sidebar to turn it off.
- Coding agents send what they're given to their own providers. Some free models keep it or train on it, so check the
  model's terms before attaching a private folder.
- What you type, any files you attach to a message, and any files the AIs open in a folder you attach, goes to the providers
  you connect, and results from one may be sent to another as part of a task. Changed files are also sent to the model
  that checks them.

## Problems and licence

Report bugs on the [Issues page](https://github.com/nimblebrisk/tributary/issues), without including any API keys. For a
security problem, use [this private form](https://github.com/nimblebrisk/tributary/security/advisories/new) instead.

Copyright © 2026 nimblebrisk. Tributary is free software under the [GNU General Public License, version 3](LICENSE): you can
use, share and change it, but if you share a changed version, its source has to be available under the same licence. It
comes with no warranty.
