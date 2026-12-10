(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const dialog = $("chat-dialog"), launcher = $("open-chat"), input = $("chat-input");
  const scroll = $("chat-scroll"), messages = $("chat-messages");
  if (!dialog || typeof dialog.showModal !== "function") return;
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  const endpoint = dialog.dataset.endpoint || (local ? "http://127.0.0.1:8787/api/chat" : "");
  const history = [];
  const quiet = () => document.documentElement.dataset.motion === "off" ||
    matchMedia("(prefers-reduced-motion: reduce)").matches;
  let current = null, retryButton = null, partialRow = null, follow = true;
  let originScroll = 0, originHash = "";

  function followEnd() { if (follow && messages.childElementCount) scroll.scrollTop = scroll.scrollHeight; }
  scroll.addEventListener("scroll", () => {
    follow = scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 48;
  }, {passive: true});
  function controls() {
    $("chat-send").hidden = Boolean(current);
    $("chat-send").disabled = Boolean(current) || !input.value.trim();
    $("chat-stop").hidden = !current;
    const mode = current ? (current.started ? "WRITE" : "WAIT") : "INSERT";
    $("chat-mode").textContent = mode;
    dialog.dataset.mode = mode;
    $("chat-reveal").hidden = mode !== "WRITE" || current.writer.instant || quiet();
  }
  function fitKeyboard() {
    const view = window.visualViewport;
    if (!dialog.open || !view || view.scale !== 1) return;
    dialog.style.setProperty("--chat-height", view.height + "px");
    const bottom = Math.max(0, document.documentElement.clientHeight - view.height - view.offsetTop);
    dialog.style.setProperty("--chat-bottom", bottom + "px");
  }
  launcher.hidden = false;
  launcher.onclick = () => {
    if (document.querySelector("dialog[open]")) return;
    originScroll = scrollY;
    originHash = location.hash;
    dialog.showModal();
    fitKeyboard();
    // Leave the keyboard closed when the mobile sheet first opens.
    (matchMedia("(pointer: coarse)").matches ? $("close-chat") : input).focus({preventScroll: true});
    followEnd();
  };
  window.visualViewport?.addEventListener("resize", fitKeyboard);
  window.visualViewport?.addEventListener("scroll", fitKeyboard);
  $("close-chat").onclick = () => dialog.close();
  dialog.addEventListener("click", e => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
  });
  window.addEventListener("hashchange", () => { if (dialog.open) dialog.close(); });
  dialog.addEventListener("close", () => {
    stop();
    if (originHash === location.hash && !document.querySelector("dialog[open]")) {
      launcher.focus({preventScroll: true});
      window.scrollTo({top: originScroll, behavior: "instant"});
    }
  });
  document.querySelector(".chat-starters").onclick = e => {
    const starter = e.target.closest("button");
    if (!starter) return;
    input.value = starter.firstChild.textContent;
    controls();
    input.focus();
  };
  input.oninput = controls;
  input.onkeydown = e => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      if (!current) $("chat-form").requestSubmit();
    }
  };
  $("chat-form").onsubmit = e => {
    e.preventDefault();
    const question = input.value.trim();
    if (!question || current) return;
    input.value = "";
    $("chat-empty").hidden = true;
    follow = true;
    addMessage("user", question);
    send(question, addMessage("assistant", ""));
  };
  function addMessage(role, value) {
    const article = document.createElement("article");
    article.className = "chat-message chat-" + role;
    const byline = document.createElement("p");
    byline.className = "chat-byline";
    byline.textContent = role === "user" ? "你" : "AI 笔友";
    const body = document.createElement("div"), result = document.createElement("div");
    body.className = "chat-text";
    body.textContent = value;
    result.className = "chat-result";
    article.append(byline, body, result);
    messages.append(article);
    return {body, result};
  }
  function renderMarkdown(body, text) {
    if (!window.marked || !window.DOMPurify) { body.textContent = text; return; }
    const fragment = DOMPurify.sanitize(marked.parse(text), {
      RETURN_DOM_FRAGMENT: true,
      ALLOWED_TAGS: ["p","br","strong","em","del","code","pre","ul","ol","li","blockquote","a","h1","h2","h3","h4","h5","h6"],
      ALLOWED_ATTR: ["href"],
    });
    for (const a of fragment.querySelectorAll("a")) {
      if (!/^https?:\/\//i.test(a.getAttribute("href") || "")) a.removeAttribute("href");
      else { a.rel = "noopener noreferrer"; a.target = "_blank"; }
    }
    body.classList.add("is-markdown");
    body.replaceChildren(fragment);
  }

  // The reading clock is independent of the network. Keep the next beat even
  // when a packet ends exactly at a comma and the next packet arrives later.
  function inkWriter(body) {
    const node = document.createTextNode("");
    body.className = "chat-text is-writing";
    body.replaceChildren(node);
    let queue = [], timer = null, drained, nextBeat = 0, instant = false;
    function pauseAfter(ch) {
      if (ch === "\n") return 270;
      if (/[。！？.!?…]/.test(ch)) return 215;
      if (/[，、：；,:;]/.test(ch)) return 112;
      return /[\x00-\x7f]/.test(ch) ? 23 : 48;
    }
    function settle() {
      if (!queue.length) { drained?.(); drained = null; }
    }
    function tick() {
      timer = null;
      if (instant || quiet() || document.hidden) {
        node.appendData(queue.join("")); queue = [];
      } else {
        const wait = nextBeat - performance.now();
        if (wait > 1) { timer = setTimeout(tick, wait); return; }
        const burst = queue.length > 800 ? 6 : queue.length > 240 ? 3 : 1;
        let n = 0, delay;
        do { delay = pauseAfter(queue[n++]); } while (n < burst && n < queue.length && delay < 100);
        node.appendData(queue.splice(0, n).join(""));
        nextBeat = performance.now() + delay;
      }
      followEnd();
      if (queue.length) timer = setTimeout(tick, Math.max(0, nextBeat - performance.now()));
      settle();
    }
    return {
      get instant() { return instant; },
      get visible() { return node.data; },
      write(text) { queue = queue.concat(Array.from(text)); if (timer === null) tick(); },
      drain() { return queue.length ? new Promise(resolve => { drained = resolve; }) : Promise.resolve(); },
      reveal() {
        instant = true; clearTimeout(timer); timer = null;
        if (queue.length) tick();
      },
      finish(discard = false) {
        clearTimeout(timer); timer = null;
        if (!discard) node.appendData(queue.join(""));
        queue = []; settle();
        body.classList.remove("is-writing");
      },
    };
  }
  async function readEvents(response, onText) {
    if (!response.body) throw Error("浏览器未收到流式响应。");
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let buffer = "", data = [], finish = "";
    function event() {
      const payload = data.join("\n"); data = [];
      if (!payload) return false;
      if (payload.trim() === "[DONE]") return true;
      const packet = JSON.parse(payload);
      if (packet.error) throw Error("回信中断，请重试。");
      const choice = packet.choices?.[0];
      if (typeof choice?.delta?.content === "string") onText(choice.delta.content);
      if (choice?.finish_reason) finish = choice.finish_reason;
      return false;
    }
    function line(value) {
      if (!value) return event();
      if (value.startsWith("data:")) data.push(value.slice(5).replace(/^ /, ""));
      return false;
    }
    try {
      while (true) {
        const {done,value} = await reader.read();
        buffer += done ? decoder.decode() : decoder.decode(value, {stream:true});
        let end;
        while ((end = buffer.indexOf("\n")) >= 0) {
          const complete = line(buffer.slice(0,end).replace(/\r$/, ""));
          buffer = buffer.slice(end + 1);
          if (complete) return finish;
        }
        if (done) {
          if ((buffer && line(buffer.replace(/\r$/, ""))) || event() || finish) return finish;
          throw Error("连接提前结束，已保留收到的文字。");
        }
      }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  }
  function stop() {
    if (!current) return;
    current.controller.abort();
    current.writer.finish(true);
  }
  $("chat-stop").onclick = stop;
  $("chat-reveal").onclick = () => {
    current?.writer.reveal(); controls();
    $("chat-stop").focus({preventScroll:true});
  };
  const errorText = {
    400:"这次对话太长了，请缩短问题后再试。",
    403:"此页面暂时无法连接对话服务。",
    429:"请求过于频繁，请稍后重试。",
    502:"暂时没有收到回信，请稍后重试。",
    503:"对话服务暂未就绪，请稍后再来。",
  };
  async function send(question, row) {
    if (current) return;
    // A retry replaces the interrupted answer. A new question can refer to it.
    if (row === partialRow) history.splice(-2);
    partialRow = null;
    retryButton?.remove();
    retryButton = null;
    row.result.textContent = "正在等候回复…";
    const controller = new AbortController(), writer = inkWriter(row.body);
    current = {controller, writer, started:false};
    controls();
    $("chat-status").textContent = "问题已寄出，正在等待回信。";
    followEnd();
    let answer = "", timedOut = false, deadline;
    const armTimeout = () => {
      clearTimeout(deadline);
      deadline = setTimeout(() => { timedOut = true; stop(); }, 90000);
    };
    armTimeout();
    let complete = false;
    try {
      if (!endpoint) throw Error("本站的对话服务尚未接通。");
      // Limit transmitted context by complete turns, keeping the latest question.
      let start = history.length, size = question.length;
      while (start >= 2 && history.length - start < 20) {
        const pairSize = history[start-1].content.length + history[start-2].content.length;
        if (size + pairSize > 24000) break;
        size += pairSize; start -= 2;
      }
      const response = await fetch(endpoint, {
        method: "POST", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
        signal: controller.signal,
        headers: {"Content-Type":"application/json"},
        body: JSON.stringify({messages:[...history.slice(start), {role:"user",content:question}]}),
      });
      if (!response.ok) throw Error(errorText[response.status] || "对话服务暂不可用，请稍后重试。");
      const reason = await readEvents(response, piece => {
        if (!piece || controller.signal.aborted) return;
        if (!answer) {
          row.result.replaceChildren();
          current.started = true; controls();
          $("chat-status").textContent = "正在写回信。";
        }
        answer += piece;
        writer.write(piece);
        armTimeout();
      });
      clearTimeout(deadline);
      if (reason === "content_filter") throw Error("这条回信未能完成，请调整问题后再试。");
      if (reason === "insufficient_system_resource") throw Error("对话服务暂时繁忙，请重试。");
      if (!answer.trim()) throw Error("未收到回答，请重试。");
      await writer.drain();
      if (!controller.signal.aborted) {
        complete = true;
        if (reason === "length") row.result.textContent = "达到本次回复长度上限，可发送「继续」接着读。";
      }
    } catch (e) {
      if (!controller.signal.aborted) row.result.textContent = e instanceof TypeError ?
        "连接失败，请检查网络后重试。" : e instanceof SyntaxError ? "响应格式异常，请重试。" : e.message;
    } finally {
      clearTimeout(deadline);
      if (controller.signal.aborted) answer = writer.visible;
      writer.finish(controller.signal.aborted);
      if (answer) {
        if (!controller.signal.aborted) renderMarkdown(row.body, answer);
        history.push({role:"user",content:question}, {role:"assistant",content:answer});
        if (!complete) partialRow = row;
      }
      if (!complete) {
        if (controller.signal.aborted) row.result.textContent = timedOut ? "等待回复超时。" : "已停止生成。";
        retryButton = document.createElement("button");
        retryButton.type = "button"; retryButton.className = "chat-link"; retryButton.textContent = "重新发送";
        retryButton.onclick = () => { follow = true; send(question, row); };
        row.result.append(retryButton);
      }
      current = null;
      const restoreInput = dialog.open && document.activeElement === $("chat-stop");
      controls();
      if (restoreInput) input.focus({preventScroll:true});
      $("chat-status").textContent = complete ? "回信已写完。" : row.result.textContent;
      followEnd();
    }
  }
  controls();
})();
