import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const { version, name, repository } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
const url = repository.url.replace(/^git\+/, '').replace(/\.git$/, '');
const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const head = git('rev-parse', 'HEAD');
const tags = git('tag', '--merged', 'HEAD').split('\n')
  .filter(tag => /^v?\d+\.\d+\.\d+$/.test(tag) && tag.replace(/^v/, '') !== version);
const base = tags.length ? git('describe', '--tags', '--abbrev=0', ...tags.flatMap(tag => ['--match', tag]), 'HEAD') : '';
const commits = git('log', '--no-merges', '--format=%H %s', base ? base + '..HEAD' : 'HEAD');
console.log(`## Cyclone DDS TypeScript ${version}

Install with \`npm install ${name}@${version}\`. Keep optional dependencies enabled for automatic native package selection.
Built against [Cyclone DDS ${version}](https://github.com/eclipse-cyclonedds/cyclonedds/releases/tag/${version}).
Verify downloaded archives with \`sha256sum -c SHA256SUMS\`.

### Changes${base ? ' since [' + base + '](' + url + '/compare/' + base + '...' + head + ')' : ''}\n`);
// Keep commit subjects inert in Markdown, including mentions and links.
for (const line of commits.split('\n').filter(Boolean)) {
  const sha = line.slice(0, 40);
  const subject = line.slice(41).replaceAll('\x60', 'ˋ');
  console.log('- `' + subject + '` ([' + sha.slice(0, 8) + '](' + url + '/commit/' + sha + '))');
}
