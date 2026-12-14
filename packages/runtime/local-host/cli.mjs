#!/usr/bin/env node
import { screensCli } from './screens-cli.mjs';
import { offerCli } from './offer.mjs';
/**
 * `commandagi` — this computer's host from a terminal (docs/devices.md § the host).
 *
 *   commandagi daemon start [--port N] [--name X] [--monetize] [--no-platform]
 *                                        host this machine in the background (returns at once)
 *   commandagi daemon status             who hosts this machine (the daemon, the desktop app or dev) and how
 *   commandagi daemon stop               stop the background host
 *   commandagi daemon logs               the background host's log
 *   commandagi daemon run  [same flags]  host in the foreground (what `start` runs detached)
 *   commandagi mcp [--credential-file F]  the stdio MCP relay a CLI agent launches (or COMMANDAGI_CREDENTIAL)
 *   commandagi grant add --principal P --world W [--unit U]… [--channel C]… [--verb V]… [--for 8h | --expires ISO] [--note T] [--thread R]
 *                                        a standing grant on world W (its world.tsx, or its folder: an address, or a
 *                                        path on this computer, kept as its address); a principal with no credential
 *                                        gets one, printed once
 *   commandagi grant add --principal P --file PREFIX… [--folder F] [--for 8h] [--note T]
 *                                        a grant to write files under PREFIX (relative to folder F: an address, or a
 *                                        path on this computer, default the current folder) through the MCP tool write_file
 *   commandagi grant add --principal P --code python [--secret NAME]… [--folder F] [--for 8h] [--note T]
 *                                        a grant to have this host run the programs in folder F with the folder's own
 *                                        environment (a host code part: docs/code-sandbox.md), given only the named secrets
 *   commandagi grant add --principal P --outreach APP… [--per-day N] [--folder F] [--for 30d] [--note T]
 *                                        a grant to send messages through connected app(s) APP for the outreach
 *                                        campaigns in folder F (docs/outreach.md), at most N a day
 *   commandagi grant add --principal P --market VENUE… [--symbol S]… [--max-qty N] [--max-notional N] [--per-day N]
 *                                        [--folder F] [--for 8h] [--note T]
 *                                        an external-order grant: place orders on VENUE (sim, alpaca-paper, coinbase, ibkr … venues.js) from the
 *                                        market files in folder F (docs/formats.md § orders), within those bounds
 *                                        (a platform venue's grant is made on the platform, signed in as this host's account; sim
 *                                        and IBKR's are this computer's: docs/devices.md § standing grants)
 *   commandagi grant add --principal P --ship PROVIDER… [--max-cost N --currency USD] [--per-day N] [--folder F] [--for 30d] [--note T]
 *                                        a shipping grant: buy labels and pickups through PROVIDER (usps, ups, fedex,
 *                                        dhl-express, easypost) for the shipments recorded in folder F (docs/shipping.md),
 *                                        at most N a label and N labels a day; a void needs any shipping grant
 *   commandagi ship quote (--shipment FILE.json | --from-country C --from-postal P --to-country C --to-postal P --kg N --mm L,W,H)
 *                    [--value N --currency USD] [--customs FILE.json] [--want cheapest|fastest|<carrier>[/<service>]] [--provider P]…
 *                                        quotes from every shipping provider this computer holds an account for, and
 *                                        always USPS's published retail prices (an estimate); docs/shipping.md
 *   commandagi ship validate --provider P --address FILE.json   the carrier's check of an address
 *   commandagi ship buy --provider P (--quote FILE.json | --service CODE) --shipment FILE.json [--of F] [--folder D]
 *                                        one label, as the person here, under a shipping grant (grant add --ship):
 *                                        a run beside F (else in D) records it before it is sent; never retried
 *   commandagi ship track (--run R | --provider P --number N [--carrier C])   tracking; a run's events are appended to it
 *   commandagi ship void --run R | ship pickup --run R --date YYYY-MM-DD [--ready HHMM] [--close HHMM]
 *   commandagi grant list | revoke <id>  standing grants (an owner's explicit act; nothing else writes them)
 *   commandagi grant endpoint --world W --unit U --channel C [--host H] [--port P] [--path P] …
 *                                        bind the endpoint agents open that channel at (a person's act, as their own
 *                                        open of it is; with no field: list the bound endpoints)
 *   commandagi grant token --principal P   issue (or rotate) a principal's host credential, printed once
 *   commandagi grant forget --principal P  forget a principal's host credential (it can no longer act)
 *   commandagi grant register            register this host's principals with the platform by hash (token, forget and
 *                                        add do it when signed in), so they cross the relay as themselves
 *   commandagi grant claim               claim this host's id for the signed-in person (signing in does it): only the
 *                                        claimer registers its principals, and another person's claim is refused
 *   commandagi grant rotate [--account A]  rotate the account's signing key on the platform (needs a key with the `configure` scope; every credential signed before stops verifying); prints the new key's fingerprint only
 *   commandagi grant account-key [--account A]   a new Ed25519 key for an account: trusted here, private key printed once
 *   commandagi grant trust --account A --key K   trust an account's public key for its account credentials
 *   commandagi grant untrust --account A
 *   commandagi grant sign --principal P --key-file PEM [--account A] [--for 1h | 30d | 5y] [--host ID]
 *                                        an account credential (what the account's cloud mints for its agents); no
 *                                        maximum lifetime — revocable here
 *   commandagi grant revoke-credential --credential cagc.…   revoke one account credential on this host
 *   commandagi keys create --for me|user:<id>|org:<id>|agent:<id> [--service-account <name> [--role viewer|member|admin]] --scope <scopes>
 *                    [--require <scopes>] [--expires <date>|never] [--drive-path <folders>] [--name N] --into <file>[:<VAR>]
 *                    [--with-key <file>[:<VAR>]] [--no-step-up]
 *                                        mint an API key (and the org's service account, when it has none of that name;
 *                                        --drive-path pins it to those folders of the Drive, comma-separated)
 *                                        and write it into an env file as VAR=value (default COMMANDAGI_API_KEY): the
 *                                        line replaced, else added; a new file is 0600; a file git does not ignore is
 *                                        refused. Prints the key's id, prefix and scopes, never the key (./keys.mjs,
 *                                        docs/api-worker.md § keys as one act). When the key that asks does not reach
 *                                        the act, the person is asked (their notifications) and the command ends at
 *                                        once with exit code 75 and the request (state pending); they approve it later
 *                                        from any device, and may uncheck any scope but those --require names.
 *                                        --with-key: a key you hold (any principal's) asks in place of the host's key,
 *                                        so a wide enough key asks no one (keys list and revoke take it too)
 *   commandagi keys create --resume <request> --into <file>[:<VAR>] [--with-key <file>[:<VAR>]]
 *                                        collect the key once the person approved it, with the key that asked: exit 75
 *                                        while it waits, 1 when refused or expired
 *   commandagi keys list [--for me|user:<id>|org:<id>|agent:<id>] [--service-account <name>]   the keys (never a secret)
 *   commandagi keys revoke <key id> [--no-step-up] | --resume <request>
 *   commandagi keys requests withdraw <request>   close a key act this program asked and nobody answered (and the person's prompt)
 *   commandagi agents [list [--fresh]]   the agent CLIs on this computer and the instances a thread here may run (installed, sign-in, plan, limits, mode)
 *   commandagi agents signin <name> --cli claude-code|codex|gemini-cli|cursor-agent|qwen-code [--browser B]   the CLI's own login into a named sign-in of this computer: Claude Code's /login with your claude.ai account, Codex's ChatGPT sign-in, Gemini CLI's API key or Vertex AI (Google refuses its Login with Google for personal accounts since 2026-06-18), Cursor's sign-in with a Pro or Business account; you complete it in your browser (B, else agents.signInBrowser, else the system's default); then the CLI itself is asked whether it is signed in, and the command fails with its words when it is not
 *   commandagi agents signin <name> --rename <new name> --cli <harness>   rename a sign-in with no new login: its folder here, the account's copy when it keeps one, and the names in this computer's settings (a name is `<cli>-<email>`, claude-jacob@example.com, or a word)
 *   commandagi agents signin <name> --cli <harness> --delete-from-account   the account forgets its copy of a sign-in (this computer's folder stays)
 *   commandagi agents signin <name> --cli <harness> --take-over-lease       end the lease a host that stopped in a turn still holds
 *   commandagi agents signin <name> --cli <harness> --save-to-account | --from-account   keep this computer's sign-in in your account (sealed there) / restore it from the account on this computer; its turns then write back what the CLI refreshes (docs/agent-clis.md § a sign-in kept in the account)
 *   commandagi agents start [--of F] [--reality physical] [--agent claude|codex|gemini|qwen|auto|<instance>] [--member A]… [--mount M] [--title T] [--folder D] [--no-sandbox]   a thread with one (docs/agent-clis.md); --member: an agent member of the thread (repeat it); --mount: a folder, a task file or a query (labels=a,b status=todo) of tasks the thread mounts, which its agent members work in parallel; --no-sandbox: its agent's scripts run unsandboxed where a files grant names it
 *   commandagi agents join|leave --run R --member A [--role observer]   an agent becomes a member of a thread / stops being one (an agent may be a member of several threads)
 *   commandagi agents rate --run R --task T --reaction up|down [--source owner|review|person|revert] [--score 0..1]
 *                    [--precision p --confidence c --importance i --note text]   rate a finished task's work
 *   commandagi agents rate --sync --run R    rate the thread's done tasks by their merge and the gate
 *   commandagi agents routing [--rebuild]    what the pool of experience knows (or learn it again from every rating)
 *   commandagi agents tasks --run R      what a thread's agent members are doing: each one's state, sign-in and task
 *   commandagi agents say --run R (--task T | --member A) [--now] <text>   a post in the thread to whoever holds task T
 *                                        (its id, file name or address) or to member A: its next turn on the task starts
 *                                        with it; --now stops the running turn at a safe point and goes on in the same
 *                                        session with the post first (docs/agent-clis.md § posts to a member)
 *   commandagi agents supervise [--run R] [--status]   the supervisor the host runs over its threads' loops (docs/agent-clis.md § the supervisor a host runs): one round now (revive a loop that is not running, refill an empty queue from the mounted folder's docs/next.md when `agents.supervisor.refill` is set, reap an orphan loop), or --status for its settings and last round. The host runs a round by itself every `agents.supervisor.everyMin` minutes
 *   commandagi agents usage [--json]     each sign-in's plan usage, asked of its CLI now (no turn spent), and whether the usage policy (agents.usagePolicy) lets it take a turn
 *   commandagi agents ask (--run R [--agent A] | [--of F] [--agent A]) [--folder D] <text>   one turn; prints the agent's reply
 *   commandagi agents stop|close --run R   stop a running turn and the members' turns (safing) / close the thread (R: the run's address)
 *   commandagi agents terminal --agent A [--run R] [--folder D]   the command that starts that CLI in a terminal with
 *                                        CommandAGI's MCP server (with --run, the shell's run: its CLI's turns are recorded there)
 *   commandagi agents launch A [--folder D]   start that CLI here (what `agents terminal` prints for an agent on an API
 *                                        route: the key is read from this computer's secret store into the child's
 *                                        environment, never onto the command line; for an agent on a named sign-in:
 *                                        the sign-in is held for the session, its lock file and lease, and written back)
 *                                        F is the file the thread is of (a world, a 3D document …): its address, or a path
 *                                        (relative to D); D an address or a path, default the current folder. A thread's run goes
 *                                        beside its file (else in D). --reality physical (a physical world only) grants
 *                                        its agent the world's units until it closes.
 *   commandagi vpn status                 the VPN here (docs/vpn.md): settings, this node, its exit, the peers and exits
 *   commandagi vpn exit <name|auto|off>  the exit (vpn.exit at the user level); host-wide, the coordinator is told at once
 *   commandagi vpn up | down             host-wide mode (vpn.scope host; needs root on Linux)
 *   commandagi vpn offer-exit [--name N]  make this computer an exit of the account (then install vpn-exit as root)
 *   commandagi sites new <name> --from <template> | templates | deploy [folder] [--prod] [--branch B] | list | logs <site> [deploy] | rollback <site> <deploy>
 *                    | domains <site> [add|rm|refresh <host>] | env <site> [set K=V [--secret] [--target T] | rm K]
 *                    | build [--watch]
 *                                        a folder hosted as a site (./sites.mjs, docs/site-hosting.md): built here
 *                                        when it builds, uploaded as a preview (or production with --prod); the
 *                                        builder that takes the account's queued builds (a `git push` that builds)
 *   commandagi mail claim <localPart> | domains [add|check|setup|rm <domain> | mailbox <domain> add|rm <lp> [--for P] | mailbox <domain> give <lp> <P> | catch-all <domain> <lp>|off] | dns connect cloudflare
 *                    | import <mailbox> --mbox F | --zip F | --imap H --user U [--port N] [--starttls] [--folders A,B] [--password-stdin] | --gmail foreign:<id> [--watch]
 *                    | import status <mailbox> [<import id>] [--watch] | import cancel <mailbox> <import id>
 *                                        real inboxes (./mail.mjs, docs/mail-domains.md): an address on commandagi.email,
 *                                        or the account's own domain, set up through its DNS token; an existing
 *                                        mailbox's mail imported into one (an mbox or zip file, IMAP, a connected Gmail)
 *   commandagi sync [status | now [<folder>] | emptied <folder> | cancel <folder>]
 *                                        the folders of host.sync (./sync-runner.mjs, docs/sync.md § the runner)
 *   commandagi drive status | diff | push | pull <dev|production|url> [<folder>] | write <dev|production|url> <path>
 *                                        a folder as working state against a Drive (./working-state.mjs,
 *                                        docs/sync.md § working state)
 *   commandagi platform install | start | stop | status
 *                                        the platform's services on this computer (./local-platform.mjs,
 *                                        docs/local-platform.md): install its package's dependency and, in a
 *                                        checkout, build it; start and stop it in the running host; its state
 *   commandagi robot import <file.urdf | file.xacro | file.xml> [--into DIR] [--name N] [--gripper J | --no-gripper] [--tip LINK]
 *                    [--max-velocity RAD_S] [--floating LINK] [--decompose] [--source-url U] [--manufacturer M] [--publisher P]
 *                    [--license L] [--redistributable] [--fidelity F]
 *                                        a robot's URDF, xacro or MJCF as devices/<name>/definition.tsx in DIR (default
 *                                        the current folder), its files copied into source/ beside it, its model, links,
 *                                        joints and dynamics written (./robot-import.mjs; docs/devices.md § a robot from
 *                                        its URDF or MJCF); a serial arm is one the simulator steps
 *   commandagi robot program export <world.tsx> --unit UID (--run RUN | --plan PLAN.json) [--language krl|rapid]
 *                    [--motion joint|linear] [--into DIR] [--gripper-output N | --gripper-signal NAME] [--tool JSON] [--base JSON]
 *                                        a world's arm unit's planned motion as the program its controller runs: KRL (a
 *                                        .src and a .dat) or RAPID (a .mod), in programs/ beside the world; what the
 *                                        controller cannot hold is refused by name (./robot-program.mjs; docs/formats.md
 *                                        § robot programs). `commandagi robot program read <world.tsx> --unit UID <file>`
 *                                        reads one back as a planned trajectory (joint targets)
 *   commandagi automationml import <file.aml> [--world] [--into DIR] [--strict] [--kinds JSON]
 *                    [--channels JSON] [--devices JSON] [--manufacturers JSON]
 *                                        an AutomationML plant (CAEX) as a design <name>/<name>.3d.tsx in DIR (--world:
 *                                        a world worlds/<name>/world.tsx of real equipment, its groups kept and its links
 *                                        as links/*.interface.tsx beside it), a devices/<name>/definition.tsx per class with
 *                                        its geometry files copied and placed by a .3d.tsx; every construct it does not
 *                                        read named in the report (--strict: then nothing is written;
 *                                        ./automationml-import.mjs; docs/formats.md § AutomationML)
 *   commandagi 3dxml import <file.3dxml> [--into DIR] [--name NAME] [--strict]
 *                                        a 3DXML (CATIA, DELMIA, 3DEXPERIENCE) as an assembly <name>.3d.tsx beside it:
 *                                        one mesh part per representation occurrence at its instance transforms, the
 *                                        .3dxml kept as it is; binary representations, PMI and kinematics refused by
 *                                        name (./threedxml-import.mjs; docs/formats.md § 3DXML)
 *   commandagi jt import <file.jt> [--into DIR] [--name NAME] [--strict]
 *                                        a JT file (NX, Teamcenter, Process Simulate; JT 9 and 10) as an assembly
 *                                        <name>.3d.tsx beside it: one mesh part per shape occurrence at its composed
 *                                        transform, each shape at its finest LOD, the .jt kept as it is; JT 8 shapes,
 *                                        XT B-Rep, PMI and other files' partitions refused by name
 *                                        (./jt-import.mjs; docs/formats.md § JT)
 *   commandagi plcopen import <file.xml> [--into DIR]
 *                                        a PLCopen XML project's POUs as .st files in a new folder of DIR; ladder,
 *                                        function block and chart bodies are refused by name
 *   commandagi plcopen export <file.st|dir>... --to FILE [--base FILE]
 *                                        .st files as PLCopen XML; on a base file only the POUs the text names change
 *                                        (./plcopen-import.mjs; docs/formats.md § PLCopen XML)
 *   commandagi threed install | status   the local 3D design service (./threed.mjs): install its dependencies (and
 *                                        in a checkout vendor the 3D engine); the host starts it on first use
 *   commandagi threed serve [--port N] [--with-parent]   run it on 127.0.0.1 for another program (an SDK's local
 *                                        kernel); its bearer is COMMANDAGI_THREED_TOKEN; prints { url } when ready
 *   commandagi threed measure <file> [--measures JSON]
 *   commandagi threed interference <file> [--clearance MM] [--bodies a,b]
 *   commandagi threed export <file> [--format step|iges|stl|3mf|quad] [--bodies a,b] [--out FILE]
 *                                        [--quad-mode quad|quad-dominant] [--edge-size MM | --density N]
 *                                        the kernel's queries on a 3D document (a .3d.tsx, .3d.py or .3d.rs) of this
 *                                        computer (./threed-cli.mjs, with observe, sheet, bom and dfm below, each the
 *                                        MCP tool of the same name: threed_drawing for sheet): its box and volume or named measurements, which
 *                                        bodies interfere or are nearer than a clearance, a STEP, IGES, STL or 3MF file
 *                                        beside it (a mesh at 0.05 mm chord), or a quad mesh (OBJ and GLB, from the
 *                                        exact B-rep by the fea kernel's Gmsh). A build in which a feature failed prints
 *                                        its failures and exits 1
 *   commandagi threed observe <file.3d.tsx>   each body's bounds, volume, area and mass, and every feature that failed
 *   commandagi threed sheet <file.3d.tsx> [--sheet ID] [--rev REV] [--format svg|dxf|pdf] [--out FILE] an engineering drawing
 *   commandagi threed bom <file.3d.tsx> [--out FILE.csv]   the bill of materials
 *   commandagi threed dfm <file.3d.tsx> --process print|mill --device <definition> [--tool MM]… [--setup X,Y,Z]… [--out FILE]
 *                                        manufacturability checks of the part on a device's declared process limits
 *                                        (packages/domain/world/dfm.js, the 3D kernel's `dfm` op); exits 1 on fail
 *   commandagi slicer install | status   the local slicer (./slicer.mjs: PrusaSlicer, natively or in its image)
 *   commandagi slicer slice <file.stl | file.3d.tsx | setup.slice.tsx> [--device <definition>] [--profile ID] [--set name=value]… [--out FILE]
 *                                        G-code for the printer the definition declares (process.print), written beside
 *                                        the file; prints the printer, bundle, time, filament and warnings (./slicer-cli.mjs)
 *   commandagi flow benchmark pipe [--out DIR] [--cpus N]   the laminar pipe against Hagen–Poiseuille (./flow.mjs)
 *   commandagi flow solve <study.json> [--out DIR] [--cpus N]   a part's channel from STL files: OpenFOAM in a
 *                                        container, three meshes, the credibility checks; exits 1 on fail, 2 on unknown
 *   commandagi stream verify <stream folder>   check its seals (docs/integrity.md): which records and bytes they cover,
 *                                        signed by which key, chained and counted, and every problem by line
 *   commandagi stream prove <stream folder> --from ISO --to ISO [--pick last|first|all] [--kind K]… [--out FILE]
 *                                        a proof bundle for the records in [from, to) (what a case or an agreement takes)
 *   commandagi stream check <bundle.json> [--rpc URL]   what a bundle shows, checked against the shipped trust lists
 *                                        (and the chain, with an RPC): the facts a contract's seats read
 *   commandagi web search <query> [--kind news|academic|code|social|images|video] [--provider P] [--limit N] [--fan-out N]
 *   commandagi web fetch|similar|crawl <url> [--provider P] [--pages N]
 *   commandagi web answer <question> [--research] [--provider P]
 *   commandagi web providers             web search (docs/search.md): keys from this shell's environment, settings from
 *                                        the user level; prints the answer, every provider named with what it cost
 *   commandagi judge <run folder> [--follow] [--every 30s]
 *                                        the trace judge (./trace-judge.mjs, docs/scripts.md § a run's trace judge):
 *                                        a small model reads the thread's events in windows and appends each error it
 *                                        finds to the run's judge stream, citing the events; agents.traceJudge caps the spend
 *   commandagi secret set <service>.<FIELD> [--account <name>]
 *                                        keep one credential field of an account of a service in this host's secret
 *                                        store (./secrets.mjs), read from standard input, never from the command line:
 *                                        what a host-run source needs (alpaca.KEY_ID …, docs/scripts.md § the host
 *                                        path). The account is `main` unless named; a second account is a second name
 *   commandagi secret list | rm <service>.<FIELD> [--account <name>]
 *                                        the names it holds (never the values); remove one
 *   commandagi code eval <path> [--folder F] [--input name=value]… [--no-ir] [--out FILE]
 *                                        evaluate a code part headless (./code.mjs, docs/code-sandbox.md): a code file, or
 *                                        a document's code nodes / code features, in the sandbox (no network, bounded time
 *                                        and memory); prints each run's op graph and summary as JSON (what the file
 *                                        declared: nothing built, nothing routed); --out writes it
 *   commandagi check <file> [--folder F] [--only CHECK]… [--json | --out FILE] [--no-warnings] [--rule NAME=MM]… [--watch]
 *                                        the checks a design in code declares, offline (./check-cli.mjs, docs/formats.md
 *                                        § design checks): a 3D document's `<check>` elements (interference, clearance,
 *                                        holes, fasteners, edges, symmetry) through the local 3D design service (--only:
 *                                        those checks alone); a circuit's electrical rule check, and for a board its
 *                                        design rule check too; a device definition held to the firmware it names (its
 *                                        firmware.tsx); a change proposal (.task.tsx); `<accept>` and `<permitted>`
 *                                        applied; prints a compact report, each check with its findings grouped by rule
 *                                        (--json: the whole report as JSON, a 3D finding with its world and body-local
 *                                        location and part number; --out writes it to a file); exits 1 while an
 *                                        error stands or a declared check could not run; --watch runs again on a change;
 *                                        a firmware's platformio.ini: its pin tables against its schematic
 *                                        (./firmware-pins.mjs). Requirements (.req.tsx), a system (.system.tsx) and an
 *                                        interface (.interface.tsx) too (./systems.mjs, docs/formats.md § requirements,
 *                                        budgets and interfaces): the trace, the budgets rolled up from the parts' data,
 *                                        each side against the interface
 *   commandagi pins <schematic> --part U1 [--c FILE] [--rust FILE] | pins --ini <platformio.ini> --env E [--c FILE] | pins --hook | pins --install-hook [DIR]
 *                                        a part's pins with their nets; the C/C++ header or Rust module a firmware build
 *                                        includes (docs/eda-authoring.md § a firmware's pins from the schematic)
 *   commandagi diff <file>[@<rev>] [<file>[@<rev>]] [--folder F] [--image FILE.svg]
 *                                        the semantic diff of a design between two versions (./design-diff.mjs,
 *                                        docs/engineering.md § what changed): a 3D document's bodies, mass, volume,
 *                                        size, moved faces and parameters; a circuit's parts, nets, moved pins and
 *                                        copper. A version is a file, or a file at a git revision; one version is
 *                                        compared with the file at HEAD. JSON on standard output, lines on standard error
 *   commandagi release <folder> --rev <rev> [--note TEXT | --note-file F] [--product NAME] [--dry-run] [--timeout S]
 *                                        a hardware release of a product's folder (./release.mjs, docs/formats.md § a
 *                                        hardware release): its files frozen by digest in releases/<rev>/ with every
 *                                        declared check's verdict, its outputs (STEP, drawings, BOMs, Gerbers) and a
 *                                        release note; refused while a check fails or cannot run
 *   commandagi release status <file.release.tsx> [--diff]
 *                                        the folder now against a release: files changed, removed and added since;
 *                                        --diff says what each changed design does. Exit 1 when it is not as released
 *   commandagi trace <folder> [--root R] [--json]
 *                                        the trace matrix of every requirements file under the folder: requirement →
 *                                        design → verification → latest evidence (pass, fail or unknown, with its run);
 *                                        refs may reach anywhere under R (default the current folder); exit 1 unless
 *                                        every requirement is verified
 *   commandagi git status | log | diff | commit | checkpoint | branch | switch | checkout | merge | remote | fetch | pull | push | fork | reclone [--folder F]
 *                                        the repository a folder is in (./git-cli.mjs, docs/namespace.md § git): a folder
 *                                        of this computer by git here, a folder of a cloud home (cloud://home/<uuid>/…)
 *                                        by the platform's folder door with COMMANDAGI_API_KEY; the same operations and
 *                                        answers as the git tab
 *   commandagi kicad footprint|symbol <words | Library:Name>
 *                                        find a footprint or a symbol in KiCad's libraries (./kicad-library.mjs: this
 *                                        computer's install, else the platform's); a ref prints its pads or pins and
 *                                        the element that names it
 *   commandagi kicad copy footprint|symbol <Library:Name> [--into F]
 *                                        copy it into folder F (default the current folder), where a circuit in code
 *                                        reads it: <Library>.pretty/<Name>.kicad_mod with its 3D model's STEP, or the
 *                                        symbol added to <Library>.kicad_sym
 *   commandagi kicad check <board.pcb.tsx | schematic.sch.tsx> [--folder F]
 *                                        KiCad's own DRC (with schematic parity) or ERC on the circuit's KiCad
 *                                        export, each violation with the part, net or copper and its line in the
 *                                        code (./kicad-check.mjs); refused by name without kicad-cli 8 or later;
 *                                        exit 1 while KiCad reports an error
 *   commandagi import kicad <file.kicad_pcb | .kicad_sch | .kicad_pro> [--folder F]
 *                                        the KiCad file (with its same-stem companions) as a circuit in code, written
 *                                        beside it as the editor's import writes it on its first save (kicad_import);
 *                                        prints the files and what the import could not carry
 *
 * The acting account (--by, default) is this host's local account: acct:user:<id> once signed in, else
 * account:<os user> (./account.mjs localAccountOf).
 *
 * One machine is hosted by one process (./service.mjs). The user folder is ~/.commandagi (COMMANDAGI_USER_DIR).
 */
import { filesKey, restoreBuild, saveBuild } from './shared-build.mjs';
import { spawn } from 'node:child_process';
import { openSync, closeSync, existsSync, readFileSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { defaultDirs } from './server.mjs';
import { localAccountOf, registerPrincipals, claimHost, rotateAccountKey, apiOrigin, createAccount } from './account.mjs';
import { readFile } from 'node:fs/promises';
import { startHost, probeHost, stopHost, localPlatformOnHost, syncOnHost } from './service.mjs';
import { platformPackageDir, platformInstalled } from './local-platform.mjs';
import { relay } from './mcp-relay.mjs';
import { heldField, heldAccountField, secretsPath, setSecret, removeSecret, secretNames } from './secrets.mjs';
import { parseNeed, secretName } from '../../domain/world/services.js';
import { threeDServiceDir, threeDInstalled, createThreeDService } from './threed.mjs';
import { vendorThreeD } from './threed-build.mjs';
import { THREED_QUERIES, threeDQuery, THREED_DOCUMENT_COMMANDS, threedDocument } from './threed-cli.mjs';
import { pipeBenchmark, ductStudy } from './flow.mjs';
import { studyCli, feaCli, validateCli, benchCli } from './study-cli.mjs';
import { optimizeCli } from './optimize.mjs';
import { onRunRecord } from './run-records.mjs';
import { workflowCli } from './workflows.mjs';
import { slicerCli } from './slicer-cli.mjs';
import { boardCli, check, exportCli, importCli } from './check-cli.mjs';
import { pinsCli } from './firmware-pins.mjs';
import { electronicsCli } from './electronics.mjs';
import { firmwareCli } from './firmware-writer.mjs';
import { traceCli } from './systems.mjs';
export { boardCli, check };
import { diffCli } from './design-diff.mjs';
import { gitCli, GIT_USAGE } from './git-cli.mjs';
import { taskCli, agentShell } from './task-cli.mjs';
import { signIn, saveToAccount, restoreFromAccount, renameSignIn, deleteFromAccount, takeOverLease, accountSignInsClient, createSignInSync, describeLockHolder, processStart } from './agent-sign-ins.mjs';
import { signInName } from '../../domain/world/agent-clis.js';
import { which } from './drivers/exec.mjs';
import { sitesCli } from './sites.mjs';
import { shareCli } from './share-cli.mjs';
import { mailCli } from './mail.mjs';
import { releaseCli } from './release.mjs';
import { calibrateCli } from './calibrate.mjs';
import { spice } from './spice-cli.mjs';
import { musicCli } from './music-cli.mjs';
import { evaluateCodePart, codeSandboxDir, runCodeHeadless, CODE_FILE } from './code.mjs';
import { kicadSource } from './kicad-library.mjs';
import { kicadCheckCli } from './kicad-check.mjs';
import { cliVersion } from './version.mjs';
import { findKicadItems, kicadLibraryAnswer, parseKicadRef, planKicadCopy, readKicadItem } from '../../domain/world/kicad-refs.js';
import { readableWithin, namedFile, readsFolder } from './paths.mjs';
import { addressOnThisHost } from './mounts.mjs';
import { isAddress, resolveRef } from '../../domain/world/addresses.js';
import { HOST_ID } from '../../domain/world/network.js';
import os from 'node:os';
import { bindEndpoint, endpointsPath, readEndpoints, ENDPOINT_FIELDS } from './endpoints.mjs';
import { addGrant, readGrants, revokeGrant, grantsPath, VERBS, credentialsPath, readCredentials, issueCredential, revokeCredential, trustAccount, forgetAccount, revokeAccountCredential, generateAccountKey, signCredential } from './grants.mjs';
import { updateJsonFile } from './versions.mjs';
import { robotCli } from './robot-import.mjs';
import { robotOpsCli } from './robot-ops.mjs';
import { automationMLCli } from './automationml-import.mjs';
import { threeDXmlCli } from './threedxml-import.mjs';
import { jtCli } from './jt-import.mjs';
import { plcopenCli } from './plcopen-import.mjs';
import { robotProgramCli } from './robot-program.mjs';
import { createKeyInto, listKeys, revokeKey, withdrawRequest, readFor, readInto, readExpires, readResume, readWithKey, withOneUseKey, openInBrowser, PendingAct } from './keys.mjs';
const HELP = `commandagi --version                            the installed version (no account needed)
commandagi daemon start|status|stop|logs|run   host this computer (workbench, files, devices, MCP, platform link)
commandagi mcp [--credential-file F]           stdio MCP relay for a CLI agent (its credential: COMMANDAGI_CREDENTIAL)
commandagi screens add|list|remove            private screens (--size 1920x1080, --browser, --desktop)
commandagi offer [add <folder> [--name N] [--write] | remove <name>]   folders of this computer offered to the account: cloud://home/<account>/<device>/<folder>/
commandagi grant add|list|revoke               standing grants for agents and people
commandagi grant token|forget|register         a principal's host credential (registered with the platform by hash)
commandagi grant rotate|account-key|trust|untrust|sign|revoke-credential   account credentials for agents in the cloud
commandagi keys create|list|revoke|requests withdraw  API keys and service accounts: a key minted straight into a gitignored env file (--into <file>[:<VAR>]), never printed; --with-key <file>[:<VAR>] asks with a key you hold in place of the host's; an act neither reaches waits for the person, collected later with --resume <request>
commandagi agents [list|signin|start|join|leave|tasks|supervise|usage|ask|stop|close|terminal|launch]   your Claude Code, Codex and Gemini CLI as agents
commandagi testplan check|run|history|results  a test plan on one unit of a world, and a serial's history, through the running host (docs/testplans.md)
commandagi rollout check|start|advance|retry|rollback|status|close   a staged firmware rollout through the running host (docs/firmware-updates.md)
commandagi ship quote|validate|buy|track|void|pickup   shipping: quotes (USPS's published prices with no account; USPS, UPS, FedEx, DHL Express, EasyPost with one), labels under a shipping grant (docs/shipping.md)
commandagi unit stop --world W --unit U        stop a unit: each channel the running host holds gets its safing verb, then the agents on it end
commandagi vpn status|exit|up|down|offer-exit  the VPN: this computer's exit, or each agent thread's (docs/vpn.md)
commandagi platform install|start|stop|status the platform's services on this computer (the api worker under workerd)
commandagi sites new|templates|deploy|list|logs|rollback|domains|env|build   a folder as a site: start from a template, build here, upload, previews, rollback, domains (docs/site-hosting.md)
commandagi signin   sign this computer in again by the browser (the only command that writes host.json's account key)
commandagi share embed|list|revoke   an embed share: a site shows your design live in a frame; makes it (id, token, the iframe), lists, ends it (docs/site-hosting.md § embedding your own design)
commandagi mail claim|domains|dns|import   real inboxes: an address on commandagi.email, or the account's own domain set up through its DNS token (docs/mail-domains.md); import an existing mailbox's mail (an mbox or zip file, IMAP, a connected Gmail) into one
commandagi sync [status|now|emptied <folder>|cancel <folder>]  the folders of host.sync: where each stands, a round now, a folder emptied on purpose, a round ended now
commandagi drive status|diff|push|pull <dev|production|url> [<folder>] [--to cloud://home/<account>/<path>] [--key <file>[:<VAR>]]   a folder as working state against a Drive: what is ahead and behind, the changes, and each direction alone (docs/sync.md § working state)
commandagi drive write <dev|production|url> <file or folder> [--to …] [--key …]   write the path into the Drive as it is here, with no diff or merge
commandagi threed install|status|serve         the local 3D design service (the OpenCascade kernel); serve runs it for an SDK
commandagi threed articulate <photo> [--mesh <glb>] [--out <file.3d.tsx>]   a photo to an articulated 3D document: image to 3D (fal), a vision model proposes parts and joints, each joint kept only when its sweep passes
commandagi threed measure|interference|export <file>   build a 3D document and measure it, check it, or write its STEP, IGES, STL or 3MF
commandagi threed observe|sheet|bom <file>     a 3D document's bodies and mass, its drawing sheet, its bill of materials
commandagi robot import <file> [--into DIR]   a robot's URDF, xacro or MJCF as a device definition (devices/<name>/definition.tsx)
commandagi robot program export <world.tsx> --unit U (--run R | --plan P)   a planned motion of a KUKA or ABB arm as KRL (.src, .dat) or RAPID (.mod); robot program read reads one back
commandagi robot drivers|trajectory|finetune|skill|diagnose   list real-robot drivers, inspect/project trajectories, fine-tune policies on collected runs, manage reusable robot skills, and diagnose run failures
commandagi automationml import <file.aml> --kind K [--into DIR]   an AutomationML plant as a world, its links, definitions and geometry; what it does not read named
commandagi 3dxml import <file.3dxml> [--into DIR]              a CATIA, DELMIA or 3DEXPERIENCE 3DXML as an assembly of its meshes; binary representations refused by name
commandagi jt import <file.jt> [--into DIR]                    a JT 9 or 10 file (NX, Teamcenter, Process Simulate) as an assembly of its meshes; JT 8 shapes, B-Rep and PMI refused by name
commandagi plcopen import <file.xml> [--into DIR]              a PLCopen XML project's POUs as .st files; ladder, function block and chart bodies refused by name
commandagi plcopen export <file.st|dir>... --to F [--base B]    .st files as PLCopen XML; on a base file only the POUs the text names change
commandagi flow benchmark pipe | solve <study.json>   CFD on this computer (OpenFOAM in a container), judged by its credibility checks
commandagi optimize <file.optimize.tsx> [--api URL]   an optimization of generated media (docs/optimization.md): a model agent's candidates, evaluated, revised and selected by the file's rule, as a run beside it
commandagi optimize replay <run folder>       a recorded optimization's selection and measured evaluations derived again; no model is called
commandagi sim replay <run folder> [--live]   a simulated run of a design stepped again with its recorded decisions (--live: its model deciders asked again), a new run beside it, and the compare of its society aggregates
commandagi sim forecast <name>.3d.tsx [--horizon 3d] [--set <station>.<field>=<value>]…   a factory (a flow system) run ahead by the one engine: its sizing, then series of throughput, work in process and the bottleneck; --set tries an edited copy and leaves the file
commandagi sim cell <name>.3d.tsx <station> [--record]   a factory station's cell (its cell.design) run a level below in an engine of its own: the cycle time, failures and energy it measured, and the station's change that writes them (--record: the cell's run too)
commandagi study check|run|results <file>      a study (<name>.study.tsx): what it lacks, its sweep (runs beside it), its verdict
commandagi calibrate show|rezero <file> [--folder F]  a unit's calibration (<name>.calibration.tsx): its joints' zeros and gains, its cameras; a re-zero, recorded as its event
commandagi calibrate camera <world.tsx> --camera <uid>   a camera's intrinsics, lens distortion and pose against the scene's arm, from a simulated run beside the world, with its residual
commandagi workflow run <file.flow.tsx> --reality physical|simulation [--thread <address>]   a workflow (<name>.flow.tsx) as a run beside it: each step, what its expects observed, a surprise; --thread reaches that thread through the running host (docs/workflows.md)
commandagi study new <part> --kind flow --inlet -x --outlet +x   a flow study of a part, and its surfaces as STL from the 3D kernel
commandagi engineer <proposal.json> --out <folder> [--board <file.pcb.tsx>]   a product's mechanical body: a model agent writes <Stem>.3d.tsx, every gate (fit, motion, access, strength, print, price) checks it; engineering.json beside it
commandagi fea install|status                  the local fea kernel (Gmsh and CalculiX in a container) that solves studies
commandagi slicer install|status|slice <file>  the local slicer (PrusaSlicer in a container): G-code for a device's printer, offline
commandagi validate <folder> [--draft] [--run] [--revise]   the validation planner: which studies a design needs; draft, run, revise
commandagi bench gripper <folder> [--done T] | --thread R | run --agent A [--runs N]   the gripper benchmark's score of one attempt's folder, of a thread (its folder and its done event), or of N threads the harness starts on the host
commandagi bench factory [<task> …] [--policy scripted | agent:<route> | plan:<file>] [--seeds 1,2,3] [--out DIR] [--shots]   the G1's factory tasks stepped by MuJoCo and judged (docs/engineering.md § factory tasks)
commandagi web search|fetch|crawl|answer|providers   web search through many providers (each result names who returned it)
commandagi judge <run folder> [--follow]       the trace judge: a small model finds errors in a thread's events and records each, citing them (docs/scripts.md)
commandagi code eval <path> [--input k=v]…     evaluate a code part headless (its op graph and summary, as JSON)
commandagi check <file> [<file>…] [--only C] [--json|--out F] [--watch]   the checks a 3D document, a circuit, requirements, a system, an interface or a change proposal (.task.tsx) declares, a world's units held to their definitions, a slicing setup run dry (.slice.tsx), a firmware's pins against its schematic (platformio.ini), or a definition against its firmware, offline; a compact report each (--json: all of it, an array for several files); exit 1 on a problem
commandagi pins <schematic> --part U1 [--c F] [--rust F] | pins --hook | pins --install-hook [DIR]   a part's pins with their nets; the C header or Rust module a firmware build includes; the PlatformIO hook's path; the shim (cagi_pins.py) a project commits
commandagi diff <file>[@<rev>] [<file>[@<rev>]]   what changed in a design between two versions: bodies, mass, faces; parts, nets, copper; a flow's steps, parameters and roll-up; budgets, requirements, sides; --image FILE.svg draws a 3D diff
commandagi task update <id | address> [--status S] [--priority P] [--title T] [--folder F]   one task_update on this host as COMMANDAGI_CREDENTIAL's principal; an id of several files is refused with every address
commandagi task propose --title T <file> <edited copy>… | approve|decline <proposal.task.tsx>   a change proposal, offline: propose it (and check it); approve it as the person here, typed at a terminal of their own (never from an agent's shell or key; each copy over its file while it is its base)
commandagi release <folder> --rev <rev> [--dry-run] | status <file.release.tsx>   freeze a product's files, check verdicts and outputs (--dry-run: check and list, write nothing); or compare with now
commandagi spice <circuit> [--kind dc|ac|transient]   a circuit's analysis (the MCP tool sch_analyze), offline, as JSON
commandagi music render <song> [--out f.wav] | describe <song> | analyze <sound|song> | compare <target> <attempt>   a song in code as sound, and sound as numbers (the MCP tools music_*), offline
commandagi trace <folder> [--root R] [--json]  requirement → design → verification → latest evidence; exit 1 unless every requirement is verified
commandagi kicad footprint|symbol|copy …       find a KiCad footprint or symbol; copy it beside a circuit
commandagi kicad check <board | schematic>     KiCad's own DRC or ERC on the export, each finding at its line in the code
commandagi export kicad <board> [--out DIR]    the board as a KiCad project: .kicad_pcb, .kicad_sch, .kicad_pro, fp-lib-table (pcb_export_kicad)
commandagi import kicad <file.kicad_pcb>       a KiCad file as a circuit in code beside it: .sch.tsx, .pcb.tsx, libraries (kicad_import)
commandagi layout|route <board> [--out BOARD] [--<option> V]…   place and route the board here (pcb_layout, pcb_route_nets), written into its code (or the board file --out names, beside it); <board> --help lists the options
commandagi fabricate <board> [--out DIR]       Gerbers, drill, BOM and positions (<stem>-*) beside the board (pcb_fabricate)
commandagi electronics design <proposal.json> --out DIR [--envelope E.json] | part | parts | lcsc | gate | finish   a product's custom PCB from its proposal: a model agent designs the circuit, the gates and KiCad hold it, the board and its fabrication set (docs/eda-engineer.md)
commandagi firmware prepare|gate|design <board folder>   a finished board's MicroPython firmware, written by a model agent against the board's pin map and held by MicroPython's compiler, the pin map and a stop check (docs/firmware-engineer.md)
commandagi stream verify|prove|check           a stream's seals, a proof of a window of it, and what a proof shows
commandagi secret set|list|rm <service>.<FIELD> [--account <name>]   this host's service accounts for the sources it reads (the value from standard input)
commandagi git status|log|diff|commit|checkpoint|branch|switch|checkout|merge|remote|fetch|pull|push|fork|reclone [--folder F]   a folder's repository: here by git, or a cloud home's by the platform`;
const print = v => process.stdout.write(JSON.stringify(v, null, 2) + '\n');
const flag = (argv, name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const flags = (argv, name) => argv.flatMap((a, i) => a === `--${name}` && argv[i + 1] !== undefined ? [argv[i + 1]] : []);
const userDir = () => defaultDirs().user;
/**
 * An address for what an owner names on the command line: an address as it is, or a path on this computer (relative
 * to the current folder) as the address this host's drives give it. A world's folder names its world.tsx.
 */
function addressArg(value, { world = false } = {}) {
    if (typeof value !== 'string' || !value)
        throw Error(world ? '--world names a world: its world.tsx (or its folder), as an address or a path' : '--folder names a folder: an address or a path');
    if (isAddress(value))
        return resolveRef(value, value);
    const d = defaultDirs();
    let abs = path.resolve(value);
    if (world && existsSync(path.join(abs, 'world.tsx')))
        abs = path.join(abs, 'world.tsx');
    return addressOnThisHost(abs, { user: d.user, home: os.homedir(), global: d.global, examples: fileURLToPath(new URL('../../../working/home+user-commandagi+examples', import.meta.url)) });
}
const logPath = () => path.join(userDir(), 'daemon.log');
/** 8h, 30m, 2d, 5y → an ISO time that far from now. */
export function expiresIn(span, now = Date.now()) {
    const m = /^(\d+)(m|h|d|y)$/.exec(span ?? '');
    if (!m)
        throw Error(`--for takes a span like 30m, 8h, 2d or 5y, not ${span}`);
    return new Date(now + Number(m[1]) * { m: 60000, h: 3600000, d: 86400000, y: 365 * 86400000 }[m[2]]).toISOString();
}
async function daemon(argv) {
    const [cmd = 'status'] = argv;
    switch (cmd) {
        case 'status': {
            const found = await probeHost(userDir());
            return print(found ? { hosting: true, ...found.state } : { hosting: false });
        }
        case 'start': {
            const found = await probeHost(userDir());
            if (found)
                return print({ hosting: true, alreadyRunning: true, ...found.state });
            const log = logPath();
            mkdirSync(path.dirname(log), { recursive: true });
            const fd = openSync(log, 'a');
            // This same program in `run` mode, detached into its own session so closing the terminal never stops hosting.
            const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'daemon', 'run', ...argv.slice(1)], { detached: true, stdio: ['ignore', fd, fd], env: process.env });
            child.unref();
            closeSync(fd);
            const deadline = Date.now() + 30000;
            while (Date.now() < deadline) {
                const up = await probeHost(userDir());
                if (up)
                    return print({ hosting: true, started: true, log, ...up.state });
                if (child.exitCode !== null)
                    break;
                await new Promise(r => setTimeout(r, 300));
            }
            throw Error(`the host did not come up — see ${log}`);
        }
        case 'run': {
            const port = flag(argv, 'port') === undefined ? Number(process.env.PORT ?? 4173) : Number(flag(argv, 'port'));
            if (!Number.isInteger(port) || port < 0 || port > 65535)
                throw Error('invalid --port');
            const host = await startHost({ owner: 'daemon', port, platform: argv.includes('--no-platform') ? false : { name: flag(argv, 'name'), monetize: argv.includes('--monetize') } });
            console.log(`[host] ${new Date().toISOString()} commandagi ${host.url} (pid ${process.pid}) platform=${host.platform().platform}${host.platform().platformReason ? ` (${host.platform().platformReason})` : ''}`);
            for (const sig of ['SIGINT', 'SIGTERM'])
                process.on(sig, () => void host.close().then(() => process.exit(0)));
            return;
        }
        case 'stop': {
            const found = await probeHost(userDir());
            if (!found)
                return print({ hosting: false });
            if (found.record.owner === 'desktop')
                throw Error('this machine is hosted by the CommandAGI desktop app — quit it from the app');
            await stopHost(userDir());
            return print({ hosting: false, stopped: true });
        }
        case 'logs': {
            const log = logPath();
            process.stdout.write(existsSync(log) ? readFileSync(log, 'utf8').split('\n').slice(-200).join('\n') : '');
            return;
        }
        default:
            throw Error(`unknown daemon command: ${cmd} (start | status | stop | logs | run)`);
    }
}
/** The account acting: --by, else this host's local account (acct:user:<id> once signed in, else account:<os user>). */
const owner = async argv => flag(argv, 'by') ?? localAccountOf({ userDir: userDir() });
/**
 * Register this host's principals with the platform by hash (account.mjs registerPrincipals), after a credential is
 * issued, rotated or forgotten, so they cross the relay as themselves and a rotated or forgotten one stops crossing at
 * once. Signed out, nothing is sent; the host registers them when it starts signed in (and before one crosses).
 */
async function registered() {
    const dir = process.env.COMMANDAGI_CONFIG_DIR || userDir();
    const saved = await readFile(path.join(dir, 'host.json'), 'utf8').then(JSON.parse, () => ({}));
    const apiKey = process.env.COMMANDAGI_API_KEY || saved.apiKey;
    if (!apiKey)
        return 'not signed in: registered with the platform when this host starts signed in';
    try {
        return (await registerPrincipals({ api: apiOrigin(process.env, saved), apiKey, hostId: saved.hostId, account: saved.account, credentialsFile: credentialsPath(userDir()) })).registered;
    }
    catch (e) {
        return `not registered now (${e.message}); the host registers them when it starts signed in`;
    }
}
const SHOWN_ONCE = 'shown once: this host keeps only its hash. give it to the agent as COMMANDAGI_CREDENTIAL (commandagi mcp sends it) or as the bearer of POST /control/<tool>';
async function grant(argv) {
    const [cmd = 'list'] = argv, file = grantsPath(userDir()), creds = credentialsPath(userDir());
    if (cmd === 'list') {
        const c = await readCredentials(creds);
        return print({ grants: await readGrants(file), credentials: c.principals.map(({ hash: _h, ...p }) => p), accounts: c.accounts });
    }
    if (cmd === 'token') {
        const principal = flag(argv, 'principal');
        const credential = await issueCredential(creds, { principal, issuedBy: await owner(argv) });
        return print({ principal, credential, note: SHOWN_ONCE, registered: await registered() });
    }
    if (cmd === 'forget') {
        const forgotten = await revokeCredential(creds, flag(argv, 'principal'));
        return print({ forgotten, registered: await registered() });
    }
    if (cmd === 'register')
        return print({ registered: await registered() });
    if (cmd === 'claim') {
        const dir = process.env.COMMANDAGI_CONFIG_DIR || userDir();
        const saved = await readFile(path.join(dir, 'host.json'), 'utf8').then(JSON.parse, () => ({}));
        return print({ hostId: saved.hostId, ...await claimHost({ api: apiOrigin(process.env, saved), apiKey: process.env.COMMANDAGI_API_KEY || saved.apiKey, hostId: saved.hostId }), registered: await registered() });
    }
    if (cmd === 'rotate') {
        const dir = process.env.COMMANDAGI_CONFIG_DIR || userDir();
        const saved = await readFile(path.join(dir, 'host.json'), 'utf8').then(JSON.parse, () => ({}));
        return print(await rotateAccountKey({ api: apiOrigin(process.env, saved), apiKey: process.env.COMMANDAGI_API_KEY || saved.apiKey, account: flag(argv, 'account') ?? saved.account ?? 'me' }));
    }
    if (cmd === 'revoke-credential') {
        const credential = flag(argv, 'credential');
        if (!credential)
            throw Error('commandagi grant revoke-credential --credential <cagc.…>');
        return print({ revoked: await revokeAccountCredential(creds, credential) });
    }
    if (cmd === 'account-key') {
        const account = flag(argv, 'account') ?? await owner(argv), key = generateAccountKey();
        await trustAccount(creds, { account, publicKey: key.publicKey });
        return print({ account, publicKey: key.publicKey, privateKey: key.privateKey, note: 'the public key is trusted here; keep the private key in the account\'s secret store (it signs its agents\' credentials) — shown once, never saved by this host' });
    }
    if (cmd === 'trust')
        return print(await trustAccount(creds, { account: flag(argv, 'account'), publicKey: flag(argv, 'key') }));
    if (cmd === 'untrust')
        return print({ forgotten: await forgetAccount(creds, flag(argv, 'account')) });
    if (cmd === 'sign') {
        const keyFile = flag(argv, 'key-file');
        if (!keyFile)
            throw Error('commandagi grant sign --principal P --key-file <account private key PEM> [--account A] [--for 1h] [--host ID]');
        const expires = expiresIn(flag(argv, 'for') ?? '1h');
        const credential = signCredential({ principal: flag(argv, 'principal'), account: flag(argv, 'account') ?? await owner(argv), expires, audience: flag(argv, 'host') }, readFileSync(keyFile, 'utf8'));
        return print({ credential, expires });
    }
    if (cmd === 'endpoint') {
        const config = Object.fromEntries(ENDPOINT_FIELDS.filter(k => flag(argv, k) !== undefined).map(k => [k, k === 'port' && /^\d+$/.test(flag(argv, k)) ? Number(flag(argv, k)) : flag(argv, k)]));
        if (!Object.keys(config).length)
            return print({ endpoints: (await readEndpoints(endpointsPath(userDir()))).map(b => ({ ...b, identity: b.identity ?? 'unchecked' })) });
        if (!flag(argv, 'unit') || !flag(argv, 'channel'))
            throw Error(`commandagi grant endpoint --world W --unit U --channel C --${ENDPOINT_FIELDS.join('|--')} V`);
        const person = `person:${os.userInfo().username.replace(/[^A-Za-z0-9._@-]/g, '') || 'local'}`;
        return print(await bindEndpoint(endpointsPath(userDir()), { world: addressArg(flag(argv, 'world'), { world: true }), unit: flag(argv, 'unit'), channel: flag(argv, 'channel'), config, unchecked: '`commandagi grant endpoint` reads no device', by: person }));
    }
    if (cmd === 'revoke') {
        if (!argv[1])
            throw Error('commandagi grant revoke <id>');
        return print({ revoked: await revokeGrant(file, argv[1], { by: await owner(argv) }) });
    }
    if (cmd === 'add') {
        const verbs = flags(argv, 'verb');
        for (const v of verbs)
            if (!VERBS.includes(v))
                throw Error(`--verb takes ${VERBS.join(', ')} (stop is always allowed)`);
        const span = flag(argv, 'for');
        const files = flags(argv, 'file'), code = flags(argv, 'code'), apps = flags(argv, 'outreach'), venues = flags(argv, 'market'), carriers = flags(argv, 'ship'), perDay = flag(argv, 'per-day');
        const num = k => { const v = flag(argv, k); return v === undefined ? undefined : Number(v); };
        const byFolder = files.length || code.length || apps.length || venues.length || carriers.length;
        const g = await addGrant(file, { principal: flag(argv, 'principal'), grantedBy: await owner(argv), world: byFolder ? undefined : addressArg(flag(argv, 'world'), { world: true }), units: flags(argv, 'unit'), channels: flags(argv, 'channel'), verbs, secrets: flags(argv, 'secret'), folder: byFolder ? addressArg(flag(argv, 'folder') ?? process.cwd()) : undefined, files, code, apps, venues, symbols: flags(argv, 'symbol'), maxQty: num('max-qty'), maxNotional: num('max-notional'), carriers, maxCost: num('max-cost'), currency: flag(argv, 'currency'), perDay: perDay ? Number(perDay) : undefined, expires: span ? expiresIn(span) : flag(argv, 'expires'), note: flag(argv, 'note'), thread: flag(argv, 'thread') });
        return print(g.credential ? { ...g, note: SHOWN_ONCE, registered: await registered() } : g);
    }
    throw Error(`unknown grant command: ${cmd} (add | list | revoke | endpoint | token | forget | register | rotate | account-key | trust | untrust | sign | revoke-credential)`);
}
/**
 * `commandagi signin`: sign this machine in again by the browser (the account's own OAuth sign-in, PKCE over a
 * loopback port). It is the only command that writes host.json's account key. It waits for the browser's answer.
 */
async function signinCli(_argv, { err = process.stderr, waitMs = 5 * 60_000 } = {}) {
    const account = createAccount({ userDir: userDir() });
    const { authorizeUrl } = await account.beginSignIn();
    err.write(`commandagi: sign in as yourself in the browser:\n  ${authorizeUrl}\n`);
    openInBrowser(authorizeUrl);
    const until = Date.now() + waitMs;
    while (Date.now() < until) {
        await new Promise(r => setTimeout(r, 1000));
        const s = await account.status({ fresh: true });
        if (s.state === 'linked')
            return print({ state: 'linked', account: s.account.id });
    }
    throw Error('no sign-in in 5 minutes: nothing was changed');
}
/**
 * `commandagi keys`: a key minted straight into an ignored env file (./keys.mjs). A key act the person must approve
 * ends the command at once (exit code 75, EX_TEMPFAIL: try again later) with the request; standard error says where
 * the person answers (the page holds no secret) and the command that collects it.
 */
async function keysCli(argv, { write = print, err = process.stderr } = {}) {
    const [cmd = 'list', ...rest] = argv;
    const c = await createAccount({ userDir: userDir() }).credential();
    const withKey = flag(rest, 'with-key');
    const platform = { api: c.api, apiKey: c.apiKey, ...(withKey ? await readWithKey(withKey) : {}) };
    const stepUp = !argv.includes('--no-step-up');
    const resume = readResume(flag(rest, 'resume'));
    const answer = (out, again) => {
        if (out.state === 'pending') {
            process.exitCode = 75;
            err.write(`commandagi: ${withKey ? `the key in ${withKey}` : 'the host\'s key'} does not reach this act, so the person was asked; nothing waits.${out.approveAt ? ` They approve it from any device (their notifications, or ${out.approveAt}).` : ''} Once approved, collect it with:\n  ${again(out.request)}\n`);
        }
        return write(out);
    };
    const quoted = v => (/^[\w@%+=:,./-]+$/.test(v) ? v : `'${v.replace(/'/g, "'\\''")}'`);
    const withKeyArg = withKey ? ` --with-key ${quoted(withKey)}` : '';
    if (cmd === 'create') {
        const into = readInto(flag(rest, 'into'));
        const list = name => (flag(rest, name) ?? '').split(',').map(x => x.trim()).filter(Boolean);
        const out = resume
            ? await createKeyInto(platform, { into, resume })
            : await createKeyInto(platform, { for: readFor(flag(rest, 'for') ?? 'me'), serviceAccount: flag(rest, 'service-account'), role: flag(rest, 'role'), scopes: list('scope'), required: list('require'), expiresAt: readExpires(flag(rest, 'expires')), drivePaths: list('drive-path'), name: flag(rest, 'name'), into, stepUp });
        return answer(out, id => `commandagi keys create --resume ${id} --into ${quoted(flag(rest, 'into'))}${withKeyArg}`);
    }
    if (cmd === 'list')
        return write(await listKeys(platform, { for: readFor(flag(rest, 'for') ?? 'me'), serviceAccount: flag(rest, 'service-account') }));
    if (cmd === 'revoke')
        return answer(await revokeKey(platform, rest.find((a, i) => !a.startsWith('--') && !['--resume', '--with-key'].includes(rest[i - 1])), { stepUp, resume }), id => `commandagi keys revoke --resume ${id}${withKeyArg}`);
    if (cmd === 'requests') {
        const [sub, id] = rest.filter((a, i) => !a.startsWith('--') && !['--resume', '--with-key'].includes(rest[i - 1]));
        if (sub !== 'withdraw')
            throw Error('commandagi keys requests withdraw <request> [--with-key <file>[:<VAR>]]');
        return write(await withdrawRequest(platform, id));
    }
    throw Error(`unknown keys command: ${cmd} (create | list | revoke | requests withdraw)`);
}
/**
 * The local 3D design service. `install` runs its own npm install (the service folder keeps its own lockfile, as the
 * image did) and, in a checkout, its prepare step: the npm package ships the service built with its engine. `status` says
 * whether the host can start it. `serve` runs it here until it is stopped, for a caller that is not this host.
 */
async function threed(argv) {
    const [cmd = 'status'] = argv, root = fileURLToPath(new URL('../../../', import.meta.url)), dir = threeDServiceDir(root);
    if (cmd === 'status')
        return print({ dir, installed: threeDInstalled(dir), ...createThreeDService({ root }).describe() });
    if (cmd === 'serve')
        return serveThreeD(argv.slice(1), root);
    if (cmd === 'articulate')
        return (await import('./articulate.mjs')).articulateCli(argv.slice(1), { root, userDir: userDir(), write: print });
    if (THREED_DOCUMENT_COMMANDS.includes(cmd))
        return threedDocument(cmd, argv, { root, userDir: userDir(), write: print });
    if (THREED_QUERIES.includes(cmd)) {
        const file = argv[1];
        if (!file || file.startsWith('--'))
            throw Error(`commandagi threed ${cmd} <file> (a 3D document: .3d.tsx, .3d.py or .3d.rs)`);
        // One file's answer: a second path is refused by name, never dropped (as `check` checks every file it is given).
        const named = argv.filter((a, i) => i > 0 && !a.startsWith('--') && !argv[i - 1].startsWith('--'));
        if (named.length > 1)
            throw Error(`threed ${cmd} takes one file: ${named.length} are named (${named.join(', ')}); run it once for each`);
        const list = name => { const v = flag(argv, name); return v === undefined ? undefined : v.split(',').map(s => s.trim()).filter(Boolean); };
        const args = {};
        if (flag(argv, 'measures') !== undefined)
            args.measures = JSON.parse(flag(argv, 'measures'));
        if (flag(argv, 'clearance') !== undefined)
            args.clearance = Number(flag(argv, 'clearance'));
        if (list('bodies'))
            args.bodies = list('bodies');
        if (flag(argv, 'format') !== undefined)
            args.format = flag(argv, 'format');
        // A quad mesh's mode and size (@commandagi/3d-core/quad-export): Gmsh in the fea kernel makes it from the STEP.
        if (flag(argv, 'quad-mode') !== undefined)
            args.quadMode = flag(argv, 'quad-mode');
        for (const [name, key] of [['edge-size', 'edgeSize'], ['density', 'density']])
            if (flag(argv, name) !== undefined)
                args[key] = Number(flag(argv, name));
        // The folder the run reads: --folder, else the file's repository (paths.mjs readsFolder).
        const answer = await threeDQuery({ root, query: cmd, file, folder: path.resolve(flag(argv, 'folder') ?? readsFolder(file)), args, out: flag(argv, 'out') });
        print(answer);
        if (answer.error)
            process.exitCode = 1;
        return answer;
    }
    if (cmd !== 'install')
        throw Error(`unknown threed command: ${cmd} (install | status | serve | ${[...THREED_QUERIES, ...THREED_DOCUMENT_COMMANDS].join(' | ')})`);
    if (!existsSync(path.join(dir, 'package.json')))
        throw Error(`no 3D design service in this installation (${dir})`);
    // Its own lines go to standard error: standard output is this command's one JSON answer.
    const run = (command, args) => new Promise((resolve, reject) => spawn(command, args, { cwd: dir, stdio: ['ignore', process.stderr, process.stderr], env: { ...process.env, REPO_ROOT: root } }).on('exit', code => code === 0 ? resolve() : reject(Error(`${command} ${args.join(' ')} exited ${code}`))).on('error', reject));
    // `--allow-remote=root`: OCCT's WebAssembly (occt-wasm) is a tarball URL in the service's own package.json. npm 12
    // refuses every URL dependency by default (EALLOWREMOTE); `root` allows only those the service's package.json names.
    // npm 10 and 11 install URLs anyway and read the flag without a word.
    // The dependencies are the same for every worktree of one lockfile: a copy kept from the first install replaces the
    // npm install (docs/agent-clis.md § a task worktree's bundle and 3D service). The prepare step vendors this commit's
    // sources, so it always runs.
    const modules = path.join(dir, 'node_modules'), key = filesKey([path.join(dir, 'package.json'), path.join(dir, 'package-lock.json')], [`node ${process.versions.node.split('.')[0]}`, process.platform, process.arch]);
    const reused = !threeDInstalled(dir) && await restoreBuild('threed-modules', key, modules);
    if (!reused) {
        await run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--allow-remote=root', '--omit=dev', '--no-audit', '--no-fund']);
        if (existsSync(path.join(modules, 'occt-wasm', 'package.json')))
            await saveBuild('threed-modules', key, modules).catch(() => { });
    }
    // The source build the vendored engine is made from, so the local service can say when it runs older source than
    // the checkout (./threed-build.mjs: `+stale-vendor`).
    const build = existsSync(path.join(dir, 'scripts', 'prepare.mjs')) ? await vendorThreeD(root, dir) : null;
    return print({ dir, installed: threeDInstalled(dir), ...(build ? { build } : {}), ...(reused ? { reused: key } : {}) });
}
/**
 * `commandagi sync` (./sync-runner.mjs, docs/sync.md § the runner): `status` (the default) prints each pair of
 * host.sync with where it stands and the rounds' reports; `now [<folder>]` runs a round and prints its reports;
 * `emptied <folder>` says a person emptied that folder on purpose, so its next round removes the files at the other
 * copy (otherwise an empty folder reads as a drive that is not there); `cancel <folder>` ends the round of that folder's
 * pair that runs now (a drive that stopped answering), and its next round starts fresh. A folder is its address or its
 * path here.
 */
async function syncCli(argv) {
    const [cmd = 'status', folder] = argv;
    if (!['status', 'now', 'emptied', 'cancel'].includes(cmd))
        throw Error(`unknown sync command: ${cmd} (status | now [<folder>] | emptied <folder> | cancel <folder>)`);
    if (cmd === 'emptied' && !folder)
        throw Error('commandagi sync emptied <folder>: the folder a person emptied on purpose');
    if (cmd === 'cancel' && !folder)
        throw Error('commandagi sync cancel <folder>: the folder whose round to end');
    return print(await syncOnHost(cmd, folder ? addressArg(folder) : null, userDir()));
}
/**
 * The local platform (./local-platform.mjs). `install` gives its package its one dependency (npm, in its own folder,
 * when no workspace install did) and, in a checkout, builds it (the bundle, the binding options, a migrated empty
 * database; wrangler runs here only). `start`, `stop` and `status` ask the running host, which owns the platform.
 */
async function platformCli(argv) {
    const [cmd = 'status'] = argv, root = fileURLToPath(new URL('../../../', import.meta.url)), dir = platformPackageDir(root);
    if (cmd === 'status') {
        const found = await probeHost(userDir());
        return print(found ? found.state.localPlatform : { installed: platformInstalled(dir), state: 'off', reason: 'nothing is hosting this machine — run `commandagi daemon start`' });
    }
    if (cmd === 'start' || cmd === 'stop')
        return print(await localPlatformOnHost(cmd, userDir()));
    if (cmd !== 'install')
        throw Error(`unknown platform command: ${cmd} (install | start | stop | status)`);
    if (!existsSync(path.join(dir, 'package.json')))
        throw Error(`no local platform in this installation (${dir})`);
    // Its own lines go to standard error: standard output is this command's one JSON answer.
    const run = (command, args) => new Promise((resolve, reject) => spawn(command, args, { cwd: dir, stdio: ['ignore', process.stderr, process.stderr] }).on('exit', code => code === 0 ? resolve() : reject(Error(`${command} ${args.join(' ')} exited ${code}`))).on('error', reject));
    if (!existsSync(path.join(dir, 'node_modules', 'miniflare', 'package.json')))
        await run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--omit=dev', '--no-audit', '--no-fund']);
    if (existsSync(path.join(root, 'deployments', 'platform', 'cloudflare', 'api-worker', 'wrangler.toml')))
        await run(process.execPath, ['build.mjs']);
    return print({ dir, installed: platformInstalled(dir) });
}
/**
 * `commandagi threed serve [--port N] [--with-parent]`: the 3D design service on 127.0.0.1, until it is stopped. Its
 * bearer is COMMANDAGI_THREED_TOKEN of this command's environment (never an argument: a process list shows those). It
 * prints `{ url }` when the kernel answers; the service's own lines go to standard error. `--with-parent` stops it when
 * standard input closes, so one a program started never outlives that program.
 */
async function serveThreeD(argv, root) {
    const token = process.env.COMMANDAGI_THREED_TOKEN;
    if (!token)
        throw Error('set COMMANDAGI_THREED_TOKEN: the bearer every call to the service must carry (a long random text of your own)');
    const port = flag(argv, 'port') === undefined ? 8091 : Number(flag(argv, 'port'));
    if (!Number.isInteger(port) || port < 0 || port > 65535)
        throw Error(`--port takes a port number (0: a free one), not ${flag(argv, 'port')}`);
    const { COMMANDAGI_THREED_URL: _elsewhere, ...env } = process.env;
    const service = createThreeDService({ root, env, port, token, output: process.stderr });
    const stop = () => service.close();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    if (argv.includes('--with-parent'))
        process.stdin.on('end', stop).on('close', stop).resume();
    const { url } = await service.ensure();
    process.stdout.write(JSON.stringify({ url }) + '\n');
    await service.exited();
    process.stdin.destroy();
}
/** `name=value` → [name, value], the value read as JSON when it is JSON (40, true, "text", [1,2]) and as text otherwise. */
export function parseInput(pair) {
    const i = String(pair).indexOf('=');
    if (i <= 0)
        throw Error(`--input takes name=value, not ${pair}`);
    const raw = pair.slice(i + 1);
    try {
        return [pair.slice(0, i), JSON.parse(raw)];
    }
    catch {
        return [pair.slice(0, i), raw];
    }
}
/**
 * `commandagi code eval <path>`: a code part evaluated headless. What it imports is read relative to the file, never
 * above the folder the run reads (--folder, else the file's repository: paths.mjs readsFolder).
 */
export async function code(argv, write = print) {
    const [cmd, target] = argv;
    if (cmd !== 'eval' || !target)
        throw Error('commandagi code eval <code file> [--folder F] [--input name=value]… [--no-ir] [--out FILE]');
    const { base, rel } = namedFile(target, flag(argv, 'folder'));
    const read = async r => readFileSync(await readableWithin(base, r), 'utf8');
    // A video's media files are read as bytes, for the probe (code.mjs hydrateMedia): their own length and size.
    const readBytes = async r => readFileSync(await readableWithin(base, r));
    const result = await evaluateCodePart({ rel, inputs: Object.fromEntries(flags(argv, 'input').map(parseInput)), read, readBytes, folder: base, ir: !argv.includes('--no-ir') });
    const out = flag(argv, 'out');
    if (out)
        writeFileSync(path.resolve(out), JSON.stringify(result, null, 2) + '\n');
    write(result);
    if (result.runs.some(r => r.error))
        process.exitCode = 1;
    return result;
}
/**
 * `commandagi kicad …`: KiCad's standard libraries (./kicad-library.mjs: this computer's install, else the platform's
 * shipped libraries). A copy is the person's own act at their terminal: it writes KiCad's files into the folder they
 * name, and replaces no file that differs. `commandagi kicad check <circuit>` is KiCad's own DRC or ERC on the circuit
 * (./kicad-check.mjs).
 */
export async function kicad(argv, write = print, source = kicadSource({ platform: () => createAccount({ userDir: userDir() }).credential() })) {
    if (argv[0] === 'check')
        return kicadCheckCli(argv.slice(1), write);
    const usage = 'commandagi kicad footprint|symbol <words | Library:Name>\ncommandagi kicad copy footprint|symbol <Library:Name> [--into F]\ncommandagi kicad check <board.pcb.tsx | schematic.sch.tsx> [--folder F]';
    const words = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--into' && argv[i - 1] !== '--limit');
    const copy = words[0] === 'copy', kind = words[copy ? 1 : 0], rest = words.slice(copy ? 2 : 1);
    if ((kind !== 'footprint' && kind !== 'symbol') || !rest.length)
        throw Error(usage);
    const one = rest.length === 1 && /^[^:\s]+:[^:\s]+$/.test(rest[0]);
    if (!copy) {
        // A whole ref that names an item prints it; anything else is a search.
        if (one) {
            try {
                return write(await kicadLibraryAnswer({ kind, ref: rest[0] }, source));
            }
            catch (e) {
                if (!/has no (footprint|symbol) /.test(e.message))
                    throw e;
            }
        }
        return write(await findKicadItems({ kind, query: rest.join(' '), limit: Number(flag(argv, 'limit') ?? 30) }, source));
    }
    if (!one)
        throw Error(usage);
    const into = path.resolve(flag(argv, 'into') ?? process.cwd());
    const at = rel => path.join(into, ...rel.split('/'));
    const current = rel => (existsSync(at(rel)) ? new Uint8Array(readFileSync(at(rel))) : null);
    const existing = kind === 'symbol' ? current(`${parseKicadRef(rest[0], 'symbol').library}.kicad_sym`) : null;
    const item = await readKicadItem(kind, rest[0], source, existing && Buffer.from(existing).toString('utf8'));
    const plan = await planKicadCopy(item, current).catch(e => { throw e.path ? Error(e.message.replace(e.path, at(e.path))) : e; });
    for (const [rel, bytes] of plan.write) {
        mkdirSync(path.dirname(at(rel)), { recursive: true });
        writeFileSync(at(rel), bytes);
    }
    const { files: _files, ...facts } = item;
    return write({ ...facts, written: plan.write.map(([rel]) => at(rel)), ...(plan.kept.length ? { kept: plan.kept.map(at) } : {}) });
}
/**
 * A routed agent's key for `agents launch`, read where this computer keeps a service account (`<service>.<FIELD>`): the
 * secret store, else this process's environment. It goes into the CLI child's environment only.
 */
async function agentRouteKey(need, account, dir, env) {
    const field = String(need).split('.')[1];
    const key = account
        ? await heldAccountField(secretsPath(dir), account, field, env)
        : await heldField(secretsPath(dir), need, env);
    const name = account ? account.split('/').at(-1) : null;
    if (!key) throw Error(`this computer holds no ${need}${account ? ` in the account ${account}` : ''}: run \`commandagi secret set ${need}${name ? ` --account ${name}` : ''}\` (the key on standard input)`);
    return key;
}
/**
 * `commandagi agents …` (docs/agent-clis.md): the agent CLIs on this computer, through whoever hosts it (the daemon, the
 * desktop app or dev) with this machine's host token — the same routes the page uses, as the person at this computer.
 */
async function agentsCli(argv, { userDir: dir = userDir(), out = process.stdout, env = process.env } = {}) {
    // A sign-in runs the CLI's own login in this terminal; no host is needed (the folder is this computer's own state).
    if (argv[0] === 'signin') {
        // The name: the first word that is not a flag's value. An email is lower-cased (the name is the account's email).
        const rest = argv.slice(1), valued = new Set(['--cli', '--browser', '--rename']);
        const name = signInName(rest.find((a, i) => !a.startsWith('--') && !valued.has(rest[i - 1])));
        if (!name || !flag(rest, 'cli'))
            throw Error('commandagi agents signin <name> --cli claude-code|codex|gemini-cli|cursor-agent|qwen-code [--browser <name>] [--save-to-account | --from-account | --delete-from-account | --take-over-lease | --rename <new name>]');
        if (flag(rest, 'rename') !== undefined) {
            if (env.COMMANDAGI_AGENT)
                throw Error(`a sign-in uses this computer's person's token, so it would be recorded as theirs: this terminal is the agent ${env.COMMANDAGI_AGENT}'s (COMMANDAGI_AGENT); do it from a terminal of your own`);
            const client = accountSignInsClient({ credential: () => createAccount({ env, userDir: dir }).credential() });
            return print(await renameSignIn({ userDir: dir, name, to: signInName(flag(rest, 'rename')), harness: flag(rest, 'cli'), client, updateJsonFile }));
        }
        // The account keeps a sign-in for every computer and sandbox of it: an act with the account's key.
        const toAccount = rest.includes('--save-to-account'), fromAccount = rest.includes('--from-account'), forget = rest.includes('--delete-from-account'), takeOver = rest.includes('--take-over-lease');
        if (toAccount || fromAccount || forget || takeOver) {
            if (env.COMMANDAGI_AGENT)
                throw Error(`a sign-in uses this computer's person's token, so it would be recorded as theirs: this terminal is the agent ${env.COMMANDAGI_AGENT}'s (COMMANDAGI_AGENT); do it from a terminal of your own`);
            const client = accountSignInsClient({ credential: () => createAccount({ env, userDir: dir }).credential() });
            return print(await (takeOver ? takeOverLease : forget ? deleteFromAccount : toAccount ? saveToAccount : restoreFromAccount)({ userDir: dir, name, harness: flag(rest, 'cli'), client, updateJsonFile, env, find: which }));
        }
        // The browser the login opens: --browser, else the user level's agents.signInBrowser, else the system's default.
        const { parseJsonc } = await import('../../domain/world/settings.js');
        const userSettings = await readFile(path.join(dir, 'settings.json'), 'utf8').then(parseJsonc, () => ({}));
        const browser = flag(rest, 'browser') ?? userSettings?.['agents.signInBrowser'] ?? null;
        // The account keeps a sign-in for every computer and sandbox of it: a login into one goes back there now, so the
        // next turn does not restore the older copy over it.
        const r = await signIn({ userDir: dir, name, harness: flag(rest, 'cli'), browser, client: accountSignInsClient({ credential: () => createAccount({ env, userDir: dir }).credential() }), env, find: which, say: text => process.stderr.write(`${text}\n`) });
        const ok = r.code === 0 && r.signedIn === true;
        print({ signIn: r.name, harness: r.harness, code: r.code, signedIn: r.signedIn, ...(r.plan ? { plan: r.plan } : {}), ...(browser ? { browser } : {}), ...(r.account ? { account: r.account } : {}), ...(ok ? { next: `bind an agent instance to it: "agents.signIns": { "<instance>": "${r.name}" } in ${path.join(dir, 'settings.json')}` } : { refused: r.refusal ?? `the login exited ${r.code}` }) });
        // The CLI's own words, where a person reads them: the login may have printed "signed in" before the provider refused.
        if (!ok) {
            process.stderr.write(`${r.refusal ?? `the login exited ${r.code}`}\n`);
            process.exitCode = 1;
        }
        // The login worked but the account keeps an older copy: the next turn would restore it over the new one.
        if (r.account && r.account.kept === false)
            process.stderr.write(`the account still keeps its older copy of ${r.name}: ${r.account.why}\nrun \`commandagi agents signin ${r.name} --cli ${r.harness} --save-to-account\` when it is free, so no turn puts the old credential back\n`);
        return r;
    }
    // Starting a thread goes with the host token, which is the person's: an agent's own terminal would act as them.
    if (argv[0] === 'start' && argv.includes('--no-sandbox') && env.COMMANDAGI_AGENT)
        throw Error(`--no-sandbox uses this computer's person's token, so it would be recorded as theirs: this terminal is the agent ${env.COMMANDAGI_AGENT}'s (COMMANDAGI_AGENT); start the thread as yourself with run_start_thread`);
    // The host takes this machine's host token for the person at this computer, so a call from an agent's shell
    // (COMMANDAGI_AGENT, or a harness's mark) would be recorded as the person: these refuse before any call.
    const shell = agentShell(env);
    if (shell) {
        const sub = argv[0], valueOf = name => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
        const act = { start: 'starting a thread', join: 'seating a member', leave: 'unseating a member', mount: 'a mount', unmount: 'an unmount', stop: 'stopping a thread', close: 'closing a thread', ask: 'a turn put to an agent', say: 'a post', rate: 'an owner or person rating' }[sub];
        const asPerson = sub !== 'rate' || (!argv.includes('--sync') && ['owner', 'person'].includes(valueOf('source') ?? 'owner'));
        if (act && asPerson)
            throw Error(`${act} uses this computer's person's token, so it would be recorded as theirs: this terminal is ${shell[0]}'s (${shell[1]})${{ say: '; post as yourself with the MCP tool post_to_member', join: '; seat a member as yourself with the MCP tool seat_agent', leave: '; unseat it as yourself with the MCP tool unseat_agent', mount: '; mount as yourself with the MCP tool mount_tasks', unmount: '; unmount as yourself with the MCP tool unmount_tasks', close: '; close it as yourself with the MCP tool close_run' }[sub] ?? '; act as yourself with your own credential (the MCP tools)'}`);
    }
    const found = await probeHost(dir);
    if (!found)
        throw Error('nothing is hosting this machine — run `commandagi daemon start` (or open the desktop app)');
    const call = (method, route, body) => fetch(`http://127.0.0.1:${found.record.port}${route}`, { method, headers: { authorization: `Bearer ${found.record.token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const json = async r => { const b = await r.json().catch(() => ({})); if (!r.ok) throw Error(b.error ?? `HTTP ${r.status}`); return b; };
    const [sub, ...rest] = argv;
    const words = rest.filter((a, i) => !a.startsWith('--') && !rest[i - 1]?.startsWith('--'));
    // The call's folder: --folder (an address or a path), else the current folder; the host turns a path into its address.
    const f = flag(rest, 'folder') ?? process.cwd(), folder = isAddress(f) ? f : path.resolve(f);
    if (!sub || sub === 'list')
        return print(await json(await call('GET', `/agents${rest.includes('--fresh') ? '?fresh=1' : ''}`)));
    if (sub === 'start') {
        // A mount is a query (key=value words), an address, or a path of this computer (relative to the current folder).
        const m = flag(rest, 'mount');
        const mount = !m || /^[a-z]+=/.test(m) || isAddress(m) ? m : path.resolve(m);
        return print(await json(await call('POST', '/agents/threads', { of: flag(rest, 'of'), reality: flag(rest, 'reality'), agent: flag(rest, 'agent') ?? 'auto', title: flag(rest, 'title'), folder, members: flags(rest, 'member'), ...(mount ? { mount } : {}), ...(rest.includes('--no-sandbox') ? { sandbox: 'off' } : {}) })));
    }
    if (sub === 'join' || sub === 'leave')
        return print(await json(await call('POST', `/agents/${sub}`, { run: flag(rest, 'run'), member: flag(rest, 'member'), ...(sub === 'join' && flag(rest, 'role') ? { role: flag(rest, 'role') } : {}) })));
    if (sub === 'usage') {
        const u = await json(await call('GET', '/agents/usage'));
        if (rest.includes('--json')) return print(u);
        out.write(usageTable(u) + '\n');
        return u;
    }
    if (sub === 'tasks')
        return print(await json(await call('GET', `/agents/tasks?run=${encodeURIComponent(flag(rest, 'run') ?? '')}`)));
    if (sub === 'say') {
        // The words: every argument that is neither a flag nor a value flag's value (--now takes none).
        const valued = new Set(['--run', '--task', '--member', '--folder']);
        const text = rest.filter((a, i) => !a.startsWith('--') && !valued.has(rest[i - 1])).join(' ');
        if (!flag(rest, 'run') || (!flag(rest, 'task') && !flag(rest, 'member')) || !text.trim())
            throw Error('commandagi agents say --run <run> (--task <id> | --member <id>) [--now] "text"');
        return print(await json(await call('POST', '/agents/say', { run: flag(rest, 'run'), task: flag(rest, 'task'), member: flag(rest, 'member'), now: rest.includes('--now'), text })));
    }
    if (sub === 'supervise') {
        // The host's supervisor over its threads' loops (docs/agent-clis.md § the supervisor a host runs): one round now,
        // or `--status` for its settings and last round. The host runs it by itself every `agents.supervisor.everyMin`.
        if (rest.includes('--status')) return print(await json(await call('GET', '/agents/supervisor')));
        return print(await json(await call('POST', '/agents/supervisor', { run: flag(rest, 'run'), folder })));
    }
    if (sub === 'routing')
        return print(await json(rest.includes('--rebuild') ? await call('POST', '/agents/routing/rebuild', {}) : await call('GET', '/agents/routing')));
    if (sub === 'rate') {
        if (rest.includes('--sync')) return print(await json(await call('POST', '/agents/ratings/sync', { run: flag(rest, 'run') })));
        const n = k => (flag(rest, k) === undefined ? undefined : Number(flag(rest, k)));
        return print(await json(await call('POST', '/agents/rate', { run: flag(rest, 'run'), task: flag(rest, 'task'), source: flag(rest, 'source') ?? 'owner', reaction: flag(rest, 'reaction') ?? n('score'), precision: n('precision'), confidence: n('confidence'), importance: n('importance'), note: flag(rest, 'note') })));
    }
    if (sub === 'mounts')
        return print(await json(await call('GET', `/agents/mounts?run=${encodeURIComponent(flag(rest, 'run') ?? '')}`)));
    if (sub === 'mount') {
        // What it mounts: a task, a folder or a project file (an address, or a path of this computer), and a query.
        const at = name => { const v = flag(rest, name); return v === undefined || isAddress(v) ? v : path.resolve(v); };
        const list = name => flag(rest, name)?.split(',').map(s => s.trim()).filter(Boolean);
        return print(await json(await call('POST', '/agents/mount', { run: flag(rest, 'run'), task: at('task'), folder: at('folder'), project: at('project'), assignee: flag(rest, 'assignee'), labels: list('labels'), status: list('status'), label: flag(rest, 'label') })));
    }
    if (sub === 'unmount')
        return print(await json(await call('POST', '/agents/unmount', { run: flag(rest, 'run'), label: flag(rest, 'label') })));
    if (sub === 'stop' || sub === 'close')
        return print(await json(await call('POST', `/agents/${sub}`, { run: flag(rest, 'run') })));
    if (sub === 'terminal')
        return out.write((await json(await call('POST', '/agents/terminal', { agent: flag(rest, 'agent'), run: flag(rest, 'run'), folder }))).command + '\n');
    if (sub === 'launch') {
        // What `agents terminal` prints for an agent on an API route: the host decides the plan, and the key is read
        // HERE, as the person, into the child's environment alone. It is never on this command line (a shell keeps it,
        // and a terminal channel records what is typed into it), in a file, or in the host's answer.
        const agent = flag(rest, 'agent') ?? words[0];
        if (!agent) throw Error('commandagi agents launch <agent> [--folder D] [--run R]   the CLI of an agent instance, started in this terminal (what `agents terminal` prints for an agent on an API route)');
        if (env.COMMANDAGI_AGENT)
            throw Error(`starting an agent on an API route uses this computer's person's token, so it would be recorded as theirs: this terminal is the agent ${env.COMMANDAGI_AGENT}'s (COMMANDAGI_AGENT); run it from a terminal of your own`);
        // This process, by id and start time: a launcher that is killed reports nothing, so the host watches for it.
        const launcher = { pid: process.pid, start: await processStart(process.pid) };
        const { launch, cli } = await json(await call('POST', '/agents/terminal', { agent, folder, launch: true, run: flag(rest, 'run'), launcher }));
        const childEnv = { ...env, ...launch.env };
        if (launch.key) childEnv[launch.key.var] = await agentRouteKey(launch.key.need, launch.key.account, dir, env);
        // A named sign-in is this terminal's for the CLI's session: a turn of the host waits for it, as this waits for a
        // turn that holds it now. Its lock file, and the account's lease when the account keeps it; at the CLI's exit
        // what it refreshed goes back (docs/agent-clis.md § one writer per sign-in).
        const hold = launch.hold;
        const client = hold?.kept ? accountSignInsClient({ credential: () => createAccount({ env, userDir: dir }).credential() }) : null;
        const sync = hold ? createSignInSync({ userDir: dir, holder: hold.holder, by: 'terminal', kept: async () => hold.kept, client, log: text => process.stderr.write(`${text}\n`) }) : null;
        if (sync) await sync.begin(cli, hold.signIn, { onWait: h => process.stderr.write(`waiting: the sign-in ${hold.signIn} is in use by ${describeLockHolder(h)}\n`) });
        // A session outlives the lease's two hours: the same holder takes it again (extended, its id kept) each half hour.
        const renew = client ? setInterval(() => client.lease(cli, hold.signIn, hold.holder).catch(e => process.stderr.write(`the lease of ${hold.signIn} was not extended: ${e.message}\n`)), 30 * 60_000) : null;
        renew?.unref();
        // The CLI's own screen answers ^C and a closed terminal; this process stays to write the sign-in back and to
        // report the session's end, which the host judges.
        const ignore = () => { };
        for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, ignore);
        let code;
        try {
            const child = spawn(launch.argv[0], launch.argv.slice(1), { stdio: 'inherit', env: childEnv });
            code = await new Promise((resolve, reject) => {
                child.on('error', e => reject(Error(`${launch.argv[0]} did not start: ${e.message}`)));
                child.on('close', c => resolve(c));
            });
        }
        finally {
            clearInterval(renew);
            if (sync)
                await sync.end(cli, hold.signIn).catch(e => process.stderr.write(`the sign-in ${hold.signIn} was not written back: ${e.message}\n`));
            await call('POST', '/agents/terminal/end', { terminal: launch.terminal }).then(json).catch(e => process.stderr.write(`the host did not hear this session end: ${e.message}\n`));
            for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.off(sig, ignore);
        }
        process.exitCode = code ?? 0;
        return;
    }
    if (sub === 'ask') {
        let run = flag(rest, 'run');
        if (!run)
            run = (await json(await call('POST', '/agents/threads', { of: flag(rest, 'of'), agent: flag(rest, 'agent') ?? 'auto', folder }))).address;
        const r = await call('POST', '/agents/turn', { run, text: words.join(' '), ...(flag(rest, 'run') && flag(rest, 'agent') ? { agent: flag(rest, 'agent') } : {}) });
        if (!r.ok)
            throw Error((await r.json().catch(() => ({}))).error ?? `HTTP ${r.status}`);
        let end = null, buf = '';
        for await (const chunk of r.body) {
            buf += Buffer.from(chunk).toString('utf8');
            let i;
            while ((i = buf.indexOf('\n')) >= 0) {
                const e = JSON.parse(buf.slice(0, i));
                buf = buf.slice(i + 1);
                if (e.type === 'tool')
                    process.stderr.write(`[${e.name}]\n`);
                if (e.type === 'end' || e.type === 'error')
                    end = e;
            }
        }
        out.write((end?.text ?? '') + '\n');
        print({ run, ...end, text: undefined });
        if (end?.state !== 'done')
            process.exitCode = 1;
        return end;
    }
    throw Error('commandagi agents [list [--fresh] | signin <name> --cli <harness> [--browser <name>] [--save-to-account | --from-account | --delete-from-account | --take-over-lease | --rename <new name>] | start [--of F] [--reality physical] [--agent A] [--member A]… [--mount M] [--no-sandbox] | join --run R --member A [--role participant|observer] | leave --run R --member A | tasks --run R | mounts --run R | mount --run R (--task T | --folder D | --project P) [--assignee A] [--labels a,b] [--status s,t] [--label L] | unmount --run R --label L | say --run R (--task T | --member A) [--now] <text> | usage [--json] | ask (--run R | [--of F] [--agent A]) <text> | supervise [--run R] [--status] | routing [--rebuild] | rate --run R [--task T] [--score N] … | rate --sync --run R | stop|close --run R | terminal --agent A [--run R] | launch <agent> [--run R]] [--folder D]');
}
/**
 * `commandagi agents usage` as a person reads it: one line per sign-in, its windows and the policy's word on it now,
 * then each API route whose key this computer holds, as the provider itself says the key has spent.
 */
export function usageTable({ rows, keys = [] }) {
    const pct = x => (Number.isFinite(x) ? `${Math.round(x * 100)}%` : '?');
    const capsText = c => (c ? Object.entries(c).map(([w, v]) => `${w} ≤ ${pct(v)}`).join(', ') : 'no cap');
    const usd = x => `$${x.toFixed(2)}`;
    const keyLine = k => {
        if (k.error) return `${k.route} (${k.label}): unread (${k.error})`;
        if (k.unread) return `${k.route} (${k.label}): the provider's answer is not a reading`;
        const parts = [];
        if (Number.isFinite(k.usedUsd)) parts.push(`${usd(k.usedUsd)} used${Number.isFinite(k.limitUsd) ? ` of ${usd(k.limitUsd)}` : ''}${Number.isFinite(k.remainingUsd) ? `, ${usd(k.remainingUsd)} left` : ''}`);
        if (Number.isFinite(k.monthUsd)) parts.push(`${usd(k.monthUsd)} this month`);
        if (k.balances) parts.push(k.balances.map(b => `${b.total} ${b.currency} left`).join(', '));
        return `${k.route} (${k.label}): ${parts.join(', ') || 'no spend reported'}`;
    };
    const signIns = rows.map(r => {
        const windows = r.windows.length ? r.windows.map(w => `${w.window} ${pct(w.used)}${w.resetsAt ? ` (resets ${w.resetsAt.slice(0, 16).replace('T', ' ')} UTC)` : ''}`).join(', ') : 'no reading';
        return `${r.allowed ? 'allowed' : 'REFUSED'}  ${r.name}${r.plan ? ` [${r.plan}]` : ''}\n    ${windows}${r.reported ? '' : ' (the CLI did not answer now)'}\n    ${capsText(r.caps)}${r.pattern && r.pattern !== r.name ? ` (by ${r.pattern})` : ''}: ${r.why}`;
    }).join('\n');
    return [signIns, keys.length ? `API keys:\n${keys.map(k => `    ${keyLine(k)}`).join('\n')}` : null].filter(Boolean).join('\n');
}
const TESTPLAN_USAGE = 'commandagi testplan check|run <plan> --world W --unit U [--reality physical|simulation] | history [--serial S] | results <run> [--folder D]  (check, history and results run without a host)';
const ROLLOUT_USAGE = 'commandagi rollout check|start <rollout> [--reality physical|simulation] | advance|status|close --run R | retry --run R --unit U | rollback --run R --unit U… [--folder D]  (check runs without a host)';
/**
 * `commandagi testplan …` and `commandagi rollout …` (docs/testplans.md, docs/firmware-updates.md): the running host's
 * own doors (/testplans/*, /rollouts/*), with this machine's host token, as the person at this computer. Every command
 * a run sends is checked against that person's grants and recorded before it is sent, as from the page or MCP. With no
 * host, the verbs that send nothing (OFFLINE_VERBS) read the files here. Refs are relative to the folder (--folder: an
 * address or a path, default the current folder). Exit 1 unless the answer passes.
 */
export async function planCli(kind, argv, { userDir: dir = userDir(), write = print } = {}) {
    const usage = kind === 'testplans' ? TESTPLAN_USAGE : ROLLOUT_USAGE;
    const [verb, target] = argv;
    const verbs = kind === 'testplans' ? ['check', 'run', 'history', 'results'] : ['check', 'start', 'advance', 'retry', 'rollback', 'status', 'close'];
    if (!verbs.includes(verb))
        throw Error(usage);
    const found = await probeHost(dir);
    const f = flag(argv, 'folder') ?? process.cwd(), folder = isAddress(f) ? f : path.resolve(f);
    const reality = flag(argv, 'reality');
    const body = kind === 'testplans'
        ? { check: { plan: target, world: flag(argv, 'world'), unit: flag(argv, 'unit') }, run: { plan: target, world: flag(argv, 'world'), unit: flag(argv, 'unit'), ...(reality ? { reality } : {}) }, history: { ...(flag(argv, 'serial') ? { serial: flag(argv, 'serial') } : {}) }, results: { run: target } }[verb]
        : { check: { rollout: target }, start: { rollout: target, ...(reality ? { reality } : {}) }, advance: { run: flag(argv, 'run') }, status: { run: flag(argv, 'run') }, close: { run: flag(argv, 'run') }, retry: { run: flag(argv, 'run'), unit: flag(argv, 'unit') }, rollback: { run: flag(argv, 'run'), units: flags(argv, 'unit') } }[verb];
    if (Object.values(body).some(v => v === undefined || (Array.isArray(v) && !v.length)))
        throw Error(usage);
    let out;
    if (found) {
        const r = await fetch(`http://127.0.0.1:${found.record.port}/${kind}/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${found.record.token}`, 'content-type': 'application/json', 'x-commandagi-folder': encodeURIComponent(folder) }, body: JSON.stringify(body) });
        out = await r.json().catch(() => ({}));
        if (!r.ok)
            throw Error(`${out.error ?? `HTTP ${r.status}`}${out.checks ? `\n${out.checks.filter(c => c.status === 'fail').map(c => `  ${c.id}: ${c.detail}`).join('\n')}` : ''}`);
    }
    else if (OFFLINE_VERBS[kind].includes(verb))
        out = await offlinePlans(kind, verb, body, folder, dir);
    else
        throw Error(`nothing is hosting this machine — run \`commandagi daemon start\` (or open the desktop app). ${kind === 'testplans' ? 'A test plan runs' : 'A rollout runs'} on the world's channels, which only a host opens; ${OFFLINE_VERBS[kind].join(', ')} read the files and run here without one`);
    write(out);
    // A check, a run's verdict and a rollout's phase say whether it went as asked; unknown is not a pass.
    const status = out.verdict?.status ?? out.status ?? (out.phase === 'halted' ? 'fail' : undefined);
    if (status !== undefined && status !== 'pass')
        process.exitCode = 1;
    return out;
}
/** What `commandagi testplan|rollout` answers with no host: the verbs that read files and send nothing. */
const OFFLINE_VERBS = { testplans: ['check', 'history', 'results'], rollouts: ['check'] };
/**
 * A check, a history or one run's results read here, with no host: the same code as the host's doors, over this
 * computer's home (or the top folder of the folder's path, when the folder is outside home), with no control door.
 * It sends nothing and writes nothing. Addresses name this host's id from host.json, or `this-computer` before a host
 * has made one.
 */
async function offlinePlans(kind, verb, body, folder, dir) {
    const { createMounts } = await import('./mounts.mjs');
    const { createHere } = await import('./here.mjs');
    const { createCatalog } = await import('./catalog.mjs');
    const saved = await readFile(path.join(dir, 'host.json'), 'utf8').then(JSON.parse, () => ({}));
    const hostId = HOST_ID.test(saved.hostId ?? '') ? saved.hostId : 'this-computer';
    const outside = !isAddress(folder) && path.relative(os.homedir(), folder).startsWith('..');
    const home = outside ? path.join(path.parse(folder).root, folder.slice(path.parse(folder).root.length).split(path.sep)[0]) : os.homedir();
    const repo = fileURLToPath(new URL('../../../', import.meta.url));
    const mounts = createMounts({ hostId, home, user: dir, global: defaultDirs().global, examples: path.join(repo, 'working/home+user-commandagi+examples') });
    const here = createHere({ mounts, user: dir });
    const { createAgentWrites, runRecordReader } = await import('./agent-writes.mjs'), writes = createAgentWrites({ userDir: dir });
    const files = createCatalog({ mounts, refused: writes.refused });
    const api = kind === 'testplans'
        ? (await import('./testplans.mjs')).createTestPlans({ control: null, files, here, readRunRecord: runRecordReader(file => writes.unrecorded(file, p => here.addressOf(p), 'read')) })
        : (await import('./rollouts.mjs')).createRollouts({ control: null, files, here, images: null });
    return here.run(here.resolve(folder), () => api[verb](body));
}
/**
 * `commandagi unit stop --world W --unit U` (docs/devices.md § stop a unit): through whoever hosts this machine, with
 * its host token, as the person here. Every channel of the unit the host holds gets its safing verb, then the agents'
 * sessions on it end. Prints what was sent per channel (physical-safety text, in English); exit 1 unless every channel
 * the host holds was sent its stop.
 */
async function unitCli(argv, { userDir: dir = userDir() } = {}) {
    const usage = 'commandagi unit stop --world <world.tsx, its folder, or an address> --unit <uid>';
    if (argv[0] !== 'stop' || !flag(argv, 'unit'))
        throw Error(usage);
    const found = await probeHost(dir);
    if (!found)
        throw Error('nothing is hosting this machine — run `commandagi daemon start` (or open the desktop app). Only the host that holds a unit\'s channels can stop them');
    const r = await fetch(`http://127.0.0.1:${found.record.port}/units/stop`, { method: 'POST', headers: { authorization: `Bearer ${found.record.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ world: addressArg(flag(argv, 'world'), { world: true }), unit: flag(argv, 'unit') }) });
    const out = await r.json().catch(() => ({}));
    if (!r.ok)
        throw Error(out.error ?? `HTTP ${r.status}`);
    process.stdout.write((out.said?.length ? out.said : [`this host holds no channel of ${out.unit}: nothing was sent`]).join('\n') + '\n');
    if (out.channels?.some(c => c.sent !== true))
        process.exitCode = 1;
    return out;
}
/** `commandagi vpn …` (docs/vpn.md): through whoever hosts this machine, with its host token, as the person here. */
async function vpnCli(argv, { userDir: dir = userDir() } = {}) {
    const found = await probeHost(dir);
    if (!found)
        throw Error('nothing is hosting this machine — run `commandagi daemon start` (or open the desktop app)');
    const call = async (method, route, body) => {
        const r = await fetch(`http://127.0.0.1:${found.record.port}${route}`, { method, headers: { authorization: `Bearer ${found.record.token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
        const b = await r.json().catch(() => ({}));
        if (!r.ok)
            throw Error(b.error ?? `HTTP ${r.status}`);
        return b;
    };
    const [sub = 'status', arg] = argv;
    if (sub === 'status')
        return print(await call('GET', '/vpn'));
    if (sub === 'exit') {
        if (!arg)
            throw Error('commandagi vpn exit <name|auto|off>');
        return print(await call('POST', '/vpn/exit', { choice: arg }));
    }
    if (sub === 'up' || sub === 'down')
        return print(await call('POST', `/vpn/${sub}`, {}));
    if (sub === 'offer-exit')
        return print(await call('POST', '/vpn/offer-exit', flag(argv, 'name') ? { name: flag(argv, 'name') } : {}));
    throw Error('commandagi vpn [status | exit <name|auto|off> | up | down | offer-exit [--name N]]');
}
/**
 * `commandagi stream …`: a stream's seals and samples, offline (docs/integrity.md). The folder is one replica's strand
 * (`streams/<stream>@<replica>/`): seals are per strand. An erased record's marker is covered by its seal like a line.
 */
export async function stream(argv, write = print) {
    const [cmd, target] = argv;
    const { verifySeals } = await import('../../domain/world/seals.js');
    const { proveSamples, verifySamples, samplesText } = await import('../../domain/world/samples.js');
    if (cmd === 'verify' && target) {
        const dir = path.resolve(target), meta = JSON.parse(readFileSync(path.join(dir, 'stream.json'), 'utf8'));
        const text = existsSync(path.join(dir, 'records.jsonl')) ? readFileSync(path.join(dir, 'records.jsonl'), 'utf8') : '';
        const media = meta.file && existsSync(path.join(dir, meta.file)) ? { file: meta.file, bytes: new Uint8Array(readFileSync(path.join(dir, meta.file))) } : null;
        const v = await verifySeals(text, { media });
        const out = { chains: v.chains.map(c => ({ key: c.key, seals: c.seals.length, valid: c.valid })), seals: v.seals.map(s => ({ seq: s.seq, t: s.t, key: s.key, chain: s.chain, counter: s.counter, records: `${s.from}..${s.to}`, ...(s.media ? { bytes: `${s.media.from}..${s.media.to}` } : {}), ...(s.block ? { block: s.block } : {}), clock: s.clock, valid: s.valid })), covered: v.covered.size, unsealed: v.unsealed, erased: v.erased, problems: v.problems };
        write(out);
        if (v.problems.length)
            process.exitCode = 1;
        return out;
    }
    if (cmd === 'prove' && target) {
        const dir = path.resolve(target), from = flag(argv, 'from'), to = flag(argv, 'to');
        if (!from || !to)
            throw Error('commandagi stream prove <stream folder> --from ISO --to ISO [--pick last|first|all] [--kind K]…');
        // The bundle names the stream by its address (what evidence cites); a folder in none of this host's drives, by its path.
        let address = dir;
        try {
            address = addressArg(dir);
        }
        catch { /* named by its path */ }
        const kinds = flags(argv, 'kind');
        const bundle = await proveSamples(readFileSync(path.join(dir, 'records.jsonl'), 'utf8'), { from, to, pick: flag(argv, 'pick') ?? 'last', ...(kinds.length ? { kinds } : {}) }, { stream: address });
        if (flag(argv, 'out'))
            writeFileSync(path.resolve(flag(argv, 'out')), JSON.stringify(bundle, null, 2) + '\n');
        else
            write(bundle);
        return bundle;
    }
    if (cmd === 'check' && target) {
        const { trustStore } = await import('../../domain/world/certs.js');
        const trustDir = new URL('../../../working/home+user-commandagi+global/trust/', import.meta.url);
        const read = name => existsSync(new URL(name, trustDir)) ? readFileSync(new URL(name, trustDir), 'utf8') : '';
        const sets = Object.fromEntries(['commandagi-device', 'commandagi-device-dev', 'c2pa', 'c2pa-interim', 'android-attestation', 'apple-app-attest'].map(n => [n, read(`${n}.pem`)]).filter(([, pem]) => pem));
        const rpc = flag(argv, 'rpc');
        const block = rpc ? async (_chain, slot) => { const r = await (await fetch(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getBlock', params: [slot, { transactionDetails: 'none', rewards: false, maxSupportedTransactionVersion: 0 }] }) })).json(); return r.result ? { hash: r.result.blockhash, time: new Date(r.result.blockTime * 1000).toISOString() } : null; } : null;
        const facts = await verifySamples(JSON.parse(readFileSync(path.resolve(target), 'utf8')), { trust: trustStore(sets), block });
        process.stdout.write(samplesText(facts) + '\n');
        if (facts.problems.length)
            process.exitCode = 1;
        return facts;
    }
    throw Error('commandagi stream verify <stream folder> | prove <stream folder> --from ISO --to ISO [--pick P] [--kind K]… [--out F] | check <bundle.json> [--rpc URL]');
}
/** `commandagi web …`: web search in this process (./web-search.mjs), with this shell's keys and the user level's settings. */
export async function webCli(argv, { write = print, env = process.env, fetchImpl = fetch } = {}) {
    const [cmd, ...rest] = argv;
    const { createWebSearch } = await import('./web-search.mjs');
    const { mergeSettings, parseJsonc } = await import('../../domain/world/settings.js');
    const d = defaultDirs();
    const layer = async file => { try { return parseJsonc(await readFile(file, 'utf8')); } catch { return null; } };
    const settings = async () => mergeSettings({ global: await layer(path.join(d.global, 'settings.json')), user: await layer(path.join(d.user, 'settings.json')) }, { folders: [] });
    const web = createWebSearch({ settings, env, fetchImpl });
    const words = rest.filter((a, i) => !a.startsWith('--') && !(i > 0 && rest[i - 1].startsWith('--') && rest[i - 1] !== '--research')).join(' ');
    const num = name => (flag(rest, name) === undefined ? undefined : Number(flag(rest, name)));
    const common = { provider: flag(rest, 'provider'), limit: num('limit'), fanOut: num('fan-out') };
    if (cmd === 'providers')
        return write(await web.providers());
    const asks = {
        search: () => ({ capability: flag(rest, 'kind') ?? 'search', query: words }),
        fetch: () => ({ capability: 'fetch', url: words }),
        similar: () => ({ capability: 'similar', url: words }),
        crawl: () => ({ capability: 'crawl', url: words, pages: num('pages') }),
        answer: () => ({ capability: rest.includes('--research') ? 'research' : 'answer', query: words }),
    };
    if (!asks[cmd] || !words)
        throw Error('commandagi web search <query> [--kind K] | fetch|similar|crawl <url> | answer <question> [--research] | providers   [--provider P] [--limit N] [--fan-out N] [--pages N]');
    const answer = await web.search(Object.fromEntries(Object.entries({ ...asks[cmd](), ...common }).filter(([, v]) => v !== undefined)));
    write(answer);
    if (!answer.ok)
        process.exitCode = 1;
    return answer;
}
/**
 * A secret's value comes from standard input (a pipe, or typed and ended with Ctrl-D); one trailing newline is not part of it.
 * A name written `<service>.<FIELD>` (`alpaca.KEY_ID`) is a field of one of the person's accounts of that service: it
 * is kept under the scheme's name (docs/services.md), for the account `--account` names (`main` when absent).
 */
async function secretCli(argv, { stdin = process.stdin } = {}) {
    const [cmd = 'list', given] = argv, file = secretsPath(userDir());
    const need = parseNeed(given ?? '');
    const name = need ? secretName(need.service, flag(argv, 'account') ?? 'main', need.field) : given;
    if (cmd === 'list')
        return print({ file, names: await secretNames(file) });
    if (cmd === 'set') {
        if (stdin.isTTY)
            process.stderr.write(`the value of ${name}, then Ctrl-D: `);
        let value = '';
        for await (const chunk of stdin)
            value += chunk;
        await setSecret(file, name, value.replace(/\r?\n$/, ''));
        return print({ set: name, file });
    }
    if (cmd === 'rm' || cmd === 'remove')
        return print({ removed: (await removeSecret(file, name)) ? name : null });
    throw Error('commandagi secret set|list|rm <NAME> | <service>.<FIELD> [--account <name>]');
}
/**
 * The flow kernel on this computer (./flow.mjs: OpenFOAM in a container). `benchmark pipe` runs the laminar pipe against
 * Hagen–Poiseuille; `solve <study.json>` a part's channel from STL files. Both print the credibility checks and exit 1
 * when the verdict is fail (unknown is not a pass either: exit 2).
 */
async function flowCli(argv) {
    const [cmd, what] = argv;
    const out = path.resolve(flag(argv, 'out') ?? path.join(os.tmpdir(), `commandagi-flow-${Date.now()}`));
    const cpus = Number(flag(argv, 'cpus') ?? 1), image = flag(argv, 'image');
    const log = line => process.stderr.write(`flow: ${line}\n`);
    let answer;
    if (cmd === 'benchmark' && what === 'pipe')
        answer = await pipeBenchmark({ dir: out, cpus, ...(image ? { image } : {}), log });
    else if (cmd === 'solve' && what) {
        const file = path.resolve(what);
        answer = await ductStudy({ dir: out, from: path.dirname(file), study: JSON.parse(await readFile(file, 'utf8')), cpus, ...(image ? { image } : {}), log });
    }
    else
        throw Error('commandagi flow benchmark pipe [--out DIR] [--cpus N] | flow solve <study.json> [--out DIR] [--cpus N]');
    print({ out, ...answer });
    process.exitCode = answer.checks.verdict === 'pass' ? 0 : answer.checks.verdict === 'fail' ? 1 : 2;
}
/**
 * `commandagi ship …` (./shipping.mjs, docs/shipping.md): in this process, as the person at this computer (the page's
 * principal, person:<os user>); a label and a pickup need that person's shipping grant, as an agent's would.
 */
async function shipCli(argv, { userDir: dir = userDir(), write = print } = {}) {
    const usage = 'commandagi ship quote|validate|buy|track|void|pickup … (commandagi help)';
    const [verb] = argv;
    if (!['quote', 'validate', 'buy', 'track', 'void', 'pickup', 'providers'].includes(verb))
        throw Error(usage);
    const json = async f => (f ? JSON.parse(await readFile(path.resolve(f), 'utf8')) : undefined);
    const num = k => { const v = flag(argv, k); return v === undefined ? undefined : Number(v); };
    const { createMounts } = await import('./mounts.mjs');
    const { createHere } = await import('./here.mjs');
    const { createCatalog } = await import('./catalog.mjs');
    const { createShipping } = await import('./shipping.mjs');
    const saved = await readFile(path.join(dir, 'host.json'), 'utf8').then(JSON.parse, () => ({}));
    const hostId = HOST_ID.test(saved.hostId ?? '') ? saved.hostId : 'this-computer';
    const f = flag(argv, 'folder') ?? process.cwd(), folder = isAddress(f) ? f : path.resolve(f);
    const repo = fileURLToPath(new URL('../../../', import.meta.url));
    const mounts = createMounts({ hostId, home: os.homedir(), user: dir, global: defaultDirs().global, examples: path.join(repo, 'working/home+user-commandagi+examples') });
    const here = createHere({ mounts, user: dir });
    const files = createCatalog({ mounts });
    const shipping = createShipping({ here, files, userDir: dir });
    const who = { principal: `person:${(() => { try { return os.userInfo().username.replace(/[^A-Za-z0-9._@-]/g, '') || 'local'; } catch { return 'local'; } })()}`, account: null };
    const shipment = async () => (await json(flag(argv, 'shipment'))) ?? {
        from: { country: flag(argv, 'from-country'), postal: flag(argv, 'from-postal') },
        to: { country: flag(argv, 'to-country'), postal: flag(argv, 'to-postal') },
        parcels: [{ kg: num('kg'), mm: String(flag(argv, 'mm') ?? '').split(',').map(Number) }],
        ...(flag(argv, 'value') ? { value: { amount: num('value'), currency: flag(argv, 'currency') ?? 'USD' } } : {}),
        ...(flag(argv, 'customs') ? { customs: await json(flag(argv, 'customs')) } : {}),
    };
    const act = {
        providers: () => shipping.providers(),
        quote: async () => shipping.quote(who, { shipment: await shipment(), want: flag(argv, 'want') ?? null, providers: flags(argv, 'provider').length ? flags(argv, 'provider') : null }),
        validate: async () => shipping.validate(who, { provider: flag(argv, 'provider'), address: await json(flag(argv, 'address')) }),
        buy: async () => shipping.buy(who, { shipment: await shipment(), provider: flag(argv, 'provider'), service: flag(argv, 'service'), quote: (await json(flag(argv, 'quote'))) ?? null, of: flag(argv, 'of') ?? null }),
        track: () => shipping.track(who, { run: flag(argv, 'run') ?? null, provider: flag(argv, 'provider') ?? null, number: flag(argv, 'number') ?? null, carrier: flag(argv, 'carrier') ?? null }),
        void: () => shipping.void(who, { run: flag(argv, 'run') }),
        pickup: () => shipping.pickup(who, { run: flag(argv, 'run'), date: flag(argv, 'date'), ready: flag(argv, 'ready'), close: flag(argv, 'close') }),
    }[verb];
    write(await here.run(here.resolve(folder), act));
}
/** `commandagi --version` (and `version`): the installed version, with no account and no network. */
/** `commandagi git <op>` (./git-cli.mjs): JSON on standard output, a diff as text; a refusal names the files it is about. */
async function gitCommand(argv) {
    if (!argv.length || argv[0] === '--help' || argv[0] === 'help')
        return void process.stdout.write(GIT_USAGE + '\n');
    try {
        const out = await gitCli(argv, { userDir: userDir() });
        return void (typeof out === 'string' || out instanceof Uint8Array ? process.stdout.write(out) : print(out));
    }
    catch (e) {
        throw Error(e.paths?.length ? `${e.message}: ${e.paths.join(', ')}` : e.message);
    }
}
const versionCli = async () => process.stdout.write(`${await cliVersion(fileURLToPath(new URL('../../../', import.meta.url)))}\n`);
const COMMAND = {
    screens: rest => screensCli(rest, { userDir: userDir() }),
    offer: rest => offerCli(rest, { userDir: userDir() }),
    version: versionCli, '--version': versionCli, secret: secretCli, secrets: secretCli, stream, code, check: rest => check(rest, null, { userDir: userDir() }), export: rest => exportCli(rest), import: rest => importCli(rest), layout: rest => boardCli('layout', rest), route: rest => boardCli('route', rest), fabricate: rest => boardCli('fabricate', rest), electronics: rest => electronicsCli(rest, { userDir: userDir() }), firmware: rest => firmwareCli(rest, { userDir: userDir() }), spice: rest => spice(rest), music: rest => musicCli(rest), pins: rest => pinsCli(rest), trace: rest => traceCli(rest), diff: rest => diffCli(rest, { userDir: userDir() }), release: rest => releaseCli(rest, { userDir: userDir() }), calibrate: rest => calibrateCli(rest, { write: print }), task: rest => taskCli(rest, { userDir: userDir() }), kicad, daemon, mcp: rest => relay({ argv: rest }), grant, grants: grant, keys: rest => keysCli(rest), key: rest => keysCli(rest),
    git: gitCommand, threed, robot: rest => rest[0] === 'program' ? robotProgramCli(rest.slice(1)) : ['drivers', 'trajectory', 'finetune', 'skill', 'diagnose'].includes(rest[0]) ? robotOpsCli(rest) : robotCli(rest), automationml: rest => automationMLCli(rest), '3dxml': rest => threeDXmlCli(rest), jt: rest => jtCli(rest), plcopen: rest => plcopenCli(rest), study: rest => studyCli(rest, { root: fileURLToPath(new URL('../../../', import.meta.url)), userDir: userDir(), write: print }), bench: rest => benchCli(rest, { root: fileURLToPath(new URL('../../../', import.meta.url)), userDir: userDir(), write: print }), validate: rest => validateCli(rest, { root: fileURLToPath(new URL('../../../', import.meta.url)), userDir: userDir(), write: print }), engineer: rest => import('./mech-engineer.mjs').then(m => m.engineerCli(rest, { root: fileURLToPath(new URL('../../../', import.meta.url)), userDir: userDir(), write: print })), fea: rest => feaCli(rest, { root: fileURLToPath(new URL('../../../', import.meta.url)), write: print }), slicer: rest => slicerCli(rest, { root: fileURLToPath(new URL('../../../', import.meta.url)), write: print }), platform: platformCli, sync: syncCli, drive: async rest => (await import('./working-state.mjs')).driveCli(rest, { userDir: userDir(), globalDir: defaultDirs().global, examples: fileURLToPath(new URL('../../../working/home+user-commandagi+examples', import.meta.url)), write: print }), agents: agentsCli, agent: agentsCli, testplan: rest => planCli('testplans', rest), rollout: rest => planCli('rollouts', rest), unit: unitCli, web: rest => webCli(rest), vpn: vpnCli, flow: flowCli, ship: rest => shipCli(rest), workflow: rest => workflowCli(rest, { userDir: userDir(), write: print }), optimize: rest => optimizeCli(rest, { write: print }),
    sim: async rest => (await import('./society-replay.mjs')).simCli(rest, { write: print, hostId: await readFile(path.join(userDir(), 'host.json'), 'utf8').then(t => JSON.parse(t).hostId ?? 'this-computer', () => 'this-computer'), resolveOf: a => a.startsWith('cloud://home/user-commandagi/global/') ? path.join(defaultDirs().global, ...a.slice('cloud://home/user-commandagi/global/'.length).split('/')) : null }),
    'contact-lab': async rest => (await import('./contact-lab.mjs')).runContactLabCli(rest),
    judge: async rest => (await import('./trace-judge.mjs')).judgeCli(rest, { userDir: userDir(), globalDir: defaultDirs().global, hostId: await readFile(path.join(userDir(), 'host.json'), 'utf8').then(t => JSON.parse(t).hostId ?? 'this-computer', () => 'this-computer'), write: print }),
    sites: rest => sitesCli(rest, { account: async () => { const c = await createAccount({ userDir: userDir() }).credential(); return { api: c.api, key: c.apiKey }; } }),
    share: async rest => {
        const c = await createAccount({ userDir: userDir() }).credential();
        const resume = readResume(flag(rest, 'resume'));
        // A one-use key the person must approve ends the command at once (exit 75); the same command with --resume
        // collects it, and the key lives in that process only.
        const oneUse = async (spec, use) => {
            const out = await withOneUseKey({ api: c.api, apiKey: c.apiKey }, { ...spec, resume }, use);
            if (!(out instanceof PendingAct))
                return out;
            const again = ['commandagi', 'share', ...rest.filter((a, i) => a !== '--resume' && rest[i - 1] !== '--resume'), '--resume', out.request].map(v => (/^[\w@%+=:,./-]+$/.test(v) ? v : `'${v.replace(/'/g, "'\\''")}'`)).join(' ');
            throw Object.assign(Error(`the host's key does not reach this act, so the person was asked; nothing waits.${out.approveAt ? ` They approve it from any device (their notifications, or ${out.approveAt}).` : ''} Once approved, run:\n  ${again}`), { exitCode: 75 });
        };
        return shareCli(rest, { account: async () => ({ api: c.api, key: c.apiKey }), oneUse });
    },
    signin: rest => signinCli(rest),
    mail: rest => mailCli(rest, { account: async () => { const c = await createAccount({ userDir: userDir() }).credential(); return { api: c.api, key: c.apiKey }; } }),
};
/** The first words this CLI answers. The npm package `@commandagi/host` sends these here and the rest to the SDK's table. */
export const COMMANDS = Object.keys(COMMAND);
export { HELP };
export async function main(argv = process.argv.slice(2)) {
    const [cmd, ...rest] = argv;
    // These write runs in this process, so a person's own command is the host's record for sync (./run-records.mjs).
    if (['study', 'fea', 'validate', 'bench', 'optimize', 'sim'].includes(cmd))
        onRunRecord((await import('./agent-writes.mjs')).createAgentWrites({ userDir: userDir() }).runWritten);
    if (Object.hasOwn(COMMAND, cmd ?? ''))
        return COMMAND[cmd](rest);
    process.stdout.write(HELP + '\n');
    if (cmd && cmd !== 'help' && cmd !== '--help')
        process.exitCode = 1;
}
if (process.argv[1] && realpathSync(path.resolve(process.argv[1])) === fileURLToPath(import.meta.url))
    await main().catch(e => { process.stderr.write(`commandagi: ${e.message}\n`); process.exit(e.exitCode ?? 1); });
