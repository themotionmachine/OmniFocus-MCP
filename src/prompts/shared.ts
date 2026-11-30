/** Build the single user message every prompt here returns. */
export function userMessage(text: string) {
  return {
    messages: [
      { role: 'user' as const, content: { type: 'text' as const, text } }
    ]
  };
}

/**
 * Render a tool call as the exact JSON to send. Prompts embed calls this way so
 * a test can check every one of them against the live tool schemas.
 */
export function toolCall(tool: string, args: object): string {
  return `\`${tool} ${JSON.stringify(args)}\``;
}

/** Prompt arguments arrive as strings; fall back when one isn't a positive integer. */
export function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}
