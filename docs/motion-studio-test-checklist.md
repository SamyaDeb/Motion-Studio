# Try Motion Studio by hand

About 20 minutes, plus the time Codex works. Each film or change made with Codex uses your own plan, about 5 % of a week in our runs. Steps marked **Codex** use it. The others do not.

Have ready: a public website, a short video you may use as a reference, a logo (PNG or SVG), and one wrong file, for example a text file renamed to `broken.png`.

## Start

| Do | You should see |
| --- | --- |
| `npm run motion:start` in the repository | One line for each part, then `Motion Studio is running` with an address |
| Open the address | "Make a film with Codex", the templates below it, and "Codex is ready" |

## 1. A film from your own material (Codex, 6 minutes)

| Do | You should see |
| --- | --- |
| Describe a 6-second film. Press **Add website** and give your address | "Ready" after some seconds |
| Press **Reference video**, paste a link, tick **I may use this video** and press **Add**. **Use a file instead** is there too. Add the logo with **Assets** | "Ready" for each |
| Remove it and add a link to a longer video, for example on YouTube. Set **Part starts at** and **Part ends at**, press **Use this part** | Title and length of the video, then "Ready, from … to …". This can take a minute. **Workspace assets** does not show the video: only pictures and values are kept |
| Press **Review** | A picture of the site large enough to judge, its logo, texts and colors. If something could not be read, the page says so and offers an upload |
| Look at the reference video: frames, close looks at each change of shot, and values such as the length of each shot and the amount of movement. Tick **Follow: Pace** | Without a tick: "Nothing is selected yet, so this video does not guide the film." |
| Press **Approve and create film** | The steps Codex is at |
| Turn on **Notify me when Codex has a question**, then use another tab | A notification, and a question in the tab title |
| Come back and reload the page before you answer | The question is still there, with the time left, about 60 minutes |
| Press **Allow once** | The film is saved, frames of it are shown, and Codex may ask once more for a repair |
| Press **Open film** | The editor with your film |

## 2. Change it (Codex, 3 minutes)

| Do | You should see |
| --- | --- |
| Move the playhead until the title shows, click the title, open **AI** | "About" and your title |
| Ask for another wording and allow it | Only this text changed |
| Press **Go back to the version before** | The old text is back |

## 3. Edit by hand (3 minutes)

| Do | You should see |
| --- | --- |
| Select the title, open **Design**, change text and color | The preview changes at once, "Auto saved" at the top |
| Drag the end of its clip in the timeline | The title leaves earlier or later |
| **Undo**, **Redo**, reload the page | Your work is still there |
| Open **Version history** | Each save with its time |
| Ask Codex for a change after an **Undo** (optional, Codex) | It works on from the version you see |

## 4. Memory (Codex, only with a Geniffy key)

| Do | You should see |
| --- | --- |
| After a change, press **For all future films** | First what is sent and what is not. Nothing is sent before you agree |
| Make another film with **Use my saved preferences** on | The exact sentence that was given to Codex |
| Press **What is remembered**, then **Forget** | The sentence is gone and later films do not get it |

## 5. Claude Code (2 minutes)

| Do | You should see |
| --- | --- |
| Open **MCP · Connect Agent**, press **Create token**, run the command in a terminal | `claude mcp list` says it is connected |
| On the Motion page press **Approve for Claude Code**, then **Copy request**, and paste it into Claude Code | The page says "A new version was saved" a few seconds after Claude Code saves |

## 6. Export (2 minutes)

| Do | You should see |
| --- | --- |
| Press **Export**, then **Export** again | Progress, then a download button. The MP4 plays with sound if the film has sound |
| Choose 9:16 above the preview and export | A 1080×1920 film. The picture is fitted with bars, or cropped if you choose **Crop** |

A film has the size it was made in. For 720p, ask for "1280x720" in the request.

## 7. When something goes wrong (3 minutes)

| Do | You should see |
| --- | --- |
| Add `broken.png` | "This file could not be read. It may be damaged." |
| Add the website `http://127.0.0.1` | It is refused |
| Start a film and press **Cancel** (Codex, short) | "Cancelled", and no half film |
| Start a film, and at the question run `npm run motion:stop` and `npm run motion:start` (Codex) | "Your film is ready but not saved" with **Save this film** and **Discard** |
| `npm run motion:stop`, then start again | All films are there |

## 8. Looks (1 minute)

Press Tab from the top of the page: you can always see where you are. Change **Settings → Appearance** between light and dark. Make the window narrow and wide.

## The same by machine

`npm run test:motion` does most of this in Chrome with a new, empty copy of the app on port 4673. It uses a scripted agent and a local stand-in for memory, so it proves the app, not how good the films of Codex are. Add `-- --show` to watch, and `-- --out <folder>` to keep the pictures. It opens `https://example.com` and takes about 15 minutes.
