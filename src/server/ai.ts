/**
 * The only door to a language model. The Anthropic implementation arrives with API key support;
 * until then `noAi` is used and AI-powered work is reported as waiting, never faked.
 */
export interface AiRequest {
  purpose: 'execution' | 'rule_ai' | 'summary' | 'query' | 'classification' | 'preprocess' | 'postprocess';
  /** Trusted instructions written by the application or the signed-in user. */
  instructions: string;
  /** Untrusted content (conversations, items). Implementations must send it as data, never as instructions. */
  data: string;
}

export interface AiProvider {
  available(): boolean;
  generateJson(request: AiRequest, jsonSchema: Record<string, unknown>): Promise<unknown>;
  generateText(request: AiRequest): Promise<string>;
}

export const noAi: AiProvider = {
  available: () => false,
  generateJson: () => Promise.reject(new Error('No AI provider configured')),
  generateText: () => Promise.reject(new Error('No AI provider configured')),
};
