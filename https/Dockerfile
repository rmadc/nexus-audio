FROM caddy:2.10-alpine
# The port is above 1024, so Caddy needs no capability. With the file capability
# left on, it would not start under cap_drop ALL.
RUN setcap -r /usr/bin/caddy
COPY Caddyfile /etc/caddy/Caddyfile
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --start-interval=2s \
  CMD ["wget", "-q", "-O", "/dev/null", "--no-check-certificate", "https://127.0.0.1:32443/manifest.webmanifest"]
