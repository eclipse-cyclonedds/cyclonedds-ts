import { readFileSync } from 'node:fs';

// Use the same target list for native builds and archive-only compatibility runs.
const platforms = JSON.parse(readFileSync(new URL('../npm/platforms.json', import.meta.url)));
const runners = {
  darwin: { arm64: 'macos-15', x64: 'macos-15-intel' },
  win32: { arm64: 'windows-11-arm', x64: 'windows-2025' },
  linux: { arm64: 'ubuntu-24.04-arm', x64: 'ubuntu-24.04' }
};
console.log(JSON.stringify(Object.entries(platforms).map(([key, { os, cpu, libc }]) => ({
  key, cpu, runner: runners[os][cpu],
  image: os === 'linux' ? (libc === 'musl' ? 'alpine' : 'bookworm') : ''
}))));
