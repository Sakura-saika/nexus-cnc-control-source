#!/bin/sh
set -eu

gateway_local_port="${NEXUS_GATEWAY_LOCAL_PORT:-18787}"
gateway_health_url="http://127.0.0.1:${gateway_local_port}/health/live"
gateway_tunnel_pid=""

cleanup() {
  if [ -n "${gateway_tunnel_pid}" ]; then
    kill "${gateway_tunnel_pid}" 2>/dev/null || true
    wait "${gateway_tunnel_pid}" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

if ! curl --fail --silent --max-time 2 "${gateway_health_url}" | grep --quiet '"service":"NexusCncGateway"'; then
  npm run gateway:tunnel &
  gateway_tunnel_pid=$!

  gateway_ready="false"
  for gateway_attempt in 1 2 3 4 5 6 7 8 9 10 11 12; do
    if curl --fail --silent --max-time 2 "${gateway_health_url}" | grep --quiet '"service":"NexusCncGateway"'; then
      gateway_ready="true"
      break
    fi
    sleep 0.25
  done

  if [ "${gateway_ready}" != "true" ]; then
    echo "无法建立 Windows FOCAS 网关隧道" >&2
    exit 1
  fi
fi

echo "FOCAS 网关已连接：${gateway_health_url}"
npm run dev
