# Delivery plan: Argo CD for the containers, Ansible for the speakers

Status: planned, revised 2026-12-21 (first decided 2026-12-19). Built so far:
the CI workflow, the Argo CD hub on naked, and the local DNS and DHCP under
"Names". This is a learning and portfolio exercise, so it is deliberately larger
than Nexus needs.

The first version of this plan made octopi the production node and kept naked
as hub and test only. That changed when naked turned out to have the RAM, a
5 W idle draw and a battery that rides out short power cuts, while octopi has
2 GB and dies with the mains. Production Nexus now runs on naked, and octopi is
left as it is.

## Today

- CI (`.github/workflows/build.yml`) builds and tests every part and stamps
  each speaker binary with its commit and hashes.
- `scripts/deploy-*.ps1` run on INTELI7. They fetch the CI build with `gh`, copy
  it over SSH, verify hashes and start it. This is push-based delivery.
- Server parts (HOME, clock, song store, HTTPS) are built from source on octopi
  by `docker compose build` during `deploy-server.ps1`.
- naked (Dell Latitude E6330, Core i5-3340M with 2 cores and 4
  threads, 12 GB, 238 GB SSD, about 5 W idle) runs k3s and Argo CD, set up by
  `playbooks/naked.yml` in **homelab-ansible**.

## Target

| Part | Tool | Style |
|---|---|---|
| Build, test, publish images | GitHub Actions in this repository | CI |
| Same build as a second pipeline | Jenkins on naked, a `Jenkinsfile` here | CI |
| HOME, clock, song store, HTTPS | Argo CD applying manifests from Git | Pull-based (GitOps) |
| Speaker clients | Ansible, later AWX | Push-based |

GitHub Actions keeps gating pull requests. The Jenkins pipeline builds the same
targets as an exercise. It replaces Actions only if it proves reliable.

Repositories, named after what they hold:

- **nexus-audio** (public): code and CI. Unchanged.
- **homelab-k8s** (public, no secrets): Kubernetes manifests for every app on
  the cluster, not only Nexus. `apps/<name>/` holds one app (a base and
  `overlays/test`, `overlays/prod` in Kustomize); `clusters/` says which apps
  run where. Argo CD watches it, one Application per app path. After each
  build, CI proposes an image tag bump in `apps/nexus/overlays/`; test merges
  automatically, prod needs a manual merge and a manual sync. `main` is
  protected, so nothing is pushed to it directly.
- **homelab-ansible** (private): inventory, roles (base system, k3s node, Argo
  CD, Nexus speaker) and naked's playbook. Secrets stay in Ansible Vault or AWX
  credentials.
- **homelab-compose** (private): the Docker Compose stacks now in
  `nixos-config/containers/`, deployed by Dockhand. Split out last, because it
  needs a history-preserving move.
- **nixos-config**: host configurations and modules only, once the Compose
  stacks have left. It is renamed **homelab-nixos** at the end, to match the
  others.

Public repositories need no read credential for Argo CD. Pushing the tag bump,
pulling private images and every real secret still need credentials, kept out of
Git or encrypted in it (Sealed Secrets or SOPS).

## Environments

- **prod**: namespace `nexus-prod` on naked. The clock server uses `hostPort` or
  `hostNetwork` for UDP 48790, because that port is outside the NodePort range
  and real speakers must reach it.
- **test**: namespace `nexus-test` on the same cluster, completely virtual. It
  uses plain internal Services (no host ports), so it cannot collide with prod,
  and no speaker is attached. Smoke checks only: HOME's own health check (it
  reads `/api/state`) as the readiness probe, and an Argo CD post-sync Job that
  calls HOME and the clock and fails the sync if they do not answer. A virtual
  speaker (the Linux client with a null audio sink) and a real test speaker are
  possible later; neither is planned.
- **octopi path**: octopi keeps running Nexus as plain Docker, deployed as
  today. The same CI images (aarch64 and amd64) can run on the cluster or on the
  Pi, so the pipeline can show both.
- Namespaces cannot be renamed in Kubernetes. A change means a new namespace,
  a redeploy and a prune of the old one, which is cheap while there is little
  state. The names are set in one place, each overlay's `namespace:` line.
- A second cluster (for example ubuntutop) can be registered in Argo CD later as
  a spoke, to practise the hub-and-spoke setup.

## Machines

- **naked**: Argo CD hub, production Nexus, the virtual test copy, and Jenkins
  and other services moved off INTELI7. The lid switch is missing, so closing
  the lid cannot suspend it.
- **octopi (2 GB, `192.168.1.81`)**: unchanged for now. It keeps OctoPrint,
  Erika, the Telegram bots and the Docker-based Nexus. It also serves as the
  Arm build agent (see Jenkins).
- **INTELI7**: draws more than 100 W idle (measured by the owner), so services
  move off it to naked where they fit. It stays a speaker and a build machine.
- **Speakers**: INTELI7, THINKPAD, RAPTOP, TAPEPI and BEDDY, installed by
  Ansible once the server side runs through Argo.
- A table of each machine's CPU, RAM, disk, OS, idle power and role will live
  in `docs/inventory.md` (not written yet).

## Names (DNS)

Decided 2026-12-20, built and cut over 2026-12-21. naked's side is the `dns`
role in **homelab-ansible**; octopi's is kept in **nixos-config** and is not on
its `main` yet, so deploying octopi from `main` turns its DHCP off.

- DHCP is served by naked and octopi, each with its own dynamic range, instead
  of the router, whose table holds only 20 reservations. Reservations live next
  to the records in **homelab-ansible**. After a change, run naked's playbook
  and copy the files to octopi.
- Failover with naked down is **not tested**.
- Local names live under `ra.mad`. It is not a delegated top-level domain
  (checked against 1.1.1.1), so nothing leaks and nothing clashes today. The
  local resolver must answer for it and never forward it upstream. A trusted
  certificate needs a real domain, which stays a later step.
- Two resolvers, naked (primary) and octopi (secondary), share one floating
  address managed by `keepalived` (VRRP). Clients get that single address from
  DHCP, so a dead server does not make every lookup wait for a timeout, and
  failover takes seconds. This needs both machines on the same network segment.
- The resolver runs on the host, not in k3s, so the names still work when the
  cluster is down. octopi needs one that costs a few MB, such as `dnsmasq`.
- The records come from one file kept in one repository and are deployed to
  both machines in the same run. Two diverging copies are the worst failure:
  an "unknown name" answer is final and clients do not ask the other server.
  Local records use a short TTL (about 60 seconds) and a low negative TTL.
- Create a record before anything first asks for it, so no client caches a
  "does not exist" answer.
- Nexus can then use a name such as `nexus.ra.mad`, and moving production
  between naked and octopi is one record change.
- The floating address is `192.168.1.10`. The router (O2 RTF8115VW) has three
  DHCP pools: 33 to 199 (the default, where our devices are), 200 to 223 (label
  IAL, its own DNS) and 230 to 250 (label TEF_IOT). `.10` is outside all three,
  and nothing answered for it before it was taken (ping, ARP and `arping -U` all
  empty). Our DHCP hands out the floating address as the only DNS server.
- Tested 2026-12-20, wired only: naked and octopi can each hold `.10` and a PC
  resolves it to the holder's MAC, so the router accepts two IPs on one MAC and
  the address moving between MACs. Not tested: overwriting a fresh stale ARP
  entry, Wi-Fi clients, the router's own table.
- naked has a static address, `192.168.1.48`, because a DHCP server cannot lease
  its own. octopi is static too. Neither machine uses the floating address for
  its own lookups, so a reboot of both at once does not leave them asking an
  address nobody holds.
- `keepalived` runs with a health check on the resolver, so the address also
  moves when only the DNS service dies. naked has the higher VRRP priority.

## Jenkins

- Controller on the k3s cluster as an Argo-managed app in `homelab-k8s`, with a
  throwaway pod per Linux x86_64 build (in an open pull request there).
- arm64 and armhf builds: an agent on octopi. A Pi 4 with a 64-bit kernel can
  usually run 32-bit code natively inside a 32-bit container; this is not
  yet verified on octopi. QEMU emulation on naked is too slow (naked's CPU is a
  2013 dual core). The risk of an out-of-memory kill on octopi during a build
  is accepted. Builds should be memory-capped so that a build, not Nexus, is
  the thing that dies. BEDDY is the only real 32-bit speaker.
- Windows x64 builds: THINKPAD as an on-demand agent. Jenkins can take an
  agent online only when a job waits, and the launch command can wake THINKPAD
  first (it wakes on an RDP connection) and start the agent over SSH. Jenkins
  then puts it offline when idle. This is from memory of Jenkins' features and
  needs checking.
- GitHub cannot reach a LAN Jenkins, so Jenkins polls the repository.

## Order

1. CI builds and pushes images for HOME, clock, song store and HTTPS (aarch64
   and amd64) to GHCR, tagged with the commit. Done when one green build
   publishes all four.
2. Add the Nexus manifests to **homelab-k8s** (created, with a README and a
   protected `main`, but no app yet): the base, `nexus-test` and `nexus-prod`.
   Done when Argo on naked runs the virtual test copy and its smoke Job passes.
3. Check the clock's timing on naked against octopi before pointing any
   speaker at it, using the existing measurements.
4. Move production: point the speakers at naked. octopi stays as the fallback.
5. Automate the tag bump from CI. Then secrets: Sealed Secrets or SOPS.
6. Write `docs/inventory.md`. Move services from INTELI7 to naked. Start the
   Jenkins pipeline: Linux x86_64 first, then the octopi Arm agent, then the
   on-demand THINKPAD agent.
7. Speakers: the Ansible repository, then AWX on naked if it fits.
   `deploy-server.ps1` is retired once nothing deploys that way; the speaker
   scripts stay until Ansible replaces them.

## Numbers from the earlier octopi-as-prod plan

Measured 2026-12-19, one snapshot each. Kept because octopi may still host
things, and because they explain why it was not chosen for k3s:

- octopi: 1806 MB total, 1109 MB used, 697 MB available, no swap. The 14
  containers use about 553 MB. The Docker daemon, containerd and the 14 shims
  are about 300 MB of the rest.
- k3s server on ubuntutop (an x86_64 laptop, with Argo CD, KubeView, Traefik):
  900 MB resident at default settings, of which most was unreleased heap.
  Capped at 400 MiB it ran the garbage collector continuously (about 1.8 cores);
  at 500 MiB it settled at about 0.16 cores and 488 MB. naked has 12 GB, so a
  cap is optional there.
- The earlier idea of moving OctoPrint, Erika and the bots to a 1 GB Pi 4 and
  wiping octopi is parked. It is only needed if octopi must become a k3s node.

## Open

- Does the clock keep its timing on naked, a laptop whose CPU may sleep deeply
  between packets? Measure before moving production.
- naked is a single machine with one SSD. Production now depends on it, on its
  battery (about 69% of its design capacity) and on the router and switch
  staying powered too.
- Can two HOMEs with different names run on one network, as the test copy would
  need if it ever gets a real speaker? Not checked.
- HOME, song store and HTTPS keep state in volumes (`home-config.json`, pairing,
  the event log, song data, the certificate key). Plan where these live on
  naked and how to copy them from octopi.
- A trusted certificate for the lab web interfaces is optional. Chrome refuses
  to fill saved passwords on self-signed pages; Firefox does not. A free
  DuckDNS name with a Let's Encrypt DNS-01 certificate would fix it for every
  browser without installing anything on devices, but it has not been tried.
