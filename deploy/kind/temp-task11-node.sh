#!/usr/bin/env bash
# TEMPORARY (Task 11's Intel diagnosis; reverted before review). Changes nothing; only reads /proc and the cgroup files.
# Runs inside a kind node:  docker exec <node> bash -c "$(cat deploy/kind/temp-task11-node.sh)" temp-task11-node <seconds>
# Every second, until /tmp/temp-task11-stop exists or <seconds> have passed, one line per running container named
# inventory, orders, gateway, postgres, k6 or keycloak on this node (found again every 10 s), with the change since the
# line before:
#   cpu        CPU time used (ms), from the container cgroup's cpu.stat; thr = CFS-throttled ms / throttled periods
#   psi_*      stall time (ms) of the cgroup's cpu, io and memory pressure: some / full (the kernel's PSI totals)
#   majflt     major page faults; mem, swap, dirty and wb (writeback) are the current sizes in MiB
#   T R D      threads (dotnet) or processes (postgres) in total, runnable, and in uninterruptible sleep (with wchan)
#   groups     the busiest thread names (dotnet) or process titles (postgres: db:state, or the auxiliary process):
#              name=cpu ms(count,runnable)
#   tcp        lq8080/lq5432 = accept queue of the listening socket; in8080, out8080, in5432, out5432 = established
#              sockets / those with unread received bytes (rx queue) / those with unsent bytes (tx queue);
#              txq_rto = of the sockets with tx-queue bytes, those whose retransmit timer is pending, and their highest
#              "unrecovered RTO timeouts" (proc_net_tcp.txt)
#   mib        the pod network namespace's TCP and IP counters that changed (/proc/<pid>/net/snmp and netstat)
#   dev        the pod's eth0: packets received/sent and rx/tx drops (/proc/<pid>/net/dev)
#   ss         `ss -tinoe` in the pod's namespace: established sockets with Send-Q > 0 and Recv-Q > 0, their highest rto,
#              retransmissions and ms since the last ACK, the backoff histogram, and the first such socket in full
# And one line F a second for the node's own network namespace: conntrack (entries of max, and the per-CPU statistics
# summed), each NFQUEUE (packets queued, queue drops, user drops), interface drops, IP and TCP counters, and the
# nftables rules whose counter moved (top 12). At the end, lines K: the node's kernel log about netfilter and drops.
# TEMP_SELF=<name> samples the shell's own cgroup as a container of that name instead (a local test outside kind).
set -u
limit="${1:-600}"
stop=/tmp/temp-task11-stop
rm -f "$stop"
node="$(hostname)"
names='^(inventory|orders|gateway|postgres|k6|keycloak)$'

declare -a c_name c_pod c_pid c_cg
discover() {
    local id json pid name pod cg
    if [ -n "${TEMP_SELF:-}" ]; then
        c_name=("${TEMP_SELF:-self}"); c_pod=(self); c_pid=($$); cg="$(cut -d: -f3 /proc/$$/cgroup)"; c_cg=("/sys/fs/cgroup${cg%/}")
        return
    fi
    # The pid is the first process of the container's own cgroup, found by the container id: crictl's JSON names other
    # pids too (run 50828375846 took the node's for the Job k6).
    for id in $(crictl ps -q --no-trunc --state running --name "$names"); do
        json="$(crictl inspect "$id" 2> /dev/null)" || continue
        name="$(grep -m1 -o '"io.kubernetes.container.name": *"[^"]*"' <<< "$json" | sed 's/.*: *"//; s/"$//')"
        pod="$(grep -m1 -o '"io.kubernetes.pod.name": *"[^"]*"' <<< "$json" | sed 's/.*: *"//; s/"$//')"
        cg="$(find /sys/fs/cgroup -type d -name "*${id}*" 2> /dev/null | head -n 1)"
        [ -n "$cg" ] && [ -r "$cg/cgroup.procs" ] || continue
        pid="$(head -n 1 "$cg/cgroup.procs")"
        [ -n "$pid" ] && [ -d "/proc/$pid" ] || continue
        c_name+=("$name"); c_pod+=("$pod"); c_pid+=("$pid"); c_cg+=("$cg")
    done
}

declare -A prev
D=0
MIB=""
DEV=""
# delta <key> <cumulative value>: sets D to the change since the previous call with the same key (0 the first time).
# Not in $( ), which would lose prev.
delta() {
    local old="${prev[$1]:-$2}"
    prev[$1]=$2
    D=$(( $2 - old ))
}
psi_totals() { # <file>: "<some total µs> <full total µs>"
    local kind a b c t some=0 full=0
    [ -r "$1" ] || { echo "0 0"; return; }
    while read -r kind a b c t; do
        t="${t#total=}"
        if [ "$kind" = some ]; then some=$t; else full=$t; fi
    done < "$1"
    echo "$some $full"
}
tcp() { # <pid>: socket counts of the pid's network namespace
    cat "/proc/$1/net/tcp" "/proc/$1/net/tcp6" 2> /dev/null | awk '
        function h(s,   i, n) { n = 0; s = toupper(s); for (i = 1; i <= length(s); i++) n = n * 16 + index("0123456789ABCDEF", substr(s, i, 1)) - 1; return n }
        $1 == "sl" { next }
        { split($2, l, ":"); split($3, r, ":"); split($5, q, ":"); lp = l[2]; rp = r[2]; st = $4
          if (st == "0A") { lq[lp] += h(q[2]); next }
          if (st != "01") { if (st == "06") tw++; next }
          d = ""
          if (lp == "1F90") d = "in8080"; else if (rp == "1F90") d = "out8080"; else if (lp == "1538") d = "in5432"; else if (rp == "1538") d = "out5432"; else d = "other"
          est[d]++; if (h(q[2]) > 0) rxq[d]++
          if (h(q[1]) > 0) { txq[d]++; split($6, tm, ":"); if (tm[1] == "01") rto++; rt = h($7); if (rt > rmax) rmax = rt } }
        END { printf "lq8080=%d lq5432=%d", lq["1F90"], lq["1538"]
              n = split("in8080 out8080 in5432 out5432 other", ds, " ")
              for (i = 1; i <= n; i++) printf " %s=%d/%d/%d", ds[i], est[ds[i]], rxq[ds[i]], txq[ds[i]]
              printf " timewait=%d txq_rto=%d/max%d", tw, rto, rmax }'
}

# mib_values <net dir>: "Group:Name value" for every counter of snmp and netstat in that network namespace
mib_values() {
    cat "$1/snmp" "$1/netstat" 2> /dev/null | awk '{ g = $1; if (g in names) { for (i = 2; i <= NF; i++) print g names[g, i], $i; delete names[g] } else { names[g] = 1; for (i = 2; i <= NF; i++) names[g, i] = $i } }'
}
mib_keys='^(Ip:(InDiscards|OutDiscards|InAddrErrors|ForwDatagrams|OutNoRoutes)|Icmp:(OutDestUnreachs|InDestUnreachs)|Tcp:(RetransSegs|InErrs|OutRsts|AttemptFails|EstabResets)|TcpExt:(TCPTimeouts|TCPLostRetransmit|TCPLossProbes|TCPLossProbeRecovery|TCPSynRetrans|TCPBacklogDrop|ListenDrops|ListenOverflows|TCPRcvQDrop|TCPZeroWindowDrop|TCPSpuriousRTOs|TCPDSACKRecv|TCPDSACKOldSent|DelayedACKLost|TCPOFODrop|TCPOFOQueue|PAWSEstab|TCPACKSkippedSeq|TCPACKSkippedPAWS|TCPChallengeACK|TCPAbortOnTimeout|TCPRetransFail|TCPFastRetrans|TCPSlowStartRetrans|OutOfWindowIcmps|TCPDSACKIgnoredNoUndo|TCPDeliveredCE)) '
# The next two set MIB and DEV rather than print them: inside $( ) the new previous values would be lost.
mib_changes() { # <prefix> <net dir>: MIB = the counters of mib_keys that changed since the last call
    local key v out=""
    while read -r key v; do
        delta "$1.$key" "$v"
        (( D != 0 )) && out+=" ${key#*:}=$D"
    done < <(mib_values "$2" | grep -E "$mib_keys")
    MIB="${out:- -}"
}
netdev() { # <prefix> <pid>: DEV = eth0's packets in/out and drops in/out since the last call
    local line rest rp rd tp td
    local -a f
    line="$(grep -m1 ' eth0:' "/proc/$2/net/dev")" || { DEV="-"; return; }
    rest="${line#*:}"; read -r -a f <<< "$rest"
    delta "$1.rp" "${f[1]}"; rp=$D; delta "$1.rd" "${f[3]}"; rd=$D; delta "$1.tp" "${f[9]}"; tp=$D; delta "$1.td" "${f[11]}"; td=$D
    DEV="eth0 rx=$rp tx=$tp rx_drop=$rd tx_drop=$td"
}
ss_summary() { # <pid>
    nsenter -t "$1" -n ss -tinoeH state established 2> /dev/null | awk '
        /^[^ \t]/ { sel = ($2 > 0); if (sel) n++; if ($1 > 0) nr++; sock = $0; next }
        sel { if (match($0, /backoff:[0-9]+/)) b = substr($0, RSTART + 8, RLENGTH - 8); else b = 0; bh[b]++
              if (match($0, /rto:[0-9.]+/)) { r = substr($0, RSTART + 4, RLENGTH - 4) + 0; if (r > rm) rm = r }
              if (match($0, /retrans:[0-9]+\/[0-9]+/)) { split(substr($0, RSTART + 8, RLENGTH - 8), q, "/"); if (q[2] + 0 > xm) xm = q[2] + 0 }
              if (match($0, /lastack:[0-9]+/)) { la = substr($0, RSTART + 8, RLENGTH - 8) + 0; if (la > lam) lam = la }
              if (one == "") { one = sock " " $0; gsub(/[ \t]+/, " ", one) }
              sel = 0 }
        END { printf "sendq>0=%d recvq>0=%d rto_max=%dms retrans_max=%d lastack_max=%dms backoff[", n, nr, rm, xm, lam
              for (b in bh) printf " %s:%d", b, bh[b]
              printf " ]"; if (one != "") printf " first{%s}", substr(one, 1, 330) }'
}
ct_sums() { # the per-CPU conntrack statistics summed: "name value" lines
    awk 'function h(s,   i, n) { n = 0; s = toupper(s); for (i = 1; i <= length(s); i++) n = n * 16 + index("0123456789ABCDEF", substr(s, i, 1)) - 1; return n }
         NR == 1 { for (i = 1; i <= NF; i++) k[i] = $i; next }
         { for (i = 1; i <= NF; i++) if (k[i] != "entries") s[k[i]] += h($i) }
         END { for (i in s) print i, s[i] }' /proc/net/stat/nf_conntrack 2> /dev/null
}
node_line() {
    local out="F $(printf '%(%H:%M:%S)T' -1) $node" k v cnt max
    read -r cnt < /proc/sys/net/netfilter/nf_conntrack_count 2> /dev/null || cnt="?"
    read -r max < /proc/sys/net/netfilter/nf_conntrack_max 2> /dev/null || max="?"
    out+=" ct=$cnt/$max"
    while read -r k v; do
        case $k in found|search_restart|delete|delete_list|ignore) continue ;; esac
        delta "ct.$k" "$v"; (( D != 0 )) && out+=" ct_$k=$D"
    done < <(ct_sums | sort)
    local -a q
    while read -r -a q; do   # queue_number peer_portid queue_total copy_mode copy_range queue_dropped user_dropped id_sequence 1
        delta "q.${q[0]}.drop" "${q[5]}"; local qd=$D; delta "q.${q[0]}.user" "${q[6]}"; local qu=$D; delta "q.${q[0]}.seq" "${q[7]}"; local qs=$D
        out+=" nfq${q[0]}=total${q[2]}/queued+$qs/drop+$qd/user_drop+$qu"
    done < /proc/net/netfilter/nfnetlink_queue 2> /dev/null
    local d ifs="" sum=0 rd td
    for d in /sys/class/net/*; do
        read -r rd < "$d/statistics/rx_dropped" 2> /dev/null || continue
        read -r td < "$d/statistics/tx_dropped" 2> /dev/null || continue
        delta "if.${d##*/}.r" "$rd"; local a=$D; delta "if.${d##*/}.t" "$td"; local b=$D
        if (( a + b > 0 )); then sum=$((sum + a + b)); ifs+=" ${d##*/}:rx$a/tx$b"; fi
    done
    mib_changes node /proc/self/net
    out+=" if_drops=$sum${ifs:0:200} | mib$MIB"
    local rules key p txt
    rules="$(nft -a list ruleset 2> /dev/null | awk '
        /^table / { tb = $2 "/" $3 } /^\tchain / { ch = $2 }
        /counter packets/ { match($0, /counter packets [0-9]+/); p = substr($0, RSTART + 16, RLENGTH - 16)
            match($0, /# handle [0-9]+/); hd = substr($0, RSTART + 9, RLENGTH - 9)
            r = $0; gsub(/^[ \t]+/, "", r); sub(/ *# handle.*/, "", r); gsub(/counter packets [0-9]+ bytes [0-9]+ ?/, "", r); gsub(/[ \t]+/, "_", r)
            print tb "|" ch "|" hd, p, substr(r, 1, 100) }')"
    local moved=""
    while read -r key p txt; do
        [ -n "$key" ] || continue
        delta "nft.$key" "$p"; (( D > 0 )) && moved+="$D $key:$txt"$'\n'
    done <<< "$rules"
    out+=" | nft$(printf '%s' "$moved" | sort -nr | head -n 12 | awk '{ printf " +%s %s", $1, $2 }')"
    echo "$out"
}

sample() { # <index> <dt ms> <print 0|1>
    local i=$1 dt=$2 show=$3
    local name="${c_name[$i]}" pod="${c_pod[$i]}" pid="${c_pid[$i]}" cg="${c_cg[$i]}"
    local id="$pid"   # the previous values are kept by the container's pid, so a new discovery keeps them
    local k v usage=0 nthr=0 thru=0 anon=0 file=0 dirty=0 wb=0 majflt=0 memcur=0 swapcur=0
    [ -d "/proc/$pid" ] || return
    while read -r k v; do
        case $k in usage_usec) usage=$v ;; nr_throttled) nthr=$v ;; throttled_usec) thru=$v ;; esac
    done < "$cg/cpu.stat"
    while read -r k v; do
        case $k in file_dirty) dirty=$v ;; file_writeback) wb=$v ;; pgmajfault) majflt=$v ;; esac
    done < "$cg/memory.stat"
    read -r memcur < "$cg/memory.current" 2> /dev/null || memcur=0
    read -r swapcur < "$cg/memory.swap.current" 2> /dev/null || swapcur=0
    local cs cf is if_ ms mf
    read -r cs cf <<< "$(psi_totals "$cg/cpu.pressure")"
    read -r is if_ <<< "$(psi_totals "$cg/io.pressure")"
    read -r ms mf <<< "$(psi_totals "$cg/memory.pressure")"
    local d_cpu d_thru d_nthr d_cs d_cf d_is d_if d_ms d_mf d_maj
    delta "$id.cpu" "$usage"; d_cpu=$D; delta "$id.thru" "$thru"; d_thru=$D; delta "$id.nthr" "$nthr"; d_nthr=$D
    delta "$id.cs" "$cs"; d_cs=$D; delta "$id.cf" "$cf"; d_cf=$D; delta "$id.is" "$is"; d_is=$D; delta "$id.if" "$if_"; d_if=$D
    delta "$id.ms" "$ms"; d_ms=$D; delta "$id.mf" "$mf"; d_mf=$D; delta "$id.maj" "$majflt"; d_maj=$D

    # Threads (or postgres processes): state, CPU ticks since the last sample, grouped by name.
    local -A g_cpu=() g_n=() g_r=() d_w=()
    local total=0 nr=0 nd=0 p t line rest st ticks gkey cmd words
    local -a f
    while read -r p; do
        gkey=""
        if [ "$name" = postgres ]; then
            IFS= read -r -d '' cmd < "/proc/$p/cmdline" 2> /dev/null
            case "$cmd" in
            "postgres: "*)
                read -r -a words <<< "${cmd#postgres: }"
                if [ "${#words[@]}" -ge 3 ] && { [[ ${words[2]} == *"("* ]] || [ "${words[2]}" = "[local]" ]; }; then
                    gkey="${words[1]}:${words[*]:3}"
                else
                    gkey="${words[*]}"
                fi ;;
            postgres*) gkey=postmaster ;;
            *) gkey="${cmd##*/}"; gkey="${gkey%% *}" ;;
            esac
            gkey="${gkey// /_}"; gkey="${gkey:0:40}"
        fi
        for t in /proc/"$p"/task/*; do
            read -r line < "$t/stat" 2> /dev/null || continue
            rest="${line##*) }"
            read -r -a f <<< "$rest"
            st="${f[0]}"
            ticks=$(( f[11] + f[12] ))
            local k2="$gkey"
            if [ -z "$k2" ]; then k2="${line#*(}"; k2="${k2%)*}"; k2="${k2// /_}"; fi
            local tid="${t##*/}" old="${prev[$id.t.$p.${t##*/}]:-}"
            prev[$id.t.$p.$tid]=$ticks
            [ -z "$old" ] && old=$ticks
            g_cpu[$k2]=$(( ${g_cpu[$k2]:-0} + (ticks - old) * 10 ))
            g_n[$k2]=$(( ${g_n[$k2]:-0} + 1 ))
            total=$((total + 1))
            if [ "$st" = R ]; then nr=$((nr + 1)); g_r[$k2]=$(( ${g_r[$k2]:-0} + 1 )); fi
            if [ "$st" = D ]; then
                nd=$((nd + 1))
                local w=""; read -r w < "$t/wchan" 2> /dev/null; w="${w:-?}"
                d_w[$w]=$(( ${d_w[$w]:-0} + 1 ))
            fi
        done
    done < "$cg/cgroup.procs"
    local mib dev sss
    mib_changes "$id" "/proc/$pid/net"; mib=$MIB
    netdev "$id" "$pid"; dev=$DEV
    [ "$show" = 1 ] || return
    local groups="" dws="" key
    groups="$(for key in "${!g_cpu[@]}"; do echo "${g_cpu[$key]} $key=${g_cpu[$key]}(${g_n[$key]},${g_r[$key]:-0})"; done | sort -nr | head -n 6 | cut -d' ' -f2 | tr '\n' ' ')"
    for key in "${!d_w[@]}"; do dws+=" $key=${d_w[$key]}"; done
    sss="$(ss_summary "$pid")"
    printf 'N %s dt=%d %s %s %s cpu=%d thr=%d/%d psi_cpu=%d/%d psi_io=%d/%d psi_mem=%d/%d majflt=%d mem=%dM swap=%dM dirty=%dM wb=%dM T=%d R=%d D=%d%s | %s| %s | mib%s | %s | ss %s\n' \
        "$(printf '%(%H:%M:%S)T' -1)" "$dt" "$node" "$name" "$pod" \
        $((d_cpu / 1000)) $((d_thru / 1000)) "$d_nthr" $((d_cs / 1000)) $((d_cf / 1000)) $((d_is / 1000)) $((d_if / 1000)) \
        $((d_ms / 1000)) $((d_mf / 1000)) "$d_maj" $((memcur >> 20)) $((swapcur >> 20)) $((dirty >> 20)) $((wb >> 20)) \
        "$total" "$nr" "$nd" "${dws:+ D:$dws}" "$groups" "$(tcp "$pid")" "$mib" "$dev" "$sss"
}

discover
echo "N $(printf '%(%H:%M:%S)T' -1) $node sampling ${#c_name[@]} containers: ${c_name[*]}"
start=$EPOCHSECONDS
n=0
last="${EPOCHREALTIME/./}"
first=1
while [ ! -e "$stop" ] && (( EPOCHSECONDS - start < limit )); do
    now="${EPOCHREALTIME/./}"
    dt=$(( (now - last) / 1000 ))
    last=$now
    for i in "${!c_name[@]}"; do
        sample "$i" "$dt" $(( first == 1 ? 0 : 1 ))
    done
    if (( first == 1 )); then node_line > /dev/null; else node_line; fi
    first=0
    n=$((n + 1))
    if (( n % 10 == 0 )); then   # every 10 s: containers that started since (the Job k6's pod)
        before="${c_pod[*]}"
        c_name=(); c_pod=(); c_pid=(); c_cg=()
        discover
        [ "${c_pod[*]}" = "$before" ] || echo "N $(printf '%(%H:%M:%S)T' -1) $node now sampling: ${c_pod[*]}"
    fi
    sleep 1
done
rm -f "$stop"
dmesg -T 2> /dev/null | grep -iE 'conntrack|nf_|nfqueue|nfnetlink|drop|table full|tcp|martian' | tail -n 25 | sed "s/^/K $node /"
