# Motion Studio on your Mac

Everything runs on your own computer: the app, the database, your films and the export. Only Codex, website reading and the optional memory use the internet.

## What you need

- A Mac with Apple silicon or Intel, and about 5 GB of free space.
- [Homebrew](https://brew.sh) with `brew install postgresql@16 redis minio`.
- Node 26.11.1. With nvm: `nvm install 26.11.1 && nvm use 26.11.1`.
- To make or change films with AI: the Codex app or command line, signed in with your own ChatGPT plan. No API key is used.

## Set up

```sh
npm ci
NODE_OPTIONS=--max-old-space-size=4096 npm run build:studio
npm run motion:start
```

The first start downloads Chrome for Testing 156, FFmpeg 9.0.2 and yt-dlp (about 300 MB), checks them, and creates an empty database and its passwords. After that a start takes a few seconds and needs no internet.

Open <http://127.0.0.1:4173/motion>.

| Command | What it does |
| --- | --- |
| `npm run motion:start` | Starts everything, or only what is missing after a crash |
| `npm run motion:status` | Shows each part, its process and its log |
| `npm run motion:stop` | Stops everything in the right order |

## Make, edit and export

1. **Make a film.** On the Motion page, describe it, optionally add a website, a reference video or your own files, choose **Review** and approve what Codex will work from. Codex asks before every save.
   - You have 60 minutes to answer. You can reload or close the page: the question stays open. Turn on the notification if you want to be called.
   - If nobody answers in time, or Codex or the app stops, the finished film is kept. The page offers **Save this film** and **Discard**. Saving works only while the project is still on the version Codex started from. Your own "Do not allow" discards it.
   - A reference video can be a file (up to 60 seconds and 200 MB) or a public `https://` link to a video or its page. Tick **I may use this video** first. If the video is longer than 60 seconds, choose the part to use. The app downloads that part, reads it and deletes it. It keeps pictures and measured values: cuts, fades, the length of each shot, colors, how much moves, and the beat of music.
   - Not every site works. Videos that are private, live, copy-protected or shown only after a sign-in do not: the app never uses your browser or your accounts. Choose a file instead. A site may also have its own rules about copies.
   - A reference video guides the film only in what you tick under it.
2. **Change it.** In the editor, open the **AI** panel, select a text or shape, and say what should change. While Codex works you can watch and play, but not edit. Then keep the change or go back to the version before.
3. **Edit by hand.** Text, colors, timing and layers work as usual, with undo and versions.
4. **Export.** Choose **Export** and MP4. The film keeps its own size, so for 720p ask for 1280x720 in your request. For a vertical film choose 9:16 above the preview. Edits during an export do not change its result.

### Connect another agent

Open **MCP · Connect Agent** in the app. It creates a token and shows the command for Claude Code and Codex. A token made there ends after 90 days and can be revoked before that.

The app also has one fixed token of its own. With it, in a terminal:

```sh
claude mcp add --transport http motion-studio http://127.0.0.1:4173/mcp \
  --header "Authorization: Bearer $(plutil -extract token raw "$HOME/Library/Application Support/Motion Studio/secrets.json")"
```

Claude Code then keeps this token in its own settings. Anyone who has it can read and change your films while the app runs.

### Memory

With `GENIFFY_API_KEY` in the `.env` file of this repository, films can use what you chose to remember. The key is read at each start and stays in the app. Without it everything else works the same. Every copy of the app that uses this key shares the same memory, so **Forget everything** in one copy empties it for all.

## What a film may do

A film is code, often written by AI. In the preview and in an export it can load only its own files and the installed GSAP. It cannot reach the internet, other programs on your Mac or your files. This means:

- Pictures, videos, sounds and fonts must be in the project. Addresses on the internet stay empty.
- Films that name GSAP 3 at a public address play with the installed copy. The saved film does not change.
- A few library effects load three.js from the internet and do not work here: `vfx-liquid-background`, `vfx-liquid-glass` and `vfx-portal`.

One export or check runs at a time. It is stopped after 25 minutes, or when it needs more than 60 % of your memory or 8 GB.

## Your data

Everything is in `~/Library/Application Support/Motion Studio`, readable only by you:

| Folder or file | Contents |
| --- | --- |
| `postgres`, `storage`, `redis` | Films, versions, media and waiting work |
| `secrets.json` | Passwords of the local parts and the MCP token. The database cannot be opened without it |
| `programs`, `logs`, `tmp`, `run` | Downloaded programs, logs and working files. They can be made again |

To use another place or port, set `MOTION_STUDIO_HOME` or `MOTION_STUDIO_PORT` for all three commands. Folders inside the repository and temporary folders are refused.

### Back up

Stop first. A copy of a running database can be unusable.

```sh
npm run motion:stop
ditto "$HOME/Library/Application Support/Motion Studio" "$HOME/Motion Studio backup $(date +%F)"
npm run motion:start
```

The backup contains your passwords, so keep it private.

### Go back to a backup

```sh
npm run motion:stop
mv "$HOME/Library/Application Support/Motion Studio" "$HOME/Motion Studio before restore"
ditto "$HOME/Motion Studio backup 2026-12-17" "$HOME/Library/Application Support/Motion Studio"
npm run motion:start
```

Delete the old folder only after you have seen your films again.

## When something is wrong

| Message | What to do |
| --- | --- |
| A port is used | Close the program it names, or choose other ports with `MOTION_STUDIO_PORT=4273` |
| A part stopped unexpectedly | `npm run motion:start` starts only that part. The log named by `motion:status` says why |
| An export says it was lost | The video worker was stopped during it. Start again and export once more |
| `secrets.json` is missing or damaged | Restore it from a backup. Do not make a new one |
| The page is not built | Run the build command from **Set up** |
| A link that worked before fails, such as "This site did not give out the video" | Video sites change often. `npm run motion:update-downloader` moves to the newest yt-dlp. Then stop and start the app |
| Codex is not ready | Open Codex once and sign in, then reload the page |

After an update of this repository run `npm ci`, the build command and `npm run motion:start`. The database is updated at the start, so make a backup first. An older version of the app cannot be used with a newer database.

To try everything once, follow the [test checklist](motion-studio-test-checklist.md).

Licences of everything used: [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).
