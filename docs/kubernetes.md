# Unelora on Kubernetes

`deploy/helm/unelora` runs the Unelora server on a Kubernetes cluster: one replica, its data on a persistent volume,
behind the same Caddy as the Docker install ([self-hosting.md](self-hosting.md)).

```sh
helm install unelora deploy/helm/unelora \
  --set ingress.enabled=true --set ingress.host=unelora.example.com --set ingress.tlsSecretName=unelora-tls \
  --set licenseKey=<your key>
kubectl exec -it unelora-unelora-0 -c unelora -- unelora pair
```

- **One replica.** The server owns its data folder, so the chart never runs two. Kubernetes restarts it, moves it
  with its volume and serves it over HTTPS; it does not spread one team over several servers.
- **HTTPS** comes from your ingress controller. Set `ingress.trustedProxyCidrs` to the ranges it connects from:
  only those may present the HTTPS hostname.
- **The licence** goes in a Secret: `licenseKey`, or `existingLicenseSecret` naming one of yours with the key
  `OMB_LICENSE_KEY`.
- **The bots' sandbox.** Bots' commands run in bubblewrap sandboxes only when the node allows the namespaces and
  mounts it needs. By default the server tries it and runs commands without it when it cannot start. To make it
  required, install the seccomp and AppArmor profiles that `deploy/box/prepare-host.sh` installs on each node, then
  set `botBox.required=true`, `botBox.seccompProfile` (relative to the kubelet's seccomp folder) and
  `botBox.appArmorProfile`; the pod then gets an unmasked `/proc`, as the Docker install's sandbox does.
- **Size.** Each bot that browses runs Chrome: give the pod memory for the bots you expect (the default limit is 6 GiB).

The chart is checked on every change by `.github/workflows/helm.yml`: it installs on a kind cluster, waits for the
health check through Caddy, and checks that the data survives the pod being replaced.

## Security

- Both containers run as the unprivileged user 1001 with every capability dropped, no privilege escalation and the
  runtime's default seccomp profile; Caddy's filesystem is read-only. Caddy binds port 80 through the pod's
  `net.ipv4.ip_unprivileged_port_start` sysctl instead of a capability.
- The pod gets no Kubernetes API token (`automountServiceAccountToken: false`) and no service environment variables:
  bots run commands in it and must not reach the cluster.
- `ingress.trustedProxyCidrs` should be the narrowest range your ingress controller connects from; anything in it may
  claim HTTPS. Add a NetworkPolicy that admits traffic to the pod only from the ingress controller.
- Prefer `existingLicenseSecret` to putting the licence in values files that end up in git.
