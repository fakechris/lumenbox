#!/usr/bin/env bash
# Local fixture only. Uses no Kubernetes API, credentials, or installed site config.
set -euo pipefail
cd "$(dirname "$0")"
umask 077
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
for stage in setup private pilot; do
  node render.mjs "$stage" example.json > "$tmp/$stage.yaml"
done
ruby -ryaml - "$tmp" <<'RUBY'
pg = YAML.load_stream(File.read("postgres.yaml"))
db = pg.find { |d| d["kind"] == "StatefulSet" }.fetch("spec")
raise unless pg.any? { |d| d["kind"] == "Service" && d["metadata"]["name"] == db["serviceName"] && d["spec"]["clusterIP"] == "None" }
peers = pg.find { |d| d["kind"] == "NetworkPolicy" }.dig("spec","ingress",0,"from")
%w[setup private pilot].each do |stage|
  raw = File.read(File.join(ARGV[0], stage + ".yaml"))
  raise if raw.include?("REPLACE_") || raw.include?("PROXY_PEER")
  docs = YAML.load_stream(raw)
  of = ->(kind) { docs.select { |d| d["kind"] == kind } }
  raise unless of.call("Secret").empty?
  server = of.call("Deployment").fetch(0).fetch("spec")
  raise unless server["replicas"] == (stage == "setup" ? 0 : 1)
  raise unless server.dig("strategy","type") == "Recreate"
  pod = server["template"]
  web = pod.dig("spec","containers",0)
  env = web["env"].map { |e| [e["name"], e["value"]] }.to_h
  raise unless env.size == web["env"].size && env["AGENTBOX_IMAGE"] == web["image"]
  raise unless env["AGENTBOX_PUBLIC_URL"] == "https://team.example.invalid"
  raise unless env["AGENTBOX_MCP_FACE_URL"] == "http://agentbox-organisation:7777"
  raise unless env["AGENTBOX_EXPOSURE"] == (stage == "pilot" ? "public" : "private")
  raise unless env.key?("AGENTBOX_PILOT_CLIENTS") == (stage == "pilot")
  raise unless of.call("NetworkPolicy").size == (stage == "pilot" ? 1 : 0)
  ports = of.call("Service").map do |svc|
    s = svc["spec"]
    raise unless (s["type"] || "ClusterIP") == "ClusterIP"
    raise unless s["selector"].all? { |k,v| pod["metadata"]["labels"][k] == v }
    p = s["ports"].fetch(0)
    raise unless p["targetPort"] == (p["port"] == 7777 ? "web" : 7780)
    p["port"]
  end
  raise unless ports.sort == (stage == "pilot" ? [7777,7780] : [7777])
  jobs = of.call("Job")
  raise unless jobs.size == (stage == "setup" ? 1 : 0)
  next if jobs.empty?
  job = jobs.first.dig("spec","template","spec")
  [pod, jobs.first.dig("spec","template")].each do |t|
    raise unless peers.any? { |p| p.dig("namespaceSelector","matchLabels","kubernetes.io/metadata.name") == "agentbox" &&
      p.dig("podSelector","matchLabels").all? { |k,v| t["metadata"]["labels"][k] == v } }
  end
  init = job["containers"].first
  raise unless init["image"] == web["image"] && init["env"].first["value"] == env["AGENTBOX_HOME"]
  raise unless job["volumes"].sort_by { |v| v["name"] } == pod["spec"]["volumes"].sort_by { |v| v["name"] }
  raise unless init["volumeMounts"].sort_by { |v| v["name"] } == web["volumeMounts"].sort_by { |v| v["name"] }
end
RUBY
sed 's/organisation-pilot.agentbox.svc.cluster.local/127.0.0.1/' example.json > "$tmp/local.json"
sed 's/organisation-pilot.agentbox.svc.cluster.local/organisation-pilot/' example.json > "$tmp/short.json"
node render.mjs nginx "$tmp/short.json" > "$tmp/short.conf"
grep -q 'proxy_pass http://organisation-pilot:7780;' "$tmp/short.conf"
node render.mjs nginx "$tmp/local.json" > "$tmp/site.conf"
grep -q 'proxy_pass http://127.0.0.1:7780;' "$tmp/site.conf"
! grep -q '7777' "$tmp/site.conf" || exit 1
sed 's/team.example.invalid/bad;host/' example.json > "$tmp/bad.json"
if node render.mjs nginx "$tmp/bad.json" >/dev/null 2>&1; then exit 1; fi
cd "$tmp"
mkdir tls logs
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -addext subjectAltName=DNS:team.example.invalid -subj /CN=team.example.invalid \
  -keyout tls/enterprise.key -out tls/enterprise.crt 2>/dev/null
echo 'events {} http { include site.conf; }' > nginx.conf
nginx -t -p "$tmp/" -c nginx.conf
# Exercise the real edge against a loopback-only HTTP echo server.
read -r edge upstream < <(ruby -rsocket -e 's = 2.times.map { TCPServer.new("127.0.0.1",0) }; puts s.map { |x| x.addr[1] }.join(" ")')
sed -e "s/listen 443/listen 127.0.0.1:$edge/g" -e "s/127.0.0.1:7780/127.0.0.1:$upstream/" site.conf > local.conf
cat > nginx.conf <<CONF
daemon off;
events {}
http {
  include local.conf;
  server {
    listen 127.0.0.1:$upstream;
    return 200 "\$host|\$http_x_forwarded_proto|\$http_x_forwarded_for|\$http_x_agentbox_identity";
  }
}
CONF
nginx -p "$tmp/" -c nginx.conf &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; wait "$pid" || true; rm -rf -- "$tmp"' EXIT
for route in / /api/v1/meta /api/v1/auth/providers /auth/dingtalk/callback /api/upload /bootstrap /mcp /api/operator-session /api/v1/auth/pair /api/v1/devices; do
  code=$(curl --noproxy '*' --cacert tls/enterprise.crt --retry 3 --retry-connrefused --max-time 5 \
    --resolve "team.example.invalid:$edge:127.0.0.1" -s -A Mozilla/5.0 -H 'Host: team.example.invalid' \
    -H 'X-Forwarded-For: 192.0.2.2' -H 'X-Agentbox-Identity: example' -o body -D headers \
    -w '%{http_code}' "https://team.example.invalid:$edge$route")
  echo "$route $code"
  grep -qi 'cache-control: private, no-store' headers
  case "$route" in
    /|/api/v1/meta|/api/v1/auth/providers|/auth/dingtalk/callback|/api/upload)
      test "$code" = 200
      test "$(cat body)" = 'team.example.invalid|https|127.0.0.1|' ;;
    *) test "$code" = 404 ;;
  esac
done
# Expect lets the edge evaluate the size before the client transmits any bytes.
for route in /api/upload /api/v1/uploads; do
  code=$(curl --noproxy '*' --cacert tls/enterprise.crt --max-time 5 \
    --resolve "team.example.invalid:$edge:127.0.0.1" -s -A Mozilla/5.0 -H 'Host: team.example.invalid' \
    -H 'Content-Length: 41943040' -H 'Expect: 100-continue' -X POST -o /dev/null \
    -w '%{http_code}' "https://team.example.invalid:$edge$route")
  echo "$route 40 MiB declared: $code"
  if [ "$route" = /api/upload ]; then test "$code" = 200; else test "$code" = 413; fi
done
