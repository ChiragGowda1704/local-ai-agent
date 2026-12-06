// Extra information passed to a tool when it runs
export interface ToolContext {
  repoId?: number; // set when the user has selected a repository
}

export interface Tool {
  name: string;
  description: string;
  parameters: Record<string, unknown>; // JSON Schema
  execute(args: Record<string, unknown>, ctx?: ToolContext): Promise<string> | string;
}
