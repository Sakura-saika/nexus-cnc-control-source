#!/bin/sh
set -eu

gateway_ssh_target="${NEXUS_GATEWAY_SSH_TARGET:?Set NEXUS_GATEWAY_SSH_TARGET to your Windows gateway SSH user and host}"
gateway_local_port="${NEXUS_GATEWAY_LOCAL_PORT:-18787}"

exec ssh -NT \
  -o BatchMode=yes \
  -o ExitOnForwardFailure=yes \
  -o ServerAliveInterval=30 \
  -o ServerAliveCountMax=3 \
  -L "${gateway_local_port}:127.0.0.1:8787" \
  "${gateway_ssh_target}"
