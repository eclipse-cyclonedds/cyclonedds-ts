import { createHistogram, monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { hrtime } from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { HelloWorld_MsgType as type } from '../examples/helloworld/generated/HelloWorld.mjs';

// Each burst ends when the native data-available listener has drained it.
// Keeping only one burst outstanding separates throughput from history loss.
export async function throughput(participant, representation, payloadBytes, durationMs, batchSize) {
  const name = ['Throughput', process.pid, representation, payloadBytes].join('_');
  const topic = participant.createTopic(name, type);
  const qos = { reliability: 'reliable', dataRepresentation: representation, historyDepth: batchSize };
  const delay = monitorEventLoopDelay({ resolution: 1 });
  const latency = createHistogram();
  const payload = Buffer.alloc(payloadBytes, 0x5a);
  let timeout;
  try {
    const reader = topic.createReader(qos), writer = topic.createWriter(qos);
    const deadline = performance.now() + 5000;
    while (!reader.matchedCount || !writer.matchedCount) {
      if (performance.now() > deadline) throw Error('Throughput endpoints did not match');
      await sleep(10);
    }
    let sent = 0, received = 0;
    const run = async ms => {
      const start = performance.now(), initial = received;
      await new Promise((resolve, reject) => {
        timeout = setTimeout(() => reject(Error('Timed out waiting for listener delivery')), ms + 5000);
        let batchStart;
        function send() {
          batchStart = hrtime.bigint();
          for (let i = 0; i < batchSize; i++) writer.write({ userID: sent++, message: 'benchmark', payload });
        }
        reader.setListener({ dataAvailable(r) {
          try {
            for (const sample of r.take(batchSize)) {
              if (sample.userID !== received || sample.payload.length !== payloadBytes ||
                  sample.payload[0] !== 0x5a || sample.payload[payloadBytes - 1] !== 0x5a)
                throw Error('Sample lost, reordered or corrupted');
              received++;
            }
            if (received !== sent) return;
            latency.record(hrtime.bigint() - batchStart);
            if (performance.now() - start >= ms) resolve();
            else send();
          } catch (error) { reject(error); }
        } });
        send();
      });
      clearTimeout(timeout);
      reader.setListener();
      return { samples: received - initial, elapsedMs: performance.now() - start };
    };
    await run(100);
    latency.reset();
    delay.enable();
    const { samples, elapsedMs } = await run(durationMs);
    delay.disable();
    const rate = samples * 1000 / elapsedMs;
    return { representation, payloadBytes, batchSize, samples, elapsedMs: Math.round(elapsedMs),
      samplesPerSecond: Math.round(rate), payloadMiBPerSecond: +(rate * payloadBytes / 1048576).toFixed(2),
      batchP50Us: latency.percentile(50) / 1000, batchP99Us: latency.percentile(99) / 1000,
      eventLoopP99Ms: delay.count ? delay.percentile(99) / 1e6 : null };
  } finally {
    clearTimeout(timeout);
    delay.disable();
    topic.close();
  }
}
