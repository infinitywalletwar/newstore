#!/usr/bin/env python3
"""Experiment 2 of #258: the tables analyze.py does not print (stdlib only; Python 3.9 and later).

Usage: analyze2.py <out>   prints Markdown, and writes <out>/analysis/exp2.json.

Per window (analyze.py's: the baseline, the drain until the uncordon, after the uncordon):
- Catalog's pool, from EF Core's connection lines: each query's wait for a pooled connection ("Opening connection" to
  "Opened connection") and how long it held one ("Opened" to "Closing"); the most waiting and the most held at once in
  one Catalog pod, against its pool size; and pg_stat_activity's active backends and every role's backends.
- The gateway's wait for Catalog, split by the packet captures: from the gateway's "Proxying to" to the request's first
  packet leaving the gateway's veth (the gateway's side: a connection to find or make, its threads), from there to the
  last sighting before Catalog (the wire), and from there to Catalog's "Request starting" (Catalog's side: the accept
  queue, its threads); whether the call made a new connection (a SYN from the same address and port first), and the
  DNS queries the gateways made.
- The same split for Envoy to the gateway.
"""
import gzip
import json
import os
import re
import statistics
import sys
from collections import defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import analyze as A  # noqa: E402


def catalog_events(out):
    """Per trace: the pod, its RequestId, request start, and EF Core's connection lines; and Kestrel's accept times."""
    traces = defaultdict(lambda: {"opening": [], "opened": [], "closing": []})
    accepted = {}
    for ns, pod, container, path in A.log_files(out):
        if ns != "newstore" or not pod.startswith("catalog-"):
            continue
        for t, payload in A.log_lines(path):
            if not payload.startswith("{"):
                continue
            try:
                entry = json.loads(payload)
            except ValueError:
                continue
            category = entry.get("Category") or ""
            message = entry.get("Message") or ""
            stamp = A.epoch(entry.get("Timestamp")) or t
            if "Kestrel.Connections" in category and ("accepted" in message or "started" in message):
                m = re.search(r'Connection id "([^"]+)"', message)
                if m and m.group(1) not in accepted:
                    accepted[m.group(1)] = stamp
                continue
            trace = A.trace_of(entry)
            if not trace:
                continue
            r = traces[trace]
            r["pod"] = pod
            if category == "Microsoft.AspNetCore.Hosting.Diagnostics" and message.startswith("Request starting"):
                r["started"] = stamp
                for scope in entry.get("Scopes") or []:
                    if isinstance(scope, dict) and scope.get("RequestId"):
                        r["request_id"] = scope["RequestId"]
            elif category == "Microsoft.EntityFrameworkCore.Database.Connection":
                for word, key in (("Opening connection", "opening"), ("Opened connection", "opened"),
                                  ("Closing connection", "closing")):
                    if message.startswith(word):
                        r[key].append(stamp)
    return traces, accepted


def pool_spans(traces):
    """Per pod: [(start, end)] of each wait for a connection, and of each connection held."""
    waits, held = defaultdict(list), defaultdict(list)
    for r in traces.values():
        pod = r.get("pod")
        opening, opened, closing = sorted(r["opening"]), sorted(r["opened"]), sorted(r["closing"])
        for i, start in enumerate(opening):
            if i < len(opened):
                waits[pod].append((start, opened[i]))
                if i < len(closing):
                    held[pod].append((opened[i], closing[i]))
    return waits, held


def most_at_once(spans, start, end):
    changes = []
    for a, b in spans:
        if b < start or a >= end:
            continue
        changes += [(max(a, start), 1), (b, -1)]
    changes.sort()
    level = most = 0
    for _, d in changes:
        level += d
        most = max(most, level)
    return most


def packets(out):
    path = os.path.join(out, "net", "packets.jsonl.gz")
    if not os.path.exists(path):
        return []
    found = []
    try:
        with gzip.open(path, "rt") as f:
            for line in f:
                try:
                    found.append(json.loads(line))
                except ValueError:
                    pass
    except (EOFError, OSError):
        pass
    return found


def hop_split(pkts, upstream_logs, downstream, path_prefix, start, end):
    """For each call of the hop that the sender logged in [start, end): (gap, sender side, wire, receiver side, new
    connection, sender address). upstream_logs: trace -> {"sent": t, "ip": ...}; downstream: trace -> receiver start."""
    sightings = defaultdict(list)
    syns = {}
    for p in pkts:
        if p.get("kind") == "req" and (p.get("path") or "").startswith(path_prefix) and p.get("trace"):
            sightings[p["trace"]].append(p)
        elif p.get("kind") == "syn" and p.get("flags") == "S":
            key = (p["src"], p["sp"])
            syns.setdefault(key, p["t"])
    rows = []
    for trace, sent in upstream_logs.items():
        if not (start <= sent < end) or trace not in downstream or trace not in sightings:
            continue
        seen = sorted(sightings[trace], key=lambda p: p["t"])
        first, last = seen[0], seen[-1]
        received = downstream[trace]
        syn = syns.get((first["src"], first["sp"]))
        new = syn is not None and sent - 1 <= syn <= first["t"]
        rows.append({"gap": received - sent, "sender": first["t"] - sent, "wire": last["t"] - first["t"],
                     "receiver": received - last["t"], "new": new, "syn_after": (syn - sent) if new else None,
                     "src": first["src"], "trace": trace})
    return rows


def dns_pairs(pkts, sources):
    """(query time, answer time or None, name, rcode) of each DNS query from the given addresses."""
    queries, answers = {}, {}
    for p in pkts:
        if p.get("kind") != "dns":
            continue
        if not p.get("qr") and p.get("src") in sources:
            queries.setdefault((p["src"], p["sp"], p.get("id")), (p["t"], p.get("name"), p.get("qtype")))
        elif p.get("qr") and p.get("dst") in sources:
            answers.setdefault((p["dst"], p["dp"], p.get("id")), (p["t"], p.get("rcode")))
    rows = []
    for key, (t, name, qtype) in queries.items():
        a = answers.get(key)
        rows.append((t, a[0] if a else None, name, qtype, a[1] if a else None))
    return sorted(rows)


def summary(values):
    values = [v for v in values if v is not None]
    if not values:
        return "-"
    return "%d ms median, %.1f s in all" % (statistics.median(values) * 1000, sum(values))


def main():
    out = sys.argv[1]
    meta_path = os.path.join(out, "meta.json")
    if not os.path.exists(meta_path):
        print("No meta.json: no experiment 2 tables.")
        return
    meta = json.load(open(meta_path))
    steps = A.read_steps(out)
    windows = A.windows_of(meta, steps)
    pods, ip_pods = A.read_pods(out)
    gateway, _ = A.read_service(out, "gateway")
    traces, accepted = catalog_events(out)
    waits, held = pool_spans(traces)
    pg = A.read_pg(out)
    totals = []
    for line in A.lines(os.path.join(out, "pg", "activity.txt")):
        parts = line.split("|")
        if len(parts) >= 7 and parts[0].startswith("20") and parts[6].strip().isdigit():
            totals.append({"t": A.epoch(parts[0]), "total": int(parts[6])})
    pkts = packets(out)
    envoy = A.read_envoy(out)
    pool = meta.get("catalog_pool", 5)
    gateway_ips = set()  # every address a gateway pod had, from the pod watch
    for line in A.lines(os.path.join(out, "watch", "pods.jsonl")):
        try:
            e = json.loads(line)
        except ValueError:
            continue
        if (e.get("pod") or "").startswith("gateway-") and e.get("ip"):
            gateway_ips.add(e["ip"])

    print("### Experiment 2 (arm %s, Catalog's pool %s): Catalog's pool, the gateway's wait for Catalog, DNS"
          % (meta.get("arm") or "-", pool))
    print()
    if not any(r["opening"] for r in traces.values()):
        print("No EF Core connection line in Catalog's logs: the waits for a pooled connection were not recorded.")
        print()
    print("| Window | Catalog: most waiting for a connection at once (one pod) | most connections held at once (one pod; pool %s) | queries that waited 100 ms or more | longest wait | pg active, most / every role's backends, most | requests over 1 s: their time in Catalog, of it waiting for a connection / in DB commands |" % pool)
    print("|---|---|---|---|---|---|---|")
    rows_json = []
    requests = A.read_requests(out)
    catalog, _ = A.read_service(out, "catalog")
    for label, start, end, _ in windows:
        in_catalog = waited = in_db = 0.0
        for r in requests:
            if not (start <= r["start"] < end) or r["total"] <= 1000:
                continue
            t, c = traces.get(r.get("trace") or ""), catalog.get(r.get("trace") or "")
            if not t or not c or c.get("elapsed") is None:
                continue
            in_catalog += c["elapsed"] / 1000
            waited += sum(max(0.0, b - a) for a, b in zip(sorted(t["opening"]), sorted(t["opened"])))
            in_db += (c.get("db_ms") or 0) / 1000
        wait_most = max([most_at_once(s, start, end) for s in waits.values()] or [0])
        held_most = max([most_at_once(s, start, end) for s in held.values()] or [0])
        in_window = [b - a for spans in waits.values() for a, b in spans if start <= a < end]
        slow_waits = sum(1 for w in in_window if w >= 0.1)
        pg_rows = A.in_window(pg, start, end)
        tot = A.in_window(totals, start, end)
        print("| %s | %d | %d | %d of %d | %s | %s / %s | %.1f s: %s / %s |" % (
            label, wait_most, held_most, slow_waits, len(in_window), ("%d ms" % (max(in_window) * 1000)) if in_window else "-",
            A.maximum([x["active"] for x in pg_rows]) or "-", A.maximum([x["total"] for x in tot]) or "-", in_catalog,
            ("%.0f %%" % (100 * waited / in_catalog)) if in_catalog else "-",
            ("%.0f %%" % (100 * in_db / in_catalog)) if in_catalog else "-"))
        rows_json.append({"window": label, "slow_in_catalog_s": in_catalog, "slow_pool_wait_s": waited,
                          "slow_db_s": in_db, "pool_waiting_most": wait_most, "pool_held_most": held_most,
                          "pool_waits_100ms": slow_waits, "pool_queries": len(in_window),
                          "pool_wait_max_ms": (max(in_window) * 1000) if in_window else None,
                          "pg_active_max": A.maximum([x["active"] for x in pg_rows]),
                          "pg_total_max": A.maximum([x["total"] for x in tot])})
    print()

    sent = {t: g["proxying"] for t, g in gateway.items() if g.get("proxying")}
    received = {t: r["started"] for t, r in traces.items() if r.get("started")}
    envoy_sent = {t: e["start"] for t, e in envoy.items() if e.get("start")}
    gateway_started = {t: g["started"] for t, g in gateway.items() if g.get("started")}
    print("Calls that waited 0.5 s or more from the sender's log line to the receiver's \"Request starting\", split by the "
          "packet captures (sender side: until the request's first packet leaves the sender's veth; wire: to its last "
          "sighting; receiver side: to the receiver's log line). %d packets read." % len(pkts))
    print()
    print("| Window | Hop | Calls joined | Waited 0.5 s+ | of them on a new connection | sender side | wire | receiver side |")
    print("|---|---|---|---|---|---|---|---|")
    for (label, start, end, _), row in zip(windows, rows_json):
        for hop, logs, down, prefix in (("gateway to Catalog", sent, received, "/videos"),
                                        ("Envoy to gateway", envoy_sent, gateway_started, "/api/videos")):
            calls = hop_split(pkts, logs, down, prefix, start, end)
            slow = [c for c in calls if c["gap"] >= 0.5]
            print("| %s | %s | %d | %d | %d | %s | %s | %s |" % (
                label, hop, len(calls), len(slow), sum(1 for c in slow if c["new"]),
                summary([c["sender"] for c in slow]), summary([c["wire"] for c in slow]),
                summary([c["receiver"] for c in slow])))
            row[hop] = {"calls": len(calls), "slow": len(slow), "slow_new": sum(1 for c in slow if c["new"]),
                        "sender_s": sum(c["sender"] for c in slow), "wire_s": sum(c["wire"] for c in slow),
                        "receiver_s": sum(c["receiver"] for c in slow),
                        "sender_max": A.maximum([c["sender"] for c in slow]),
                        "receiver_max": A.maximum([c["receiver"] for c in slow])}
    print()

    dns = dns_pairs(pkts, gateway_ips)
    print("| Window | DNS queries from the gateways | for catalog / redis / collector | unanswered | slowest answer | answered after 1 s or never, by name |")
    print("|---|---|---|---|---|---|")
    for label, start, end, _ in windows:
        q = [d for d in dns if start <= d[0] < end]
        answered = [d[1] - d[0] for d in q if d[1] is not None]
        names = defaultdict(int)
        for d in q:
            if d[1] is None or d[1] - d[0] > 1:
                names[(d[2] or "?").split(".")[0]] += 1
        print("| %s | %d | %d / %d / %d | %d | %s | %s |" % (
            label, len(q), sum(1 for d in q if (d[2] or "").startswith("catalog.")),
            sum(1 for d in q if (d[2] or "").startswith("redis.")), sum(1 for d in q if (d[2] or "").startswith("collector.")),
            sum(1 for d in q if d[1] is None), ("%d ms" % (max(answered) * 1000)) if answered else "-",
            ", ".join("%s %d" % kv for kv in sorted(names.items())) or "-"))
    print()
    new_accepts = sum(1 for r in traces.values() if (r.get("request_id") or "").endswith(":00000001"))
    print("Kestrel accept lines read: %d; Catalog requests on a new connection: %d." % (len(accepted), new_accepts))
    print()
    os.makedirs(os.path.join(out, "analysis"), exist_ok=True)
    with open(os.path.join(out, "analysis", "exp2.json"), "w") as f:
        json.dump(rows_json, f, indent=1, default=str)


if __name__ == "__main__":
    main()
