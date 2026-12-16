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

The first start downloads Chrome for Testing 156 and FFmpeg 9.0.2 (about 250 MB), checks them, and creates an empty database and its passwords. After that a start takes a few seconds and needs no internet.

Open <http://127.0.0.1:4173/motion>.

| Command | What it does |
| --- | --- |
| `npm run motion:start` | Starts everything, or only what is missing after a crash |
| `npm run motion:status` | Shows each part, its process and its log |
| `npm run motion:stop` | Stops everything in the right order |

## Make, edit and export

1. **Make a film.** On the Motion page, describe it, optionally add a website, a reference video or your own files, choose **Review** and approve what Codex will work from. Codex asks before every save.
2. **Change it.** In the editor, open the **AI** panel, select a text or shape, and say what should change. While Codex works you can watch and play, but not edit. Then keep the change or go back to the version before.
3. **Edit by hand.** Text, colors, timing and layers work as usual, with undo and versions.
4. **Export.** Choose **Export** and MP4. The film keeps its own size, for example 1920×1080, 1280×720 or 1080×1920. Edits during an export do not change its result.

### Connect another agent

The app accepts MCP clients on this computer with its own token. For Claude Code:

```sh
claude mcp add --transport http motion-studio http://127.0.0.1:4173/mcp \
  --header "Authorization: Bearer $(plutil -extract token raw "$HOME/Library/Application Support/Motion Studio/secrets.json")"
```

Claude Code then keeps this token in its own settings. Anyone who has it can read and change your films while the app runs.

### Memory

With `GENIFFY_API_KEY` in the `.env` file of this repository, films can use what you chose to remember. The key is read at each start and stays in the app. Without it everything else works the same.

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
| Codex is not ready | Open Codex once and sign in, then reload the page |

After an update of this repository run `npm ci`, the build command and `npm run motion:start`. The database is updated at the start, so make a backup first. An older version of the app cannot be used with a newer database.

Licences of everything used: [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).
