# Reelax

**For the reels and posts you save and never use.** Paste an Instagram link on your phone or PC. Your PC reads the reel, or every page of the post, works out what it shows, and puts a plan on the website. Then it does the steps you approve, and only those.

![A reel about making AI videos, turned into a plan with steps to approve](docs/reelax.jpg)

## What it's good for

- **Get the thing set up.** Apps, tools, AI models: it works out the steps and does them on your PC.
- **Keep the useful info.** Internships and hackathons with the deadline looked up, study notes with mistakes corrected, places, recipes and project ideas. Approve it, and it goes into a list on your PC. If a deadline has passed, it says so instead.
- **Skip "comment for the link".** It finds the real site or project by itself.
- **Catch the exaggeration.** It checks what the reel promises. One reel said $2 to $5 per 1,000 views; the company's own page listed about $0.75 to $2.10.
- **Clear a whole backlog.** Paste many links at once. They wait on the website while your PC is off.
- **Stay in charge.** Nothing is installed or changed until you approve that step. Approved one by mistake? You have 10 seconds to stop it before your PC can start.

It's made for one person: you host your own copy.

## How it works

It has two parts:

- **The website** (Vercel, with Supabase as its database) keeps the links, plans and your approvals. Links wait there while your PC is off.
- **The helper** runs on your PC. It asks the website for work every 5 seconds, reads up to 3 reels at once, and runs approved steps with an AI agent. Steps go one at a time, so two installs can't get in each other's way.

## Try it without any accounts

You need [Node](https://nodejs.org) and [Git](https://git-scm.com).

```powershell
git clone https://github.com/Adnan-Khairullah/reelax.git
cd reelax
npm install
npm run demo
```

Open http://127.0.0.1:3190 and sign in with `demo-pass-1`. The reels are samples and nothing is saved.

## Setup

You need Windows, free [Supabase](https://supabase.com) and [Vercel](https://vercel.com) accounts, Node, Chrome or Edge, ffmpeg 8 or newer (`winget install -e --id Gyan.FFmpeg`), and the command-line AI agent that `helper/plan.js` starts, signed in.

1. Fork this repo on GitHub, so Vercel can use your copy. Clone your fork, open its folder in PowerShell and run `npm install`.
2. Download the speech file (488 MB). Without it, plans use only the caption and the pictures.

   ```powershell
   curl.exe -L --fail --create-dirs -o models/ggml-small.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin
   ```
3. `npm run setup` asks you to choose a password. It makes `.env` for this PC and `vercel.env` for the website.
4. In Supabase, run `supabase/schema.sql` in the SQL editor. Copy the project URL and the **secret** key into `vercel.env`.
5. In Vercel, import your fork, paste everything from `vercel.env` into Environment Variables, and deploy.
6. Put the website's address after `SITE_URL=` in `.env`.
7. Copy `SHARE_KEY` for the iPhone Shortcut below, then delete `vercel.env`.
8. `npm run shortcuts` puts **Reelax On** and **Reelax Off** on your desktop.

## Turn it on and off

Double-click **Reelax On** when you want your PC to read reels and do approved steps. It runs without a window. **Reelax Off** stops it, and asks first if it's in the middle of something. Then it removes skills added since last time that repeat ones you had, and tells you which. They go to the Recycle Bin, and plugins are only switched off. Older skills are never touched. It never starts by itself with Windows.

If something goes wrong, `helper.log` in the project folder says what. To watch it work in a window instead, use `npm run helper`.

## Where saved info goes

Into `Desktop\reelax\saved`, with one file for each kind: `opportunities.md`, `study.md`, `places.md`, `recipes.md` and `ideas.md`. New info is added at the end, so you can edit or delete anything in them. They open in Notepad.

Check a deadline on the official page before you rely on it. Listings sometimes disagree.

## Share from Instagram on an iPhone

Make this once in the Shortcuts app:

1. New shortcut. In its details, turn on **Show in Share Sheet** and accept **URLs** and **Text**.
2. Add **Get URLs from Input**, with Shortcut Input.
3. Add **Get Contents of URL**: `https://YOUR-SITE/api/share`, method **POST**.
   - Header `Authorization` with the value `Bearer YOUR-SHARE-KEY`
   - Request body **JSON**, with a text field `link` set to the URLs from step 2
4. Add **Show Notification** with the contents of the URL.

In Instagram: Share, then Share to, then your shortcut. The key can add links and nothing else.

## How it stays safe

- A reel is a stranger's text. The AI that reads it can look at the pictures and search the web. It can't run commands or open your files.
- The AI that does the work never sees the reel. It gets the title, instructions and link of the one step you approved, exactly as shown on the website.
- Saving info uses no AI at all: the text you approved is added to the file as it is.
- It runs in auto mode, where a safety check reviews each action. It can still change your PC, so read a step before you approve it.
- Wrong passwords are limited to 10 per address every 15 minutes.
- If your PC stops in the middle of a step, the step is marked as failed and is never repeated by itself.

You sign in once on each device and stay signed in. To sign out every device, for example after losing your phone, change `SESSION_SECRET` in Vercel and deploy again.

## Limits

- Private and age-limited reels and posts can't be read, because the helper doesn't log in to Instagram.
- The same reel can show up twice if you add it once as a share link and once as a normal link.
- If Instagram changes its page, reading can break. `findReel` in `helper/read.js` is the place to look.

How the parts work together is in [docs/architecture.md](docs/architecture.md).

## Commands

| Command | What it does |
|---|---|
| `npm run shortcuts` | Puts the on and off shortcuts on your desktop |
| `npm run helper` | Starts the helper in this window |
| `npm run read -- LINK` | Shows what can be read from one reel or post |
| `npm run plan -- LINK` | Makes a plan and changes nothing |
| `npm run demo` | Runs the website on throwaway data |
| `npm test` | Runs the tests |
