#!/bin/sh
# Runs on the Linux host, from scripts/deploy-server.ps1. Makes the dashboard's
# certificate once. Its CA key is deleted right after signing, so trusting
# ca.crt on a phone trusts this one certificate and nothing that could be made
# later. To renew, delete the folder, deploy again and install the new ca.crt.
# Usage: sh -s <address>
set -eu
address=$1
dir="${HOME:?}/nexus-audio/https"
if [ -e "$dir/dashboard.crt" ] && [ -e "$dir/dashboard.key" ] && [ -e "$dir/ca.crt" ]; then
  echo "certificate kept"; exit 0
fi
umask 077
mkdir -p "$dir"
# In memory, so the CA key never reaches the disk.
work=$(mktemp -d /dev/shm/nexus-ca.XXXXXX)
trap 'rm -rf -- "${work:?}"' EXIT
openssl req -x509 -newkey rsa:2048 -nodes -days 1825 -subj '/CN=Music Nexus dashboard' \
  -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' -addext 'keyUsage=critical,keyCertSign' \
  -keyout "$work/ca.key" -out "$dir/ca.crt" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj "/CN=$address" -keyout "$dir/dashboard.key" -out "$work/leaf.csr" 2>/dev/null
printf '%s\n' "subjectAltName=IP:$address" 'basicConstraints=critical,CA:FALSE' \
  'keyUsage=critical,digitalSignature,keyEncipherment' 'extendedKeyUsage=serverAuth' > "$work/leaf.ext"
openssl x509 -req -in "$work/leaf.csr" -CA "$dir/ca.crt" -CAkey "$work/ca.key" -set_serial "0x$(openssl rand -hex 16)" \
  -days 1825 -extfile "$work/leaf.ext" -out "$dir/dashboard.crt" 2>/dev/null
openssl verify -CAfile "$dir/ca.crt" "$dir/dashboard.crt" >/dev/null
echo "certificate made; CA key deleted"
