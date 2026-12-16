# Desktop applications

Run from the Astra checkout on this Mac with Node 24. The owner can double-click review.command in Finder or use Terminal.

~~~sh
node modules/deployment/desktop/run.mjs --check
node modules/deployment/desktop/run.mjs --review
~~~

The check reads local settings and loads the three pinned Career-Ops adapters. The review command contacts public employer boards and opens local review files. No Ollama, cloud model, phone, login import, server or scheduler is required. Run it when you want a batch. Use --scan for a read-only listing in Terminal and --status for recent decisions without scanning.

## Review one application

1. Select a prepared PDF when Finder asks. To supply the path instead, append --resume "/absolute/path/to/resume.pdf". The same PDF is used throughout the session. Check that it suits each employer.
2. Review the employer description, uncertain requirements and PDF in your browser. Return to Terminal. Enter skips for now, dismiss permanently hides this posting and quit stops the queue.
3. Type approve to recheck the board and exact PDF, reserve a daily slot and open the application page. Approval is for this handoff only. Finder selects the copy called resume.pdf. If a deep link fails, use the posting URL printed in Terminal.
4. Use browser AutoFill for your details if available. Attach the selected PDF, answer employer questions, review and press Submit yourself. The program never fills unknown answers, sends a résumé or presses Submit.
5. Type submitted only after employer confirmation. Type later if uncertain. The next review asks about outstanding approvals before scanning. Check the employer acknowledgement before making another attempt. Abandoned handoffs stay suppressed and consume their reserved slot.

## Inputs and scope

* The default is ~/Documents/career-data/preferences.yaml. Override with --preferences PATH. Use lists for target-roles, locations, work-preference, employment-types, experience-level, excluded-companies and excluded-keywords. The title must contain a target role. Excluded keywords match title phrases. Explicit work and employment mismatches and recognized seniority mismatches are filtered. Use Career-Ops terms such as remote, hybrid, onsite, full-time or contract. Locations match text in board locations, including remote. Verify geographic and work authorization restrictions yourself.
* minimum-compensation uses annual and currency. A disclosed maximum below the minimum in the same currency is excluded. No exchange rates are assumed. Missing or ambiguous information is flagged. When visa-sponsorship.required is true, obvious refusals are excluded and sponsorship stays a manual check.
* The lower of daily-application-limit and 15 controls approvals per Mac calendar day. Zero pauses the queue. This cannot guarantee 10 openings, enforce how many forms you submit outside the queue or account for submissions made before using this tool.
* Boards come from ~/Documents/career-data/portals.yml, then ~/Projects/career-ops/portals.yml, then the Career-Ops example list. Use --portals PATH to override. Only tracked_companies with a name and supported official careers_url are used. Disabled entries are skipped. The adapter ignores custom scripts and API overrides. Only public Greenhouse, Ashby and Lever listing feeds are queried. Branded redirects and missing identities or descriptions are skipped. This list covers a subset of employers.
* The reviewed provider checkout is 51f070815866c31d53b59750bc60e1df2cb54af3 under ~/Projects/career-ops. This path loads its provider modules directly with a restricted public JSON reader. It does not activate the separate Wave 3 scan command, tracker, renderer or Wave 4 paid workers. Local YAML parsing uses macOS Ruby safe_load. No new installation is required on the verified machine.
* The private folder ~/.career-pilot/desktop contains review pages, résumé copies and desktop.json. Keep this folder private and back it up. The ledger is independent from the Career-Ops tracker. Matching uses official posting IDs and URLs, so verify possible reposts. A crash leaves approved records outstanding. If desktop.lock survives an interruption, first verify its recorded PID is no longer running, then move just the stale lock aside. Never delete the ledger to retry.

## Offline verification

Run node --test modules/deployment/desktop/*.test.mjs and npm test. All automated tests use synthetic preferences, documents and provider responses. The pinned provider test requires the local checkout and skips if absent. Live board availability, employer forms and actual application results require an owner-run session.
