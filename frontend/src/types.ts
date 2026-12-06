export type Role = 'user' | 'assistant';

export interface Step {
  tool: string;
  args: Record<string, unknown>;
  result: string;
  running?: boolean; // true while the tool is executing (live streaming only)
}

export interface UiMessage {
  id: string;
  role: Role;
  content: string;
  steps?: Step[];
  error?: boolean;
  streaming?: boolean;
}

export interface Conversation {
  id: string;
  title: string;
  updated_at: string;
}

export interface StoredMessage {
  id: string;
  role: Role;
  content: string;
  steps: Step[] | null;
}

export interface ConversationDetail {
  id: string;
  title: string;
  messages: StoredMessage[];
}

export interface DocumentInfo {
  source: string;
  chunk_count: number;
  ingested_at: string;
}

export type AgentEvent =
  | { type: 'start'; conversationId: string }
  | { type: 'token'; text: string }
  | { type: 'reset' }
  | { type: 'tool_start'; tool: string; args: Record<string, unknown> }
  | { type: 'tool_end'; tool: string; result: string }
  | { type: 'done'; conversationId: string; reply: string; steps: Step[]; iterations: number }
  | { type: 'error'; message: string };

export interface RepoInfo {
  id: number;
  owner: string;
  name: string;
  url: string;
  status: 'indexing' | 'ready' | 'failed';
  progress: number;
  message: string;
  file_count: number;
  chunk_count: number;
}
