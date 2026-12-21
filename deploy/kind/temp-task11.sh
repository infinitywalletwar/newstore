#!/usr/bin/env bash
# TEMPORARY (Task 11's Intel burst-stall diagnosis; reverted before review). Changes no value of the system.
#   env                    once: the runner (lscpu, kernel, memory, swap, disks), where the pods run, Postgres's WAL
#                          settings and pg_test_fsync on Postgres's own volume
#   run <label> job <n>    one run of last-copy.js as the Job k6 with <n> buyers, after every autoscaler is at its
#                          minimum. While it runs, every second: the runner (CPU incl. steal and iowait, PSI, swap,
#                          disk latency and flushes), every container of inventory, orders, gateway, postgres, k6 and
#                          keycloak from inside its kind node (deploy/kind/temp-task11-node.sh: cgroup CPU, throttling,
#                          PSI, page faults, threads by state and name, sockets and their queues), and Postgres
#                          (sessions by state and wait, blocked sessions and their blockers, WAL, checkpoints,
#                          commits). After it: the round-4 diagnosis (the server's own count, request histograms,
#                          Orders' calls to Inventory, Kestrel, thread pool, Npgsql, CPU every 10 s, the k6 pod's
#                          throttling, logs), plus GC, lock contention and active requests, and Tempo's slowest traces.
#                          Round 2 adds the packet path: per pod network namespace the TCP and IP counters, eth0's
#                          drops and `ss -tinoe` of the sockets with Send-Q; per node conntrack, NFQUEUE, interface
#                          drops and nftables counters; on the runner its interface drops and conntrack.
#   run <label> host       the same, with k6 in a container on the runner through the front door
#   tempo                  Tempo's working set since the cluster started, and its restarts
set -uo pipefail
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"
work="$(mktemp -d)"
prom=http://localhost:3000/api/datasources/proxy/uid/prometheus/api/v1
tempo=http://localhost:3000/api/datasources/proxy/uid/tempo
promql() { curl -fsS --get "$prom/query" --data-urlencode "query=$1"; }
promrange() { curl -fsS --get "$prom/query_range" --data-urlencode "query=$1" --data-urlencode "start=$2" --data-urlencode "end=$3" --data-urlencode step=10; }
primary="$(k -n data get cluster postgres -o jsonpath='{.status.currentPrimary}')"
psql_in() { k -n data exec "$primary" -c postgres -- psql -At -F' ' -d "$1" -c "$2"; }
workers() { k get nodes -o name | sed 's|node/||' | grep -v control-plane; }

# One line a second: sessions of orders and inventory by state and wait, the background processes that are not idle,
# the blocked sessions, the blocker with the most waiters and the root blocker (blocked by nobody, oldest transaction),
# the oldest active query, and the cumulative WAL, WAL I/O, checkpoint and per-database commit counters.
read -r -d '' sample_sql << 'SQL'
SELECT to_char(clock_timestamp(), 'HH24:MI:SS.MS')
  || ' act[' || coalesce((SELECT string_agg(k || '=' || c, ' ' ORDER BY c DESC, k) FROM (
       SELECT datname || ':' || replace(state, ' ', '_') || ':' || coalesce(wait_event_type || '.' || wait_event, 'cpu') AS k, count(*) AS c
       FROM pg_stat_activity WHERE backend_type = 'client backend' AND datname IN ('orders', 'inventory') AND state <> 'idle'
       GROUP BY 1) x), '') || ']'
  || ' idle=' || coalesce((SELECT string_agg(datname || ':' || n, ',' ORDER BY datname) FROM (SELECT datname, count(*) n FROM pg_stat_activity
       WHERE backend_type = 'client backend' AND state = 'idle' AND datname IN ('orders', 'inventory') GROUP BY 1) i), '-')
  || ' bg[' || coalesce((SELECT string_agg(replace(backend_type, ' ', '_') || ':' || coalesce(wait_event_type || '.' || wait_event, 'cpu'), ' ' ORDER BY backend_type)
       FROM pg_stat_activity WHERE backend_type IN ('walwriter', 'checkpointer', 'background writer', 'autovacuum worker', 'io worker')
       AND coalesce(wait_event, '') NOT IN ('WalWriterMain', 'CheckpointerMain', 'BgwriterHibernate', 'BgwriterMain', 'IoWorkerMain')), '') || ']'
  || ' blocked=' || (SELECT count(*) FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0)
  || ' top-blocker=' || coalesce((SELECT b.blocker || ':' || a.datname || ':' || replace(a.state, ' ', '_') || ':' || coalesce(a.wait_event_type || '.' || a.wait_event, 'cpu')
       || ':xact=' || round(extract(epoch FROM clock_timestamp() - a.xact_start)::numeric, 2) || 's:waiters=' || b.n
       || ':' || left(regexp_replace(a.query, '\s+', ' ', 'g'), 40)
       FROM (SELECT blocker, count(*) n FROM pg_stat_activity, unnest(pg_blocking_pids(pid)) AS blocker GROUP BY blocker ORDER BY n DESC LIMIT 1) b
       JOIN pg_stat_activity a ON a.pid = b.blocker), '-')
  || ' root-blocker=' || coalesce((SELECT a.pid || ':' || a.datname || ':' || replace(a.state, ' ', '_') || ':' || coalesce(a.wait_event_type || '.' || a.wait_event, 'cpu')
       || ':xact=' || round(extract(epoch FROM clock_timestamp() - a.xact_start)::numeric, 2) || 's'
       FROM pg_stat_activity a WHERE cardinality(pg_blocking_pids(a.pid)) = 0
       AND a.pid IN (SELECT unnest(pg_blocking_pids(pid)) FROM pg_stat_activity) ORDER BY a.xact_start LIMIT 1), '-')
  || ' oldest-active=' || coalesce((SELECT round(extract(epoch FROM max(clock_timestamp() - query_start))::numeric, 1)::text FROM pg_stat_activity
       WHERE backend_type = 'client backend' AND state = 'active' AND datname IN ('orders', 'inventory')), '-') || 's'
  || ' wal=' || (SELECT wal_records || '/' || wal_bytes || '/' || wal_buffers_full FROM pg_stat_wal)
  || ' walio=' || (SELECT coalesce(sum(writes), 0) || '/' || coalesce(sum(fsyncs), 0) FROM pg_stat_io WHERE object = 'wal')
  || ' ckpt=' || (SELECT num_timed || '/' || num_requested || '/' || buffers_written || '/' || round(write_time) || '/' || round(sync_time) FROM pg_stat_checkpointer)
  || ' db=' || coalesce((SELECT string_agg(datname || ':' || xact_commit || ':' || xact_rollback || ':' || deadlocks || ':' || blks_read, ',' ORDER BY datname)
       FROM pg_stat_database WHERE datname IN ('orders', 'inventory')), '-')
SQL
wal_sql="SELECT 'wal ' || wal_records || ' records ' || wal_bytes || ' bytes ' || wal_buffers_full || ' buffers_full' FROM pg_stat_wal
  UNION ALL SELECT 'io ' || backend_type || ' ' || context || ' writes=' || coalesce(writes, 0) || ' fsyncs=' || coalesce(fsyncs, 0)
  || ' write_time=' || coalesce(write_time, 0) || ' fsync_time=' || coalesce(fsync_time, 0)
  FROM pg_stat_io WHERE object = 'wal' AND coalesce(writes, 0) + coalesce(fsyncs, 0) > 0"
restarts() {
    k get pods -n observability -o json | jq -r '.items[] | .metadata.name as $p | .status.containerStatuses[]?
        | select(.restartCount > 0) | "\($p)/\(.name): \(.restartCount) restarts, last \(.lastState.terminated.reason // "-") \(.lastState.terminated.startedAt // "-") to \(.lastState.terminated.finishedAt // "-")"'
}
histogram() { # <job> <label matcher> <window s>: requests by status and by bucket (cumulative, le in seconds)
    promql "sum by (http_response_status_code, le) (increase(http_server_request_duration_seconds_bucket{job=\"$1\", $2}[${3}s]))" \
        | jq -r '[.data.result[] | {s: (.metric.http_response_status_code // "-"), le: .metric.le, v: (.value[1] | tonumber | round)}]
            | group_by(.s)[] | "  status \(.[0].s): " + ([.[] | select(.le == "+Inf" or ((.le | tonumber) >= 0.5))] | sort_by(.le | if . == "+Inf" then 1e9 else tonumber end) | map("<=\(.le)s \(.v)") | join("  "))'
}

# The runner, every second until $work/host.stop exists: CPU % (user, system, iowait, steal, idle), runnable and
# blocked tasks, PSI stall ms (some/full) for cpu, io and memory, swapped pages in/out, major faults, and per disk: reads
# and writes a second, the mean write and flush latency (ms), the queue in flight and the % of time busy.
host_sampler() {
    local -A prev=()
    local line k v dev now last dt first=1 key
    last="${EPOCHREALTIME/./}"
    while [ ! -e "$work/host.stop" ]; do
        now="${EPOCHREALTIME/./}"; dt=$(( (now - last) / 1000 )); last=$now
        local out="H $(printf '%(%H:%M:%S)T' -1) dt=$dt"
        local -a c
        read -r -a c < /proc/stat   # cpu user nice system idle iowait irq softirq steal
        local tot=$(( c[1] + c[2] + c[3] + c[4] + c[5] + c[6] + c[7] + c[8] ))
        local dtot=$(( tot - ${prev[tot]:-$tot} )) du=$(( c[1] + c[2] - ${prev[us]:-0} )) ds=$(( c[3] + c[6] + c[7] - ${prev[sy]:-0} ))
        local di=$(( c[4] - ${prev[id]:-0} )) dw=$(( c[5] - ${prev[wa]:-0} )) dst=$(( c[8] - ${prev[st]:-0} ))
        prev[tot]=$tot; prev[us]=$(( c[1] + c[2] )); prev[sy]=$(( c[3] + c[6] + c[7] )); prev[id]=${c[4]}; prev[wa]=${c[5]}; prev[st]=${c[8]}
        (( dtot > 0 )) || dtot=1
        out+=" us=$(( du * 100 / dtot )) sy=$(( ds * 100 / dtot )) wa=$(( dw * 100 / dtot )) st=$(( dst * 100 / dtot )) id=$(( di * 100 / dtot ))"
        while read -r k v; do
            case $k in procs_running) out+=" run=$v" ;; procs_blocked) out+=" blk=$v" ;; esac
        done < /proc/stat
        for k in cpu io memory; do
            local kind a b cc t s=0 f=0
            if [ -r "/proc/pressure/$k" ]; then
                while read -r kind a b cc t; do t="${t#total=}"; if [ "$kind" = some ]; then s=$t; else f=$t; fi; done < "/proc/pressure/$k"
            fi
            out+=" psi_$k=$(( (s - ${prev[ps$k]:-$s}) / 1000 ))/$(( (f - ${prev[pf$k]:-$f}) / 1000 ))"; prev[ps$k]=$s; prev[pf$k]=$f
        done
        while read -r k v; do
            case $k in pswpin | pswpout | pgmajfault) out+=" $k=$(( v - ${prev[$k]:-$v} ))"; prev[$k]=$v ;; esac
        done < /proc/vmstat
        while read -r -a c; do
            dev="${c[2]}"
            [[ $dev =~ ^(sd[a-z]+|nvme[0-9]+n[0-9]+|vd[a-z]+)$ ]] || continue
            # 3 reads, 6 ms reading, 7 writes, 10 ms writing, 11 in flight, 12 ms busy, 18 flushes, 19 ms flushing (0-based)
            local r=${c[3]} w=${c[7]} wms=${c[10]} busy=${c[12]} fl=${c[18]:-0} flms=${c[19]:-0}
            local dr=$(( r - ${prev[$dev.r]:-$r} )) dwr=$(( w - ${prev[$dev.w]:-$w} )) dwms=$(( wms - ${prev[$dev.wms]:-$wms} ))
            local dbusy=$(( busy - ${prev[$dev.busy]:-$busy} )) dfl=$(( fl - ${prev[$dev.fl]:-$fl} )) dflms=$(( flms - ${prev[$dev.flms]:-$flms} ))
            prev[$dev.r]=$r; prev[$dev.w]=$w; prev[$dev.wms]=$wms; prev[$dev.busy]=$busy; prev[$dev.fl]=$fl; prev[$dev.flms]=$flms
            out+=" | $dev r=$dr w=$dwr wawait=$(( dwr > 0 ? dwms / dwr : 0 )) fl=$dfl flawait=$(( dfl > 0 ? dflms / dfl : 0 )) q=${c[11]} util=$(( dt > 0 ? dbusy * 100 / dt : 0 ))"
        done < /proc/diskstats
        # The runner's own network namespace (the kind network's bridge and the nodes' veths): interface drops,
        # conntrack entries and the per-CPU statistics that moved, and IP and TCP counters that moved.
        local d rd td ifs="" isum=0 cnt max
        for d in /sys/class/net/*; do
            read -r rd < "$d/statistics/rx_dropped" 2> /dev/null || continue
            read -r td < "$d/statistics/tx_dropped" 2> /dev/null || continue
            local a=$(( rd - ${prev[if.${d##*/}.r]:-$rd} )) b=$(( td - ${prev[if.${d##*/}.t]:-$td} ))
            prev[if.${d##*/}.r]=$rd; prev[if.${d##*/}.t]=$td
            if (( a + b > 0 )); then isum=$(( isum + a + b )); ifs+=" ${d##*/}:rx$a/tx$b"; fi
        done
        read -r cnt < /proc/sys/net/netfilter/nf_conntrack_count 2> /dev/null || cnt="?"
        read -r max < /proc/sys/net/netfilter/nf_conntrack_max 2> /dev/null || max="?"
        out+=" | if_drops=$isum${ifs:0:200} ct=$cnt/$max"
        while read -r k v; do
            case $k in found | search_restart | delete | delete_list | ignore) continue ;; esac
            local dd=$(( v - ${prev[ct.$k]:-$v} )); prev[ct.$k]=$v
            (( dd != 0 )) && out+=" ct_$k=$dd"
        done < <(awk 'function h(s,   i, n) { n = 0; s = toupper(s); for (i = 1; i <= length(s); i++) n = n * 16 + index("0123456789ABCDEF", substr(s, i, 1)) - 1; return n }
                 NR == 1 { for (i = 1; i <= NF; i++) k[i] = $i; next } { for (i = 1; i <= NF; i++) if (k[i] != "entries") s[k[i]] += h($i) }
                 END { for (i in s) print i, s[i] }' /proc/net/stat/nf_conntrack 2> /dev/null | sort)
        while read -r k v; do
            local dd=$(( v - ${prev[mib.$k]:-$v} )); prev[mib.$k]=$v
            (( dd != 0 )) && out+=" ${k#*:}=$dd"
        done < <(cat /proc/net/snmp /proc/net/netstat | awk '{ g = $1; if (g in names) { for (i = 2; i <= NF; i++) print g names[g, i], $i; delete names[g] } else { names[g] = 1; for (i = 2; i <= NF; i++) names[g, i] = $i } }' \
            | grep -E '^(Ip:(InDiscards|OutDiscards)|Tcp:(RetransSegs|InErrs)|TcpExt:(TCPTimeouts|TCPLostRetransmit|TCPBacklogDrop|ListenDrops)) ')
        [ "$first" = 1 ] || echo "$out"
        first=0
        sleep 1
    done
}

environment() {
    echo "===== the runner"
    lscpu
    uname -a
    nproc
    free -m
    swapon --show
    lsblk -o NAME,SIZE,TYPE,ROTA,MODEL,TRAN,MOUNTPOINTS
    findmnt -T /var/lib/docker
    docker info --format 'docker {{.ServerVersion}}, storage {{.Driver}}, root {{.DockerRootDir}}, cgroup v{{.CgroupVersion}}, {{.NCPU}} CPUs, {{.MemTotal}} bytes'
    for f in /sys/block/*/queue/scheduler; do echo "$f: $(cat "$f")"; done
    ls /proc/pressure 2> /dev/null || echo "no /proc/pressure"
    echo "cloud (DMI): $(cat /sys/class/dmi/id/sys_vendor 2> /dev/null) / $(cat /sys/class/dmi/id/product_name 2> /dev/null); kernel $(uname -r)"
    for f in nf_conntrack_max nf_conntrack_buckets nf_conntrack_tcp_be_liberal nf_conntrack_tcp_loose nf_conntrack_tcp_timeout_established; do
        echo "runner net.netfilter.$f=$(cat "/proc/sys/net/netfilter/$f" 2> /dev/null || echo -)"
    done
    echo "===== the kind nodes' network"
    k -n kube-system get ds -o wide --no-headers 2> /dev/null | awk '{ print "daemonset", $1, $(NF-1), $NF }'
    k -n kube-system get ds kindnet -o jsonpath='{range .spec.template.spec.containers[*]}{.name} {.image} {.args} {.command}{"\n"}{end}' 2> /dev/null
    k -n kube-system get cm kube-proxy -o jsonpath='{.data.config\.conf}' 2> /dev/null | grep -E '^ *mode:|conntrack|maxPerCore|min:' | head -n 8
    for n in $(workers); do
        echo "--- $n"
        # shellcheck disable=SC2016 # expanded in the node
        docker exec "$n" bash -c 'uname -r
            for f in nf_conntrack_max nf_conntrack_count nf_conntrack_buckets nf_conntrack_tcp_be_liberal nf_conntrack_tcp_loose; do
                echo "net.netfilter.$f=$(cat /proc/sys/net/netfilter/$f 2> /dev/null || echo -)"; done
            echo "nfnetlink_queue: $(cat /proc/net/netfilter/nfnetlink_queue 2> /dev/null | tr "\n" ";")"
            ip -o link show | awk "{ print \$2, \$4, \$5 }" | head -n 20
            nft list tables
            for t in $(nft list tables | awk "{ print \$2 \":\" \$3 }" | grep -iE "kindnet|polic|netpol"); do
                nft list table ${t%%:*} ${t##*:} | head -n 120; done
            echo "queue statements anywhere: $(nft list ruleset | grep -c " queue ")"; nft list ruleset | grep -n " queue " | head -n 10
            echo "iptables rules: $(iptables-save 2> /dev/null | grep -c "^-A")"; iptables-save 2> /dev/null | grep -iE "NFQUEUE|INVALID|DROP" | head -n 15' 2>&1
    done
    echo "===== where the pods run"
    k get pods -n newstore -o wide --no-headers | awk '{ print $1, $3, $7 }' | grep -E '^(inventory|orders|gateway|keycloak)' || true
    k get pods -n data -o wide --no-headers | awk '{ print $1, $3, $7 }'
    k get pods -n identity -o wide --no-headers | awk '{ print $1, $3, $7 }'
    echo "===== Postgres's settings"
    psql_in postgres "SELECT name || '=' || setting || coalesce(unit, '') FROM pg_settings WHERE name IN ('server_version', 'max_connections',
        'shared_buffers', 'wal_buffers', 'synchronous_commit', 'wal_sync_method', 'fsync', 'full_page_writes', 'wal_level', 'wal_writer_delay',
        'wal_writer_flush_after', 'commit_delay', 'max_wal_size', 'min_wal_size', 'checkpoint_timeout', 'checkpoint_completion_target',
        'io_method', 'io_workers', 'synchronous_standby_names', 'track_io_timing', 'track_wal_io_timing', 'huge_pages', 'effective_io_concurrency')
        ORDER BY name"
    k -n data get pod "$primary" -o jsonpath='{.spec.containers[0].resources}'; echo
    echo "===== pg_test_fsync on Postgres's volume (1 s a test)"
    # shellcheck disable=SC2016 # expanded in the container
    k -n data exec "$primary" -c postgres -- sh -c 'b="$(ls /usr/lib/postgresql/*/bin/pg_test_fsync 2> /dev/null | head -n 1)"
        [ -n "$b" ] || b="$(command -v pg_test_fsync)"
        [ -n "$b" ] || { echo "no pg_test_fsync in the image"; exit 0; }
        d="${PGDATA:-/var/lib/postgresql/data/pgdata}"; d="${d%/*}"; df -h "$d"
        "$b" -s 1 -f "$d/temp-task11-fsync.tmp"; rm -f "$d/temp-task11-fsync.tmp"' 2>&1 | tail -n 40
}

run() {
    local label="$1" mode="$2" start end code since n
    local -a node_pids=()
    echo "===== $label ($mode)"
    wait_for_autoscalers_at_minimum 480 || echo "MEASURE: not at the minimum"
    k -n newstore get hpa
    k get pods -n newstore -o wide --no-headers | awk '{ print $1, $3, $7 }' | grep -E '^(inventory|orders|gateway)' || true
    echo "--- Tempo's and the collector's restarts before:"; restarts
    echo "--- pg_stat_wal and pg_stat_io (wal) before:"; psql_in postgres "$wal_sql"
    rm -f "$work"/*.txt "$work/host.stop"
    k -n data exec "$primary" -c postgres -- env Q="$sample_sql" sh -c 'for i in $(seq 1 480); do psql -At -c "$Q"; sleep 1; done' > "$work/pg.txt" 2>&1 &
    local pg_pid=$!
    host_sampler > "$work/host.txt" 2>&1 &
    local host_pid=$!
    for n in $(workers); do
        docker exec "$n" bash -c "$(cat "$kind_dir/temp-task11-node.sh")" temp-task11-node 480 > "$work/node-$n.txt" 2>&1 &
        node_pids+=($!)
    done
    start="$(date -u +%s)"; since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    if [ "$mode" = job ]; then
        "$kind_dir/k6.sh" last-copy.js -e "BUYERS=$BURST" > "$work/k6.txt" 2>&1; code=$?
        k -n newstore get pods -l batch.kubernetes.io/job-name=k6 -o json \
            | jq -c '.items[0] | {node: .spec.nodeName, resources: .spec.containers[0].resources, qos: .status.qosClass}' > "$work/k6pod.txt"
    else
        k get secret newstore-ca -n cert-manager -o jsonpath='{.data.tls\.crt}' | base64 -d > "$work/ca.crt"
        chmod 755 "$work"; chmod 644 "$work/ca.crt"
        KEYCLOAK_ADMIN_USER="$(k -n newstore get secret k6-keycloak-admin -o jsonpath='{.data.username}' | base64 -d)" \
        KEYCLOAK_ADMIN_PASSWORD="$(k -n newstore get secret k6-keycloak-admin -o jsonpath='{.data.password}' | base64 -d)" \
        docker run --rm --network host -v "$repo_root/tests/load:/scripts:ro" -v "$work:/ca:ro" -e SSL_CERT_FILE=/ca/ca.crt \
            -e BASE_URL=https://localhost:8443 -e FAKEPAY_URL=http://localhost:8105 -e KEYCLOAK_URL=http://localhost:8180 \
            -e CREATOR_PASSWORD=orbital-kitchen -e KEYCLOAK_ADMIN_USER -e KEYCLOAK_ADMIN_PASSWORD -e P99_MS=3500 -e BURST_P99_MS=8000 \
            -e "BUYERS=$BURST" -e STEADY_RATE=100 \
            "$K6_IMAGE" run --no-color '--summary-trend-stats=med,p(95),p(99),max' /scripts/last-copy.js > "$work/k6.txt" 2>&1
        code=$?
        echo '{"where": "a container on the runner, network host, no CPU or memory limit (docker run defaults)"}' > "$work/k6pod.txt"
    fi
    end="$(date -u +%s)"
    touch "$work/host.stop"
    for n in $(workers); do docker exec "$n" touch /tmp/temp-task11-stop; done
    kill "$pg_pid" 2> /dev/null
    wait "$pg_pid" "$host_pid" "${node_pids[@]}" 2> /dev/null
    echo "$label: k6 exit $code, $((end - start)) s, $(date -u -d "@$start" +%H:%M:%S) to $(date -u -d "@$end" +%H:%M:%S) UTC; k6 ran in: $(cat "$work/k6pod.txt")"
    grep -v "running (\|default \[\|VUs  \|VUs   \|iters,\|^ *$\|█ TOTAL\|↳  100%" "$work/k6.txt" | grep -A200 "THRESHOLDS" | head -n 110
    grep -E "setup took|level=(warning|error)" "$work/k6.txt" | head -n 5
    echo "k6 warnings and errors by minute and message:"
    grep -E "level=(warning|error)" "$work/k6.txt" | sed -E 's/^time="[0-9-]+T([0-9]{2}:[0-9]{2}):[0-9]{2}Z" level=[a-z]+ /\1 /; s|/api/orders/[0-9a-f-]+|/api/orders/<id>|g' | cut -c1-160 | sort | uniq -c | head -n 30
    echo "--- the server's own count, from Postgres: this run's two 10-copy editions"
    psql_in inventory "SELECT e.id, e.copies_left, e.copies_assigned,
        (SELECT string_agg(number::text, ',' ORDER BY assigned_at) FROM copies c WHERE c.edition_id = e.id) AS numbers_in_order,
        (SELECT string_agg(status || '=' || n, ' ') FROM (SELECT status, count(*) n FROM reservations r WHERE r.edition_id = e.id GROUP BY 1) s) AS reservations
        FROM editions e WHERE e.copies_total = 10 AND e.created_at >= to_timestamp($start) ORDER BY e.created_at" > "$work/editions.txt"
    cat "$work/editions.txt"
    ids="$(awk '{ printf "%s'\''%s'\''", (NR > 1 ? "," : ""), $1 }' "$work/editions.txt")"
    [ -n "$ids" ] && psql_in orders "SELECT edition_id, status, count(*), string_agg(coalesce(copy_number::text, '-'), ',' ORDER BY copy_number)
        FROM orders WHERE edition_id IN ($ids) GROUP BY 1, 2 ORDER BY 1, 2"
    echo "--- pg_stat_wal and pg_stat_io (wal) after:"; psql_in postgres "$wal_sql"
    echo "--- PG: Postgres every second (sessions of orders and inventory by db:state:wait; idle; background processes not idle; blocked; top and root blocker; oldest active; wal records/bytes/buffers_full; walio writes/fsyncs; ckpt timed/requested/buffers/write ms/sync ms; db commits:rollbacks:deadlocks:blks_read)"
    sed 's/^/PG /' "$work/pg.txt"
    echo "--- H: the runner every second (CPU %; run/blk tasks; PSI stall ms some/full; swap pages; major faults; per disk: r/s w/s, write and flush await ms, in flight, util %)"
    cat "$work/host.txt"
    echo "--- N: every container of inventory, orders, gateway, postgres, k6 and keycloak every second, from its node; F: each node's network namespace (conntrack, NFQUEUE, interface drops, IP and TCP counters, nftables counters that moved); K: the node's kernel log (columns in deploy/kind/temp-task11-node.sh)"
    for n in $(workers); do cat "$work/node-$n.txt"; done
    sleep 75   # one more export of every process
    local w=$(( $(date -u +%s) - start ))
    echo "--- requests by status and duration bucket (cumulative counts, le in s), this run's window (${w} s)"
    echo " orders POST /orders:";                   histogram orders 'http_route="/orders", http_request_method="POST"' "$w"
    echo " inventory POST reservations:";           histogram inventory 'http_route=~".*/reservations", http_request_method="POST"' "$w"
    echo " gateway, every route with orders in it:"; histogram gateway 'http_route=~".*orders.*", http_request_method="POST"' "$w"
    echo " Orders' calls to Inventory (client side, every attempt):"
    promql "sum by (http_response_status_code, error_type, le) (increase(http_client_request_duration_seconds_bucket{job=\"orders\", server_address=\"inventory\"}[${w}s]))" \
        | jq -r '[.data.result[] | {s: "\(.metric.http_response_status_code // "-") \(.metric.error_type // "-")", le: .metric.le, v: (.value[1] | tonumber | round)}]
            | group_by(.s)[] | "  \(.[0].s): " + ([.[] | select(.le == "+Inf" or ((.le | tonumber) >= 1))] | sort_by(.le | if . == "+Inf" then 1e9 else tonumber end) | map("<=\(.le)s \(.v)") | join("  "))'
    echo "--- Kestrel, thread pool, rate limiting, Npgsql, GC, lock contention, exceptions, active requests (counters: increase over the window; others: highest; per process and label)"
    for name in $(promql 'count by (__name__) ({__name__=~"kestrel_(active|queued)_connections|dotnet_thread_pool.*|aspnetcore_rate_limiting_(active|queued)_.*|db_client_connection_(count|max|npgsql_pending_requests).*|db_client_connection_(wait|create)_time.*_(sum|count)|dotnet_gc_(pause_time|collections).*|dotnet_monitor_lock_contentions.*|dotnet_exceptions.*|http_server_active_requests", job=~"orders|gateway|inventory"})' | jq -r '.data.result[].metric.__name__' | sort); do
        case "$name" in
        *_total | *_sum | *_count) q="sum by (job, instance, db_client_connection_state, gc_heap_generation, error_type) (increase(${name}{job=~\"orders|gateway|inventory\"}[${w}s]))" ;;
        *) q="max by (job, instance, db_client_connection_state) (max_over_time(${name}{job=~\"orders|gateway|inventory\"}[${w}s]))" ;;
        esac
        promql "$q" | jq -r --arg n "$name" '.data.result[] | "  \($n) \(.metric.job) \(.metric.instance[0:8]) \([.metric | to_entries[] | select(.key != "job" and .key != "instance") | .value] | join(",")) \(.value[1] | tonumber | . * 1000 | round / 1000)"'
    done
    echo "--- CPU (millicores) every 10 s: k6, orders, inventory, gateway, postgres, keycloak"
    promrange 'sum by (pod) (rate(container_cpu_usage_seconds_total{container!="", pod=~"(k6|orders|inventory|gateway|postgres|keycloak).*"}[30s])) * 1000' "$start" "$end" \
        | jq -r '.data.result[] | "\(.metric.pod) \([.values[][1] | tonumber | floor] | map(tostring) | join(" "))"' | sort
    echo "--- the k6 pod's CFS throttling over the window (no CPU limit means none):"
    promql "sum by (pod) (increase(container_cpu_cfs_throttled_periods_total{pod=~\"k6-.*\", container=\"k6\"}[${w}s]))" | jq -c '.data.result'
    echo "--- Tempo: the slowest traces of the window (spans by start offset; service, kind, name, status)"
    for q in '{ resource.service.name = "inventory" && kind = server && duration > 5s }' '{ resource.service.name = "orders" && kind = client && duration > 5s }'; do
        echo " $q"
        for id in $(curl -fsS --get "$tempo/api/search" --data-urlencode "q=$q" --data-urlencode "start=$start" --data-urlencode "end=$end" \
            --data-urlencode limit=2 | jq -r '.traces[]?.traceID'); do
            echo "  trace $id"
            curl -fsS "$tempo/api/traces/$id" | jq -r '
                [.batches[]? | ([(.resource.attributes // [])[] | select(.key == "service.name") | .value.stringValue][0] // "?") as $svc
                 | (.scopeSpans // .instrumentationLibrarySpans // [])[] | .spans[]
                 | {svc: $svc, name, kind: ((.kind // "") | tostring | sub("SPAN_KIND_"; "")), s: (.startTimeUnixNano | tonumber), e: (.endTimeUnixNano | tonumber),
                    st: ((.status.code // "") | tostring | sub("STATUS_CODE_"; ""))}]
                | (map(.s) | min) as $t0 | sort_by(.s)[]
                | "    +\((.s - $t0) / 1e6 | floor) ms  \((.e - .s) / 1e6 | floor) ms  \(.svc) \(.kind) \(.name) \(.st)"' 2>&1 | head -n 40
        done
    done
    echo "--- the gateway's, Orders' and Inventory's logs since $since: error-like lines by kind, and samples"
    for p in $(k -n newstore get pods -l 'app.kubernetes.io/name in (gateway,orders,inventory),app.kubernetes.io/component=api' -o name); do
        k -n newstore logs "$p" --since-time="$since" > "$work/pod.log" 2> /dev/null
        echo "$p: fail=$(grep -c '^fail:' "$work/pod.log") warn=$(grep -c '^warn:' "$work/pod.log") resilience=$(grep -c 'Resilience event' "$work/pod.log") forwarder=$(grep -ci 'Yarp\|forwarder\|ForwarderError' "$work/pod.log") canceled=$(grep -ci 'cancel' "$work/pod.log") ratelimiter=$(grep -ci 'RateLimiter' "$work/pod.log")"
        grep -A1 '^fail:\|^warn:' "$work/pod.log" | cut -c1-260 | sort | uniq -c | sort -rn | head -n 6
    done
    echo "--- Tempo's and the collector's restarts after:"; restarts
}
case "${1:-}" in
env) environment ;;
run) BURST="${4:-500}" run "$2" "$3" ;;
tempo)
    start="$(date -u -d "$(k get node newstore-control-plane -o jsonpath='{.metadata.creationTimestamp}')" +%s)"
    curl -fsS --get "$prom/query_range" --data-urlencode 'query=max(container_memory_working_set_bytes{namespace="observability", container="tempo"}) / 1048576' \
        --data-urlencode "start=$start" --data-urlencode "end=$(date -u +%s)" --data-urlencode step=15 \
        | jq -r '.data.result[] | [.values[][1] | tonumber | floor] | "Tempo working set (MiB, every 15 s, limit 512): \(map(tostring) | join(" "))\nTempo peak: \(max) MiB"'
    restarts
    k -n observability logs tempo-0 --previous --tail=30 2> /dev/null | cut -c1-300 || true
    ;;
*) echo "usage: $0 env | run <label> job|host [<buyers>] | tempo" >&2; exit 2 ;;
esac
