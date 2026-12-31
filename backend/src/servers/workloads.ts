import { KubernetesKind, type ServerWorkloads } from '@ops-console/shared';
import { FIND_KUBECTL, FIND_PM2, LIMITED } from './remote-commands';
import { numberIn, sections } from './script-output';

/** The most of one kind that is read: a cluster can have thousands. */
const MOST = 500;

/**
 * Finds what runs on the machine beside its containers. A part the machine does not have prints nothing. A Terraform
 * state holds secrets, so what leaves the machine is counted or picked out there; so it is for PM2, whose list holds
 * every app's environment.
 */
const SCRIPT = String.raw`at() { echo "@@$1"; }
kubernetes() {
  [ -n "$kubectl" ] || return
  at kubernetes
  nodes=$(limited $kubectl get nodes --request-timeout=8s --no-headers -o 'custom-columns=N:.metadata.name,R:.status.conditions[?(@.type=="Ready")].status,V:.status.nodeInfo.kubeletVersion' 2>&1)
  if [ $? != 0 ]; then at problem; printf '%s\n' "$nodes" | tail -n 1; return; fi
  at nodes; printf '%s\n' "$nodes"
  at sets
  limited $kubectl get deployments,statefulsets,daemonsets -A --request-timeout=8s --no-headers -o 'custom-columns=K:.kind,S:.metadata.namespace,N:.metadata.name,R:.status.readyReplicas,W:.spec.replicas,DR:.status.numberReady,DW:.status.desiredNumberScheduled,I:.spec.template.spec.containers[*].image' | head -n "$MOST"
  at pods
  limited $kubectl get pods -A --request-timeout=8s --no-headers -o 'custom-columns=S:.metadata.namespace,N:.metadata.name,P:.status.phase,R:.status.containerStatuses[*].ready,W:.status.containerStatuses[*].state.waiting.reason,C:.status.containerStatuses[*].restartCount,O:.spec.nodeName' | head -n "$MOST"
}
terraform_folders() {
  limited find "$HOME" /home /root /opt /srv /etc /var/www -xdev -maxdepth 6 \
    \( -name node_modules -o -name Library -o -name .git -o -path '*/.terraform/providers' -o -path '*/.terraform/modules' \) -prune -o \
    -type f \( -name terraform.tfstate -o -name .terraform.lock.hcl \) -print |
    sed -e 's|/[^/]*$||' -e 's|/\.terraform$||' -e 's|/terraform\.tfstate\.d/[^/]*$||' | sort -u | head -n 50
}
terraform() {
  programs=$(for one in terraform tofu; do
    if command -v "$one" >/dev/null 2>&1; then CHECKPOINT_DISABLE=1 limited "$one" version | head -n 1; fi
  done)
  folders=$(terraform_folders)
  [ -n "$programs$folders" ] || return
  at terraform; printf '%s\n' "$programs"
  at folders
  printf '%s\n' "$folders" | while IFS= read -r folder; do
    [ -n "$folder" ] || continue
    space=$(cat "$folder/.terraform/environment")
    state="$folder/terraform.tfstate"
    if [ -n "$space" ] && [ "$space" != default ]; then state="$folder/terraform.tfstate.d/$space/terraform.tfstate"; fi
    backend=$(sed -n 's/.*"type": *"\([a-z0-9_-]*\)".*/\1/p' "$folder/.terraform/terraform.tfstate" | head -n 1)
    count=; version=; file="$folder/.terraform.lock.hcl"
    if [ -r "$state" ]; then
      file=$state
      count=$(grep -c '"mode": *"managed"' "$state")
      version=$(sed -n 's/.*"terraform_version": *"\([^"]*\)".*/\1/p' "$state" | head -n 1)
    fi
    changed=$(stat -c %Y "$file" || stat -f %m "$file")
    spaces=$(ls "$folder/terraform.tfstate.d" | tr '\n' ',')
    printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$folder" "$count" "$version" "$backend" "$spaces" "$changed"
  done
}
services() {
  command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ] || return
  at services
  # The pattern matches loaded units only, and systemd unloads one set up by hand that is stopped and not enabled.
  own=$(cd /etc/systemd/system && ls -d *.service | grep -v '@\.')
  limited systemctl show '*.service' $own --property=Id,Description,LoadState,ActiveState,SubState,UnitFileState,FragmentPath,MemoryCurrent --no-pager |
    awk 'BEGIN { RS = ""; FS = "\n"; OFS = "\t" }
      { for (key in value) delete value[key]
        for (i = 1; i <= NF; i++) { cut = index($i, "="); value[substr($i, 1, cut - 1)] = substr($i, cut + 1) }
        if (value["LoadState"] != "loaded" || seen[value["Id"]]++) next
        # A task of the boot that is done.
        if (value["SubState"] == "exited" && value["FragmentPath"] !~ /^\/etc/) next
        if (value["ActiveState"] == "inactive" && value["UnitFileState"] !~ /^enabled/ && value["FragmentPath"] !~ /^\/etc/) next
        print value["Id"], value["ActiveState"], value["SubState"], value["FragmentPath"], value["MemoryCurrent"], value["Description"] }'
}
pm2_apps() {
  # Asking a PM2 that is not running would start it.
  [ -S "$HOME/.pm2/rpc.sock" ] && command -v pm2 >/dev/null 2>&1 || return
  at pm2
  limited pm2 jlist | node -e '
    let text = ""
    process.stdin.on("data", (part) => { text += part }).on("end", () => {
      const start = text.search(/\[(\{|\])/)
      for (const app of JSON.parse(text.slice(start))) {
        const { status, restart_time } = app.pm2_env ?? {}
        console.log([app.pm_id, app.name, status, app.monit?.cpu, app.monit?.memory, restart_time].join("\t"))
      }
    })'
}
ports() {
  if command -v ss >/dev/null 2>&1; then at ss; limited ss -tlnp
  elif command -v lsof >/dev/null 2>&1; then at lsof; limited lsof +c 0 -nP -iTCP -sTCP:LISTEN
  else at netstat; limited netstat -tlnp; fi
}
tools() {
  at tools
  for one in ansible apache2 caddy cloudflared consul haproxy helm httpd java lxc minikube mongod mysqld nginx node nomad php psql pulumi python3 redis-server supervisorctl tailscale traefik vault virsh; do
    if command -v "$one" >/dev/null 2>&1; then echo "$one"; fi
  done
}
main() { at begin; kubernetes; terraform; services; pm2_apps; ports; tools; at end; }
main </dev/null 2>/dev/null
`;

export const workloadsScript = (): string =>
  `LC_ALL=C; export LC_ALL PATH\nMOST=${MOST}\n${FIND_KUBECTL}\n${FIND_PM2}\n${LIMITED}\nPATH="$PATH:/usr/sbin:/sbin"\n${SCRIPT}`;

/** What `kubectl` prints for a field that is not there. */
const NONE = '<none>';
const count = (text: string | undefined): number => numberIn(text) ?? 0;
const listIn = (text: string | undefined): string[] => (!text || text === NONE ? [] : text.split(',').filter(Boolean));

/** What a node says of being ready. `kubectl` prints its warnings and an empty cluster's answer among the nodes. */
const READY = ['True', 'False', 'Unknown', NONE];

const KINDS: Record<string, KubernetesKind> = {
  Deployment: KubernetesKind.Deployment,
  StatefulSet: KubernetesKind.StatefulSet,
  DaemonSet: KubernetesKind.DaemonSet,
};

function kubernetesOf(parts: Map<string, string[]>): ServerWorkloads['kubernetes'] {
  if (!parts.has('kubernetes')) return null;
  const rows = (name: string) => (parts.get(name) ?? []).map((line) => line.trim().split(/\s+/));
  const nodes = rows('nodes').flatMap(([name = '', ready = '', version = '']) =>
    READY.includes(ready) ? { name, ready: ready === 'True', version } : [],
  );
  const problem = parts.has('nodes') ? null : (parts.get('problem')?.[0]?.trim() ?? 'kubectl said nothing');
  return {
    problem,
    nodes,
    workloads: rows('sets').flatMap(([kind = '', namespace = '', name = '', ready, wanted, on, due, images]) => {
      const known = KINDS[kind];
      if (!known) return [];
      const daemon = known === KubernetesKind.DaemonSet;
      return {
        kind: known,
        namespace,
        name,
        ready: count(daemon ? on : ready),
        wanted: count(daemon ? due : wanted),
        images: listIn(images),
      };
    }),
    pods: rows('pods').flatMap(([namespace = '', name, phase = '', ready, waiting, restarts, node]) => {
      if (name === undefined || node === undefined) return [];
      const containers = listIn(ready);
      return {
        namespace,
        name,
        status: listIn(waiting).find((reason) => reason !== NONE) ?? phase,
        ready: containers.filter((one) => one === 'true').length,
        containers: containers.length,
        restarts: listIn(restarts).reduce((sum, one) => sum + count(one), 0),
        node: node === NONE ? null : node,
      };
    }),
  };
}

function terraformOf(parts: Map<string, string[]>): ServerWorkloads['terraform'] {
  if (!parts.has('terraform')) return null;
  return {
    programs: parts.get('terraform') ?? [],
    folders: (parts.get('folders') ?? []).flatMap((line) => {
      const [path, resources, version, backend, spaces, changed] = line.split('\t');
      if (!path) return [];
      const at = numberIn(changed);
      return {
        path,
        resources: numberIn(resources),
        version: version || null,
        backend: backend || 'local',
        workspaces: listIn(spaces),
        changed_at: at === null ? null : new Date(at * 1000).toISOString(),
      };
    }),
  };
}

const ORDER = ['failed', 'activating', 'active'];

/** The failed first, then the running ones the operator put there, then the rest. */
function servicesOf(lines: string[] | undefined): ServerWorkloads['services'] {
  if (!lines) return null;
  const rank = (active: string, state: string, own: boolean) => {
    const at = ORDER.indexOf(active);
    if (at !== 2) return at === -1 ? 6 : at;
    return state !== 'running' ? 5 : own ? 3 : 4;
  };
  return lines
    .flatMap((line) => {
      const [id = '', active = '', state = '', file = '', memory, description = ''] = line.split('\t');
      if (!id.endsWith('.service')) return [];
      const name = id.slice(0, -'.service'.length);
      const own = file.startsWith('/etc/systemd/system/') && !name.startsWith('snap');
      // `systemd` prints its largest number for a service it does not count.
      const bytes = numberIn(memory);
      return {
        name,
        description,
        active,
        state,
        memory: bytes === null || bytes > 2 ** 60 ? null : bytes,
        own,
      };
    })
    .sort(
      (a, b) => rank(a.active, a.state, a.own) - rank(b.active, b.state, b.own) || a.name.localeCompare(b.name, 'en'),
    );
}

function pm2Of(lines: string[] | undefined): ServerWorkloads['pm2'] {
  if (!lines) return null;
  return lines.flatMap((line) => {
    const [id, name, status, cpu, memory, restarts] = line.split('\t');
    if (numberIn(id) === null || !name) return [];
    return {
      id: count(id),
      name,
      status: status || 'unknown',
      cpu_percent: numberIn(cpu),
      memory: numberIn(memory),
      restarts: count(restarts),
    };
  });
}

/** One entry a port, on every address it listens at. */
function portsOf(parts: Map<string, string[]>): ServerWorkloads['ports'] {
  const lsof = parts.has('lsof');
  const ports = new Map<number, ServerWorkloads['ports'][number]>();
  for (const line of parts.get('ss') ?? parts.get('lsof') ?? parts.get('netstat') ?? []) {
    const fields = line.trim().split(/\s+/);
    const address = lsof ? fields.find((field) => /:\d+$/.test(field)) : fields[3];
    const [, host = '', digits] = /^(.*):(\d+)$/.exec(address ?? '') ?? [];
    if (digits === undefined) continue;
    const port = Number(digits);
    const program = lsof
      ? fields[0]?.replaceAll('\\x20', ' ')
      : (/users:\(\("([^"]+)"/.exec(line)?.[1] ?? /\s\d+\/([^\s:]+)/.exec(line)?.[1]);
    const local = /^(127\.|\[?::1\]?$|\[?::ffff:127\.|localhost)/.test(host);
    const before = ports.get(port);
    ports.set(port, {
      port,
      local: local && (before?.local ?? true),
      program: before?.program ?? program ?? null,
    });
  }
  return [...ports.values()].sort((a, b) => a.port - b.port);
}

export const NO_WORKLOADS: ServerWorkloads = {
  kubernetes: null,
  terraform: null,
  services: null,
  pm2: null,
  ports: [],
  tools: [],
};

export function readWorkloads(stdout: string): ServerWorkloads {
  const parts = sections(stdout);
  const kubernetes = kubernetesOf(parts);
  // The address `kubectl` tries when nobody told it of a cluster: it is a program here and no more.
  const unset = kubernetes?.problem?.includes('localhost:8080') ?? false;
  const tools = parts.get('tools') ?? [];
  return {
    kubernetes: unset ? null : kubernetes,
    terraform: terraformOf(parts),
    services: servicesOf(parts.get('services')),
    pm2: pm2Of(parts.get('pm2')),
    ports: portsOf(parts),
    tools: unset ? [...tools, 'kubectl'].sort() : tools,
  };
}
