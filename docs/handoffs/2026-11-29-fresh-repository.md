# NEXUS: fresh-repository engineering handoff

**Prepared:** 2026-11-29  
**Purpose:** Bootstrap a clean, maintainable Nexus multiroom music system and migrate only validated work from the previous month of experimental ZIP releases. This is a specification and evidence inventory, **not an assertion that all M51 functionality works**.

## 0. First instruction to the new session

Do **not** create M52, modify the Buster container, or immediately deploy production HOME. Start by auditing the available source and runtime systems. Propose and then create a proper Git monorepo with a clean application boundary, reproducible builds, tests, CI and deployable artifacts. Preserve the known-working native playback and the current Chromium setup as rollback baselines. Work in short, reviewable commits and validate on real systems only when evidence is required. Do not confuse passing mocks with production integration.

**Important shift:** Legacy Debian Buster is no longer the target environment. It survives as a legacy `systemd-nspawn` container; the user has migrated many other workloads into independent Docker containers under NixOS. The exact current **host hardware, topology, Docker backend and HOME deployment location must be inventoried rather than inferred** from old notes. The user expressly wants a **clean containerized HOME Core**, not a containerized WASAPI renderer. The Raspberry Pi is **not** an audio speaker in this phase. ALSA may be considered later.

## 1. Product and target architecture

Nexus is a YouTube Music / ReVanced-controlled multiroom playback system. Phone connects to a HOME TV-code-compatible receiver; HOME owns the song, playlist/queue, play state, timeline, selection/group membership, volume, mute, dashboard, per-device fixed acoustic delay and recovery policy. Multiple playback backends sit under this *single* HOME Core.

- **HOME Core:** Linux-hosted Docker application (NixOS host; confirm actual machine). Node/JS is the known HOME runtime. Runs the phone/TV-code receiver integration, API, UI, orchestration, state and **authoritative monotonic HOME clock**. Is containerized because it has no direct physical audio endpoint. Prefer Linux host networking initially for the UDP clock and LAN control, but test rather than assuming it fixes all latency. Persist state and pairing in clearly defined volumes. No privileged container without specific justification.
- **Native Audio backend (primary):** HOME prepares all selected clients, waits for READY, establishes one HOME timeline/start epoch, sends per-client scheduling information, monitors observations and can STOP/adjust volume. **Native clients run their own continuous PLL/clock estimator** and hardware output scheduling. HOME must not run the Chromium observation-driven playback-rate/seek correction servo on these clients.
- **WASAPI clients:** Native Windows C++ process in the **interactive user's audio session**, with resident PowerShell control agent and Node HTTP adapter (currently). Stay native, not Dockerized: Windows Docker does not provide a straightforward WASAPI interactive audio endpoint; forcing an audio bridge could undermine timing. Install/update as versioned Windows package(s) with proper scheduled-task lifecycle, dependency checks and rollback. Eventually consolidate agent/adapter if justified, but do not rewrite working audio prematurely.
- **Chromium backend (secondary/optional):** Preserve existing working Chromium HOME service and code as a reference and rollback. Do not make its old Buster runtime the foundation of the new HOME. Can be reintroduced under one HOME Core if still needed; HOME manages its browser clients' rate and seek servo. A mixed Chromium/native group should be rejected until explicitly supported and tested.
- **Future Linux audio clients:** ALSA/PipeWire driver may be introduced beneath the *platform-neutral native synchronization core* later. Not part of initial HOME container deployment; the Pi is not currently intended to be a speaker.

**Fixed acoustic delay is not drift:** HOME stores a manually calibrated, fixed, per-client correction for intrinsic device-to-speaker latency. Apply exactly once in scheduling/output; don't feed it into PLL/drift estimates. Runtime sync variation is corrected locally by the native PLL.

**One timeline, no Windows wall-clock sync requirement:** HOME monotonic time is the reference. Each client calibrates mapping to its local clock. The HTTP command bridge historically used per-client `/clock` offset estimates to compensate differences in Windows wall clocks. This is an integration detail to re-check carefully, not a substitute for the monotonic synchronization protocol. A HOME restart must invalidate old mapping/epochs. **Do not assume CLOCK_MONOTONIC is a portable cross-host timestamp**; it is local to the Linux kernel/time domain. Native machines infer its mapping over the UDP clock protocol.

## 2. Existing environment (verify live rather than trusting historical addresses)

- **INTEL:** Windows PC, historically `192.168.1.37`, development/build machine, native WASAPI renderer + adapter + resident agent. Lab directory: `C:\Users\Ra\Code\nexus-wasapi-lab` (or `$HOME\Code\nexus-wasapi-lab`).
- **THINKPAD:** Windows laptop, **Wi-Fi**, historically `192.168.1.35`, native WASAPI renderer + adapter + resident agent. Windows hostnames have caused IPv6 timeout even when IPv4 works. Prefer explicit configured IPv4 or properly fixed dual-stack discovery rather than embedding permanent IP addresses throughout code.
- **Pi / HOME:** Historically `octoprint` / `192.168.1.80`, home of old HOME v2 and coordinator. Exact new NixOS machine/host placement **must be verified**, especially the user's note that NixOS and legacy Buster have been reorganized. A migrated `systemd-nspawn` Buster container remains, not the intended new deployment target. Some workloads already Dockerized.
- **Historically used ports:** native clients `32129` (HTTP adapter), Chromium client receiver `32128`, legacy coordinator `32124` and admin `32125`, experimental isolated HOME `32127` **on INTEL**. Older Pi admin port may also have been `32127`; bind conflicts are per-host. UDP native HOME clock **48790**. Do not reserve or publish any port until live services are inventoried.
- **Phone:** ReVanced/YouTube Music TV-code pairing to HOME. Existing production pairing must not be overwritten while migrating.

## 3. What is VERIFIED on real hardware

1. **M28 baseline:** Both Windows machines streamed the same YouTube audio independently, prebuffered, and used a common scheduled HOME nanosecond epoch with a native PLL. Playback worked and sounded synchronized. Earlier logged phase residuals were very low on INTEL and had several-millisecond excursions on THINKPAD; do not confuse internal phase residual with measured acoustic interspeaker offset. The Wi-Fi link on THINKPAD is a potential jitter contributor, not a proven cause.
2. **M33.3 deployment/playback:** User deployed a cumulative experimental build and reported simultaneous audio on both Windows PCs. Early `stop-both.ps1` remote SSH quoting failed; manually using direct `taskkill.exe` over SSH worked. Logs showed a shared HOME start epoch, continuous clock reception. **Renderer logs still identified as M28 / 0.28.0**, so binary/version provenance needs verification.
3. **M42.1:** After fixing Windows URL path tests, native build passed 20 tests on actual Windows. Deployed to INTEL and THINKPAD with backups. Both live HTTP adapters responded and their `/preflight` health was eventually healthy. User executed a real two-PC HTTP playback transaction:

   ```text
   INTEL PROBE OK
   THINKPAD PROBE OK
   STATE PREPARING
   STATE READY
   STATE COMMITTING
   STATE PLAYING
   START [{"id":"INTEL","clientAtMs":1793561569911,"uncertaintyMs":0,"offsetMs":1},
          {"id":"THINKPAD","clientAtMs":1793561569959.5,"uncertaintyMs":1.5,"offsetMs":49.5}]
   STOP [{"status":"fulfilled","value":{"ok":true}},
         {"status":"fulfilled","value":{"ok":true}}]
   ```

   User said it sounded pretty good. Clock `uncertaintyMs` is **calibration uncertainty, not acoustic sync measurement**. This was standalone HTTP session control, **not real ReVanced-to-HOME-to-native**.
4. **M43 lifecycle:** On both Windows PCs, Node.js was properly installed. Both scheduled tasks `NexusNativeSyncAdapter` and `NexusNativeSyncAgent` ran, the adapter's `/preflight` returned `readyForIntegration=True` and agent `IDLE`. Re-running the installer on INTEL left one adapter process and one agent process (idempotence on that machine). **Logoff/reboot persistence was not tested**, by explicit user choice; don't claim it was. No proof of clean third-PC install yet.
5. **M50 isolated HOME:** On INTEL, generated isolated HOME, `npm ci --omit=dev` installed 111 packages, isolated HOME started at local port `32127`, printed `HOME: pairing-ready {}` and served admin UI successfully. `npm` printed 9 vulnerability notices (6 moderate/3 high) in that run; audit separately and don't blindly run `npm audit fix`.

## 4. What is NOT yet verified / incomplete

- **M51 native-enabled isolated HOME** was generated/tested in automated tests but **not reported successfully launched on user's real INTEL**. No real phone/ReVanced-to-native end-to-end playback has been demonstrated.
- HOME authoritative timeline integration, two-phase group commands and observation/routing were developed in M34–M51, but many pieces are patch generators, preview modules, simulated HTTP tests and source snapshots. A large green Node test count does **not** mean real integration works.
- Native `pause`, `resume`, `seek` and starting at a nonzero position are unfinished/unsupported in the existing renderer/adapter. They must fail explicitly until implemented and tested.
- Per-device manual acoustic delay UI semantics must be checked end-to-end in new scheduler; initial isolated native config used delay zero.
- Full native audio core separation from WASAPI driver for eventual ALSA remains aspirational.
- New-PC installer/bundle generation M44–M47 and registration security patch are **not fully validated on a clean Windows machine** or active Pi HOME. Some registration code is preview only.
- HOME's old `/api/client-register` endpoint was discovered to accept LAN requests without a token; M47 added an **offline** token guard preview, but it was not enabled on production. Review the entire API threat surface, not just registration.
- Containerized HOME clock jitter, UDP packet timing, rootless networking and service restart behavior haven't been benchmarked.
- The original HOME v2 Chromium browser servo could send rate adjustments and corrective seeks without classifying native endpoints. Preserve an explicit sync-family guard to avoid **competing correction loops**.

## 5. Historical artifacts worth importing (as references, not an architecture)

**Best currently available cumulative source:** `nexus-native-sync-m51.zip`. It contains C++ WASAPI sources (`windows/nexus_live_wasapi.cpp`), CMake, Node native adapter (`home-v2-adapter.mjs`), resident PowerShell agent (`nexus-agent.ps1`, `nexus-agent-command.ps1`), scheduled-task installer (`install-home-native-client.ps1`), client session (`native-http-session.mjs`), native orchestration (`home-native-group.mjs`), backend routing (`home-backends.mjs`, `sync-strategies.mjs`), experimental HOME builder (`build-runnable-home.mjs`), real bundled HOME runtime source (`home-runtime-source/`) and test suites. **Audit actual source before importing; it contains substantial duplicated/experimental patch code and old versioned scripts.**

Other useful inputs: `nexus-native-sync-m28` (known-working audio baseline if archived); M42.1 (real successful HTTP bridge); M43 (Windows scheduled-task install proven on two PCs); original `nexus-home-v2.tar.gz` or equivalent HOME source; legacy coordinator project. Preserve M51 source ZIP in repo `/reference/` or as a release attachment, not as the main folder structure. Verify the archive and identify which binaries were actually deployed; no copy-paste assumption.

Possible current client files on each Windows machine: `bin/nexus-live-wasapi.exe`, `home-v2-adapter.mjs`, `nexus-agent.ps1`, `agent/status.json`, `logs/`, `backup/`. Task names: `NexusNativeSyncAdapter`, `NexusNativeSyncAgent`. **Inventory first; don't automatically delete/reinstall working installations.**

## 6. Proposed repository structure (adapt after source audit)

```text
nexus/
  README.md
  LICENSE                         # only if appropriate/selected
  docs/
    architecture.md               # boundaries, lifecycle, time domains
    clock-protocol.md             # packet format, monotonic epoch, uncertainty
    client-protocol.md            # commands, ACK, capabilities, observation
    operations.md                 # install, upgrade, backups, rollback
    migration.md                  # how to preserve/retire old HOME
    adr/                          # architecture decision records
  apps/
    home/                         # one HOME Core, API, pairing, admin UI
    native-adapter/               # temporary or permanent Windows Node control interface
  packages/
    protocol/                     # schemas + shared conformance tests
    coordinator/                  # group orchestration, no hardware specifics
    native-sync/                  # platform-neutral C++ PLL / clock / buffering core
  clients/
    windows-wasapi/               # hardware renderer and Windows packaging
    linux-alsa/                   # future only, not a launch dependency
  infra/
    docker/                       # HOME Dockerfile and pinned deps
    nixos/                        # declarative host deployment, if desired
    windows/                      # packaging, scheduled tasks, rollback
  tests/
    protocol/
    integration/                  # actual HOME + mock native endpoints
    e2e/                          # gated real hardware / LAN tests
    timing/                       # fault injection, Wi-Fi jitter simulation
  tools/
    dev/                          # reproducible local commands
    migrate/                      # opt-in import from prior installation
  .github/workflows/             # or chosen CI system
  reference/                     # historical archives and design notes (optional)
```

This is a **proposal**, not a mandate to split the working C++ renderer immediately. The first step is to import it unchanged, add a passing build/test job, then extract shared code behind tests.

## 7. Engineering and release rules (non-negotiable)

1. **Git is the source of truth**, not ZIP release ancestry. Main protected; small branches/PRs; CI before merge; version tags, changelog and immutable generated release artifacts. User is learning Git/PR/CI and wants safeguards rather than extra manual rituals.
2. **One coherent source tree and reproducible artifacts.** A release is built from a commit and contains all its required files; no prerequisite 'install M34, then M35...' chain. The previous explicit user rule was that all releases are cumulative; Git artifact generation supersedes manual cumulative ZIP copying while retaining that outcome.
3. **Avoid fake tests:** unit tests, protocol tests, integration with real services, Windows compiled tests, and live hardware tests are distinct categories in reports. Never claim that Node mocks prove actual Windows audio or Pi deployment.
4. **Installer owns dependencies, lifecycle, security, cleanup and rollback.** Do not manually copy `node.exe`, run fragile nested SSH/PowerShell quoting, or require launching hidden consoles. Windows native audio tasks need the right interactive session; never casually move them to Session 0 services.
5. **Provisioning vs runtime:** Initial provisioning can use remote management; after installation a player operates without SSH. Health endpoint, version, git SHA, startup readiness and structured logs should be queryable.
6. **HOME container:** lock dependencies, healthcheck, persistent volumes, explicit ports, runtime identity, `restart` policy, graceful stop, session/epoch invalidation, and logs. A container shares Linux kernel time but still has scheduling/network jitter; quantify it.
7. **Native protocol contract:** at minimum `prepare`, `startAt`, `stop`, `setVolume`, `getStatus`, `getCapabilities`, clock diagnostics; `pause`, `resume`, `seek` only when truthfully implemented. Idempotent commands with request IDs, clear error envelopes, readiness deadlines and group rollback policies.
8. **No production configuration writes during experiments.** Separate staging HOME pairing and state; explicit, reversible cutover with backups of live pairing/queue/config. Existing Chromium remains accessible until new HOME passes end-to-end phone and audio tests.
9. **One authority for synchronization.** HOME authoritative timeline; native PLL local; Chromium correction HOME side. Manual acoustic delay independent and applied once.
10. **Security:** Private LAN is not authentication. Define registration/control authorization, secret storage, least privilege and firewall scope. Avoid exposing unauthenticated device commands to untrusted clients.
11. **No unnecessary protocol rewrite.** Preserve proven low-latency Windows PCM path and NCLK1 UDP clock until measured replacement is demonstrably better.

## 8. Proposed phased migration, with measurable exit criteria

**Phase 0 — inventory and freeze:** Capture Git-independent copy of live source/binaries/config (excluding secrets from repo), task definitions, ports, network topology, existing Docker/NixOS and legacy HOME status. Reproduce working M42 HTTP playback against unchanged clients. Document clock server whereabouts. Exit: source/binary map and no unresolved deployment assumptions.

**Phase 1 — clean repo + CI:** Import known-good C++ renderer, Node adapter/agent and actual HOME source in distinct directories. Add build/test commands, lint, formatting, unit tests and Windows CI build. Tag historical baseline. Exit: clone -> documented commands -> reproducible local/test builds.

**Phase 2 — clean HOME container (staging):** Build a single HOME Core Docker image and Compose/NixOS deployment, with pairing, state volumes, host UDP clock and predictable port mappings. Do not migrate production phone pairing yet. Boot, load admin UI, advertise a unique test identity. Exit: cold start, restart, pairing-ready and health endpoint on real NixOS host.

**Phase 3 — Native group end-to-end:** Use installed Windows M43-class services; confirm capabilities/preflight; run prepare/READY/startAt/STOP and volume under the HOME container. Compare monotonic epochs and logs; inject Wi-Fi latency and late client. Then pair ReVanced to *staging* HOME and play actual music. Exit: both devices start together, recover from bounded jitter, stop reliably, and no competing servo; logs support claims. Never treat <2 ms `/clock` uncertainty as acoustic offset proof.

**Phase 4 — complete controls and UI:** Add actual pause/resume/seek, observer feedback and transport state consistency, dynamic client discovery/registration, correct fixed-delay handling; versioned status and dashboard. Exit: HOME UI and ReVanced operations reflect real native state, including failure cases.

**Phase 5 — safe production cutover:** Back up running HOME config/pairing/queue and old Chromium assets. Deploy new HOME container with a reversible plan and no simultaneous ownership of the same pairing identity/ports. Maintain rollback documentation. Exit: phone/queue/pairing and multiroom stable; old system only then retired.

**Phase 6 — optional Chromium & ALSA:** Reintegrate Chromium only if still valuable; design ALSA Linux audio driver only if a future speaker use case arises. These must not block native-first release.

## 9. Important timing subtleties for Codex to investigate

- M28's native engine schedules against Pi HOME monotonic nanoseconds and ingests `NCLK1` clock pulses on UDP `48790`. If HOME clock authority moves hosts/containers, decide whether to reuse the existing broadcaster on its present host temporarily or migrate the broadcaster in an explicitly versioned protocol and clock-session transition. A HOME clock epoch cannot be assumed unchanged across host reboot or migration.
- M42 HTTP bridge calibrated client `/clock` using round-trip estimates and created **per-client wall-clock start values** (~49.5 ms offset difference between INTEL/THINKPAD). Inspect how adapter maps each client-wall-time target into HOME monotonic nanoseconds and whether stale READY mappings or different packet delays introduce phase error. Do not assume HTTP clock offset is the final precision authority.
- Container clock access: native Linux Docker shares host kernel clock, but `CLOCK_MONOTONIC`, clock namespace offsets, time sampling point, UDP send timestamping, packet jitter and CPU scheduling require explicit tests. Initially host networking is a reasonable simplifying choice, not a proof of timing equivalence.
- Resident Windows process must access a real interactive WASAPI device; keep process affinity, output endpoint selection, status updates and task lifecycle visible and testable.

## 10. First concrete ask for the new session

> I want a clean Nexus monorepo and reproducible dev/deployment workflow. First inspect the attached latest cumulative M51 ZIP and the known-working M42.1/M43 pieces, plus the current HOME source. Confirm the real NixOS/Docker host topology, clock broadcaster and running services before modifying anything. Produce a concise inventory, risk register, architecture ADR, repo layout, and a first small set of Git commits that imports existing functionality **without rewriting the proven WASAPI player**. Add one-command local builds/tests and CI. Then implement a staging HOME Docker container. Keep legacy Buster and production Chromium untouched until a measured cutover. Don't create M52 or another manual ZIP patch. If an input is missing, identify exactly what is needed and why.

## 11. Evidence/status ledger for migration

| Artifact/system | Status | Recommended treatment |
|---|---|---|
| M28 native PLL/renderer | Real audio worked | Preserve as rollback and compare against imported C++ |
| M42.1 HTTP controller | Real two-PC playback and STOP | Port behavior into protocol test, preserve output evidence |
| M43 Windows lifecycle | Both PCs installed and healthy; repeat on INTEL clean | Preserve, improve fresh-PC installer and autostart verification |
| M44–M47 fresh-PC + registration | Source/test work, limited live verification | Review before trusting; registration security must be real |
| M48–M49 isolated HOME previews | Early generated runtime/asset issues | Reference only; don't treat as stable release |
| M50 isolated HOME | Real dependency install + admin UI startup succeeded | Good starting HOME source baseline |
| M51 isolated native route | Automated tests only, not real native-enabled launch | Port carefully, verify with real clients |
| Production Chromium HOME | Existing functioning system | Do not disturb before rollback/cutover |
| Buster nspawn | Legacy environment | Archive/inventory, not new target |
| NixOS Docker host | Migration target; topology needs live confirmation | Build declaratively with staging Compose/NixOS |

**Bottom line:** Keep what is experimentally proven; discard the ZIP-driven workflow and compatibility scaffolding as default architecture. The deliverable is a Git-managed, reproducibly built HOME container plus real native Windows clients, with one HOME/Core timeline and an auditable deployment history.

## 12. Live test notes: M51 first real playback run

Source: user report after first ReVanced → HOME → native test. Logs and output not attached; status below is user-reported unless stated.

| # | Finding | Status | Next |
|---|---|---|---|
| 1 | Observation forwarding disabled on both adapters, so HOME never saw playback start. HOME waited, declared failure, stopped both players. After enabling forwarding and correcting INTEL client ID, both machines played and HOME emitted `play`. | Fixed by user; success user-reported | Capture HOME log showing `play` event. |
| 2 | Native adapter does not implement `pause`, `resume`, `seek`. Receiver accepts these phone commands. M51 reported success anyway, which can desync phone and players. | Open. Honest-reject change prepared, not loaded or tested. | Load and test: each command must fail explicitly. |
| 3 | Epoch mismatch: standalone test left large timestamp-based epoch in adapters; M51 started at 1; adapters rejected requests as stale. Restart cleared it. | Workaround only. Timestamp-based startup epoch prepared in isolated HOME, not tested. | Test with fresh start and with restart. |
| 4 | Launcher restart check read persistent receiver identity file as PID file and refused to start. | Fixed by user without deleting pairing state. Not independently verified. | Verify restart path keeps pairing. |
| 5 | Startup takes several seconds. One attempt failed at `START commit` with no useful log. | Open. Timing and error logging prepared, not run. | Run with new logs; capture failing case. |

**Status:** M51 is not a complete phone-controlled WASAPI player. Demonstrated path: ReVanced → HOME → both native players, after observation forwarding was connected. Not yet demonstrated: pause/resume/seek, clean restart, startup latency, reliable `START commit`.

**Rule applied:** Playback success here is user-observed audio, not measured acoustic sync. Do not treat it as sync proof (see sections 3 and 7).

## 13. Architectural boundaries (user directive)

These boundaries govern all code changes. Do not add temporary solutions that must be discarded at integration.

1. **One HOME Core, on the Raspberry Pi.** HOME is authoritative for ReVanced pairing, queue, playback state, group membership, the shared timeline and the existing administration interface. No second permanent HOME.
2. **Two playback backends under that HOME:**
   - **Chromium:** keeps HOME-controlled drift correction (rate and seek servo).
   - **Native Audio:** delegates continuous sync to each native client's local PLL, using the common HOME timeline.
   - The two correction mechanisms must never act on the same client.
3. **Platform-independent native client.** WASAPI and ALSA are platform-specific audio output implementations behind a shared core.
4. **Manual acoustic delay** is HOME configuration per device. It stays independent of dynamic sync (see section 1).
5. **M51 isolated HOME on INTEL is a temporary integration test only.** It is not a permanent HOME.
6. **Integration target:** once Native Audio works, merge it into the existing Pi HOME Core. Keep Chromium functionality and the existing admin interface.
7. **Pi NixOS/Buster** is a deployment concern. It must not drive a HOME redesign or a second HOME copy.

**Conflict with sections 1 and 8, to resolve:**
- Section 1 says HOME Core runs on a NixOS Docker host, and Buster is legacy. This section says HOME runs on the Pi, with the Pi's NixOS/Buster as a deployment detail. Confirm the actual HOME host (section 2 says verify live).
- Section 1 treats Chromium as optional. This section says Chromium is retained. Confirm whether Chromium is required in the new baseline.

## 14. Direction change: Chromium optional, fresh containerized HOME (latest user directive)

**Supersedes** section 13 on two points: Chromium is **optional**, not retained as foundation; HOME host is a **Linux host**, not necessarily the Pi. Section 13 items 1, 2, 3, 4, 5, 7 still apply.

| Previous approach | New approach |
|---|---|
| Adapt old HOME deployment | Fresh containerized HOME |
| Preserve Chromium implementation throughout | Native Audio first; Chromium optional, preserve or reintegrate later |
| Experimental HOME running on INTEL | HOME running on Linux host |
| Buster compatibility concerns | Modern Node.js container runtime |
| Many offline integration patches | One coherent application |
| Deploy Windows clients via SSH | Independently installed Windows services |
| Native playback plus legacy controller layers | HOME directly orchestrates native clients |

**Initial scope:** pair ReVanced, coordinate both Windows receivers, maintain HOME timeline, manage playback from one interface.

**Open:** name the Linux host that runs the containerized HOME (Pi or the NixOS host from section 1). Section 2 says verify live.

## 15. Decisions and verified live state (2026-11-29)

### User decisions
- This is full development. No one depends on Nexus. Its services may be stopped and restarted at any time.
- Scope is Nexus only. Do not disturb other containers or workloads on octopi where possible.
- The `octopi-buster` nspawn container is **not to be deleted yet**. Old and new HOME do not need to run at the same time. This supersedes the parallel-isolation, production-protection and reversible-cutover requirements in sections 0, 7.8 and 8, and the "temporary isolated HOME on INTEL" setup.
- The Chromium HOME lives inside the Buster container (confirmed by user).
- HOME Core and the clock server run in Docker on octopi (NixOS). This resolves the open host question in sections 13 and 14.
- Clock server networking: user asked for "bridge mode" first to minimize jitter, then "regular networking" later to compare. **Open:** in Docker, `bridge` is the default NAT network. Confirm whether the intent is `host` or a LAN-attached `ipvlan`/`macvlan` network.

### Verified over SSH (read-only)
- octopi: NixOS 26.05, aarch64, kernel 6.18.63, wired `end0` 192.168.1.81. 4 CPUs, 1.8 GiB RAM, no swap, 9.4 GB free on `/`. Docker 29.9.3, Compose 5.6.1. Clocksource `arch_sys_counter`, governor `schedutil`.
- SSH aliases on the Windows PC used for this check: `octoprint` (NixOS, user `ra`) and `octoprint-buster` (guest, port 2222, user `pi`). Aliases `octopi` and `octopi-buster` did not resolve.
- `octopi-buster.service` is enabled and active. It starts `systemd-nspawn` without private networking, so the guest shares the host network namespace.
- No listener on UDP 48790 at check time. No Node or Nexus processes seen in the guest. No Nexus autostart entry found in the checks run.
- Non-Nexus Docker containers running: Erika (2), Telegram (3), OctoPrint (TCP 80), Portainer (9443), Dockgraph (7800). Other listeners: TCP 22, 2222, 9100.
- Source in guest `/home/pi` (no `.git` seen in the file listing; many manual backup copies):
  - `youtube-music-home-v2/` : existing HOME (`home-server.mjs`, `ui/`). `.home-state/` holds receiver identity, pairing context and logs. Do not commit it.
  - `youtube-music-coordinator/` : legacy coordinator.
  - `youtube-music-home-probe/` : TV-code pairing probe.
  - `nexus-clock-lab/` : clock server and diagnostic client (`src/main.cpp`, CMake, C++17). The built binary is 32-bit armhf.
  - `nexus-v3-deploy/`, `nexus-v4-*-release/`, and ZIPs : old releases.
- Clock server behaviour (`src/main.cpp`): request/reply over UDP, four-timestamp exchange, header `NCLK1`, replies to the sender. No broadcast or multicast. Its time source is C++ `steady_clock`. Section 9 calls these "clock pulses" and earlier chat said "broadcaster". **Not yet checked:** that the WASAPI renderer in M51 speaks this same exchange.

## 16. Clock networking decision and M51 clock check (2026-11-29)

**Decision (user):** the clock server container uses Docker **host networking**. This closes the open item in section 15.

**Checked in source** (`C:\Users\Ra\Code\nexus-native-sync-m51.zip`, SHA256 `60AC1A2F3145CE0F69B588D627321E0396E39EC8E19D2940A61FF1B36E084CBC`; source read only, nothing built or run):
- The WASAPI renderer (`windows/nexus_live_wasapi.cpp`, line 191) uses `nexus::LiveHomeClock` from `include/nexus/live_clock.hpp`. It speaks the same `NCLK1` request/reply as `nexus-clock-lab/src/main.cpp`: it sends `NCLK1 <id> <t1>` and expects `NCLK1 <id> <t1> <t2> <t3>`.
- The renderer accepts a reply only if its source IP and port match the configured destination. The host must be an IPv4 literal.
- The clock is usable only with at least 10 accepted samples, an update under 3 s old and uncertainty under 10 ms.
- `nexus-agent.ps1` (line 56) launches `play-youtube-stream.ps1`, and line 16 of that script **hardcodes `--host 192.168.1.80`**. The octopi wired address is `.81`. The PC's SSH config labels `.80` as `octoprint-wifi`, and no `.80` address appeared on octopi at check time.
- **Not checked:** whether the copies installed on INTEL and THINKPAD match this ZIP, and whether earlier audio tests ran over the Pi's Wi-Fi.

**Requirement for the new baseline:** the clock host must be client configuration, not a literal in a script.

## 17. INTEL client as installed (read-only inspection, 2026-11-29 about 17:05)

Nothing was started, stopped or changed. THINKPAD was **not** inspected.

**Corrects section 16:** the *installed* `play-youtube-stream.ps1` points to `192.168.1.81`, not `.80`. Only the ZIP has `.80` (backup of the old file is dated today).

### Runtime
- PC name `INTELI7`, LAN `192.168.1.37`. Renderer output device in the last run: `Speakers (High Definition Audio Device)`, 48 kHz, 2 channels.
- Tasks `\NexusNativeSyncAdapter` and `\NexusNativeSyncAgent`: running, interactive user, limited level, logon trigger only. Action is `conhost.exe --headless powershell.exe ... -File <script>` in `C:\Users\Ra\Code\nexus-wasapi-lab`.
- Chain: adapter task -> `start-nexus-adapter.ps1` -> `node home-v2-adapter.mjs` (TCP 32129). Agent task -> `nexus-agent.ps1` -> `play-youtube-stream.ps1` -> `bin\nexus-live-wasapi.exe`.
- `/preflight`: `readyForIntegration=true`, agent `IDLE`, observation forwarding enabled. No renderer process at check time.
- `start-nexus-adapter.ps1` hardcodes the HOME observation URL `http://192.168.1.37:32127/api/observation` and client ID `INTEL`.
- Media tools come from WinGet on PATH: `yt-dlp` 2026.10.26, `ffmpeg` 9.0.1. `lab\tools` is empty. Node 24.21.0.
- Isolated HOME: `node start-isolated-home.mjs C:\Users\Ra\Code\nexus-home-isolated-m51 --native`, child `server.mjs` on TCP 32127, started 16:19:04, still running.
- Native clients in `home-config.json`: `INTEL` `192.168.1.37:32129`, `THINKPAD` `192.168.1.38:32129` (section 2 lists `.35`). Both selected, `delayMs=0`.

### Provenance
- Installed `nexus-live-wasapi.exe` (SHA256 prefix `81C912C3BA1246B5`) is byte-identical to the build output in `nexus-wasapi-lab\src\nexus-native-sync-m43\build-win\Release`.
- `include/`, `windows/`, `src/` and `CMakeLists.txt` (19 files) are identical in M43 and in the M51 working folder. This does not prove the binary was built from the current state of those files.
- The binary reports `M28 0.28.0`: the version string was not updated.
- No `.git` in `nexus-wasapi-lab`, `nexus-native-sync-m51` or `nexus-home-isolated-m51`.

### Code that differs from `nexus-native-sync-m51.zip` (import must use the live files, after review)
- Installed lab, edited today: observation client ID override (`home-v2-adapter.mjs`), READY deadline 120 s -> 25 s (same file), prepare timeout 120 s -> 30 s (`native-http-session.mjs`), watchdog margin 135 s -> 45 s (`run-native-session.mjs`), clock host `.81` (`play-youtube-stream.ps1`), two observation environment variables (`start-nexus-adapter.ps1`).
- Installed lab, other differences: `home-native-group.mjs` and `home-v2-native-integration-preview.mjs` lack the client clock calibration step. `nexus-agent.ps1` lacks the line adding `lab\tools` to PATH. Both installer scripts differ.
- M51 working folder: `start-isolated-home.mjs` has the PID-guard fix.
- Isolated HOME, edited 15:55-16:17: explicit rejection of native pause/resume/seek, timestamp startup epoch, failure and phase-timing logs. The running HOME started after these edits, so they are **loaded** (updates section 12). **Not verified by test.**

### Last playback log (`logs\m28-stream-INTELI7.log`, one run, started about 16:11:33)
- Clock server `192.168.1.81:48790`. Reported clock uncertainty 0.227 ms. The log lines inspected show no rejected or lost clock replies.
- Internal `songPhaseErrorMs`, absolute, 41 one-per-line telemetry samples after song start: median 0.36 ms, 90th percentile 25.3 ms, maximum 61.7 ms, 18 samples above 1 ms. Spikes recur and then recover. `songRecoveryBlocks` ended at 577.
- Rate correction reached 19000 ppm in at least one inspected sample.
- The experimental scheduler mostly ran in fallback modes.
- This is the renderer's own estimate on one machine. It is **not** a measured offset between speakers. The user reports the two sounded quite in sync. Cause of the spikes: **unknown**.

### Current state
The clock server on octopi is stopped (no listener on UDP 48790 when checked). Native playback needs it.

## 18. User input: sync history and baseline priority (2026-11-29)

- **Chromium sync (user observation):** not very tight, drifted sometimes, inconsistent. Sometimes quite good, which the user suspects was luck. No measurements cited. Cause not established.
- **Priority:** basic playback working, with the project properly organized and documented.
- **Not required:** pause, resume and seek. This removes them from the first release (narrows sections 4 and 8, phase 4). Unsupported commands must still fail explicitly.
- **Open:** deployment and CI process. The user wants to avoid turning a small setup into weeks of Jenkins work.
- **Checked in `C:\Users\Ra\Code\nixos-config`:** `main` has an active ruleset (`protect-main`). The documented process requires a Jenkins check. The Jenkins lab runs on INTEL, polls GitHub, and its pipeline deploys nothing. `deploy.sh` applies NixOS only, not Compose projects. The host configuration in this checkout already allows TCP 32127 and UDP 48790. Whether that is active on octopi was not checked.

## 19. Repository and CI decisions (2026-11-29)

- Local repo folder: `C:\Users\Ra\Code\nexus-audio`. "Nexus Audio" stays as the product name. The empty `Nexus Audio` folder is to be removed.
- GitHub repository: **public** (user decision). Before the first push, review all files and history for secrets, pairing state, logs and unwanted personal or network details.
- CI: **Jenkins**, reusing the existing controller (user decision). Deployment stays a manual script at first.
- Basic playback, dashboard and delay scope: the defaults proposed in chat apply. Cast from phone, synchronized start, stop, song switch, automatic next queued song, volume. Dashboard requires only speaker status, selection and volume. Per-speaker delay is a config value that must be verified. No pause, resume or seek.
- Windows build agent: run natively on INTEL. INTEL runs Windows 11 Home (`EditionID` = `Core`). Per Docker's install page, Home runs Linux containers only. Microsoft's container base image EULA lists no Home host, and limits client-OS use to test and development.
- ThinkPad: not yet inspected. Needs user approval and an SSH alias.

## 20. THINKPAD client and cross-client comparison (read-only over `ssh thinkpad`, 2026-11-29)

Nothing was started, stopped or changed on THINKPAD. One earlier attempt that piped a script over SSH stdin hung, was stopped, and returned no output.

### THINKPAD as installed
- Windows 11 Professional, user `ra`, Wi-Fi `192.168.1.38`. Output device `Speakers (Realtek(R) Audio)`, 48 kHz, 2 channels.
- Tasks `NexusNativeSyncAdapter` and `NexusNativeSyncAgent`: running, interactive, logon trigger. `/preflight`: ready, agent `IDLE`, observation forwarding enabled. Client ID `THINKPAD`, clock host `192.168.1.81`.
- Also registered, not running, no triggers listed: `NexusNativeSyncPlay` and `Nexus MPV Lab ThinkPad` (older experiments).
- Node 26.13.0 (INTEL: 24.21.0). `yt-dlp` 2026.10.26; `yt-dlp` and `ffmpeg` resolve through WinGet links. `lab\tools` empty. No `.git`.
- Against INTEL: 26 compared files identical, including `bin\nexus-live-wasapi.exe`, `home-v2-adapter.mjs`, `nexus-agent.ps1` and `play-youtube-stream.ps1`. Different: both installer scripts, `native-http-session.mjs`, `run-native-session.mjs` (INTEL has today's timeout edits) and `start-nexus-adapter.ps1`.

### Same playback, both clients (logs ending about 16:12:19)
Internal `songPhaseErrorMs`, absolute, 41 samples each:

| | INTEL (wired) | THINKPAD (Wi-Fi) |
|---|---|---|
| Median | 0.36 ms | 0.17 ms |
| 90th percentile | 25.3 ms | 0.55 ms |
| Maximum | 61.7 ms | 0.73 ms |
| Samples above 1 ms | 18 | 0 |

- THINKPAD maximum rate correction: 648 ppm (INTEL reached 19000 ppm).
- THINKPAD last telemetry line: 158 accepted clock replies, 0 rejected, 0 timeouts, 0 late.
- INTEL's spikes did not appear on THINKPAD in this run. A fault in the shared clock server is therefore unlikely to explain them alone. INTEL cause: **unknown**. One run only.

### Finding: the clients received different start targets
- `START_COMMITTED absoluteHomeNs`: INTEL `422084621445319`, THINKPAD `422084618592030`. **INTEL's target is 2.853 ms later.**
- Renderer source: song position = (`home_ns` - `start_home_ns`) * 48000 / 1e9 (`continuous_song_renderer.hpp`). Each client therefore aligns song sample 0 to its own target. `songPhaseErrorMs` is relative to that target and cannot show a difference between targets.
- Source of per-client targets: HOME sends each client `at` plus a measured clock offset (`home-native-group.mjs` line 41), and each adapter converts that Windows-clock value to clock-server nanoseconds using its own READY marker (`native-start-bridge.mjs`). This matches the risk in section 9.
- Inference: both logs come from the same playback (one run per log, matching times and nearly equal targets). No shared session ID was checked.
- **Not measured:** the acoustic offset. Output device latency also differs between PCs and is uncalibrated.
- Required fix: HOME chooses **one** start value in clock-server time and sends the identical value to all clients. Measure before and after.

### Finding: native path ignores per-speaker delay
- Isolated `server.mjs` passes `fixedDelayMsById` to `nativeGroup.start`. `home-native-group.mjs` only returns it (line 44) and does not add it to `startAt`. The adapter has no `delayMs` reference. The Chromium path does add `c.delayMs` (`server.mjs` line 166).
- Both delays are currently 0, so this did not affect this run. Section 7.9 requires the delay to be applied exactly once.
