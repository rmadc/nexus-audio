# Delivery plan: Argo CD for the containers, Ansible for the speakers

Status: planned, decided 2026-12-19. Nothing below is built except the CI
workflow and the Argo CD hub on naked. This is a learning and portfolio
exercise, so it is deliberately larger than Nexus needs. A production Nexus
must keep working with only octopi and the speakers running.

## Today

- CI (`.github/workflows/build.yml`) builds and tests every part and stamps
  each speaker binary with its commit and hashes.
- `scripts/deploy-*.ps1` run on INTELI7. They fetch the CI build with `gh`, copy
  it over SSH, verify hashes and start it. This is push-based delivery.
- Server parts (HOME, clock, song store, HTTPS) are built from source on octopi
  by `docker compose build` during `deploy-server.ps1`.
- naked (Debian 13, 12 GB, about 5 W) runs k3s and Argo CD, set up by an
  Ansible playbook kept on that machine (`~/naked.yml`, not in any repository).

## Target

| Part | Tool | Style |
|---|---|---|
| Build, test, publish images | GitHub Actions in this repository | CI |
| HOME, clock, song store, HTTPS | Argo CD applying manifests from Git | Pull-based (GitOps) |
| Speaker clients | Ansible, later AWX | Push-based |

Repositories, named after what they hold:

- **nexus-audio** (public): code and CI. Unchanged.
- **homelab-k8s** (public, no secrets): Kubernetes manifests for every app on
  the clusters, not only Nexus. `apps/<name>/` holds one app (a base and
  `overlays/test`, `overlays/prod` in Kustomize); `clusters/test` and
  `clusters/prod` say which apps run where. Argo CD watches it, one Application
  per app path. After each build, CI proposes an image tag bump in
  `apps/nexus/overlays/`; test merges automatically, prod needs a manual merge
  and a manual sync. `main` is protected, so nothing is pushed to it directly.
- **homelab-ansible** (private): inventory, roles (base Debian, k3s node, Argo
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

## Machines

- **naked**: Argo CD hub and the test cluster. Argo deploys the test copy into
  the cluster it runs in.
- **octopi (2 GB, `192.168.1.81`)**: wiped and rebuilt as the production node
  (NixOS with `services.k3s`, add-ons trimmed, Go heap capped). It keeps its
  address so that clients do not change. Argo CD on naked registers it as a
  second cluster.
- **New Pi 4 (1 GB)**: boots a trimmed clone of octopi's current card and keeps
  OctoPrint, Erika and the Telegram bots as plain Docker. It takes the
  `octopi` name, since it is then the OctoPrint host; Nexus needs a new name or
  address for the production node.
- **Speakers**: INTELI7, THINKPAD, RAPTOP, TAPEPI and BEDDY, installed by
  Ansible once the server side runs through Argo.

## Order

1. CI builds and pushes images for HOME, clock, song store and HTTPS (aarch64
   and amd64) to GHCR, tagged with the commit. Done when one green build
   publishes all four.
2. Add the Nexus manifests and a test overlay to **homelab-k8s** (created, with
   a README and a protected `main`, but no app yet). The clock needs UDP 48790,
   which is outside the NodePort range, so it uses `hostPort` or `hostNetwork`.
   Done when Argo on naked runs the test copy and HOME plays on a test
   speaker.
3. Automate the tag bump from CI.
4. Secrets: Sealed Secrets or SOPS.
5. Hardware: trim the clone on the 1 GB Pi and check it fits, then wipe octopi
   into the production node and register it in Argo.
6. Speakers: the Ansible repository, then AWX on naked if it fits.
   `deploy-server.ps1` is retired; the speaker scripts stay until Ansible
   replaces them.

## Numbers behind the hardware choice

Measured 2026-12-19, one snapshot each:

- octopi: 1806 MB total, 1109 MB used, 697 MB available, no swap. The 14
  containers use about 553 MB. The Docker daemon, containerd and the 14 shims
  are about 300 MB of the rest.
- k3s server on ubuntutop (an x86_64 laptop, with Argo CD, KubeView, Traefik):
  900 MB resident at default settings, of which most was unreleased heap.
  Capped at 400 MiB it ran the garbage collector continuously (about 1.8 cores);
  at 500 MiB it settled at about 0.16 cores and 488 MB. A node with only the
  Nexus pods should need less. The real figure comes from the Pi itself.
- A 1 GB Pi running only OctoPrint, Erika, the bots and Alloy is estimated at
  about 770 MB used of roughly 900 MB. That is tight; check it before moving.

## Open

- Can the printer's USB cable (and webcam) reach the 1 GB Pi?
- How much state do Erika and the Telegram bots keep?
- HOME, song store and HTTPS keep state in volumes (`home-config.json`, pairing,
  the event log, song data, the certificate key). Copy them before the wipe.
- A trusted certificate for the lab web interfaces is optional. Chrome refuses
  to fill saved passwords on self-signed pages; Firefox does not. A free
  DuckDNS name with a Let's Encrypt DNS-01 certificate would fix it for every
  browser without installing anything on devices, but it has not been tried.
