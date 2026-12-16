# 14 — Hackathon demo and submission

## Product pitch
**A motion studio that learns your taste, so each video needs less explaining than the last.** Approve one creative brief and your own AI agent turns it into an editable video in the browser. Corrections are remembered and applied to the next film.

No separate paid media-generation APIs. Native subscription limits apply. Projects and rendering stay on the user's computer; agent requests go to the agent provider, and opted-in memory goes to Geniffy. Do not claim fully local, offline, free or installation-free.

## Demo (target 2–3 minutes, adapt to event)
1. Show the finished second film first.
2. **Film 1:** enter a prompt, add a logo and a website or reference, approve the brief, and generate. Correct it: “No bouncy text. Hold the logo for 2 seconds.” Show exactly what was saved.
3. **Film 2:** start a new project with a short prompt that repeats neither rule. Show the `briefing()` result before the run, then the film following both rules.
4. **Comparison:** show the same prompt made with memory off. Prepare it beforehand and label it.
5. Correct or forget one memory in the panel. Show the agent switch if verified.
6. Edit, export and play the real MP4. Close with credits and original contributions.

Label pre-generated results and time cuts. Run the comparison several times first; one difference could be chance, so report how often the rules were followed.

## Event guidance for Geniffy
Supplied by the user on 16 December 2026; the official rules have not been checked.

| Guidance | How the product meets it |
|---|---|
| Build it with Geniffy | Server-side memory service using the official SDK |
| Save only what the product needs to work better next time | General preferences learned from approvals, rejections and corrections only |
| `briefing()` before the AI responds or the product acts | Called before every agent run and handoff |
| Show memory changing what the product does | Film 2 against the memory-off comparison |

## Submission artifacts
- Own branding, screenshots, working local run instructions and repository link.
- Demo clip and at least two real generated sample compositions (licensed inputs).
- PRD/architecture excerpt, tested capability matrix, limitations and contribution ledger.
- Explicit upstream: OpenMotion, HyperFrames and other applicable components. Name Geniffy as the memory service. Example: “Built an independently designed local browser motion studio using OpenMotion's open-source composition and rendering infrastructure; our additions are [actual verified list].” Do not claim unimplemented features.
- Event-specific sponsor integration only if rules require and within permitted scope; do not add unrelated integration to inflate novelty.

## Novelty risk
The upstream already offers a browser Studio, external agent connections and reference-driven motion creation. A reskin alone may score poorly or be ineligible. Our potential original value: one approved brief built from several inputs, and corrections that change later films whichever agent runs. Do not present in-browser agents as new: an earlier OpenMotion version ran Codex inside Studio for asset creation, then removed it. Credit any of that code we reuse. Other products have not been checked; audit upstream overlap before claiming these as novel. Record commit-by-commit contributions. Hackathon rules, date, judging criteria unknown; verify before work/submission.
