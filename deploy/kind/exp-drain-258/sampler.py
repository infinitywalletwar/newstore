#!/usr/bin/env python3
"""Once a second, one JSON line: the runner's pressure and CPU, and each kind node's cgroups (experiment 1 of #258).

Usage: sampler.py <out.jsonl> <node>=<the node container's cgroup directory on the host> ...
Stops on SIGTERM or SIGINT. Reads files only (no process per sample), so it costs the runner little.

What it reads, all cumulative counters that the analysis turns into per-second rates:
- the runner: /proc/pressure/{cpu,memory,io} (PSI: "some"/"full" with avg10 and total, in microseconds), the first line of
  /proc/stat (jiffies), /proc/loadavg;
- each node: its container's cgroup, and the cgroup the kubelet puts every pod under (kubepods): cpu.pressure,
  memory.pressure, io.pressure, cpu.stat (usage, nr_throttled, throttled_usec), memory.current and memory.max;
- each pod's cgroup under it: cpu.stat and cpu.pressure, keyed by the pod's UID (taken from the directory's name).
"""
import json
import os
import re
import signal
import sys
import time

running = True


def stop(_signum, _frame):
    global running
    running = False


signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGINT, stop)


def read(path):
    try:
        with open(path) as f:
            return f.read()
    except OSError as e:
        return None if e.errno == 2 else "error: %s" % e.strerror


def psi(path):
    """{'some': {'avg10': x, 'total': n}, 'full': {...}} from a PSI file, or None."""
    text = read(path)
    if text is None or text.startswith("error"):
        return text
    result = {}
    for line in text.splitlines():
        kind, _, rest = line.partition(" ")
        fields = dict(item.split("=") for item in rest.split())
        result[kind] = {"avg10": float(fields["avg10"]), "total": int(fields["total"])}
    return result


def keyed(path):
    """A flat 'key value' file (cpu.stat) as a dict of ints, or None."""
    text = read(path)
    if text is None or text.startswith("error"):
        return text
    return {k: int(v) for k, v in (line.split() for line in text.splitlines() if line.strip())}


def number(path):
    text = read(path)
    if text is None or text.startswith("error"):
        return text
    text = text.strip()
    return text if text == "max" else int(text)


def find_kubepods(root):
    """The shallowest directory under root named kubepods, kubepods.slice or *-kubepods.slice."""
    for dirpath, dirnames, _ in os.walk(root):
        depth = dirpath[len(root):].count(os.sep)
        name = os.path.basename(dirpath)
        if name in ("kubepods", "kubepods.slice") or name.endswith("-kubepods.slice"):
            return dirpath
        if depth >= 3:
            dirnames[:] = []
        dirnames.sort()
    return None


POD_DIR = re.compile(r"pod([0-9a-f_\-]{36})(\.slice)?$")


def pod_dirs(kubepods):
    """{uid: directory} for every pod cgroup: guaranteed pods sit right under kubepods, the others one level down."""
    found = {}
    candidates = [kubepods]
    try:
        for entry in os.scandir(kubepods):
            if entry.is_dir() and ("burstable" in entry.name or "besteffort" in entry.name):
                candidates.append(entry.path)
        for directory in candidates:
            for entry in os.scandir(directory):
                match = POD_DIR.search(entry.name)
                if entry.is_dir() and match:
                    found[match.group(1).replace("_", "-")] = entry.path
    except OSError:
        pass
    return found


def cgroup(directory, pressure_io=True):
    result = {
        "cpu": psi(os.path.join(directory, "cpu.pressure")),
        "memory": psi(os.path.join(directory, "memory.pressure")),
        "cpu_stat": keyed(os.path.join(directory, "cpu.stat")),
        "memory_current": number(os.path.join(directory, "memory.current")),
        "memory_max": number(os.path.join(directory, "memory.max")),
    }
    if pressure_io:
        result["io"] = psi(os.path.join(directory, "io.pressure"))
    return result


def main():
    out = open(sys.argv[1], "a", buffering=1)
    nodes = dict(arg.split("=", 1) for arg in sys.argv[2:])
    kubepods = {name: find_kubepods(root) for name, root in nodes.items()}
    out.write(json.dumps({"t": time.time(), "config": {"nodes": nodes, "kubepods": kubepods}}) + "\n")
    next_tick = time.time()
    while running:
        sample = {
            "t": time.time(),
            "host": {
                "cpu": psi("/proc/pressure/cpu"),
                "memory": psi("/proc/pressure/memory"),
                "io": psi("/proc/pressure/io"),
                "stat": [int(v) for v in (read("/proc/stat") or "cpu 0").splitlines()[0].split()[1:]],
                "loadavg": (read("/proc/loadavg") or "").split()[:3],
            },
            "nodes": {},
        }
        for name, root in nodes.items():
            if kubepods.get(name) is None:
                kubepods[name] = find_kubepods(root)
            node = {"node": cgroup(root)}
            if kubepods[name]:
                node["kubepods"] = cgroup(kubepods[name])
                node["pods"] = {
                    uid: {
                        "cpu_stat": keyed(os.path.join(directory, "cpu.stat")),
                        "cpu": psi(os.path.join(directory, "cpu.pressure")),
                    }
                    for uid, directory in pod_dirs(kubepods[name]).items()
                }
            sample["nodes"][name] = node
        out.write(json.dumps(sample) + "\n")
        # One sample a second; after a stall the next comes a second later, not in a burst that catches up.
        next_tick += 1.0
        if next_tick < time.time():
            next_tick = time.time() + 1.0
        time.sleep(max(0.0, next_tick - time.time()))
    out.close()


if __name__ == "__main__":
    main()
