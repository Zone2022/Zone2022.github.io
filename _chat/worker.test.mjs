import test from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.mjs";

const origin = "https://zone2022.github.io";
const env = {ALLOWED_ORIGINS:origin, DEEPSEEK_API_KEY:"fixture"};
const messages = [{role:"user",content:"书页为什么会泛黄？"}];
function post(payload, site = origin) {
  return new Request("https://relay.example/api/chat", {method:"POST",
    headers:{Origin:site, "Content-Type":"application/json"}, body:JSON.stringify(payload)});
}
test("rejects other origins, client-selected roles and oversized requests before the provider call", async t => {
  const upstream = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected provider call"));
  assert.equal((await worker.fetch(post({messages},"https://other.example"), env)).status,403);
  assert.equal((await worker.fetch(post({messages:[{role:"system",content:"example"}]}), env)).status,400);
  assert.equal((await worker.fetch(post({messages:[{role:"user",content:"纸".repeat(40000)}]}), env)).status,400);
  const limited = {...env,CHAT_LIMIT:{limit:async () => ({success:false})}};
  assert.equal((await worker.fetch(post({messages}),limited)).status,429);
  assert.equal(upstream.mock.callCount(),0);
});
test("adds private configuration server-side and passes through the SSE stream", async t => {
  const stream = "data: [DONE]\n\n";
  t.mock.method(globalThis, "fetch", async (address, options) => {
    assert.equal(address,"https://api.deepseek.com/chat/completions");
    assert.equal(options.headers.Authorization,"Bearer fixture");
    const payload = JSON.parse(options.body);
    assert.equal(payload.stream,true); assert.equal(payload.model,"deepseek-flash");
    assert.equal(payload.messages[0].role,"system");
    assert.deepEqual(payload.messages.slice(1),messages);
    return new Response(stream,{headers:{"Content-Type":"text/event-stream", "X-Internal":"example"}});
  });
  const response = await worker.fetch(post({messages,model:"client-choice"}),env);
  assert.equal(response.status,200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"),origin);
  assert.equal(response.headers.has("X-Internal"),false);
  assert.equal(await response.text(),stream);
});
test("keeps the API key on the provider host and rejects redirects", async t => {
  const upstream = t.mock.method(globalThis, "fetch", async () =>
    Response.redirect("https://other.example/", 307));
  const response = await worker.fetch(post({messages}), env);
  assert.equal(upstream.mock.callCount(), 1);
  assert.equal(upstream.mock.calls[0].arguments[1].redirect, "manual");
  assert.equal(response.status, 502);
  assert.equal(response.headers.get("Location"), null);
});
