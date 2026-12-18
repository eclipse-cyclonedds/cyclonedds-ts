import { DdsService, settingsFromEnvironment } from './dds-service.js';
const service = new DdsService(settingsFromEnvironment(),
  sample => console.log(`${sample.sender} #${sample.seqNo}: ${sample.text}`),
  state => { if (state.error) console.error(state.error); });
service.start();
if (!service.state().connected) { await service.stop(); process.exitCode = 1; }
else {
  console.log(`Node peer ${service.sender} is on domain ${service.state().domainId}, topic ${service.state().topic}. Ctrl+C to stop.`);
  const timer = setInterval(() => { try { service.publish('Hello from the Node.js backend'); } catch (error) { console.error(error); } }, 2000);
  const stop = async () => { clearInterval(timer); await service.stop(); };
  process.once('SIGINT', () => { void stop(); });
  process.once('SIGTERM', () => { void stop(); });
}
