import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { DomainParticipant } from '../dist/index.js';
import { HelloWorld_MsgType } from '../examples/helloworld/generated/HelloWorld.mjs';

function run(file, ...args) {
  return execFileSync(process.execPath, [file, ...args], { encoding: 'utf8', timeout: 15000 });
}

test('inspect observes a separate process and filters endpoints without exporting binary metadata', () => {
  const participant = new DomainParticipant();
  try {
    const name = 'Inspect_' + process.pid;
    const topic = participant.createTopic(name, HelloWorld_MsgType);
    const qos = { partitions: ['example'], reliability: 'reliable', userData: Buffer.from('private') };
    const writer = topic.createWriter(qos);
    const reader = topic.createReader(qos);
    participant.createTopic(name + '_other', HelloWorld_MsgType).createWriter();
    const report = JSON.parse(run('src/cli/ddsts.mjs', 'inspect', '--domain', '0', '--topic', name, '--json'));
    assert.equal(report.domain, 0);
    assert.equal(report.endpoints.length, 2);
    for (const [kind, endpoint] of [['writer', writer], ['reader', reader]]) {
      const row = report.endpoints.find(e => e.kind === kind);
      assert.equal(row.key, endpoint.guid);
      assert.equal(row.participantKey, participant.guid);
      assert.equal(row.topicName, name);
      assert.equal(row.typeName, HelloWorld_MsgType.typeName);
      assert.equal(row.reliability, 'reliable');
      assert.deepEqual(row.partitions, ['example']);
      assert.ok(!('userData' in row));
    }
  } finally { participant.close(); }
});

test('runnable examples demonstrate lifecycle, QoS correction and loaned octets', () => {
  assert.match(run('examples/instances/lifecycle.mjs'), /alive 19.5.*disposed.*alive 20.*no-writers/s);
  assert.match(run('examples/diagnostics/matching.mjs'), /Incompatible policy: reliability.*Reliability matched/s);
  assert.match(run('examples/loans/frames.mjs'), /frame 3/);
});
