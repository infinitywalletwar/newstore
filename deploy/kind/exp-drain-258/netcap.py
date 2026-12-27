#!/usr/bin/env python3
"""The packet captures of experiment 2 of #258 as one JSON line per packet (stdlib only; Python 3.9 and later).

Usage: netcap.py <net directory>   reads every <node>.pcap there and writes packets.jsonl.gz next to them.

run.sh captures, in each worker's network namespace, pod traffic to port 8080 (SYN, FIN, RST, and the first packet of
each request and response) and DNS. One packet is seen once per interface it crosses in that namespace (the sender's
veth, the node's eth0, the receiver's veth), so a request between two pods appears two to four times; the analysis
takes the first and the last sighting. Each line:
  node, t (seconds, the kernel's capture time), if (interface index), dir (LINUX_SLL2 packet type: 4 = outgoing),
  src, dst, sp, dp, flags ("S", "SA", "F", "R" …), and for a request: kind "req", method, path, trace (from its
  traceparent header); for a response: kind "resp", status; for DNS: kind "dns", id, qr, name, qtype, rcode.
"""
import gzip
import json
import os
import re
import struct
import sys

TRACEPARENT = re.compile(rb"\r\ntraceparent:\s*00-([0-9a-f]{32})-", re.IGNORECASE)
FLAGS = [(0x02, "S"), (0x10, "A"), (0x01, "F"), (0x04, "R"), (0x08, "P")]


def records(path):
    """(seconds, linktype, frame) of each packet of a pcap file; stops quietly at a truncated end."""
    with open(path, "rb") as f:
        header = f.read(24)
        if len(header) < 24:
            return
        magic = struct.unpack("<I", header[:4])[0]
        if magic in (0xA1B2C3D4, 0xA1B23C4D):
            endian = "<"
        else:
            endian = ">"
            magic = struct.unpack(">I", header[:4])[0]
        nano = magic == 0xA1B23C4D
        linktype = struct.unpack(endian + "I", header[20:24])[0] & 0x0FFFFFFF
        while True:
            head = f.read(16)
            if len(head) < 16:
                return
            seconds, fraction, captured, _ = struct.unpack(endian + "IIII", head)
            frame = f.read(captured)
            if len(frame) < captured:
                return
            yield seconds + fraction / (1e9 if nano else 1e6), linktype, frame


def ip_of(frame, linktype):
    """(interface index, packet type, IPv4 packet) from a frame, or None."""
    if linktype == 276:  # LINUX_SLL2: protocol, reserved, interface index, ARPHRD, packet type, address length, address
        protocol, _, ifindex, _, packet_type = struct.unpack(">HHIHB", frame[:11])
        return (ifindex, packet_type, frame[20:]) if protocol == 0x0800 else None
    if linktype == 113:  # LINUX_SLL: packet type, ARPHRD, address length, address, protocol
        packet_type = struct.unpack(">H", frame[:2])[0]
        protocol = struct.unpack(">H", frame[14:16])[0]
        return (None, packet_type, frame[16:]) if protocol == 0x0800 else None
    if linktype == 1:  # Ethernet
        return (None, None, frame[14:]) if struct.unpack(">H", frame[12:14])[0] == 0x0800 else None
    return None


def dns_name(payload, offset):
    labels = []
    while offset < len(payload):
        length = payload[offset]
        if length == 0:
            offset += 1
            break
        if length & 0xC0:  # a pointer; questions rarely use one
            offset += 2
            break
        labels.append(payload[offset + 1:offset + 1 + length].decode("ascii", "replace"))
        offset += 1 + length
    return ".".join(labels), offset


def decode(node, t, linktype, frame):
    found = ip_of(frame, linktype)
    if not found:
        return None
    ifindex, packet_type, ip = found
    if len(ip) < 20 or ip[0] >> 4 != 4:
        return None
    header = (ip[0] & 0x0F) * 4
    protocol = ip[9]
    src, dst = ".".join(str(b) for b in ip[12:16]), ".".join(str(b) for b in ip[16:20])
    body = ip[header:]
    line = {"node": node, "t": round(t, 6), "if": ifindex, "dir": packet_type, "src": src, "dst": dst}
    if protocol == 6 and len(body) >= 20:
        sp, dp, _, _, offset_flags = struct.unpack(">HHIIH", body[:14])
        flags = offset_flags & 0x3F
        payload = body[((offset_flags >> 12) & 0x0F) * 4:]
        line.update(sp=sp, dp=dp, flags="".join(name for bit, name in FLAGS if flags & bit))
        if payload[:4] in (b"GET ", b"POST", b"PUT ", b"HEAD"):
            first = payload.split(b"\r\n", 1)[0].split(b" ")
            line.update(kind="req", method=first[0].decode("ascii", "replace"),
                        path=(first[1] if len(first) > 1 else b"").split(b"?")[0].decode("ascii", "replace"))
            m = TRACEPARENT.search(payload)
            if m:
                line["trace"] = m.group(1).decode("ascii")
        elif payload[:5] == b"HTTP/":
            parts = payload.split(b"\r\n", 1)[0].split(b" ")
            line.update(kind="resp", status=int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else None)
        elif flags & 0x02:
            line["kind"] = "syn"
        elif flags & 0x05:
            line["kind"] = "fin" if flags & 0x01 else "rst"
        return line
    if protocol == 17 and len(body) >= 8:
        sp, dp = struct.unpack(">HH", body[:4])
        payload = body[8:]
        line.update(sp=sp, dp=dp, kind="dns")
        if len(payload) >= 12:
            ident, flags, questions = struct.unpack(">HHH", payload[:6])
            line.update(id=ident, qr=bool(flags & 0x8000), rcode=flags & 0x0F)
            if questions:
                name, offset = dns_name(payload, 12)
                line["name"] = name
                if offset + 2 <= len(payload):
                    line["qtype"] = struct.unpack(">H", payload[offset:offset + 2])[0]
        return line
    return None


def main():
    directory = sys.argv[1]
    total = 0
    with gzip.open(os.path.join(directory, "packets.jsonl.gz"), "wt") as out:
        for name in sorted(os.listdir(directory)):
            if not name.endswith(".pcap"):
                continue
            node = name[:-5]
            count = 0
            for t, linktype, frame in records(os.path.join(directory, name)):
                line = decode(node, t, linktype, frame)
                if line:
                    out.write(json.dumps(line, separators=(",", ":")) + "\n")
                    count += 1
            print("%s: %d packets" % (name, count))
            total += count
    print("total: %d packets" % total)


if __name__ == "__main__":
    main()
