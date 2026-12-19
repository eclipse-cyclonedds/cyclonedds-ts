#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/** One numeric version for this wrapper and the core; master is the development source. */
export function selectCoreRef(version, tag) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Expected a shared X.Y.Z package version, got ${version}`);
  if (tag === undefined) return 'master';
  const match = /^v?(\d+\.\d+\.\d+)$/.exec(tag);
  if (!match) throw new Error(`Release tag must be X.Y.Z or vX.Y.Z, got ${tag}`);
  if (match[1] !== version) throw new Error(`Release tag ${tag} does not match wrapper version ${version}`);
  return version;
}
/**
 * The release tag of this build: the pushed tag on GitHub Actions, otherwise a numeric tag at HEAD.
 * Actions runs trust only the triggering ref, so a tag pushed while a branch build runs never turns
 * that branch build into a release build.
 */
export function currentTag(root = fileURLToPath(new URL('../', import.meta.url))) {
  if (process.env.GITHUB_ACTIONS === 'true')
    return process.env.GITHUB_REF_TYPE === 'tag' ? (process.env.GITHUB_REF_NAME ?? '') : undefined;
  return localTag(root);
}
export function localTag(root) {
  try {
    const repository = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (relative(realpathSync.native(repository), realpathSync.native(root))) return undefined;
    const tags = execFileSync('git', ['tag', '--points-at', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .trim().split(/\r?\n/).filter(t => /^v?\d+\.\d+\.\d+$/.test(t));
    // Conflicting release tags on one commit are ambiguous and must be corrected.
    if (new Set(tags.map(t => t.replace(/^v/, ''))).size > 1) throw new Error('Conflicting release tags on HEAD');
    return tags[0];
  } catch (error) {
    if (error.status !== undefined || error.code === 'ENOENT') return undefined;
    throw error;
  }
}
if (process.argv[1] && !relative(realpathSync.native(process.argv[1]), realpathSync.native(fileURLToPath(import.meta.url)))) {
  try {
    const root = fileURLToPath(new URL('../', import.meta.url));
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const args = process.argv.slice(2);
    if (args.length && (args.length !== 2 || args[0] !== '--tag')) throw new Error('Usage: core-ref.mjs [--tag X.Y.Z]');
    const tag = args.length ? args[1] : currentTag(root);
    console.log(selectCoreRef(version, tag));
  } catch (error) { console.error(`core-ref: ${error.message}`); process.exitCode = 1; }
}
