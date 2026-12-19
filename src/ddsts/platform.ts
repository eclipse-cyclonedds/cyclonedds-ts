import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

interface Platform { name: string; os: string; cpu: string; libc?: string }
interface Artifacts { native: string; idlc: string; backend: string }
interface NativePackage {
  name: string; version: string;
  cyclonedds: Artifacts & { coreVersion: string; platform: string; glibcMinimum?: string };
}
const platforms = JSON.parse(readFileSync(new URL('../npm/platforms.json', import.meta.url), 'utf8')) as Record<string, Platform>;
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
const require = createRequire(import.meta.url);

export function detectLibc(): string {
  const report = process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined;
  return report?.header?.glibcVersionRuntime ? 'gnu' : 'musl';
}
export function platformKey(os: string = process.platform, arch: string = process.arch, libc = os === 'linux' ? detectLibc() : ''): string {
  return `${os}-${arch}${os === 'linux' ? `-${libc}` : ''}`;
}
export function platformPackageName(key = platformKey()): string {
  const platform = platforms[key];
  if (!platform) throw new Error(`No prebuilt Cyclone DDS TypeScript binaries for ${key}. Build from source and configure the native paths explicitly.`);
  return platform.name;
}
export function validateNativePackage(pkg: NativePackage, key = platformKey(), expectedVersion = version): void {
  if (pkg.name !== platformPackageName(key) || pkg.cyclonedds?.platform !== key)
    throw new Error(`Incorrect Cyclone DDS platform package for ${key}`);
  if (pkg.version !== expectedVersion || pkg.cyclonedds.coreVersion !== expectedVersion)
    throw new Error(`Cyclone DDS version mismatch: expected ${expectedVersion}, received wrapper ${pkg.version} / core ${pkg.cyclonedds.coreVersion}`);
  if (pkg.cyclonedds.glibcMinimum) {
    const report = process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined;
    const runtime = report?.header?.glibcVersionRuntime ?? '0.0';
    const [a = 0, b = 0] = runtime.split('.').map(Number);
    const [x = 0, y = 0] = pkg.cyclonedds.glibcMinimum.split('.').map(Number);
    if (a < x || (a === x && b < y)) throw new Error(`Cyclone DDS requires glibc ${pkg.cyclonedds.glibcMinimum} or newer; found ${runtime}`);
  }
}
/** Returns undefined only when the matching package is absent; broken packages fail loudly. */
export function installedArtifacts(): Artifacts | undefined {
  const key = platformKey();
  const name = platforms[key]?.name;
  if (!name) return undefined;
  let manifest: string;
  try { manifest = require.resolve(`${name}/package.json`); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'MODULE_NOT_FOUND') return undefined; throw error; }
  const pkg = JSON.parse(readFileSync(manifest, 'utf8')) as NativePackage;
  validateNativePackage(pkg, key);
  const root = dirname(manifest);
  const artifacts = Object.fromEntries(['native', 'idlc', 'backend'].map(key => {
    const path = resolve(root, pkg.cyclonedds[key as keyof Artifacts]);
    if (!existsSync(path)) throw new Error(`Incomplete ${name} installation: missing ${path}`);
    return [key, path];
  })) as unknown as Artifacts;
  return artifacts;
}
export function missingBinaries(): Error {
  const key = platformKey();
  const name = platformPackageName(key);
  return new Error(`Missing ${name}@${version}. Install @eclipse-cyclonedds/cyclonedds with optional dependencies enabled (avoid --omit=optional), or build from source and configure explicit native paths.`);
}
export function resolveNative(): string {
  if (process.env.CYCLONEDDS_TS_NATIVE) return process.env.CYCLONEDDS_TS_NATIVE;
  const local = fileURLToPath(new URL('../build/ddsts.node', import.meta.url));
  if (existsSync(local)) return local;
  const packaged = installedArtifacts();
  if (packaged) return packaged.native;
  throw missingBinaries();
}
export function resolveCompiler(): Pick<Artifacts, 'idlc' | 'backend'> {
  // Explicit paths remain usable on platforms without prebuilt packages.
  if (process.env.CYCLONEDDS_IDLC && process.env.CYCLONEDDS_IDLTS_BACKEND)
    return { idlc: process.env.CYCLONEDDS_IDLC, backend: process.env.CYCLONEDDS_IDLTS_BACKEND };
  let local: Partial<Artifacts> = {};
  try { local = JSON.parse(readFileSync(process.env.CYCLONEDDS_IDLTS_CONFIG ?? new URL('../build/idlts-config.json', import.meta.url), 'utf8')) as Artifacts; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const idlc = process.env.CYCLONEDDS_IDLC ?? local.idlc;
  const backend = process.env.CYCLONEDDS_IDLTS_BACKEND ?? local.backend;
  if (idlc && backend) return { idlc, backend };
  const packaged = installedArtifacts();
  if (packaged) return {
    idlc: process.env.CYCLONEDDS_IDLC ?? packaged.idlc,
    backend: process.env.CYCLONEDDS_IDLTS_BACKEND ?? packaged.backend
  };

  throw missingBinaries();
}
