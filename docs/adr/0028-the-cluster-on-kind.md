# 0028. The cluster on kind: three nodes, a fence on memory, a local registry

## Status

Accepted

## Date

2026-12-10

## Context

Compose hides what a cluster asks of a service. Compose starts a container where it is told, gives it the memory its limit allows, and lets any container reach any other. A cluster schedules a pod by its memory request, can drain a node, refuses a pod that breaks a namespace's quota or pod security level, blocks traffic a network policy does not allow, and pulls each image from a registry. Phase 5 runs newstore on a Kubernetes cluster to learn those things, on the Mac and in CI.

The Mac's Docker is OrbStack: `docker info` reports 16,818,991,104 bytes (16,039 MiB) of memory and 10 CPUs. Other projects (`azure-local`, sometimes `sql-labs`) use about 2.6 GiB of it and must never be disturbed. CI's runner has 4 CPUs, 16 GB of memory and 14 GB of SSD ([GitHub-hosted runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)).

## Decision

**kind, one control plane node and two workers, Kubernetes 1.34.11.** The cluster `newstore` (`deploy/kind/cluster.yaml`) runs `kindest/node:v1.34.11` by digest, from `versions.env`. Two workers make a node drain, a disruption budget and a spread constraint real. Kubernetes 1.34 rather than kind v0.33.0's default 1.37, because kubectl "is supported within one minor version (older or newer) of kube-apiserver" ([version skew policy](https://kubernetes.io/releases/version-skew-policy/#kubectl)) and the Mac's kubectl is v1.33.9. `newstore-worker` carries `newstore/stateful=true` for pods with a volume. The control plane node keeps its taint, so no pod of ours runs there.

**The memory rule, in three parts** (MiB):

1. Requests fit: the sum of memory requests plus Kubernetes itself stays under 12,288.
2. Limits may overcommit, up to a ceiling of 14,541.
3. The fence: pods on the control plane node can use at most 1,536, pods on each worker at most 5,120, whatever their limits say.

**How the fence is built.** A kind node is a container, and its kubelet reports the whole VM as the node's capacity (16,424,796 Ki on every node, `kubectl get node -o jsonpath='{.status.capacity.memory}'`). The kubelet "calculates 'Allocatable' by subtracting `kubeReserved`, `systemReserved`, and the eviction thresholds from the node's `Capacity`" ([Reserve Compute Resources](https://kubernetes.io/docs/tasks/administer-cluster/reserve-compute-resources/)). So `up.sh` reserves, on each node, all of the VM but its share: `system-reserved=memory=14503Mi` on the control plane node and `10919Mi` on each worker, computed from `docker info` when the cluster is made.

- The reservation is a kubelet flag in each node's `InitConfiguration` or `JoinConfiguration`, not a `KubeletConfiguration` patch: "When using `KubeletConfiguration`, kubeadm only reads the kubelet configuration from the **first** node, which will apply to all nodes", and "if you want to change the kubelet's configuration for any additional node ... you must use `JoinConfiguration`" ([kind configuration, kubeadm config patches](https://kind.sigs.k8s.io/docs/user/configuration/#kubeadm-config-patches)). The two shares differ, so one file for all nodes cannot hold them.
- The eviction threshold is zero. kind's kubelet configuration sets `evictionHard` for disk only (`nodefs.available`, `nodefs.inodesFree`, `imagefs.available`), and "if you change the value of any parameter, then the values of other parameters will not be inherited as the default values and will be set to zero" ([Node-pressure eviction](https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/#hard-eviction-thresholds)). The running kubelet confirms it: `kubectl get --raw /api/v1/nodes/newstore-worker/proxy/configz` shows those three keys only, `mergeDefaultEvictionSettings: false`, and `systemReserved: {memory: 10919Mi}`.
- `up.sh` checks the result after every run (`check_the_fence` in `lib.sh`) and fails when a node's allocatable is more than 50 MiB from its share, for example after the VM's memory changed under an existing cluster.

**A local registry.** A `registry:3.1.2` container, `kind-registry`, on `127.0.0.1:5001`, as kind's [local registry guide](https://kind.sigs.k8s.io/docs/user/local-registry/) does: `up.sh` writes a `hosts.toml` into each node that maps `localhost:5001` to the container, connects it to the `kind` network and publishes the `local-registry-hosting` ConfigMap. The guide's containerd patch is left out: its script says it "is not necessary with images from kind v0.27.0+", and a pod pulled `localhost:5001/newstore/fakepay:<tag>` without it. `images.sh` builds with `docker compose build` (one build definition for both stacks), tags each image with the commit's short SHA, with `-dirty-<8 hex>` for uncommitted changes, and pushes it. A tag never changes meaning, so a new build always changes the pod template.

**Sessions, not a daily stack.** Compose stays the stack for daily work. `up.sh` makes the cluster and installs everything in order, `down.sh` deletes it, and `stop.sh` and `start.sh` stop and start the node containers to free memory for a while. `up.sh` and `start.sh` refuse to start beside the Compose stack: they share ports and memory.

**Ports.** The six ports of the Mac (8443, 8180, 4566, 8105, 3000, 9090) map to node ports on the control plane node, on `127.0.0.1` only ([extra port mappings](https://kind.sigs.k8s.io/docs/user/configuration/#extra-port-mappings)). No pod of ours runs there, so a NodePort Service behind one of them keeps `externalTrafficPolicy: Cluster`.

## Alternatives considered

- **One node.** About 0.3 GiB cheaper (the design's estimate). But a drain has nowhere to move pods, and a spread constraint and a disruption budget prove nothing on one node; the rollout and drain test of Task 10 needs two workers.
- **`kind load docker-image` instead of a registry.** No registry container, but it copies each image into every node with containerd's import, a path that a Docker release once broke: "In docker v25.0.0 kind load docker-image does not work, fixed in docker v25.0.1" ([kind #3488](https://github.com/kubernetes-sigs/kind/issues/3488)). It also hides the registry, which is the production path (Phase 6 pushes to ECR).
- **k3d or minikube.** k3d "is a lightweight wrapper to run k3s (Rancher Lab's minimal Kubernetes distribution) in docker" ([k3d](https://k3d.io/stable/)), so the cluster would not be upstream Kubernetes. minikube "can be deployed as a VM, a container, or bare-metal" ([minikube drivers](https://minikube.sigs.k8s.io/docs/drivers/)). kind is installed, the README names it, and the owner's labs use it.
- **Calico or Cilium for network policies.** kind can disable its own network plugin to install another, "a power user feature with limited support, but many common CNI manifests are known to work, e.g. Calico" ([kind configuration, disable default CNI](https://kind.sigs.k8s.io/docs/user/configuration/#disable-default-cni)). Not needed: "Kindnet implements Kubernetes Network Policies using the kube-network-policies project" ([kindnet](https://kindnet.sigs.k8s.io/docs/user/network-policies/)), and the default-deny test below shows it does in this cluster. The design put the cost of another plugin at 0.3 to 0.5 GiB.
- **The fence as a `KubeletConfiguration` patch.** One configuration for all nodes, from the first one (above), so the workers would get the control plane node's share. kubeadm's `patches` directory can change one node's kubelet configuration too (a patch's target "can be one of kube-apiserver, kube-controller-manager, kube-scheduler, etcd, kubeletconfiguration and corednsdeployment", [kubeadm, customizing with patches](https://kubernetes.io/docs/setup/production-environment/tools/kubeadm/control-plane-flags/#patches)), but it needs a generated file per node mounted into each node; one flag per node is simpler. The flag is deprecated ("This parameter should be set via the config file specified by the Kubelet's --config flag", `kubelet --help` in a node), so a Kubernetes release that removes it moves the fence to such patches.

## Consequences

**The fence holds (measured 2026-12-10).**

| Node | Reserved | Allocatable | Pods' cgroup `memory.max` |
|---|---|---|---|
| `newstore-control-plane` | 14,503 MiB | 1,573,724 Ki (1,536.8 MiB) | 1,611,493,376 B (1,536.8 MiB) |
| `newstore-worker`, `newstore-worker2` | 10,919 MiB | 5,243,740 Ki (5,120.8 MiB) | 5,369,589,760 B (5,120.8 MiB) |

The pods' cgroup is `/sys/fs/cgroup/kubelet.slice/kubelet-kubepods.slice` inside each node. Its cap equals allocatable because the eviction threshold is zero, so pods can use exactly their share and no more. A pod in `default` on `newstore-worker2` running `tail /dev/zero` from `redis:8.12.0`, with a 64 MiB request and an 8 GiB limit, was `OOMKilled` (exit code 137) 10 s after it started. The cgroup's `memory.peak` was 5,369,589,760 bytes, equal to its `memory.max`, and its `memory.events` counted one `oom`. `docker stats` sampled `newstore-worker2` at 5.096 GiB at most. Both `azure-local` containers kept their start time (16:58:45Z) and zero restarts.

The worst case for the whole cluster is the three caps, 11,778 MiB, plus what runs outside the pods' cgroup on each node (the kubelet, containerd and the node's own services), measured at 141 to 168 MiB per node, 470 MiB for the three: about 12,250 MiB (11.96 GiB), against the design's 12,226.

**Kubernetes itself and the add-ons (measured ten minutes after the add-ons were installed).** Kubernetes itself is 1,518 MiB without page cache (the control plane node's whole cgroup, 1,226 MiB, plus each worker's kubelet, containerd, kindnet and kube-proxy, 136 and 156 MiB), or 1,668 MiB as `docker stats` counts it, against the 1,650 estimate. The static pods on the control plane node use 1,065 MiB (kube-apiserver 831, etcd 126, controller manager 83, scheduler 25), and all pods there 1,140, under its share of 1,536, so the share stays (call 3). The pods' cgroup there peaked at 1,421 MiB with page cache. The API server grows with every CRD (it was 903 MiB just after the add-ons were installed), so Task 7, which adds kube-prometheus-stack's CRDs, measures it again.

| Add-on (pods) | Used, MiB | Request / limit, MiB |
|---|---|---|
| cert-manager (controller, CA injector, webhook) | 28, 49, 14 | 40 / 96, 56 / 96, 32 / 64 |
| External Secrets (controller, cert controller, webhook) | 35, 58, 36 | 48 / 96, 64 / 112, 48 / 80 |
| Envoy Gateway controller | 50 | 128 / 256 |
| CloudNativePG | 39 | 100 / 200 |
| Strimzi | 200 | 256 / 384 |
| KEDA (operator, metrics API server, webhook) | 31, 32, 10 | 96 / 160, 64 / 112, 64 / 112 |
| metrics-server | 40 | 48 / 96 |

None used more than 80 % of its limit. The CA injector (49 MiB) and the cert controller (58 MiB) used more than their first requests (32 and 48), so each group's split changed inside the same totals, 128 / 256 and 160 / 288 MiB; the budget table does not change.

**Network policies.** kindnet enforces them: with `default-deny-ingress` in `newstore`, a pod could not reach another pod's port, and after an allow rule naming it, it could (`deploy/kind/check-cluster.sh`). `kubectl port-forward` to the denied pod connected anyway, so a port-forward is not subject to the namespace's policy. That answers the plan's call 1: checks that use one service's port through `kubectl port-forward` need no exception in any policy, and a check that must prove a policy runs from a pod with the caller's labels.

**Stop and start work.** After `docker stop` and `docker start` of the three nodes, every node was Ready and every pod running again within 49 to 54 s with no add-ons, and 77 s with them. The workers swapped their IP addresses across the restart; the nodes came back Ready with the new address in the kubelet's `--node-ip`. `start.sh` waits until each container has started again since the nodes did, because right after the start the API server still reports every pod as it was before the stop.

**The guard counts only containers Compose created.** An image that Compose built carries the label `com.docker.compose.project=newstore`, and a container started from it with plain `docker run` inherits it, so the brief's filter alone also matched such a container. The guard also requires `com.docker.compose.container-number`, which Compose sets on its own containers.

**Cost of a session.** The first `up.sh` pulls several gigabytes: the step `cluster` took 1 min 15 s and the step `addons` 7 min 23 s on the Mac; running it again took 3 s and 2 min 41 s. `images.sh` took 7 min 56 s for ten images. CI's `kind-smoke` prints `df -h` and the time of each step, to watch the runner's 14 GB of disk.

## Notes

**2026-12-10, Phase 5 Task 4: a new pod is unprotected for up to about a second.** kindnet enforces policies with [kube-network-policies](https://kindnet.sigs.k8s.io/docs/user/network-policies/): "the first packet is intercepted and evaluated against defined network policies in user space". Its dataplane sends a packet to that check only when the source or destination address is in the nftables set `podips-v4`, and a `BoundedFrequencyRunner` rewrites the set at most once a second (`minInterval` 1 s; [`pkg/dataplane/controller.go`](https://github.com/kubernetes-sigs/kube-network-policies/blob/f2b341915cb8/pkg/dataplane/controller.go), the rules `ip saddr @podips-v4 queue` and `ip daddr @podips-v4 queue`). A packet to an address outside the set meets the chain's `accept` policy. Measured on the Mac, six pods in `newstore`, polling `nft list set inet kindnet-network-policies podips-v4` on the pod's node: the pod was Ready 0.17 to 0.18 s after it had an address, and its address was in the set 0.25 to 0.97 s after it had one, that is 0.07 to 0.80 s after it was Ready. So a connection opened just after `kubectl wait --for=condition=Ready` can pass a default-deny policy. `check-cluster.sh` failed on this in 3 of 6 runs on the Mac and once in CI ("check-client reached check-server under default-deny"). It now waits up to 30 s for the first refusal, counts only a timeout as one (the server first answers inside its own pod), and it still fails, after 30 s, when `newstore` has no default-deny policy at all (run once with the policy deleted). A service pod is long past this second before anyone calls it; a check that creates a pod and calls it at once is not.

**2026-12-10, Phase 5 Task 4: Floci's port maps to the stateful worker.** "Packets sent to Services with `Type=NodePort` are source NAT'd by default" ([source IP, NodePort](https://kubernetes.io/docs/tutorials/services/source-ip/#source-ip-for-services-with-type-nodeport)). Measured: with Floci's Service on `externalTrafficPolicy: Cluster`, the Mac's requests reached Floci from the control plane node's address, and so did a pod's request to that node's address on 30566; Floci's policy could not tell them apart, and any pod could read the secret store. Floci's Service now has `externalTrafficPolicy: Local`, which "preserves the original source IP address", and drops packets on a node without a local endpoint. So the Mac's 4566 maps to `newstore-worker`, where Floci runs, instead of the control plane node. With `Local` the Mac's requests come from the kind network's gateway (192.168.117.1 on the Mac), and Floci's policy admits that one address (ADR 0031). The other five ports stay on the control plane node with `Cluster`.
