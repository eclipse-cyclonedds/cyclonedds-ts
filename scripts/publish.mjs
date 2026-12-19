import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectCoreRef } from './core-ref.mjs';
import { archiveName } from './platform-files.mjs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
const registry = 'https://registry.npmjs.org/';

export function checkPublisher(env) {
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_EVENT_NAME !== 'push' || env.GITHUB_REF_TYPE !== 'tag' ||
      !env.ACTIONS_ID_TOKEN_REQUEST_URL || !env.ACTIONS_ID_TOKEN_REQUEST_TOKEN ||
      pkg.repository.url !== 'git+https://github.com/' + env.GITHUB_REPOSITORY + '.git')
    throw Error('Publishing requires a tag push and GitHub OIDC in the package repository');
  selectCoreRef(pkg.version, env.GITHUB_REF_NAME ?? '');
}

export function releaseFiles(directory) {
  return [...Object.keys(pkg.optionalDependencies), pkg.name].map(name => {
    const path = resolve(directory, archiveName(name, pkg.version));
    const integrity = 'sha512-' + createHash('sha512').update(readFileSync(path)).digest('base64');
    return { name, path, integrity };
  });
}

async function metadata(name) {
  const response = await fetch(registry + name.replace('/', '%2f'), { signal: AbortSignal.timeout(30000) });
  if (response.status === 404) return {};
  if (!response.ok) throw Error('Cannot check ' + name + ' on npm: HTTP ' + response.status);
  const data = await response.json();
  if (data.name !== name || !data.versions) throw Error('Unexpected registry response for ' + name);
  return data;
}

export async function publishAll(files, lookup, publish) {
  // Check every immutable version before making any change to the registry.
  const pending = [];
  for (const file of files) {
    const data = await lookup(file.name);
    const latest = data['dist-tags']?.latest;
    if (latest && (!/^\d+\.\d+\.\d+$/.test(latest) || latest.localeCompare(pkg.version, 'en', { numeric: true }) > 0))
      throw Error('Refusing to replace latest ' + latest + ' for ' + file.name);
    const existing = data.versions?.[pkg.version];
    if (!existing) pending.push(file);
    else if (existing.dist?.integrity !== file.integrity || !existing.dist?.attestations?.provenance)
      throw Error('Existing version has different bytes or missing provenance: ' + file.name);
    else console.log('Already published with matching integrity: ' + file.name);
  }
  for (const file of pending) await publish(file.path);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  checkPublisher(process.env);
  const [major, minor, patch] = execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim().split('.').map(Number);
  if (!(major > 11 || major === 11 && (minor > 5 || minor === 5 && patch >= 1)))
    throw Error('npm 11.5.1 or later is required for trusted publishing');
  await publishAll(releaseFiles('build/packages'), metadata, path => {
    execFileSync('npm', ['publish', path, '--registry', registry, '--access', 'public', '--provenance', '--ignore-scripts'],
      { stdio: 'inherit' });
  });
}
