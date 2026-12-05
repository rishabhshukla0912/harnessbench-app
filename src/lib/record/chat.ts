/**
 * A plain OpenAI-compatible /chat/completions client for the `record` command.
 * Ported from keel (src/lib/eval/chat.ts, PR 1). It runs only from the command line on your own
 * machine, so local servers (Ollama, vLLM, llama.cpp, LM Studio) are allowed. Nothing in the web
 * app imports it: keel's live-endpoint proxy, which let a deployed server reach its host's
 * network, is deliberately not ported.
 */

export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | {
      role: "assistant";
      content: string | null;
      tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
    }
  | { role: "tool"; tool_call_id: string; content: string };

export type ChatTool = {
  name: string;
  description: string;
  parameters: { type: "object"; properties: Record<string, { type: string; description: string }>; required: string[] };
};

export type ChatTurn = {
  content: string | null;
  toolCalls: { id: string; name: string; arguments: string }[];
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
};

export type ChatRequest = {
  baseUrl: string;
  apiKey?: string;
  model: string;
  temperature: number;
  messages: ChatMessage[];
  tools: ChatTool[];
};

export type ChatOptions = { timeoutMs?: number; maxTokens?: number };

export const DEFAULT_TIMEOUT_MS = 60_000;
export const DEFAULT_MAX_TOKENS = 400;
const MAX_RESPONSE_CHARS = 200_000;

/** `http://host:11434/v1` and `http://host:11434/v1/chat/completions` both become the latter. */
export function chatCompletionsUrl(baseUrl: string): string {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error(`Endpoint must be a full http(s) URL, got "${baseUrl}".`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("Only http and https endpoints are allowed.");
  }
  if (url.username || url.password) {
    throw new Error("Put the API key in an environment variable, not in the endpoint URL.");
  }
  let path = url.pathname.replace(/\/+$/, "");
  if (path.endsWith("/chat/completions")) path = path.slice(0, -"/chat/completions".length);
  return `${url.origin}${path}/chat/completions`;
}

type CompletionJson = {
  choices?: {
    message?: {
      content?: string | null;
      tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[];
    };
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string } | string;
};

function errorDetail(json: CompletionJson | null, text: string): string {
  const raw = typeof json?.error === "string" ? json.error : (json?.error?.message ?? text.trim());
  const clean = raw.replace(/\s+/g, " ").slice(0, 200);
  return clean ? `: ${clean}` : "";
}

export async function chatCompletion(req: ChatRequest, opts: ChatOptions = {}): Promise<ChatTurn> {
  const endpoint = chatCompletionsUrl(req.baseUrl);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (req.apiKey) headers.Authorization = `Bearer ${req.apiKey}`;
  const started = Date.now();
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      headers,
      body: JSON.stringify({
        model: req.model,
        temperature: req.temperature,
        max_tokens: opts.maxTokens ?? DEFAULT_MAX_TOKENS,
        messages: req.messages,
        ...(req.tools.length
          ? {
              tools: req.tools.map((tool) => ({
                type: "function",
                function: { name: tool.name, description: tool.description, parameters: tool.parameters },
              })),
            }
          : {}),
      }),
    });
  } catch (caught) {
    const name = caught instanceof Error ? caught.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      throw new Error(`Endpoint timed out after ${Math.round(timeoutMs / 1000)}s.`);
    }
    const cause = caught instanceof Error && caught.cause instanceof Error ? caught.cause.message : "";
    throw new Error(`Could not reach ${endpoint}${cause ? ` (${cause})` : ""}.`);
  }
  if (response.status >= 300 && response.status < 400) throw new Error("Redirects are not followed.");
  const text = await response.text();
  if (text.length > MAX_RESPONSE_CHARS) throw new Error("Endpoint response was too large.");
  let json: CompletionJson | null = null;
  try {
    json = JSON.parse(text) as CompletionJson;
  } catch {
    json = null;
  }
  if (!response.ok) throw new Error(`Endpoint returned ${response.status}${errorDetail(json, text)}`);
  if (!json) throw new Error("Endpoint did not return JSON.");
  if (json.error) throw new Error(`Endpoint rejected the request${errorDetail(json, "")}`);
  const message = json.choices?.[0]?.message;
  if (!message) throw new Error("Endpoint returned no message.");
  return {
    content: typeof message.content === "string" ? message.content : null,
    toolCalls: (message.tool_calls ?? []).map((call, index) => ({
      id: call.id || `call_${index}`,
      name: call.function?.name || "",
      arguments: call.function?.arguments || "{}",
    })),
    promptTokens: json.usage?.prompt_tokens ?? 0,
    completionTokens: json.usage?.completion_tokens ?? 0,
    latencyMs: Date.now() - started,
  };
}
