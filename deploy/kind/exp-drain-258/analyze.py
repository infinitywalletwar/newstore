#!/usr/bin/env python3
"""The per-step table of experiment 1 of #258, from the raw files run.sh wrote (stdlib only; Python 3.9 and later).

Usage: analyze.py <out>   prints Markdown, and writes <out>/analysis/{timeline.csv,slow-requests.csv,windows.json}.

A window runs from one eviction to the next: the baseline from 5 s after the load starts to the first eviction, step n
from its eviction to the next step's, the drain from `kubectl drain` to the uncordon, and "after the uncordon" to the
end of the load. A request belongs to the window in which it started (t0). For each window: how many requests, the
slowest and the p99, how many took over 1 s, the arrivals k6 dropped, the most VUs busy at once (requests in flight),
then where the slow requests spent their time, joined by trace id across k6, Envoy's access log, the gateway's and
Catalog's request logs, and what the pressure and Catalog's pool showed meanwhile.
"""
import calendar
import csv
import gzip
import hashlib
import json
import os
import re
import sys
from collections import defaultdict

SLOW_MS = 1000.0
TIME = re.compile(r"(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d):(\d\d)(?:\.(\d+))?\s*(Z|[+-]\d\d:?\d\d)?")


def epoch(text):
    """Seconds since the epoch from an RFC 3339 time (any number of fraction digits), or None."""
    if not text:
        return None
    m = TIME.match(text)
    if not m:
        return None
    seconds = calendar.timegm(tuple(int(m.group(i)) for i in range(1, 7)) + (0, 0, 0))
    if m.group(7):
        seconds += float("0." + m.group(7))
    zone = m.group(8)
    if zone and zone != "Z":
        sign = 1 if zone[0] == "+" else -1
        digits = zone[1:].replace(":", "")
        seconds -= sign * (int(digits[:2]) * 3600 + int(digits[2:]) * 60)
    return seconds


def as_float(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def lines(path):
    if not os.path.exists(path):
        return
    opener = gzip.open if path.endswith(".gz") else open
    try:
        with opener(path, "rt", errors="replace") as f:
            for line in f:
                yield line.rstrip("\n")
    except (EOFError, OSError) as e:  # a gzip file k6 could not close
        sys.stderr.write("%s: read stopped: %s\n" % (path, e))


def percentile(values, p):
    if not values:
        return None
    ordered = sorted(values)
    index = min(len(ordered) - 1, max(0, int(round(p / 100.0 * len(ordered) + 0.5)) - 1))
    return ordered[index]


def fmt(value, digits=0):
    if value is None:
        return "-"
    if digits == 0:
        return "%d" % round(value)
    return ("%." + str(digits) + "f") % value


# --- Reading the raw files.


def read_requests(out):
    """k6's per-request records (tests/load/exp-drain-258.js), one per line of the console output."""
    requests = []
    for line in lines(os.path.join(out, "k6", "requests.log")):
        record = None
        try:
            outer = json.loads(line)
            if isinstance(outer, dict) and "msg" in outer:
                record = json.loads(outer["msg"])
            elif isinstance(outer, dict) and "t0" in outer:
                record = outer
        except ValueError:
            m = re.search(r'msg="(.*)"', line)
            if m:
                try:
                    record = json.loads(json.loads('"' + m.group(1) + '"'))
                except ValueError:
                    record = None
        if isinstance(record, dict) and "t0" in record:
            record["start"] = record["t0"] / 1000.0
            record["end"] = record["t1"] / 1000.0
            record["total"] = float(record["t1"] - record["t0"])
            requests.append(record)
    requests.sort(key=lambda r: r["start"])
    return requests


def read_dropped(out):
    times = []
    for line in lines(os.path.join(out, "k6", "k6.json.gz")):
        if '"dropped_iterations"' not in line or '"Point"' not in line:
            continue
        try:
            sample = json.loads(line)
        except ValueError:
            continue
        t = epoch(sample.get("data", {}).get("time"))
        if t is not None:
            times.extend([t] * int(sample["data"].get("value", 1)))
    return sorted(times)


def read_pods(out):
    """Pods by UID and by IP, from the pod watch: name, node, first seen, Ready, deletion."""
    by_uid = {}
    by_ip = defaultdict(set)
    for line in lines(os.path.join(out, "watch", "pods.jsonl")):
        try:
            e = json.loads(line)
        except ValueError:
            continue
        uid = e.get("uid")
        if not uid:
            continue
        pod = by_uid.setdefault(uid, {"ns": e.get("ns"), "name": e.get("pod"), "first": e["t"], "ready_at": None,
                                      "deleting_at": None, "deleted_at": None, "node": None, "owner": e.get("owner")})
        if e.get("hash"):  # a static pod's cgroup carries its config hash, not the mirror pod's UID
            by_uid[e["hash"]] = pod
        pod["node"] = e.get("node") or pod["node"]
        if e.get("ip"):
            by_ip[e["ip"]].add(e.get("pod"))
        if e.get("ready") == "True" and pod["ready_at"] is None:
            pod["ready_at"] = e["t"]
        if e.get("deleting") and pod["deleting_at"] is None:
            pod["deleting_at"] = e["t"]
        if e.get("type") == "DELETED":
            pod["deleted_at"] = e["t"]
    return by_uid, by_ip


def read_events(out):
    events = []
    for line in lines(os.path.join(out, "watch", "events.jsonl")):
        try:
            events.append(json.loads(line))
        except ValueError:
            pass
    return events


def log_files(out):
    """(namespace, pod, container, path) of every followed container log."""
    directory = os.path.join(out, "logs")
    if not os.path.isdir(directory):
        return []
    found = []
    for name in sorted(os.listdir(directory)):
        if not name.endswith(".log"):
            continue
        parts = name[:-4].split(".")
        if len(parts) < 4:
            continue
        found.append((parts[0], parts[1], ".".join(parts[2:-1]), os.path.join(directory, name)))
    return found


def log_lines(path):
    """(time, payload) of each line, without the lines a restarted follower read twice."""
    seen = set()
    for line in lines(path):
        if line.startswith("---"):
            continue
        stamp, _, payload = line.partition(" ")
        t = epoch(stamp)
        if t is None:
            continue
        digest = hashlib.md5(line.encode("utf-8", "replace")).digest()
        if digest in seen:
            continue
        seen.add(digest)
        yield t, payload


def trace_of(record):
    for scope in record.get("Scopes") or []:
        if isinstance(scope, dict) and scope.get("TraceId"):
            return scope["TraceId"]
    return None


def read_envoy(out):
    """trace id -> Envoy's access-log line, from both proxies' envoy containers."""
    envoy = {}
    for ns, pod, container, path in log_files(out):
        if ns != "envoy-gateway-system" or container != "envoy":
            continue
        for t, payload in log_lines(path):
            if not payload.startswith("{"):
                continue
            try:
                entry = json.loads(payload)
            except ValueError:
                continue
            trace = entry.get("trace_id")
            if not trace or trace == "-":
                continue
            envoy[trace] = {"proxy": pod, "logged": t, "start": epoch(entry.get("time")),
                            "duration": as_float(entry.get("duration_ms")), "upstream": entry.get("upstream"),
                            "status": entry.get("status"), "path": entry.get("path")}
    return envoy


def read_service(out, app):
    """trace id -> the request's lines in a .NET service's JSON console log; and every /health/ready answer."""
    requests = defaultdict(dict)
    probes = []
    for ns, pod, container, path in log_files(out):
        if ns != "newstore" or not pod.startswith(app + "-"):
            continue
        for t, payload in log_lines(path):
            if not payload.startswith("{"):
                continue
            try:
                entry = json.loads(payload)
            except ValueError:
                continue
            category = entry.get("Category") or ""
            message = entry.get("Message") or ""
            state = entry.get("State") if isinstance(entry.get("State"), dict) else {}
            stamp = epoch(entry.get("Timestamp")) or t
            if category == "Microsoft.AspNetCore.Hosting.Diagnostics" and message.startswith("Request finished"):
                elapsed = as_float(state.get("ElapsedMilliseconds"))
                if elapsed is None:
                    m = re.search(r"([\d.]+)ms$", message)
                    elapsed = as_float(m.group(1)) if m else None
                request_path = state.get("Path") or ""
                if request_path.startswith("/health"):
                    probes.append({"t": stamp, "pod": pod, "path": request_path, "elapsed": elapsed})
                    continue
                trace = trace_of(entry)
                if trace:
                    r = requests[trace]
                    r.update({"pod": pod, "finished": stamp, "elapsed": elapsed, "status": state.get("StatusCode")})
                continue
            trace = trace_of(entry)
            if not trace:
                continue
            r = requests[trace]
            if category == "Microsoft.AspNetCore.Hosting.Diagnostics" and message.startswith("Request starting"):
                r.setdefault("started", stamp)
                r.setdefault("pod", pod)
            elif category.startswith("Yarp.") and message.startswith("Proxying to"):
                r["proxying"] = stamp
            elif category.startswith("Yarp.") and message.startswith("Received HTTP"):
                r["received"] = stamp
            elif category == "Microsoft.EntityFrameworkCore.Database.Command" and message.startswith("Executed DbCommand"):
                m = re.match(r"Executed DbCommand \(([\d,.]+)ms\)", message)
                if m:
                    r["db_ms"] = r.get("db_ms", 0.0) + float(m.group(1).replace(",", ""))
                    r["db_commands"] = r.get("db_commands", 0) + 1
    return requests, probes


def read_pressure(out):
    """Per-second rates from the sampler's cumulative counters: stall fractions, CPU cores, the runner's steal."""
    samples = []
    previous = None
    config = None
    for line in lines(os.path.join(out, "pressure.jsonl")):
        try:
            s = json.loads(line)
        except ValueError:
            continue
        if "config" in s:
            config = s["config"]
            continue
        if previous is not None:
            dt = s["t"] - previous["t"]
            if dt > 0:
                samples.append(rates(previous, s, dt))
        previous = s
    return samples, config


def stall(prev, cur, kind, dt):
    try:
        return (cur[kind]["total"] - prev[kind]["total"]) / 1e6 / dt
    except (KeyError, TypeError):
        return None


def usage(prev, cur, dt):
    try:
        return (cur["cpu_stat"]["usage_usec"] - prev["cpu_stat"]["usage_usec"]) / 1e6 / dt
    except (KeyError, TypeError):
        return None


def tree_cores(prev, cur, dt):
    """{cgroup: cores} from two {cgroup: usage_usec} readings."""
    if not isinstance(prev, dict) or not isinstance(cur, dict):
        return {}
    return {k: (v - prev[k]) / 1e6 / dt for k, v in cur.items() if k in prev}


def rates(prev, cur, dt):
    r = {"t": cur["t"]}
    host_prev, host_cur = prev.get("host", {}), cur.get("host", {})
    for res in ("cpu", "memory", "io"):
        r["host_%s_some" % res] = stall(host_prev.get(res) or {}, host_cur.get(res) or {}, "some", dt)
    a, b = host_prev.get("stat") or [], host_cur.get("stat") or []
    if len(a) >= 8 and len(b) >= 8:
        total = sum(b[:8]) - sum(a[:8])
        if total > 0:
            r["host_busy"] = 1 - ((b[3] - a[3]) + (b[4] - a[4])) / float(total)
            r["host_steal"] = (b[7] - a[7]) / float(total)
    r["cg_host"] = tree_cores(host_prev.get("cgroups"), host_cur.get("cgroups"), dt)
    r["cg_nodes"] = {}
    for node, cur_node in (cur.get("nodes") or {}).items():
        prev_node = (prev.get("nodes") or {}).get(node) or {}
        short = node.replace("newstore-", "")
        kp_prev, kp_cur = prev_node.get("kubepods") or {}, cur_node.get("kubepods") or {}
        r["%s_pods_cpu_some" % short] = stall(kp_prev.get("cpu") or {}, kp_cur.get("cpu") or {}, "some", dt)
        r["%s_pods_mem_some" % short] = stall(kp_prev.get("memory") or {}, kp_cur.get("memory") or {}, "some", dt)
        r["%s_pods_cores" % short] = usage(kp_prev, kp_cur, dt)
        try:
            r["%s_pods_throttled" % short] = kp_cur["cpu_stat"]["nr_throttled"] - kp_prev["cpu_stat"]["nr_throttled"]
        except (KeyError, TypeError):
            r["%s_pods_throttled" % short] = None
        r["%s_node_cpu_some" % short] = stall((prev_node.get("node") or {}).get("cpu") or {},
                                              (cur_node.get("node") or {}).get("cpu") or {}, "some", dt)
        r["%s_node_cores" % short] = usage(prev_node.get("node") or {}, cur_node.get("node") or {}, dt)
        r["cg_nodes"][short] = tree_cores(prev_node.get("cgroups"), cur_node.get("cgroups"), dt)
        pods = {}
        for uid, pod_cur in (cur_node.get("pods") or {}).items():
            pod_prev = (prev_node.get("pods") or {}).get(uid)
            if pod_prev:
                pods[uid] = (usage(pod_prev, pod_cur, dt), stall(pod_prev.get("cpu") or {}, pod_cur.get("cpu") or {},
                                                                 "some", dt))
        r["pods"] = dict(r.get("pods", {}), **pods)
    return r


def read_pg(out):
    rows = []
    for line in lines(os.path.join(out, "pg", "activity.txt")):
        parts = line.split("|")
        if len(parts) < 6 or not parts[0].startswith("20"):
            continue
        try:
            rows.append({"t": epoch(parts[0]), "backends": int(parts[1]), "active": int(parts[2]),
                         "idle": int(parts[3]), "idle_tx": int(parts[4]), "detail": parts[5]})
        except ValueError:
            continue
    return rows


def read_steps(out):
    steps = []
    for line in lines(os.path.join(out, "steps", "steps.jsonl")):
        try:
            steps.append(json.loads(line))
        except ValueError:
            pass
    return steps


# --- The analysis.


def windows_of(meta, steps):
    """[(label, start, end, step)] from the baseline to the end of the load."""
    load_start = meta["load_start"]
    load_end = load_start + meta["duration"]
    marks = [("baseline", load_start + 5, None)]
    for s in steps:
        at = as_float(s.get("evict_at"))
        if at is None or s.get("outcome") not in ("evicted", "refused", "drained"):
            continue
        if s.get("step") == 8:
            marks.append(("8 drain", at, s))
            uncordon = as_float(s.get("uncordon_at"))
            if uncordon:
                marks.append(("8 after uncordon", uncordon, s))
        else:
            marks.append(("%s %s" % (s["step"], s["name"]), at, s))
    result = []
    for i, (label, start, step) in enumerate(marks):
        end = marks[i + 1][1] if i + 1 < len(marks) else load_end + 30
        result.append((label, start, end, step))
    return result


def busy_max(requests, start, end):
    """The most requests in flight at once during [start, end)."""
    changes = []
    for r in requests:
        if r["end"] < start or r["start"] >= end:
            continue
        changes.append((max(r["start"], start), 1))
        changes.append((r["end"], -1))
    changes.sort()
    level = most = 0
    for _, delta in changes:
        level += delta
        most = max(most, level)
    return most


def short(pod):
    """A pod's name without its ReplicaSet hash: gateway-7d9c-abcde -> gateway-abcde."""
    if not pod:
        return "-"
    parts = pod.split("-")
    if len(parts) >= 3 and parts[0] == "envoy":
        return "envoy-" + parts[-1]
    if len(parts) >= 3:
        return parts[0] + "-" + parts[-1]
    return pod


def join(r, envoy, gateway, catalog, ip_pods):
    """The hops of one k6 request, by its trace id: what each log says it took."""
    trace = r.get("trace") or ""
    e, g, c = envoy.get(trace), gateway.get(trace), catalog.get(trace)
    hop = {"trace": trace, "proxy": short(e["proxy"]) if e else None, "envoy_ms": e["duration"] if e else None,
           "upstream": None, "gateway_pod": short(g.get("pod")) if g else None,
           "gateway_ms": g.get("elapsed") if g else None, "catalog_pod": short(c.get("pod")) if c else None,
           "catalog_ms": c.get("elapsed") if c else None, "db_ms": c.get("db_ms") if c else None,
           "envoy_start_lag_ms": None, "gateway_to_catalog_ms": None}
    if e and e.get("upstream") and e["upstream"] != "-":
        ip = e["upstream"].rsplit(":", 1)[0]
        hop["upstream"] = "/".join(sorted(short(p) for p in ip_pods.get(ip, []))) or e["upstream"]
    if e and e.get("start"):
        hop["envoy_start_lag_ms"] = (e["start"] - r["start"]) * 1000
    if g and g.get("proxying") and g.get("received"):
        hop["gateway_to_catalog_ms"] = (g["received"] - g["proxying"]) * 1000
    # Where the time went: before Envoy's clock started or after it stopped (k6, the port, the node port), between
    # Envoy and the gateway's host, in the gateway outside its call to Catalog, in Catalog outside its database
    # commands, and in the commands.
    split = {}
    if hop["envoy_ms"] is not None:
        split["outside_envoy"] = r["total"] - hop["envoy_ms"]
        if hop["gateway_ms"] is not None:
            split["envoy_to_gateway"] = hop["envoy_ms"] - hop["gateway_ms"]
            if hop["catalog_ms"] is not None:
                split["in_gateway"] = hop["gateway_ms"] - hop["catalog_ms"]
                if hop["db_ms"] is not None:
                    split["catalog_outside_db"] = hop["catalog_ms"] - hop["db_ms"]
                    split["db"] = hop["db_ms"]
    hop["split"] = split
    return hop


def in_window(items, start, end, key="t"):
    return [x for x in items if x.get(key) is not None and start <= x[key] < end]


def maximum(values):
    values = [v for v in values if v is not None]
    return max(values) if values else None


def mean(values):
    values = [v for v in values if v is not None]
    return sum(values) / len(values) if values else None


def streak(samples, key, threshold):
    """The longest run of consecutive per-second samples whose value is at or above threshold."""
    best = run = 0
    for s in samples:
        run = run + 1 if (s.get(key) or 0) >= threshold else 0
        best = max(best, run)
    return best


def first_seconds(pressure, start, ncpu, k6_cgroup, node_cgroups, seconds=10):
    """Mean cores in the first seconds after an eviction: the runner, each node (and its pods), k6, and the rest."""
    ps = [p for p in pressure if start <= p["t"] < start + seconds]
    result = {"host_cores": mean([p["host_busy"] * ncpu if p.get("host_busy") is not None and ncpu else None
                                  for p in ps]),
              "host_cpu_some": mean([p.get("host_cpu_some") for p in ps]),
              "k6": mean([(p.get("cg_host") or {}).get(k6_cgroup) for p in ps]) if k6_cgroup else None}
    for node in ("control-plane", "worker", "worker2"):
        result[node] = mean([p.get("%s_node_cores" % node) for p in ps])
        result[node + "_pods"] = mean([p.get("%s_pods_cores" % node) for p in ps])
        result[node + "_cpu_some"] = mean([p.get("%s_node_cpu_some" % node) for p in ps])
        # Inside the node but outside its pods: kubelet, containerd and the shims, by cgroup.
        inside = defaultdict(list)
        for p in ps:
            for path, cores in ((p.get("cg_nodes") or {}).get(node) or {}).items():
                if path.count("/") == 1:
                    inside[path].append(cores)
        result[node + "_system"] = sorted(((mean(v), k) for k, v in inside.items()), reverse=True)[:2]
    known = set(node_cgroups) | ({k6_cgroup} if k6_cgroup else set())
    others = defaultdict(list)
    for p in ps:
        for path, cores in (p.get("cg_host") or {}).items():
            if path.count("/") == 1 and path not in known:
                others[path].append(cores)
    result["others"] = sorted(((mean(v), k) for k, v in others.items()), reverse=True)[:3]
    nodes = sum(result[n] or 0 for n in ("control-plane", "worker", "worker2"))
    if result["host_cores"] is not None:
        result["rest"] = result["host_cores"] - nodes - (result["k6"] or 0)
    return result


def top_pods(pressure, start, pods, seconds=10, count=10):
    """The pods that used the most CPU in the first seconds after start: (mean cores, mean CPU some, name, node)."""
    cores, some = defaultdict(list), defaultdict(list)
    for p in pressure:
        if start <= p["t"] < start + seconds:
            for uid, (u, s) in (p.get("pods") or {}).items():
                cores[uid].append(u)
                some[uid].append(s)
    rows = []
    for uid, values in cores.items():
        pod = pods.get(uid) or {}
        rows.append((mean(values) or 0, mean(some[uid]), "%s/%s" % (pod.get("ns"), pod.get("name") or uid[:8]),
                     pod.get("node")))
    return sorted(rows, reverse=True)[:count]


def main():
    out = sys.argv[1]
    os.makedirs(os.path.join(out, "analysis"), exist_ok=True)
    meta_path = os.path.join(out, "meta.json")
    if not os.path.exists(meta_path):
        print("No meta.json in %s: the experiment did not finish, so there is no table. The raw files are in the "
              "artifact." % out)
        return
    with open(meta_path) as f:
        meta = json.load(f)
    steps = read_steps(out)
    requests = read_requests(out)
    dropped = read_dropped(out)
    pods, ip_pods = read_pods(out)
    events = read_events(out)
    envoy = read_envoy(out)
    gateway, gateway_probes = read_service(out, "gateway")
    catalog, catalog_probes = read_service(out, "catalog")
    pressure, pressure_config = read_pressure(out)
    pg = read_pg(out)
    load_start = meta["load_start"]
    ncpu = None
    runner_text = "\n".join(lines(os.path.join(out, "runner.txt")))
    m = re.search(r"CPUs: (\d+)", runner_text)
    if m:
        ncpu = int(m.group(1))
    # The runner's cgroups of the kind nodes (from the sampler's configuration) and of k6's container.
    node_cgroups = [os.path.relpath(path, "/sys/fs/cgroup")
                    for path in ((pressure_config or {}).get("nodes") or {}).values() if path]
    k6_cgroup = None
    for line in lines(os.path.join(out, "containers.txt")):
        container_id, _, name = line.partition(" ")
        if name.strip() == "exp-drain-258-k6":
            k6_cgroup = "system.slice/docker-%s.scope" % container_id

    def rel(t):
        return None if t is None else t - load_start

    request_path_pods = {uid: p for uid, p in pods.items() if p["ns"] in ("newstore", "envoy-gateway-system")}

    def pod_kind(uid):
        p = request_path_pods.get(uid)
        if not p:
            return None
        name = p["name"] or ""
        if name.startswith("gateway-"):
            return "gateway"
        if name.startswith("catalog-"):
            return "catalog"
        if name.startswith("envoy-") and "envoy-gateway-" not in name:
            return "proxy"
        return None

    print("## Run %s, cluster %s (commit %s)" % (meta.get("run"), meta.get("cluster"), meta.get("commit", "")[:7]))
    print()
    runner_path = os.path.join(out, "runner.txt")
    if os.path.exists(runner_path):
        with open(runner_path) as f:
            first = [l.strip() for l in f.readlines()[:3]]
        print("Runner: " + "; ".join(first[1:]))
        print()
    print("k6 exit code %s; %d requests recorded, %d dropped arrivals, %d with a trace id; joined: Envoy %d, gateway %d, "
          "Catalog %d." % (meta.get("k6_exit"), len(requests), len(dropped), sum(1 for r in requests if r.get("trace")),
                            sum(1 for r in requests if r.get("trace") in envoy),
                            sum(1 for r in requests if r.get("trace") in gateway),
                            sum(1 for r in requests if r.get("trace") in catalog)))
    print()

    print("### Steps")
    print()
    print("| Step | Evicted | Node | Evicted at | Gone after | Replacement | Ready after | Outcome |")
    print("|---|---|---|---|---|---|---|---|")
    for s in steps:
        at = as_float(s.get("evict_at"))
        if s.get("step") == 8:
            print("| 8 drain | every other pod | %s | +%s s | drain done +%s s (exit %s) | uncordon +%s s | all Available +%s s | %s |"
                  % (s.get("node"), fmt(rel(at), 1), fmt((as_float(s.get("drain_done_at")) or at) - at, 1),
                     s.get("drain_status"), fmt((as_float(s.get("uncordon_at")) or at) - at, 1),
                     fmt(((as_float(s.get("available_at")) or 0) - at) if as_float(s.get("available_at")) else None, 1),
                     s.get("outcome")))
            continue
        gone, ready = as_float(s.get("gone_at")), as_float(s.get("ready_at"))
        print("| %s %s | %s/%s | %s | +%s s | %s s | %s on %s | %s s | %s |" % (
            s.get("step"), s.get("name"), s.get("ns", "-"), s.get("pod", "-"), s.get("node", "-"), fmt(rel(at), 1),
            fmt(gone - at if gone and at else None, 1), s.get("new_pod", "-"), s.get("new_node", "-"),
            fmt(ready - at if ready and at else None, 1), s.get("outcome")))
    print()

    windows = windows_of(meta, steps)
    table = []
    slow_rows = []
    for label, start, end, step in windows:
        rs = [r for r in requests if start <= r["start"] < end]
        totals = [r["total"] for r in rs]
        slow = [r for r in rs if r["total"] > SLOW_MS]
        failed = [r for r in rs if not r.get("status") or r["status"] >= 400]
        drops = [t for t in dropped if start <= t < end]
        w = {"window": label, "from_s": rel(start), "to_s": rel(end), "requests": len(rs),
             "max_ms": maximum(totals), "p99_ms": percentile(totals, 99), "slow": len(slow), "failed": len(failed),
             "dropped": len(drops), "first_drop_s": (drops[0] - start) if drops else None,
             "busy_max": busy_max(requests, start, end)}
        if rs:
            worst = max(rs, key=lambda r: r["total"])
            hop = join(worst, envoy, gateway, catalog, ip_pods)
            w["worst"] = dict(hop, start_s=worst["start"] - start, total=worst["total"], waiting=worst.get("waiting"),
                              blocked=worst.get("blocked"), connecting=worst.get("connecting"), tls=worst.get("tls"),
                              status=worst.get("status"), vu=worst.get("vu"))
        sums = defaultdict(float)
        joined = 0
        by_proxy = defaultdict(int)
        phase = defaultdict(float)
        for r in slow:
            hop = join(r, envoy, gateway, catalog, ip_pods)
            by_proxy[hop["proxy"] or "no Envoy line"] += 1
            for name in ("blocked", "connecting", "tls", "sending", "waiting", "receiving"):
                phase[name] += r.get(name) or 0.0
            if len(hop["split"]) == 5:
                joined += 1
                for k, v in hop["split"].items():
                    sums[k] += v
            slow_rows.append(dict(window=label, start_s=round(r["start"] - load_start, 3), total=r["total"],
                                  status=r.get("status"), vu=r.get("vu"), blocked=r.get("blocked"),
                                  connecting=r.get("connecting"), tls=r.get("tls"), waiting=r.get("waiting"),
                                  **{k: v for k, v in hop.items() if k != "split"},
                                  **{"split_" + k: v for k, v in hop["split"].items()}))
        w["slow_by_proxy"] = dict(by_proxy)
        w["slow_joined"] = joined
        w["slow_split_ms"] = dict(sums)
        w["slow_phase_ms"] = dict(phase)
        ps = in_window(pressure, start, end)
        w["host_cpu_some"] = maximum([p.get("host_cpu_some") for p in ps])
        w["host_mem_some"] = maximum([p.get("host_memory_some") for p in ps])
        w["host_io_some"] = maximum([p.get("host_io_some") for p in ps])
        w["host_busy"] = maximum([p.get("host_busy") for p in ps])
        w["host_steal"] = maximum([p.get("host_steal") for p in ps])
        for node in ("control-plane", "worker", "worker2"):
            w["%s_cpu_some" % node] = maximum([p.get("%s_pods_cpu_some" % node) for p in ps])
            w["%s_mem_some" % node] = maximum([p.get("%s_pods_mem_some" % node) for p in ps])
            w["%s_cores" % node] = maximum([p.get("%s_pods_cores" % node) for p in ps])
        for kind in ("gateway", "catalog", "proxy"):
            cores, some = [], []
            for p in ps:
                for uid, (u, s) in (p.get("pods") or {}).items():
                    if pod_kind(uid) == kind:
                        cores.append(u)
                        some.append(s)
            w["%s_pod_cores" % kind] = maximum(cores)
            w["%s_pod_cpu_some" % kind] = maximum(some)
        rows = in_window(pg, start, end)
        w["pg_active_max"] = maximum([x["active"] for x in rows])
        w["pg_backends_max"] = maximum([x["backends"] for x in rows])
        w["pg_seconds_all_active"] = sum(1 for x in rows if x["backends"] and x["active"] == x["backends"])
        probes = in_window(gateway_probes, start, end) + in_window(catalog_probes, start, end)
        w["probe_max_ms"] = maximum([p["elapsed"] for p in probes if p["path"].startswith("/health/ready")])
        unhealthy = [e for e in events if start <= e["t"] < end and e.get("reason") == "Unhealthy"
                     and e.get("type") != "DELETED"]
        w["unhealthy"] = sorted(set(short(e.get("name")) for e in unhealthy))
        some = [p.get("host_cpu_some") for p in ps]
        w["host_cpu_some_mean"] = mean(some)
        w["host_cpu_some_streak"] = streak(ps, "host_cpu_some", 0.9)
        # H6: connections whose set-up took a second or more; H5: totals near 5 s or 10 s; the gateway's wait for
        # Catalog beyond Catalog's own time (a connection to set up, a name to resolve).
        w["connecting_max"] = maximum([r.get("connecting") for r in rs])
        w["connecting_over_900"] = sum(1 for r in rs if (r.get("connecting") or 0) >= 900)
        w["near_5_or_10_s"] = sum(1 for r in slow if 4900 <= r["total"] < 5500 or 9900 <= r["total"] < 10500)
        outside = []
        for r in rs:
            g, c = gateway.get(r.get("trace") or ""), catalog.get(r.get("trace") or "")
            if g and c and g.get("proxying") and g.get("received") and c.get("elapsed") is not None:
                outside.append((g["received"] - g["proxying"]) * 1000 - c["elapsed"])
        w["gateway_wait_beyond_catalog_max"] = maximum(outside)
        w["first10"] = first_seconds(pressure, start, ncpu, k6_cgroup, node_cgroups)
        if label.startswith("8 drain"):
            w["top_pods"] = top_pods(pressure, start, pods)
        table.append(w)

    print("### The load, per window (a request belongs to the window it started in)")
    print()
    print("| Window | From | Requests | Slowest ms | p99 ms | Over 1 s | Failed | Dropped | First drop after | Most VUs busy |")
    print("|---|---|---|---|---|---|---|---|---|---|")
    for w in table:
        print("| %s | +%s s | %d | %s | %s | %d | %d | %d | %s | %d |" % (
            w["window"], fmt(w["from_s"]), w["requests"], fmt(w["max_ms"]), fmt(w["p99_ms"]), w["slow"], w["failed"],
            w["dropped"], (fmt(w["first_drop_s"], 1) + " s") if w["first_drop_s"] is not None else "-", w["busy_max"]))
    print()

    print("### The slowest request of each window, hop by hop (joined by trace id)")
    print()
    print("| Window | Starts after | k6 total | waiting | blocked+connect+TLS | Proxy | Envoy ms | starts at Envoy after | Upstream | Gateway ms | gateway to Catalog ms | Catalog pod | Catalog ms | DB ms |")
    print("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|")
    for w in table:
        x = w.get("worst")
        if not x:
            continue
        pre = sum(v or 0 for v in (x.get("blocked"), x.get("connecting"), x.get("tls")))
        print("| %s | %s s | %s | %s | %s | %s | %s | %s ms | %s | %s | %s | %s | %s | %s |" % (
            w["window"], fmt(x["start_s"], 1), fmt(x["total"]), fmt(x.get("waiting")), fmt(pre), x["proxy"] or "-",
            fmt(x["envoy_ms"]), fmt(x["envoy_start_lag_ms"]), x["upstream"] or "-", fmt(x["gateway_ms"]),
            fmt(x["gateway_to_catalog_ms"]), x["catalog_pod"] or "-", fmt(x["catalog_ms"]), fmt(x["db_ms"])))
    print()

    print("### Where the requests over 1 s spent their time (sums over those joined on every hop)")
    print()
    print("| Window | Over 1 s | Joined | Outside Envoy | Envoy to gateway | In gateway | Catalog outside DB | DB | By proxy | k6 waiting / blocked+connect+TLS |")
    print("|---|---|---|---|---|---|---|---|---|---|")
    for w in table:
        if not w["slow"]:
            continue
        s = w["slow_split_ms"]
        ph = w["slow_phase_ms"]
        print("| %s | %d | %d | %s | %s | %s | %s | %s | %s | %s / %s |" % (
            w["window"], w["slow"], w["slow_joined"], fmt(s.get("outside_envoy")), fmt(s.get("envoy_to_gateway")),
            fmt(s.get("in_gateway")), fmt(s.get("catalog_outside_db")), fmt(s.get("db")),
            ", ".join("%s %d" % kv for kv in sorted(w["slow_by_proxy"].items())),
            fmt(ph.get("waiting")), fmt(ph.get("blocked", 0) + ph.get("connecting", 0) + ph.get("tls", 0))))
    print()

    print("### Pressure, CPU and Catalog's pool, per window (maxima of the per-second values)")
    print()
    print("Stall fractions are PSI \"some\" (the share of the second in which some task waited); cores are CPU used.")
    print()
    print("| Window | Runner CPU some max / mean / s at 0.9+ in a row | busy | steal | mem some | io some | worker pods CPU some / cores | worker2 pods CPU some / cores | gateway pod cores / some | catalog pod cores / some | proxy cores / some | /health/ready max ms | Unhealthy | pg active / backends | s all active |")
    print("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|")
    for w in table:
        print("| %s | %s / %s / %d | %s | %s | %s | %s | %s / %s | %s / %s | %s / %s | %s / %s | %s / %s | %s | %s | %s / %s | %d |" % (
            w["window"], fmt(w["host_cpu_some"], 2), fmt(w["host_cpu_some_mean"], 2), w["host_cpu_some_streak"],
            fmt(w["host_busy"], 2), fmt(w["host_steal"], 2),
            fmt(w["host_mem_some"], 2), fmt(w["host_io_some"], 2), fmt(w["worker_cpu_some"], 2),
            fmt(w["worker_cores"], 2), fmt(w["worker2_cpu_some"], 2), fmt(w["worker2_cores"], 2),
            fmt(w["gateway_pod_cores"], 2), fmt(w["gateway_pod_cpu_some"], 2), fmt(w["catalog_pod_cores"], 2),
            fmt(w["catalog_pod_cpu_some"], 2), fmt(w["proxy_pod_cores"], 2), fmt(w["proxy_pod_cpu_some"], 2),
            fmt(w["probe_max_ms"]), ", ".join(w["unhealthy"]) or "-", fmt(w["pg_active_max"]),
            fmt(w["pg_backends_max"]), w["pg_seconds_all_active"]))
    print()

    print("### Who used the CPU in the first 10 s after each eviction (mean cores; the runner has %s)" % (ncpu or "?"))
    print()
    print("| Window | Runner busy | Runner CPU some | control plane node (pods) | worker (pods) | worker2 (pods) | k6 | rest of the runner | inside the nodes, outside pods | the runner's other cgroups |")
    print("|---|---|---|---|---|---|---|---|---|---|")
    for w in table:
        f = w["first10"]
        inside = "; ".join("%s: %s" % (node, ", ".join("%s %.2f" % (k, v) for v, k in f[node + "_system"]))
                           for node in ("control-plane", "worker", "worker2") if f[node + "_system"])
        print("| %s | %s | %s | %s (%s) | %s (%s) | %s (%s) | %s | %s | %s | %s |" % (
            w["window"], fmt(f["host_cores"], 2), fmt(f["host_cpu_some"], 2), fmt(f["control-plane"], 2),
            fmt(f["control-plane_pods"], 2), fmt(f["worker"], 2), fmt(f["worker_pods"], 2), fmt(f["worker2"], 2),
            fmt(f["worker2_pods"], 2), fmt(f["k6"], 2), fmt(f.get("rest"), 2), inside or "-",
            ", ".join("%s %.2f" % (k, v) for v, k in f["others"]) or "-"))
    print()
    for w in table:
        if w.get("top_pods"):
            print("Pods that used the most CPU in the first 10 s of the window \"%s\" (mean cores, mean CPU some, node): %s."
                  % (w["window"], "; ".join("%s %.2f, %s, %s" % (name, c, fmt(s, 2), node)
                                             for c, s, name, node in w["top_pods"])))
            print()

    print("### Signs of a timer (H5) or of held first packets (H6), per window")
    print()
    print("| Window | k6 connecting max ms | requests with connecting of 900 ms or more | over 1 s and within 4.9-5.5 s or 9.9-10.5 s | the gateway's wait for Catalog beyond Catalog's own time, max ms |")
    print("|---|---|---|---|---|")
    for w in table:
        print("| %s | %s | %d | %d | %s |" % (w["window"], fmt(w["connecting_max"]), w["connecting_over_900"],
                                            w["near_5_or_10_s"], fmt(w["gateway_wait_beyond_catalog_max"])))
    print()

    missing = []
    if not requests:
        missing.append("no per-request record (k6/requests.log)")
    if not pressure:
        missing.append("no pressure sample (pressure.jsonl)")
    elif pressure_config and not all((pressure_config.get("kubepods") or {}).values()):
        missing.append("a node's pods cgroup was not found: %s" % pressure_config.get("kubepods"))
    if not pg:
        missing.append("no pg_stat_activity row (pg/activity.txt)")
    if requests and not any(r.get("trace") in gateway for r in requests):
        missing.append("no request joined to the gateway's log (no trace id in its scopes?)")
    if missing:
        print("Not recorded: " + "; ".join(missing) + ".")
        print()

    with open(os.path.join(out, "analysis", "windows.json"), "w") as f:
        json.dump(table, f, indent=1, default=str)
    if slow_rows:
        keys = sorted(set().union(*[r.keys() for r in slow_rows]))
        with open(os.path.join(out, "analysis", "slow-requests.csv"), "w", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=keys)
            writer.writeheader()
            writer.writerows(slow_rows)
    write_timeline(out, load_start, meta["duration"], requests, dropped, pressure, pg, steps)


def write_timeline(out, load_start, duration, requests, dropped, pressure, pg, steps):
    """One row per second of the load: what started, the slowest of it, VUs busy, drops, pressure, the pool, marks."""
    seconds = int(duration) + 30
    rows = [{"s": s, "started": 0, "max_ms": 0.0, "busy": 0, "dropped": 0} for s in range(seconds)]
    for r in requests:
        s = int(r["start"] - load_start)
        if 0 <= s < seconds:
            rows[s]["started"] += 1
            rows[s]["max_ms"] = max(rows[s]["max_ms"], r["total"])
    # The most requests in flight at once within each second: a sweep over every start and end.
    changes = sorted([(r["start"], 1) for r in requests] + [(r["end"], -1) for r in requests])
    level = i = 0
    for s in range(seconds):
        most = level
        while i < len(changes) and changes[i][0] < load_start + s + 1:
            level += changes[i][1]
            most = max(most, level)
            i += 1
        rows[s]["busy"] = most
    for t in dropped:
        s = int(t - load_start)
        if 0 <= s < seconds:
            rows[s]["dropped"] += 1
    for p in pressure:
        s = int(p["t"] - load_start)
        if 0 <= s < seconds:
            for k in ("host_cpu_some", "host_busy", "host_steal", "worker_pods_cpu_some", "worker2_pods_cpu_some",
                      "worker_pods_cores", "worker2_pods_cores"):
                if p.get(k) is not None:
                    rows[s][k] = round(p[k], 3)
    for x in pg:
        s = int(x["t"] - load_start)
        if 0 <= s < seconds:
            rows[s]["pg_active"] = x["active"]
            rows[s]["pg_backends"] = x["backends"]
    for st in steps:
        for key in ("evict_at", "gone_at", "ready_at", "drain_done_at", "uncordon_at", "available_at"):
            t = as_float(st.get(key))
            if t is not None:
                s = int(t - load_start)
                if 0 <= s < seconds:
                    rows[s]["mark"] = (rows[s].get("mark", "") + " %s:%s" % (st.get("name"), key)).strip()
    keys = ["s", "started", "max_ms", "busy", "dropped", "host_cpu_some", "host_busy", "host_steal",
            "worker_pods_cpu_some", "worker2_pods_cpu_some", "worker_pods_cores", "worker2_pods_cores", "pg_active",
            "pg_backends", "mark"]
    with open(os.path.join(out, "analysis", "timeline.csv"), "w", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=keys)
        writer.writeheader()
        writer.writerows(rows)


if __name__ == "__main__":
    main()
