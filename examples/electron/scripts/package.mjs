import { packager } from '@electron/packager';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const directory = fileURLToPath(new URL('../', import.meta.url));
const appPackage = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
const entry = fileURLToPath(import.meta.resolve('@eclipse-cyclonedds/cyclonedds'));
const wrapperRoot = dirname(dirname(entry));
const wrapper = JSON.parse(await readFile(join(wrapperRoot, 'package.json'), 'utf8'));
const platform = await import(new URL('./platform.js', import.meta.resolve('@eclipse-cyclonedds/cyclonedds')).href);
const packaged = platform.installedArtifacts();
// Development checkout fallback: use the companion assembled by package:platform.
const nativeRoot = packaged ? dirname(dirname(packaged.native)) : join(wrapperRoot, 'build/npm', platform.platformKey());
let native;
try { native = JSON.parse(await readFile(join(nativeRoot, 'package.json'), 'utf8')); }
catch { throw new Error('Assemble the native companion first: npm run package:platform -- --artifacts build/native-artifacts-Release.json --core-source /path/to/cyclonedds'); }
platform.validateNativePackage(native);
const stagingParent = join(directory, 'build'); await mkdir(stagingParent, { recursive: true });
const stage = await mkdtemp(join(stagingParent, 'app-'));
try {
  for (const name of ['dist', 'renderer', 'preload.cjs']) await cp(join(directory, name), join(stage, name), { recursive: true });
  const modules = join(stage, 'node_modules');
  const target = join(modules, wrapper.name);
  await mkdir(target, { recursive: true });
  // Copy only published package contents, never the checkout's build/cache directories.
  for (const name of wrapper.files) await cp(join(wrapperRoot, name), join(target, name), { recursive: true });
  for (const name of ['package.json', 'LICENSE']) await cp(join(wrapperRoot, name), join(target, name));
  const nativeTarget = join(modules, ...native.name.split('/'));
  await mkdir(dirname(nativeTarget), { recursive: true });
  await cp(nativeRoot, nativeTarget, { recursive: true });
  await writeFile(join(stage, 'package.json'), JSON.stringify({ name: appPackage.name, productName: appPackage.productName,
    version: appPackage.version, main: appPackage.main, type: 'module', description: appPackage.description,
    license: appPackage.license, dependencies: { [wrapper.name]: wrapper.version } }, null, 2));
  const paths = await packager({ dir: stage, out: join(directory, 'out'), name: 'CycloneDDSChat',
    appBundleId: 'org.example.cyclonedds.chat', platform: process.platform, arch: process.arch,
    electronVersion: appPackage.devDependencies.electron,
    asar: false, prune: false, overwrite: true,
    download: process.env.electron_config_cache ? { cacheRoot: process.env.electron_config_cache } : undefined,
    extendInfo: { NSLocalNetworkUsageDescription: 'Discover and communicate with DDS peers on your network.' } });
  console.log(paths.join('\n'));
} finally { await rm(stage, { recursive: true, force: true }); }
