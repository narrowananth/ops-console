import {
  type CreateServerTerminal,
  KubernetesKind,
  ServerTerminalKind,
  type TerminalTarget,
  type WorkloadAction,
} from '@ops-console/shared';

/*
 * The FIND_ ones are shell lines that find a program and name it, for `sh`. They hold no single quote, since a command
 * carries them between two.
 */

/** Where Docker and Podman are when a login shell has not said so, as on macOS. */
export const FIND_ENGINE = `PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:/usr/sbin:/sbin"
if command -v docker >/dev/null 2>&1; then engine=docker; else engine=podman; fi`;

/** k3s brings its own `kubectl`, whose settings only root may read unless it was installed otherwise. */
export const FIND_KUBECTL = `PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:/snap/bin"
if command -v k3s >/dev/null 2>&1 && [ -z "$KUBECONFIG" ] && [ ! -e "$HOME/.kube/config" ]; then if [ -r /etc/rancher/k3s/k3s.yaml ]; then kubectl="k3s kubectl"; else kubectl="sudo -n k3s kubectl"; fi
elif command -v kubectl >/dev/null 2>&1; then kubectl=kubectl
elif command -v microk8s >/dev/null 2>&1; then kubectl="microk8s kubectl"
else kubectl=; fi`;

/** PM2 is often under a Node that only the login shell of its user knows. */
export const FIND_PM2 = `PATH="$PATH:/usr/local/bin:/opt/homebrew/bin"
for bin in "$HOME"/.nvm/versions/node/*/bin "$HOME"/.volta/bin "$HOME"/.local/share/pnpm; do if [ -x "$bin/pm2" ]; then PATH="$PATH:$bin"; fi; done`;

/** Ends a program that takes over 20 seconds, or what `LIMIT` says. macOS has no `timeout`, and has Perl. */
export const LIMITED = `limited() {
  if command -v timeout >/dev/null 2>&1; then timeout "\${LIMIT:-20}" "$@"
  elif command -v perl >/dev/null 2>&1; then perl -e 'alarm shift; exec @ARGV' "\${LIMIT:-20}" "$@"
  else "$@"; fi
}`;

const SHELL = '"if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi"';
const LOG_LINES = 300;

/** One line, whatever the login shell is: csh takes no line break inside quotes. */
const inSh = (script: string): string => `sh -c '${script.replaceAll('\n', '; ').replaceAll(/\b(then|do);/g, '$1')}'`;

/**
 * A command that runs the Server's container engine with `args`. They are ours, with no single quote, and a container's
 * name that `CONTAINER_NAME` passed.
 */
export const engineCommand = (args: string): string => inSh(`${FIND_ENGINE}\nexec "$engine" ${args}`);

const kubectlCommand = (args: string): string => inSh(`${FIND_KUBECTL}\nexec $kubectl ${args}`);

/** The names in it passed the schema of the request, so nothing in them ends the quotes around them. */
const shellIn = (target: TerminalTarget): string => {
  if (target.kind === 'container') return engineCommand(`exec -it ${target.name} sh -c ${SHELL}`);
  if (target.kind === 'pod') return kubectlCommand(`-n ${target.namespace} exec -it ${target.name} -- sh -c ${SHELL}`);
  if (target.kind === 'folder') return inSh(`cd "${target.path}" && exec "\${SHELL:-sh}" -l`);
  throw new Error('a service has no shell');
};

const logsOf = (target: TerminalTarget): string => {
  if (target.kind === 'container') return engineCommand(`logs -f --tail ${LOG_LINES} ${target.name}`);
  if (target.kind === 'pod')
    // `kubectl` follows five containers at most unless told otherwise.
    return kubectlCommand(
      `-n ${target.namespace} logs -f --tail ${LOG_LINES} --all-containers --max-log-requests 50 ${target.name}`,
    );
  if (target.kind === 'service')
    return inSh(`exec journalctl -u "${target.name}" -n ${LOG_LINES} -f --no-pager -o short-iso`);
  throw new Error('a folder has no log');
};

/** What a terminal runs on the Server; null for the login shell of its user. */
export const terminalCommand = ({ kind, target }: CreateServerTerminal): string | null =>
  target === undefined ? null : kind === ServerTerminalKind.Logs ? logsOf(target) : shellIn(target);

/** Changing a service takes root: by itself, or through a `sudo` that asks for no password. */
export function actionCommand(action: WorkloadAction): string {
  switch (action.kind) {
    case 'service':
      return inSh(
        `if [ "$(id -u)" = 0 ]; then exec systemctl ${action.action} "${action.name}"; else exec sudo -n systemctl ${action.action} "${action.name}"; fi`,
      );
    case 'pm2':
      return inSh(`${FIND_PM2}\nexec pm2 ${action.action} ${action.id}`);
    case KubernetesKind.Deployment:
    case KubernetesKind.StatefulSet:
    case KubernetesKind.DaemonSet:
      return kubectlCommand(`-n ${action.namespace} rollout restart ${action.kind}/${action.name}`);
  }
}
