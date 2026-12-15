# Skill selection

Use only the row needed for the current task. These are upstream candidates, not installed dependencies. H records the reviewed commit, license, required tools and any scripts before J enables a skill. Keep personal data out of development. A model name alone does not specify which skill loader a DeepSeek agent uses. If the harness lacks SKILL.md discovery, use the behavior below directly in the ticket prompt.

## Hermes on the Mac

[Hermes skill discovery](https://github.com/NousResearch/hermes-agent/blob/main/website/docs/user-guide/features/skills.md) supports on-demand loading. Verify the actual project root and run `hermes skills list` in the deployment environment. Load one relevant workflow per stage. Keep the developer skills out of scheduled runs.

| When | Resource | Action and check |
|---|---|---|
| Discovery and drafting | [Career-Ops](https://github.com/career-ops-hq/career-ops/blob/main/.agents/skills/career-ops/SKILL.md) | Start from the pinned Career-Ops checkout and its AGENTS.md. Verify Hermes sees the workflow there. Prefer the script scanner for known boards. Pass shortlisted listings only to the model. |
| First writing pass | [Career-Ops voice guidance](https://github.com/career-ops-hq/career-ops/blob/main/modes/_writing.md) | Reuse the native rules and local samples. Keep claims linked to evidence. No additional skill needed. |
| Letter still sounds generic | [Humanizer](https://github.com/blader/humanizer) | Ask for feedback only. Apply selective edits before GPT review. Reject any changed metric, scope or employment level. Keep off by default. |
| Rendered resume needs inspection | [Hermes PDF](https://github.com/NousResearch/hermes-agent/blob/main/skills/productivity/pdf/SKILL.md) | Use local extraction and page images to check missing text, clipping and reading order. Do not replace the Career-Ops renderer. Hold on mismatch. |

Keep review authorization, digest comparison, notification delivery and retries in deterministic code. A skill may explain a decision but cannot approve a job. Use the independent GPT judge only on the redacted final kit.

## DeepSeek development fleet

Use the individual [Superpowers](https://github.com/obra/superpowers) procedures selectively. The coordinator owns dispatch. No full framework installation is required.

| Ticket or trigger | Skill | Minimal behavior without a loader |
|---|---|---|
| A–G, I and J implementation | [test-driven-development](https://github.com/obra/superpowers/blob/main/skills/test-driven-development/SKILL.md) | Run a failing behavior test, make it pass, then simplify. For F, prove an edited PDF invalidates the prior approval. |
| Reproducible failure | [systematic-debugging](https://github.com/obra/superpowers/blob/main/skills/systematic-debugging/SKILL.md) | Isolate the first wrong boundary, test one hypothesis and preserve a regression fixture. |
| Every handoff | [verification-before-completion](https://github.com/obra/superpowers/blob/main/skills/verification-before-completion/SKILL.md) | Rerun the affected test and npm test against the final tree. Report counts, SHA and checks not run. H provides source references and verified versions. |
| J, local UI checks only | [Microsoft Playwright CLI](https://github.com/microsoft/playwright-cli/blob/main/skills/playwright-cli/SKILL.md) | Use synthetic documents at a phone viewport. Confirm exact PDF, answers and stale review handling. Owner checks a physical phone separately. |
| Coordinator before merge | [requesting-code-review](https://github.com/obra/superpowers/blob/main/skills/requesting-code-review/SKILL.md) | Use the review template with base and head SHAs, task and evidence. Follow the existing review process without spawning extra reviewers. |

## Keep only measured improvements

Run the same synthetic cases with and without optional skills. Record wall time, model calls, unexpected factual changes, missed blockers and owner edits. Require zero new unsupported claims or unauthorized actions. Drop extra editing passes if they do not reduce owner edits. Keep raw drafts private.
