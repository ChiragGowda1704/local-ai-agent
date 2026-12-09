export type Role = 'system' | 'user' | 'assistant' | 'tool';

export interface ToolCall {
  id?: string; // set by OpenAI-compatible providers
  extra_content?: unknown; // provider extras that must be sent back unchanged (e.g. Gemini thought signatures)
  function: {
    name: string;
    arguments: Record<string, unknown>;
  };
}

export interface ChatMessage {
  role: Role;
  content: string;
  tool_calls?: ToolCall[];
  tool_name?: string;
}

export interface ToolSchema {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface OllamaChatResponse {
  model: string;
  message: ChatMessage;
  done: boolean;
}
