import type { ElectronChat_Message } from './generated/Chat.js';
export type Message = ElectronChat_Message;
export interface Settings { domainId: number; topic: string }
export interface State extends Settings {
  sender: string;
  connected: boolean;
  error: string | null;
  history: Message[];
}
export type PublishResult = { ok: true } | { ok: false; error: string };
export interface DdsBridge {
  getState(): Promise<State>;
  publish(text: string): Promise<PublishResult>;
  onMessage(callback: (message: Message) => void): () => void;
  onState(callback: (state: State) => void): () => void;
}
