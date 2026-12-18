import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  directory: { type: 'string', default: 'build/packages' },
  seconds: { type: 'string', default: '3600' }
} });
const directory = resolve(values.directory);
const seconds = Number(values.seconds);
if (!Number.isInteger(seconds) || seconds < 1 || seconds > 86400) throw RangeError('Expected 1 to 86400 soak seconds');
const run = (...args) => execFileSync(process.execPath, args, { stdio: 'inherit' });
run('scripts/release-version.mjs', '--check');
run('scripts/core-ref.mjs');
run('scripts/check-release.mjs', directory, '--verify');
const pkg = JSON.parse(readFileSync('package.json'));
const notes = readFileSync(join(directory, 'RELEASE_NOTES.md'), 'utf8');
if (!notes.includes(pkg.name + '@' + pkg.version) || !notes.includes('### Changes'))
  throw Error('Missing or mismatched release notes');
run('scripts/test-package.mjs', '--reuse', directory, '--soak-seconds', String(seconds));
console.log('Candidate validation passed for ' + pkg.name + '@' + pkg.version);
