(() => {
  "use strict";
  const $ = (id) => document.getElementById(id),
    list = $("notes"),
    search = $("search"),
    category = $("category"),
    reader = $("reader"),
    content = $("content"),
    scroller = $("reader-scroll");
  let notes = [],
    active = null,
    trigger = null,
    request = 0,
    pushed = false,
    closing = false,
    readingScroll = 0,
    toastTimer,
    observer;
  const cache = new Map(),
    esc = (value) =>
      String(value).replace(
        /[&<>"']/g,
        (c) =>
          ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;",
          })[c],
      );
  const reduced = () =>
    document.documentElement.dataset.motion === "off" ||
    matchMedia("(prefers-reduced-motion: reduce)").matches;
  function updateMotion(enabled) {
    enabled = enabled && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    $("rotate-scene").disabled = !enabled;
    document.documentElement.dataset.motion = enabled ? "on" : "off";
    $("motion-toggle").setAttribute("aria-pressed", String(enabled));
    $("motion-toggle").innerHTML =
      `动效 <span>${enabled ? "ON" : "OFF"}</span>`;
    document.dispatchEvent(new Event("motionchange"));
  }
  let savedMotion;
  try {
    savedMotion = localStorage.getItem("lynn-motion");
  } catch {}
  updateMotion(
    !matchMedia("(prefers-reduced-motion: reduce)").matches &&
      savedMotion !== "off",
  );
  $("motion-toggle").addEventListener("click", () => {
    const on = document.documentElement.dataset.motion === "off";
    updateMotion(on);
    try {
      localStorage.setItem("lynn-motion", on ? "on" : "off");
    } catch {}
  });
  matchMedia("(prefers-reduced-motion: reduce)").addEventListener(
    "change",
    (e) => {
      if (e.matches) updateMotion(false);
    },
  );
  function toast(message) {
    const target = reader.open ? $("reader-toast") : $("toast");
    target.textContent = message;
    target.classList.add("visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => target.classList.remove("visible"), 2500);
  }
  const bookplates = new Map([
    ["前端实验", "frontend"], ["学习方法", "learning"], ["设计观察", "design"],
  ]);
  function coverArt(theme) {
    if (theme) return `<img class="bookplate" width="512" height="512" src="assets/materials/bookplate-${theme}.webp" alt="">`;
    return '<svg viewBox="0 0 160 140" fill="none" stroke="#252823" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m40 32 74-10 15 79-74 10z" fill="#f9f5e8"/><path d="m40 32-8 7 15 79 8-7M47 65l19-3m-17 13 44-6m-42 17 53-8"/><path d="m77 35 34-5 5 28-34 5z" fill="#edc84e"/><path d="m105 88 13-2 14 22-12 2z" fill="#2e43ae"/></svg>';
  }
  let archiveReady = false;
  let searchText = new Map();
  let searchState = "idle";
  let pageTurn;
  const compactReader = matchMedia("(max-width: 760px)");
  compactReader.addEventListener("change", () => {
    if (reader.open) $("toc-details").open = !compactReader.matches;
  });
  const status = $("archive-status");
  const bookmarkButton = $("bookmark-note");
  const bookmarks = new Map();
  const bookmarkPrefix = "lynn:bookmark:v1:";
  function bookmarkFor(path) {
    if (!bookmarks.has(path)) {
      let saved;
      try { saved = JSON.parse(localStorage.getItem(bookmarkPrefix + path)); } catch {}
      bookmarks.set(path, Number.isFinite(saved?.ratio) ? saved : null);
    }
    return bookmarks.get(path);
  }
  function syncBookmarkButton() {
    const pinned = Boolean(active && bookmarkFor(active.path));
    bookmarkButton.setAttribute("aria-pressed", String(pinned));
    bookmarkButton.textContent = pinned ? "取下书签" : "夹上书签";
    bookmarkButton.title = pinned ? "移除这篇手记的阅读位置" : "记住当前阅读位置";
  }

  // Use the same visible text for the shelf snippet and the reader's landing
  // point. Inline Markdown can split a single word across multiple text nodes.
  function textBlocks(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const blocks = [];
    let last;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.parentElement?.closest("button, [hidden], style, script")) continue;
      const block = node.parentElement?.closest("p, li, h1, h2, h3, h4, h5, h6, pre, td, th, dt, dd, figcaption, blockquote, div") || root;
      if (last?.element !== block) {
        last = {element: block, text: "", nodes: []};
        blocks.push(last);
      }
      last.nodes.push(node);
      last.text += node.data;
    }
    return blocks.filter(block => block.text.trim());
  }
  function articleHTML(md) {
    return DOMPurify.sanitize(marked.parse(md), {
      FORBID_TAGS: ["style", "form", "iframe"], FORBID_ATTR: ["style"],
    });
  }
  function queryPattern(value) {
    const terms = value.trim().split(/\s+/).map(term => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    return value.trim() ? new RegExp(terms.join("\\s+"), "giu") : null;
  }
  function markedLabel(label, pattern) {
    if (!pattern) return esc(label);
    let html = "", end = 0;
    for (const hit of label.matchAll(pattern)) {
      html += esc(label.slice(end, hit.index)) + '<mark class="ink-hit">' + esc(hit[0]) + '</mark>';
      end = hit.index + hit[0].length;
    }
    return html + esc(label.slice(end));
  }
  function excerptFor(note, pattern) {
    if (!pattern) return note.excerpt;
    const line = searchText.get(note.path)?.find(text => text.trim() !== note.title && text.search(pattern) >= 0);
    if (!line) return note.excerpt;
    const hit = line.matchAll(pattern).next().value;
    const start = Math.max(0, hit.index - 10);
    const end = hit.index + hit[0].length + 34;
    return (start ? "…" : "") + line.slice(start, end).trim() + (end < line.length ? "…" : "");
  }

  async function fetchIndex(path) {
    const response = await fetch(path, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw Error("无法读取索引");
    const rows = await response.json();
    if (!Array.isArray(rows)) throw Error("索引格式无效");
    return rows;
  }

  async function loadSearch() {
    searchState = "loading";
    try {
      const rows = await fetchIndex("archive-search.json");
      const template = document.createElement("template");
      const index = new Map();
      let sliceStart = performance.now();
      for (const row of rows) {
        template.innerHTML = articleHTML(row.text);
        index.set(row.path, textBlocks(template.content).map(block => block.text));
        if (performance.now() - sliceStart > 12) {
          await new Promise(resolve => setTimeout(resolve, 0));
          sliceStart = performance.now();
        }
      }
      searchText = index;
      searchState = "ready";
    } catch {
      searchState = "error";
    }
    render();
  }

  function card(n, pattern) {
    const theme = bookplates.get(n.category.split(" / ")[0]);
    const pinned = Boolean(bookmarkFor(n.path));
    return `<li><button class="note" type="button" data-path="${esc(n.path)}">
      <span class="note-cover" data-theme="${theme || "plain"}" aria-hidden="true">${coverArt(theme)}${pinned ? '<i class="card-ribbon"></i>' : ""}</span>
      <span class="note-body"><span class="note-title">${markedLabel(n.title, pattern)}</span>
      <span class="note-excerpt">${markedLabel(excerptFor(n, pattern), pattern)}</span>
      <span class="note-bottom"><span class="note-category">${markedLabel(n.category, pattern)}</span>
      ${pinned ? '<span class="sr-only">已夹书签</span>' : ""}
      <span>约 ${n.minutes} 分钟${n.sample ? " · 示例" : ""}</span></span></span>
    </button></li>`;
  }

  function render() {
    if (!archiveReady) return;
    const query = search.value.trim(), pattern = queryPattern(query);
    if (query && searchState === "idle") loadSearch();
    const visible = notes.filter(note =>
      (!category.value || note.category === category.value) &&
      (!pattern || [note.title, note.category, note.excerpt].some(text => text.search(pattern) >= 0) ||
        searchText.get(note.path)?.some(text => text.search(pattern) >= 0)));
    const focusedPath = document.activeElement?.closest("#notes [data-path]")?.dataset.path;
    list.innerHTML = visible.map(note => card(note, pattern)).join("");
    if (focusedPath) list.querySelector(`[data-path="${CSS.escape(focusedPath)}"]`)?.focus({preventScroll:true});
    $("count").textContent = `${visible.length} / ${notes.length} 篇手记`;
    $("archive-total").textContent = `${notes.length} 篇记录`;
    if (!notes.length) status.textContent = "书架上还没有手记。将 Markdown 文件上传到 notes/ 后，即会在这里出现。";
    else if (query && searchState === "loading") status.textContent = "正在检索全文…";
    else if (query && searchState === "error") status.innerHTML = '全文暂时无法检索，当前显示标题与摘要匹配项。 <button id="retry-search">重试全文搜索</button>';
    else if (!visible.length) status.innerHTML = '没有符合条件的手记。 <button id="reset-search">清除搜索与分类</button>';
    else status.replaceChildren();
  }
  async function fetchNote(note, retry = false) {
    if (retry) cache.delete(note.path);
    if (!cache.has(note.path)) {
      const promise = fetch(note.url, { signal: AbortSignal.timeout(15000) })
        .then((r) => {
          if (!r.ok) throw Error(`读取失败（${r.status}）`);
          return r.text();
        })
        .catch((e) => {
          cache.delete(note.path);
          throw e;
        });
      cache.set(note.path, promise);
    }
    return cache.get(note.path);
  }
  function syncProgress() {
    const max = scroller.scrollHeight - scroller.clientHeight,
      ratio = max > 0 ? scroller.scrollTop / max : 0;
    document.querySelector(".reader-progress span").style.transform =
      `scaleX(${ratio})`;
    document
      .querySelector(".reader-progress")
      .setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
  }
  function markArticle(pattern, title) {
    let first, firstBody;
    for (const block of textBlocks(content)) {
      const hits = [...block.text.matchAll(pattern)];
      if (!hits.length) continue;
      let offset = 0, cursor = 0;
      for (const node of block.nodes) {
        const text = node.data, limit = offset + text.length;
        const fragment = document.createDocumentFragment();
        let used = 0;
        while (cursor < hits.length && hits[cursor].index < limit) {
          const hit = hits[cursor], end = hit.index + hit[0].length;
          const from = Math.max(0, hit.index - offset), to = Math.min(text.length, end - offset);
          fragment.append(text.slice(used, from));
          const mark = document.createElement("mark");
          mark.className = "ink-hit";
          mark.textContent = text.slice(from, to);
          fragment.append(mark);
          first ||= mark;
          if (block.text.trim() !== title) firstBody ||= mark;
          used = to;
          if (end > limit) break;
          cursor++;
        }
        if (used) {
          fragment.append(text.slice(used));
          node.replaceWith(fragment);
        }
        offset = limit;
      }
    }
    return firstBody || first;
  }
  // Layout offsets stay stable while the opening sheet is scaled/rotated.
  function readerTop(element) {
    let top = 0;
    for (let el = element; el && el !== scroller; el = el.offsetParent) top += el.offsetTop;
    return top;
  }
  function bookmarkPosition() {
    const y = scroller.scrollTop, max = scroller.scrollHeight - scroller.clientHeight;
    const ratio = max > 0 ? y / max : 0;
    const blocks = [...content.children];
    const index = blocks.findLastIndex(el => readerTop(el) <= y + 1);
    if (index < 0 || y >= readerTop(content) + content.offsetHeight || ratio >= .999) return {ratio};
    const el = blocks[index];
    return {ratio, index, text: el.textContent.trim().slice(0, 120),
      fraction: (y - readerTop(el)) / Math.max(1, el.offsetHeight)};
  }
  function restoreBookmark(saved) {
    let top = saved.ratio * (scroller.scrollHeight - scroller.clientHeight);
    if (Number.isInteger(saved.index) && Number.isFinite(saved.fraction)) {
      const blocks = [...content.children];
      let el = blocks[saved.index];
      const matches = block => block?.textContent.trim().slice(0, 120) === saved.text;
      if (!matches(el)) el = blocks.find(matches);
      if (el) top = readerTop(el) + el.offsetHeight * saved.fraction;
    }
    scroller.scrollTo({top, behavior: "instant"});
  }
  bookmarkButton.addEventListener("click", () => {
    if (!active || bookmarkButton.disabled) return;
    const path = active.path, key = bookmarkPrefix + path;
    const saved = bookmarkFor(path) ? null : bookmarkPosition();
    bookmarks.set(path, saved);
    let message = saved ? "已夹好书签，下次从这里继续。" : "已取下书签。";
    try {
      if (saved) localStorage.setItem(key, JSON.stringify(saved));
      else localStorage.removeItem(key);
    } catch {
      message = "浏览器存储不可用，本次更改仅在当前页面有效。";
    }
    syncBookmarkButton();
    render();
    toast(message);
  });
  window.addEventListener("storage", event => {
    if (event.key !== null && !event.key.startsWith(bookmarkPrefix)) return;
    bookmarks.clear();
    syncBookmarkButton();
    render();
  });
  async function show(note, source = null, query = "") {
    if (closing) return;
    const id = ++request;
    active = note;
    bookmarkButton.disabled = true;
    syncBookmarkButton();
    trigger = source || trigger;
    pageTurn?.skipTransition();
    const alreadyOpen = reader.open;
    content.setAttribute("aria-busy", "true");
    function setHeading() {
      $("reader-title").textContent = note.title;
      $("reader-category").textContent = note.category;
      $("raw-note").href = note.url;
      document.title = `${note.title} — Lynn`;
    }
    $("reading-time").textContent = "正在翻开手记…";
    if (!alreadyOpen) {
      setHeading();
      content.textContent = "正在读取正文…";
      $("toc").replaceChildren();
      $("toc-details").open = !compactReader.matches;
      readingScroll = scrollY;
      const from = source?.getBoundingClientRect();
      reader.showModal();
      document.body.classList.add("reading");
      $("close-reader").focus({ preventScroll: true });
      if (!reduced()) {
        const to = reader.getBoundingClientRect();
        reader.animate(
          [
            {
              opacity: 0,
              transform: from
                ? `translate(${from.x + from.width / 2 - to.x - to.width / 2}px,${from.y + from.height / 2 - to.y - to.height / 2}px) scale(.25) rotate(-5deg)`
                : "translateY(45px) scale(.94) rotate(-2deg)",
            },
            { opacity: 1, transform: "none" },
          ],
          { duration: 460, easing: "cubic-bezier(.16,1,.3,1)" },
        );
      }
    }
    try {
      const md = await fetchNote(note);
      if (id !== request || !reader.open) return;
      const html = articleHTML(md);
      const replaceArticle = () => {
        if (id !== request || !reader.open) return;
        setHeading();
        $("reading-time").textContent = `约 ${note.minutes} 分钟阅读`;
        $("toc").replaceChildren();
        observer?.disconnect();
        content.innerHTML = html;
        scroller.scrollTo({top: 0, behavior: "instant"});
        if (alreadyOpen) content.focus({preventScroll:true});
      };
      if (alreadyOpen && document.startViewTransition && !reduced()) {
        document.documentElement.classList.add("turning-article");
        const turn = document.startViewTransition(replaceArticle);
        pageTurn = turn;
        turn.finished.finally(() => {
          if (pageTurn === turn) {
            pageTurn = null;
            document.documentElement.classList.remove("turning-article");
          }
        }).catch(() => {});
        await turn.updateCallbackDone;
      } else replaceArticle();
      if (id !== request || !reader.open) return;
      const ids = new Set();
      content.querySelectorAll("h1,h2,h3").forEach((h, i) => {
        let slug =
          h.textContent
            .trim()
            .toLowerCase()
            .replace(/[^\p{L}\p{N}\s-]/gu, "")
            .replace(/\s+/g, "-") || `section-${i}`;
        while (ids.has(slug)) slug += "-";
        ids.add(slug);
        h.id = slug;
        if (h.tagName === "H1") return;
        const a = document.createElement("a");
        a.href = `#${encodeURIComponent(slug)}`;
        a.textContent = h.textContent;
        if (h.tagName === "H3") a.className = "subheading";
        a.addEventListener("click", (e) => {
          e.preventDefault();
          h.scrollIntoView({
            behavior: reduced() ? "instant" : "smooth",
            block: "start",
          });
        });
        $("toc").append(a);
      });
      content.querySelectorAll("a[href],img[src]").forEach((el) => {
        const attr = el.tagName === "A" ? "href" : "src",
          value = el.getAttribute(attr);
        if (!value) return;
        if (value.startsWith("#") && attr === "href") {
          el.addEventListener("click", (e) => {
            let target;
            try {
              target = document.getElementById(
                decodeURIComponent(value.slice(1)),
              );
            } catch {}
            if (target && content.contains(target)) {
              e.preventDefault();
              target.scrollIntoView({
                behavior: reduced() ? "instant" : "smooth",
              });
            }
          });
          return;
        }
        try {
          const url = new URL(value, note.url);
          if (!["https:", "http:", "mailto:"].includes(url.protocol)) {
            el.removeAttribute(attr);
            return;
          }
          el.setAttribute(attr, url.href);
          if (attr === "href") {
            const linked = notes.find(
              (n) =>
                new URL(n.url).pathname === url.pathname &&
                url.origin === location.origin,
            );
            if (linked)
              el.addEventListener("click", (e) => {
                e.preventDefault();
                navigate(linked);
              });
            else {
              el.target = "_blank";
              el.rel = "noopener noreferrer";
            }
          } else el.loading = "lazy";
        } catch {
          el.removeAttribute(attr);
        }
      });
      content.querySelectorAll("pre").forEach((pre) => {
        const button = document.createElement("button");
        button.className = "copy-code";
        button.type = "button";
        button.textContent = "复制代码";
        button.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(
              pre.querySelector("code")?.textContent || "",
            );
            button.textContent = "已复制";
            setTimeout(() => (button.textContent = "复制代码"), 1600);
          } catch {
            toast("无法访问剪贴板，请选中代码手动复制。");
          }
        });
        pre.append(button);
      });
      observer = new IntersectionObserver(
        (entries) => {
          const entry = entries.find((x) => x.isIntersecting);
          if (!entry) return;
          Array.from($("toc").children).forEach((a) =>
            a.classList.toggle(
              "active",
              a.hash === `#${encodeURIComponent(entry.target.id)}`,
            ),
          );
        },
        { root: scroller, rootMargin: "0px 0px -65% 0px", threshold: 0 },
      );
      content.querySelectorAll("h2,h3").forEach((h) => observer.observe(h));
      $("toc-details").hidden = !$("toc").childElementCount;
      content.setAttribute("aria-busy", "false");
      const pattern = queryPattern(query);
      const hit = pattern && markArticle(pattern, note.title);
      const saved = bookmarkFor(note.path);
      if (hit) {
        scroller.scrollTo({top: readerTop(hit) - scroller.clientHeight * .22, behavior: "instant"});
      } else if (saved) restoreBookmark(saved);
      bookmarkButton.disabled = false;
      requestAnimationFrame(syncProgress);
    } catch (error) {
      if (id !== request || !reader.open) return;
      setHeading();
      observer?.disconnect();
      $("toc").replaceChildren();
      $("toc-details").hidden = true;
      content.setAttribute("aria-busy", "false");
      scroller.scrollTo({top: 0, behavior: "instant"});
      $("reading-time").textContent = "暂时无法打开";
      content.replaceChildren();
      const p = document.createElement("p");
      p.textContent = `${error.message}，请重试。`;
      const b = document.createElement("button");
      b.className = "text-button";
      b.textContent = "重新加载";
      b.onclick = () => {
        cache.delete(note.path);
        show(note, source, query);
      };
      content.append(p, b);
    }
  }
  function navigate(note, source, query = "") {
    if (reader.open) {
      history.replaceState(
        history.state,
        "",
        `#note=${encodeURIComponent(note.path)}`,
      );
    } else {
      history.pushState(
        { lynnNote: true },
        "",
        `#note=${encodeURIComponent(note.path)}`,
      );
      pushed = true;
    }
    show(note, source, query);
  }
  async function hide() {
    if (!reader.open || closing) return;
    closing = true;
    pageTurn?.skipTransition();
    ++request;
    active = null;
    observer?.disconnect();
    if (!reduced())
      await reader
        .animate(
          [
            { opacity: 1, transform: "none" },
            {
              opacity: 0,
              transform: "translateY(30px) scale(.97) rotate(1deg)",
            },
          ],
          { duration: 180, easing: "ease-in" },
        )
        .finished.catch(() => {});
    reader.close();
    document.body.classList.remove("reading");
    closing = false;
    document.title = "Lynn — 好奇心手记";
    const origin = trigger?.isConnected ? trigger : list.querySelector(`[data-path="${CSS.escape(trigger?.dataset.path || "")}"]`);
    (origin || search).focus({ preventScroll: true });
    // The scene nav returns to normal flow in its dialog mutation observer.
    // Restore after that change so positions near the foot of the shelf fit.
    queueMicrotask(() => {
      if (!reader.open && (!document.body.classList.contains('theatre-ready') || document.body.dataset.scene === 'notes')) {
        scrollTo({ top: readingScroll, behavior: 'instant' });
      }
    });
  }
  function route() {
    if (!archiveReady) return;
    if (location.hash.startsWith("#note=")) {
      let path;
      try {
        path = decodeURIComponent(location.hash.slice(6));
      } catch {}
      const note = notes.find((n) => n.path === path);
      if (note) {
        show(note);
        return;
      }
      toast("这篇手记已移动或不存在。");
      history.replaceState(null, "", "#archive");
    }
    hide();
  }
  function close() {
    if (pushed && history.state?.lynnNote) {
      history.back();
    } else {
      history.replaceState(null, "", "#archive");
      hide();
    }
  }
  list.addEventListener("click", (e) => {
    const b = e.target.closest("[data-path]");
    if (b) {
      const n = notes.find((n) => n.path === b.dataset.path);
      if (n) navigate(n, b, search.value);
    }
  });
  status.addEventListener("click", (e) => {
    if (e.target.id === "retry-index") load();
    if (e.target.id === "retry-search") { searchState = "idle"; search.focus(); render(); }
    if (e.target.id === "reset-search") {
      search.value = "";
      category.value = "";
      render();
      if (document.body.classList.contains("theatre-ready")) {
        document.dispatchEvent(new Event("show-notes-search"));
      } else search.focus();
    }
  });
  $("close-reader").onclick = close;
  $("close-bottom").onclick = close;
  reader.addEventListener("cancel", (e) => {
    e.preventDefault();
    close();
  });
  reader.addEventListener("click", (e) => {
    if (e.target === reader) {
      const r = reader.getBoundingClientRect();
      if (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      )
        close();
    }
  });
  $("share-note").onclick = async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      toast("手记链接已复制。");
    } catch {
      toast("请从浏览器地址栏复制手记链接。");
    }
  };
  scroller.addEventListener("scroll", syncProgress, { passive: true });
  window.addEventListener("hashchange", route);
  search.addEventListener("input", render);
  category.addEventListener("change", render);
  document.addEventListener("keydown", (e) => {
    if (
      e.key === "/" &&
      !reader.open &&
      !document.getElementById("entrance")?.open &&
      !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) &&
      !document.activeElement.isContentEditable
    ) {
      e.preventDefault();
      if (document.body.classList.contains("theatre-ready")) {
        document.dispatchEvent(new Event("show-notes-search"));
      } else search.focus();
    }
  });
  async function load() {
    list.setAttribute("aria-busy", "true");
    status.textContent = "";
    $("count").textContent = "正在整理书架…";
    const placeholder = setTimeout(() => {
      list.innerHTML = '<li class="paper-placeholder" aria-hidden="true"></li>'.repeat(3);
    }, 220);
    try {
      const rows = await fetchIndex("archive-index.json");
      notes = rows.map(row => ({ ...row, url: new URL(row.path, location.href).href }))
        .sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
      archiveReady = true;
      category.innerHTML = '<option value="">全部主题</option>';
      [...new Set(notes.map((n) => n.category))].sort().forEach((name) => {
        const o = document.createElement("option");
        o.value = o.textContent = name;
        category.append(o);
      });
      render();
      route();
    } catch {
      list.replaceChildren();
      status.innerHTML = '书架暂时无法打开。 <button id="retry-index">重新加载书架</button>';
      $("count").textContent = "";
    } finally {
      clearTimeout(placeholder);
      list.setAttribute("aria-busy", "false");
    }
  }
  load();
})();
