const provider = "https://api.deepseek.com/chat/completions";
const system = "你是 Lynn 好奇心手记中的 AI 笔友。默认用中文直接回答问题，善用具体例子，按需使用简洁的 Markdown，不必例行自我介绍。";
const maxBytes = 100_000;

async function readMessages(request) {
  if (!request.body) throw new Error("Empty request");
  const reader = request.body.getReader(), decoder = new TextDecoder();
  let bytes = 0, json = "";
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) { await reader.cancel(); throw new Error("Too large"); }
      json += decoder.decode(value, {stream:true});
    }
  } finally { reader.releaseLock(); }
  const {messages} = JSON.parse(json + decoder.decode());
  if (!Array.isArray(messages) || !messages.length || messages.length > 21 ||
      messages.at(-1)?.role !== "user") throw new Error("Invalid conversation");
  let length = 0;
  return messages.map(({role, content}, i) => {
    if (role !== (i % 2 ? "assistant" : "user") || typeof content !== "string" || !content.trim()) throw new Error("Invalid turn");
    length += content.length;
    if (length > 24000) throw new Error("Conversation too long");
    return {role, content};
  });
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");
    if (new URL(request.url).pathname !== "/api/chat") return new Response(null, {status:404});
    if (!origin || !env.ALLOWED_ORIGINS?.split(",").includes(origin)) return new Response(null, {status:403});
    const headers = {
      "Access-Control-Allow-Origin":origin, "Vary":"Origin", "Cache-Control":"no-store",
      "Access-Control-Allow-Methods":"POST, OPTIONS", "Access-Control-Allow-Headers":"Content-Type",
    };
    const empty = status => new Response(null, {status, headers});
    if (request.method === "OPTIONS") return empty(204);
    if (request.method !== "POST") return empty(405);
    if (request.headers.get("Content-Type")?.split(";")[0].trim() !== "application/json") return empty(415);
    if (!env.DEEPSEEK_API_KEY) return empty(503);
    let messages;
    try { messages = await readMessages(request); } catch { return empty(400); }
    if (env.CHAT_LIMIT) {
      const {success} = await env.CHAT_LIMIT.limit({key:request.headers.get("CF-Connecting-IP") || "unknown"});
      if (!success) return empty(429);
    }
    try {
      const upstream = await fetch(provider, {
        // The Worker runtime accepts manual redirects. Reject 3xx below without forwarding credentials.
        method:"POST", signal:request.signal, redirect:"manual",
        headers:{"Content-Type":"application/json", Authorization:"Bearer " + env.DEEPSEEK_API_KEY},
        body:JSON.stringify({model:"deepseek-flash", stream:true, max_tokens:1536, thinking:{type:"disabled"},
          messages:[{role:"system", content:system}, ...messages]}),
      });
      if (!upstream.ok || !upstream.headers.get("Content-Type")?.startsWith("text/event-stream")) {
        await upstream.body?.cancel();
        return empty(upstream.status === 429 ? 429 : 502);
      }
      return new Response(upstream.body, {headers:{...headers, "Content-Type":"text/event-stream; charset=utf-8"}});
    } catch { return empty(502); }
  },
};
