# How it fits together

```
phone or PC browser ──► website (Vercel) ──► database (Supabase)
iPhone Shortcut ──────►        ▲
                               │ asks for a job every 10 seconds, reports back
                         helper on the PC ──► Chrome, ffmpeg, Claude Code
```

The PC always calls the website, never the other way round, so no port on the PC is open to the internet.

## One reel, start to finish

1. `server/link.js` takes the reel's code out of the pasted link. The database stores each code once. An `instagram.com/share/` link has no code, so it waits as `share_TOKEN` and the helper follows it to the reel.
2. The helper asks `/api/helper/next` and gets the oldest job. Approved steps go before unread reels.
3. `helper/read.js` opens the reel in an invisible Chrome, finds it by its code, downloads the video, takes 12 pictures and writes down the speech with ffmpeg.
4. `helper/plan.js` gives that to a Claude that can only look at the pictures and search the web. GitHub links in the plan are opened once to check they exist.
5. The website shows the plan. Approving a step makes it a job.
6. `helper/do.js` gives that one step to Claude Code, working in `work/`, and the result goes back to the website.

## Three keys, three doors

| Who | Proof | Can do |
|---|---|---|
| You | Signed cookie after the password | Everything on the website, including approving |
| Helper | `HELPER_KEY` | Take jobs and report. Can't approve |
| Shortcut | `SHARE_KEY` | Add links |

The database accepts only the server's secret key. Run the whole of `supabase/schema.sql` again after adding a function, because Supabase opens new functions to the public key by default.

## Choices that look odd

- **Two separate Claude runs.** The one that sees a stranger's text can't run commands. The one that runs commands never sees that text.
- **A step that was cut off is marked as failed, not repeated.** Half of it may already have been done.
- **Only one helper may run.** A new request for a job means the last one ended, so two helpers would cut each other off. Port 47613 on the PC is held as the lock.
- **Animations play even when Windows has them off.** The owner asked for that, and didn't want an on/off box.
