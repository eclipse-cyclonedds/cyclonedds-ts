/* global window, document, TextEncoder */
const form = document.querySelector('#publish-form');
const input = document.querySelector('#message');
const button = document.querySelector('#publish');
const error = document.querySelector('#error');
const messages = document.querySelector('#messages');
const encoder = new TextEncoder();
const seen = new Set();
let connected = false;
let ownSender = '';
let received = 0;
let publishing = false;
function showError(message) { error.textContent = message ?? ''; error.hidden = !message; }
function updateComposer() {
  const size = encoder.encode(input.value).length;
  document.querySelector('#bytes').textContent = `${size} / 256 bytes`;
  button.disabled = !connected || publishing || !input.value.trim() || size > 256;
  input.disabled = !connected;
}
function addMessage(message) {
  const key = `${message.sender}:${message.seqNo}`;
  if (seen.has(key)) return;
  seen.add(key);
  if (seen.size > 1000) seen.delete(seen.values().next().value);
  const item = document.createElement('li');
  if (message.sender === ownSender) item.classList.add('own');
  const meta = document.createElement('div'); meta.className = 'message-meta';
  const sender = document.createElement('strong'); sender.textContent = message.sender === ownSender ? 'You' : message.sender;
  const time = document.createElement('span'); time.textContent = new Date(message.sentAt).toLocaleTimeString();
  const text = document.createElement('p'); text.className = 'message-text'; text.textContent = message.text;
  meta.append(sender, time); item.append(meta, text); messages.append(item);
  while (messages.children.length > 100) messages.firstElementChild.remove();
  document.querySelector('#empty').hidden = true;
  document.querySelector('#count').textContent = `${++received} received`;
  item.scrollIntoView({ block: 'nearest' });
}
function updateState(state) {
  connected = state.connected; ownSender = state.sender;
  document.body.dataset.connection = connected ? 'connected' : 'error';
  document.querySelector('#connection').textContent = connected ? '● Connected' : '● Disconnected';
  document.querySelector('#domain').textContent = state.domainId;
  document.querySelector('#topic').textContent = state.topic;
  document.querySelector('#sender').textContent = state.sender;
  showError(state.error); updateComposer();
  for (const sample of state.history) addMessage(sample);
}
const unsubscribeMessages = window.dds.onMessage(addMessage);
const unsubscribeState = window.dds.onState(updateState);
window.dds.getState().then(updateState).catch(error => showError(error.message));
input.addEventListener('input', updateComposer);
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (button.disabled) return;
  publishing = true; updateComposer(); showError(null);
  try {
    const result = await window.dds.publish(input.value);
    if (result.ok) input.value = ''; else showError(result.error);
  } catch (error) { showError(error.message); }
  finally { publishing = false; updateComposer(); input.focus(); }
});
window.addEventListener('beforeunload', () => { unsubscribeMessages(); unsubscribeState(); });
