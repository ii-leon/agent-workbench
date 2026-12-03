import crypto from 'node:crypto';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { getSettings } from '../config.js';
import { currentProjectId, currentUserRole, currentUserId } from '../context.js';
import { projectDevPort } from '../gateways.js';
import { ADMIN_SKILLS_DIR, SKILLS_DIR } from './skills.js';
import { realRoot } from './workspace.js';

const CONTAINER_UID = 1000;
const CONTAINER_GID = 1000;
const containers = new Map<string, Set<string>>();

export interface SandboxInvocation {
  command: string;
  args: string[];
  name: string;
  key: string;
}

function dockerEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin' };
  for (const key of ['DOCKER_HOST', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH', 'DOCKER_CONTEXT']) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  return env;
}

function sandboxKey(): string {
  const userId = currentUserId();
  const projectId = currentProjectId();
  if (!userId || !projectId) throw new Error('No project workspace is active.');
  return `${userId}:${projectId}`;
}

const preparedRoots = new Set<string>();

function prepareWorkspace(root: string): void {
  if (preparedRoots.has(root)) return;
  fs.mkdirSync(root, { recursive: true });
  const steps: Array<[string, string[]]> = [
    ['chown', ['-R', '-h', `${CONTAINER_UID}:${CONTAINER_GID}`, root]],
    ['chmod', ['-R', 'u+rwX', root]],
  ];
  for (const [command, args] of steps) {
    const result = spawnSync(command, args, { stdio: 'ignore', env: dockerEnv() });
    if (result.error || result.status !== 0) {
      throw new Error(`Could not prepare the sandbox workspace: ${result.error?.message || `exit ${result.status}`}`);
    }
  }
  preparedRoots.add(root);
}

function sandboxImage(): string {
  const image = getSettings().sandboxImage.trim();
  if (!/^[a-z0-9][a-z0-9._:/-]{0,199}$/i.test(image) || image.includes('..')) {
    throw new Error('The configured sandbox image is invalid.');
  }
  return image;
}

export function buildSandboxInvocation(command: string, background: boolean): SandboxInvocation {
  const key = sandboxKey();
  const userId = currentUserId();
  const projectId = currentProjectId();
  if (!userId || !projectId) throw new Error('No project workspace is active.');
  const workspace = realRoot();
  prepareWorkspace(workspace);
  if (!fs.existsSync(SKILLS_DIR)) throw new Error('The skills directory is not installed.');
  const skills = fs.realpathSync(SKILLS_DIR);
  const port = background ? projectDevPort(userId, projectId) : 0;
  const fingerprint = crypto.createHash('sha256').update(key).digest('hex').slice(0, 10);
  const name = `agent-${fingerprint}-${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;
  const args = [
    'run',
    '--rm',
    '--name', name,
    '--label', 'agent.sandbox=1',
    '--label', `agent.user=${userId}`,
    '--label', `agent.project=${projectId}`,
    '--detach',
    '--init',
    '--network', 'bridge',
    '--workdir', '/workspace',
    '--user', `${CONTAINER_UID}:${CONTAINER_GID}`,
    '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges:true',
    '--pids-limit', '512',
    '--memory', '2g',
    '--cpus', '2',
    '--tmpfs', '/tmp:rw,noexec,nosuid,size=256m',
    '--tmpfs', '/run:rw,noexec,nosuid,size=64m',
    '--mount', `type=bind,source=${workspace},target=/workspace`,
    '--mount', `type=bind,source=${skills},target=/skills,readonly`,
    '--env', 'HOME=/workspace',
    '--env', 'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    '--env', 'CI=1',
    '--env', 'FORCE_COLOR=0',
    '--env', 'BROWSER=none',
    '--env', 'XDG_CACHE_HOME=/workspace/.cache',
    '--env', 'XDG_CONFIG_HOME=/workspace/.config',
    '--env', 'npm_config_update_notifier=false',
    '--env', 'npm_config_fund=false',
    '--env', 'npm_config_audit=false',
  ];
  if (currentUserRole() === 'admin' && fs.existsSync(ADMIN_SKILLS_DIR)) {
    args.push('--mount', `type=bind,source=${fs.realpathSync(ADMIN_SKILLS_DIR)},target=/skills-admin,readonly`);
  }
  if (!background) args.splice(args.indexOf('--detach'), 1);
  if (background) {
    args.push('-p', `127.0.0.1:${port}:${port}`, '--env', `PORT=${port}`, '--env', 'HOST=127.0.0.1');
  }
  args.push(sandboxImage(), '/bin/sh', '-lc', command);
  return { command: 'docker', args, name, key };
}

export function registerContainer(key: string, name: string): void {
  const names = containers.get(key) || new Set<string>();
  names.add(name);
  containers.set(key, names);
}

export function unregisterContainer(key: string, name: string): void {
  const names = containers.get(key);
  if (!names) return;
  names.delete(name);
  if (!names.size) containers.delete(key);
}

export function stopContainer(name: string): void {
  const result = spawnSync('docker', ['rm', '-f', name], {
    stdio: 'ignore',
    env: dockerEnv(),
    timeout: 10_000,
  });
  if (result.error) return;
}

export function stopProjectContainers(userId: string, projectId: string): number {
  const key = `${userId}:${projectId}`;
  const tracked = [...(containers.get(key) || [])];
  containers.delete(key);
  const listed = spawnSync('docker', [
    'ps',
    '-q',
    '--filter', 'label=agent.sandbox=1',
    '--filter', `label=agent.user=${userId}`,
    '--filter', `label=agent.project=${projectId}`,
  ], {
    encoding: 'utf8',
    env: dockerEnv(),
    timeout: 10_000,
  });
  const ids = listed.status === 0 && !listed.error
    ? listed.stdout.split(/\s+/).map((value) => value.trim()).filter(Boolean)
    : [];
  const targets = [...new Set([...tracked, ...ids])];
  for (const target of targets) stopContainer(target);
  return targets.length;
}

function stopAllContainers(): void {
  for (const names of containers.values()) {
    for (const name of names) stopContainer(name);
  }
  containers.clear();
}

process.once('exit', stopAllContainers);
