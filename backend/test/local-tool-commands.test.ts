import { describe, expect, it } from 'vitest';
import { changeTargets, classifyToolCommand } from '../src/agent/local-tool-commands';

const classOf = (command: string) => classifyToolCommand(command)?.commandClass ?? null;

describe('classifyToolCommand', () => {
  it('finds nothing in a command of no local tool', () => {
    expect(classifyToolCommand('ls -la && git status')).toBeNull();
    expect(classifyToolCommand('echo docker is nice')).toBeNull();
    expect(classifyToolCommand('pnpm test')).toBeNull();
  });

  it('reads what only looks', () => {
    for (const command of [
      'docker ps -a',
      'docker logs -f api',
      'docker compose ps',
      'docker compose -f ci.yml logs web',
      'docker-compose ps',
      'docker image ls',
      'docker context show',
      'kubectl get pods -n shop',
      'kubectl --context dev -n shop describe pod api',
      'kubectl logs deploy/api --tail=50',
      'kubectl rollout status deploy/api',
      'kubectl config get-contexts',
      'helm list -A',
      'helm --kube-context dev status api',
      'terraform plan -out=tf.plan',
      'terraform -chdir=infra validate',
      'tofu state list',
      'terraform workspace list',
      'docker --version',
      'kubectl delete --help',
    ]) {
      expect(classOf(command), command).toBe('read');
    }
  });

  it('asks before a change that can be undone', () => {
    for (const command of [
      'docker run --rm -it node:24 sh',
      'docker exec api ls',
      'docker compose up -d',
      'docker build -t api .',
      'docker push acme/api',
      'kubectl apply -f deploy.yaml',
      'kubectl -n shop scale deploy/api --replicas=3',
      'kubectl rollout restart deploy/api',
      'kubectl exec -it api -- sh',
      'kubectl config use-context prod',
      'helm install api ./chart',
      'helm upgrade --install api ./chart',
      'terraform import aws_s3_bucket.logs logs',
      'terraform workspace select prod',
    ]) {
      expect(classOf(command), command).toBe('write');
    }
  });

  it('always asks before a delete, a deploy of infrastructure and a command no list names', () => {
    for (const command of [
      'docker rm -f api',
      'docker rmi api',
      'docker system prune -af',
      'docker volume rm data',
      'docker compose down -v',
      'kubectl delete pod api',
      'kubectl -n shop delete -f deploy.yaml',
      'kubectl drain node-1',
      'kubectl rollout undo deploy/api',
      'kubectl replace --force -f x.yaml',
      'helm uninstall api',
      'helm rollback api 2',
      'terraform apply',
      'terraform apply -auto-approve',
      'terraform destroy',
      'tofu state rm aws_s3_bucket.logs',
      'kubectl brand-new-verb pods',
      'docker volume',
    ]) {
      expect(classOf(command), command).toBe('destructive');
    }
  });

  it('takes the most severe class of a pipeline or a chain', () => {
    expect(classOf('kubectl get pods | grep api')).toBe('read');
    expect(classOf('kubectl get pods && kubectl delete pod api')).toBe('destructive');
    expect(classOf('docker ps; docker run alpine true')).toBe('write');
    expect(classOf('kubectl get pods\nterraform apply')).toBe('destructive');
    expect(classOf('kubectl get pods 2>&1 | tee out.txt')).toBe('read');
  });

  it('reads past environment words, a path and quotes', () => {
    expect(classOf('KUBECONFIG=/tmp/k kubectl delete pod api')).toBe('destructive');
    expect(classOf('sudo docker rm api')).toBe('destructive');
    expect(classOf('/usr/local/bin/kubectl get nodes')).toBe('read');
    expect(classOf('echo "kubectl delete" | cat')).toBeNull();
    expect(classOf('kubectl get pods -l "app=api;tier=web"')).toBe('read');
  });

  it('cannot read a command another command runs, so it always asks', () => {
    expect(classOf('sh -c "kubectl delete pod api"')).toBe('destructive');
    expect(classOf('echo api | xargs kubectl delete pod')).toBe('destructive');
    expect(classOf('kubectl delete pod $(kubectl get pods -o name)')).toBe('destructive');
    expect(classOf('echo `docker ps -q`')).toBe('destructive');
    expect(classOf('watch kubectl get pods')).toBe('destructive');
  });

  it('names the tool and keeps the command as typed', () => {
    expect(classifyToolCommand('cd infra && terraform apply')).toEqual({
      tool: 'terraform',
      commandClass: 'destructive',
      command: 'terraform apply',
    });
    expect(classifyToolCommand('tofu plan')?.tool).toBe('terraform');
  });
});

describe('changeTargets', () => {
  const targets = (command: string) => changeTargets(command).map(({ tool, context }) => `${tool}:${context}`);

  it('reads the context flag of kubectl and the kube-context flag of Helm, in either spelling', () => {
    expect(targets('kubectl --context prod apply -f x.yaml')).toEqual(['kubectl:prod']);
    expect(targets('kubectl --context=prod delete pod api')).toEqual(['kubectl:prod']);
    expect(targets('kubectl delete pod api -n shop --context prod')).toEqual(['kubectl:prod']);
    expect(targets('helm upgrade api ./chart --kube-context prod')).toEqual(['helm:prod']);
    expect(targets('helm --kube-context=prod uninstall api')).toEqual(['helm:prod']);
  });

  it('reads a quoted value, and the last of a repeated flag', () => {
    expect(targets('kubectl --context "prod cluster" apply -f x.yaml')).toEqual(['kubectl:prod cluster']);
    expect(targets("kubectl --context='arn:aws:eks:eu-west-1:1:cluster/prod' scale deploy/api")).toEqual([
      'kubectl:arn:aws:eks:eu-west-1:1:cluster/prod',
    ]);
    expect(targets('kubectl --context dev --context prod apply -f x.yaml')).toEqual(['kubectl:prod']);
  });

  it('has no context when the command names none, so the caller uses the current one', () => {
    expect(targets('kubectl apply -f x.yaml')).toEqual(['kubectl:null']);
    expect(targets('helm install api ./chart')).toEqual(['helm:null']);
    // The other tool's flag is not this tool's context.
    expect(targets('helm --context prod install api ./chart')).toEqual(['helm:null']);
    expect(targets('kubectl --kube-context prod apply -f x.yaml')).toEqual(['kubectl:null']);
  });

  it('does not read a flag after `--`, which belongs to the command run in the container', () => {
    expect(targets('kubectl exec api -- tool --context prod')).toEqual(['kubectl:null']);
  });

  it('lists each write or delete of a chain with its own context, and skips reads and other tools', () => {
    expect(
      changeTargets('kubectl --context prod get pods && kubectl --context dev apply -f a.yaml; kubectl delete pod x'),
    ).toEqual([
      { tool: 'kubectl', context: 'dev', command: 'kubectl --context dev apply -f a.yaml' },
      { tool: 'kubectl', context: null, command: 'kubectl delete pod x' },
    ]);
    expect(changeTargets('docker run alpine true && terraform apply && kubectl get pods')).toEqual([]);
    expect(changeTargets('ls')).toEqual([]);
  });

  it('reads past a path and environment words', () => {
    expect(targets('KUBECONFIG=/tmp/k /usr/local/bin/kubectl --context prod delete pod api')).toEqual(['kubectl:prod']);
  });
});
