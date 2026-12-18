#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { DomainParticipant } from '../../dist/index.js';
import { platformKey, resolveCompiler, resolveNative } from '../../dist/platform.js';

const require = createRequire(import.meta.url);
const { version } = require('../../package.json');
const usage = `Usage: ddsts doctor [--json]
       ddsts inspect [--domain ID] [--timeout MS] [--topic NAME] [--json]
       ddsts --version

doctor   Load the addon and compile a temporary IDL file without joining a domain.
inspect  List discovered writers and readers after a discovery interval.
         Defaults to domain 0 and 1500 ms. Topic names match exactly.`;

function doctor() {
  const report = { version, node: process.version, platform: platformKey(),
    configured: Boolean(process.env.CYCLONEDDS_URI), checks: [] };
  function check(name, run) {
    try { report.checks.push({ name, ok: true, ...run() }); }
    catch (error) { report.checks.push({ name, ok: false, error: error.message }); }
  }
  check('native', () => {
    const path = resolveNative();
    const addon = require(path);
    for (const method of ['createParticipant', 'createBuiltinReader', 'writeLoaned']) {
      if (typeof addon[method] !== 'function') throw Error(`Missing ${method} in ${path}. Rebuild the addon for ${version}.`);
    }
    return { path };
  });
  check('compiler', () => {
    const tools = resolveCompiler();
    const dir = mkdtempSync(join(tmpdir(), 'ddsts-'));
    try {
      const file = join(dir, 'Probe.idl');
      writeFileSync(file, '@final struct Probe { long value; };\n');
      execFileSync(process.execPath, [require.resolve('../idlts/cli.mjs'), '--check', file],
        { timeout: 15000, stdio: 'pipe' });
      return tools;
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  report.ok = report.checks.every(check => check.ok);
  return report;
}

function number(value, name, max) {
  if (!/^\d+$/.test(value) || Number(value) > max)
    throw Error(`--${name} must be an integer from 0 to ${max}`);
  return Number(value);
}

async function inspect(options) {
  const domain = number(options.domain ?? '0', 'domain', 232);
  const timeout = number(options.timeout ?? '1500', 'timeout', 60000);
  const participant = new DomainParticipant(domain, { entityName: 'ddsts inspect' });
  try {
    const readers = [
      ['writer', participant.createBuiltinReader('DCPSPublication')],
      ['reader', participant.createBuiltinReader('DCPSSubscription')]
    ];
    await sleep(timeout);
    const endpoints = [];
    for (const [kind, reader] of readers) {
      let batch;
      do {
        batch = reader.takeWithInfo(256);
        for (const { data, info } of batch) {
          if (!data || info.instanceState !== 'alive' || data.participantKey === participant.guid) continue;
          if (options.topic !== undefined && data.topicName !== options.topic) continue;
          const { key, participantKey, topicName, typeName, qos } = data;
          const { entityName, reliability, durability, partitions } = qos;
          endpoints.push({ kind, key, participantKey, topicName, typeName, entityName, reliability, durability, partitions });
        }
      } while (batch.length === 256);
    }
    endpoints.sort((a, b) => a.key.localeCompare(b.key));
    return { domain, timeout, endpoints };
  } finally { participant.close(); }
}

function mainOptions() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    help: { type: 'boolean', short: 'h' }, version: { type: 'boolean' }, json: { type: 'boolean' },
    domain: { type: 'string' }, timeout: { type: 'string' }, topic: { type: 'string' }
  } });
  if (values.help) return console.log(usage);
  if (values.version) return console.log(version);
  const [command] = positionals;
  if (positionals.length !== 1 || !['doctor', 'inspect'].includes(command)) throw Error(usage);
  if (command === 'doctor' && ['domain', 'timeout', 'topic'].some(key => key in values))
    throw Error('Domain, timeout and topic options require inspect');
  return { command, values };
}

try {
  const args = mainOptions();
  if (args?.command === 'doctor') {
    const report = doctor();
    if (!report.ok) process.exitCode = 1;
    if (args.values.json) console.log(JSON.stringify(report));
    else {
      console.log(`@cyclonedds/ts ${version} | Node ${report.node} | ${report.platform} | CYCLONEDDS_URI ${report.configured ? 'set' : 'unset'}`);
      for (const { name, ok, error, path, idlc, backend } of report.checks)
        console.log(`${ok ? 'OK' : 'FAIL'} ${name}  ${error ?? path ?? (idlc + ' + ' + backend)}`);
      if (!report.ok) console.error('Check optional dependencies and native path overrides, or rebuild from source.');
    }
  } else if (args) {
    const report = await inspect(args.values);
    if (args.values.json) console.log(JSON.stringify(report));
    else {
      console.log(`Domain ${report.domain}, ${report.endpoints.length} endpoints after ${report.timeout} ms`);
      if (report.endpoints.length) console.table(report.endpoints);
      else console.log('Check the domain, topic and CYCLONEDDS_URI, or increase --timeout.');
    }
  }
} catch (error) {
  console.error('ddsts: ' + error.message);
  process.exitCode = 1;
}
