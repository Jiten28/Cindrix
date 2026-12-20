(function () {
  // ---------- icons ----------

  function icon(name) {
    return `<svg class="ico" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  }

  // ---------- splash reveal ----------
  // A circle with a wobbly edge that grows out of a point until it covers the
  // screen. Used for the theme switch and for opening voice mode.

  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

  function splashFrames(cx, cy, steps = 24, points = 140) {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const far = Math.hypot(Math.max(cx, w - cx), Math.max(cy, h - cy));
    const maxR = far * 1.3;
    const seed = [Math.random() * 6.28, Math.random() * 6.28, Math.random() * 6.28];
    const frames = [];
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const r = maxR * Math.pow(t, 1.25);
      const wobble = 0.16 * (1 - t * 0.5);
      const pts = [];
      for (let k = 0; k < points; k++) {
        const a = (k / points) * Math.PI * 2;
        const n = Math.sin(a * 3 + seed[0] + t * 5) * 0.5
          + Math.sin(a * 5 + seed[1] - t * 4) * 0.32
          + Math.sin(a * 11 + seed[2] + t * 7) * 0.18;
        const rr = Math.max(0, r * (1 + n * wobble));
        pts.push(`${(cx + Math.cos(a) * rr).toFixed(1)}px ${(cy + Math.sin(a) * rr).toFixed(1)}px`);
      }
      frames.push({ clipPath: `polygon(${pts.join(",")})` });
    }
    return frames;
  }

  function originOf(el) {
    if (!el || !el.getBoundingClientRect) return { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }

  function splashReveal(el, originEl, duration = 800, pseudoElement) {
    if (reduceMotion || !el.animate) return null;
    const { x, y } = originOf(originEl);
    const opts = { duration, easing: "cubic-bezier(.4,.1,.3,1)" };
    if (pseudoElement) opts.pseudoElement = pseudoElement;
    return el.animate(splashFrames(x, y), opts);
  }

  // ---------- theme (light/dark) ----------

  const THEME_KEY = "cindrix-theme";
  const themeToggleBtn = document.getElementById("themeToggleBtn");

  function currentTheme() {
    return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
  }

  function updateThemeToggleUI(theme) {
    if (!themeToggleBtn) return;
    const next = theme === "light" ? "dark" : "light";
    const key = next === "light" ? "topbar.switchToLight" : "topbar.switchToDark";
    const fallback = next === "light" ? "Switch to light theme" : "Switch to dark theme";
    const label = window.CindrixI18n ? window.CindrixI18n.t(key, fallback) : fallback;
    themeToggleBtn.innerHTML = icon(theme === "light" ? "moon" : "sun");
    themeToggleBtn.setAttribute("aria-label", label);
    themeToggleBtn.title = label;
    themeToggleBtn.setAttribute("data-i18n-aria-label", key);
    themeToggleBtn.setAttribute("data-i18n-title", key);
  }

  function setTheme(theme, persist) {
    document.documentElement.setAttribute("data-theme", theme);
    if (persist) {
      try { localStorage.setItem(THEME_KEY, theme); } catch (err) { /* private mode etc. */ }
    }
    updateThemeToggleUI(theme);
    const hl = document.getElementById("hljsTheme");
    if (hl) hl.href = `https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/styles/github${theme === "light" ? "" : "-dark"}.min.css`;
    window.dispatchEvent(new CustomEvent("cindrix:themechange", { detail: { theme } }));
  }

  updateThemeToggleUI(currentTheme());
  if (themeToggleBtn) {
    themeToggleBtn.addEventListener("click", () => switchTheme(currentTheme() === "light" ? "dark" : "light", themeToggleBtn));
  }

  let themeSwitching = false;
  function switchTheme(next, originEl) {
    if (themeSwitching) return;
    if (reduceMotion) { setTheme(next, true); return; }
    themeSwitching = true;
    const done = () => { themeSwitching = false; };
    if (document.startViewTransition) {
      const vt = document.startViewTransition(() => setTheme(next, true));
      vt.ready.then(() => splashReveal(document.documentElement, originEl, 1200, "::view-transition-new(root)")).catch(() => {});
      vt.finished.finally(done);
      return;
    }
    // Browsers without view transitions: paint the new background in a
    // splash layer, then swap the theme underneath and fade the layer out.
    const layer = document.createElement("div");
    layer.className = "theme-splash";
    layer.style.background = next === "light" ? "#F6F4EF" : "#0E0D0B";
    document.body.appendChild(layer);
    const anim = splashReveal(layer, originEl, 1100);
    const finish = () => {
      setTheme(next, true);
      const fade = layer.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260 });
      fade.onfinish = () => { layer.remove(); done(); };
    };
    if (anim) anim.onfinish = finish; else finish();
  }

  // Two independent orb instances — landing orb (in-flow, unchanged from
  // Phase 2) and the docked chat orb (fixed, right-center). See
  // particle-sphere.js's factory refactor comment for why these are separate
  // instances rather than one canvas moved between layouts.
  const landingSphere = window.createCindrixSphere("sphere", "sphereState", { assemble: true });
  const chatSphere = window.createCindrixSphere("sphereChat", "sphereStateChat");
  // Chat orb isn't shown until a conversation starts — no sense ticking its
  // 220-particle transform every frame before then. See activateChatView()/
  // resetToLanding() for where this flips as the view changes.
  chatSphere.setPaused(true);

  let conversationStarted = false;
  let voiceModeOpen = false;
  function activeSphere() {
    if (voiceModeOpen) return voiceOrb;
    return conversationStarted ? chatSphere : landingSphere;
  }
  function activeStateLabelEl() {
    if (voiceModeOpen) return document.getElementById("vmHint");
    if (conversationStarted && window.innerWidth < 1280) return null;
    return document.getElementById(conversationStarted ? "sphereStateChat" : "sphereState");
  }

  // A plain "click" listener on the overlay closes it even when the click
  // was actually the *end* of a text-selection drag that started inside the
  // modal card and drifted onto the backdrop before mouseup — the click
  // event's target is wherever the mouse released, not where it started.
  // This tracks mousedown and click separately and only closes when BOTH
  // happened directly on the backdrop, so selecting text never closes it.
  function wireOverlayClose(overlay) {
    let mousedownOnBackdrop = false;
    overlay.addEventListener("mousedown", (e) => {
      mousedownOnBackdrop = e.target === overlay;
    });
    overlay.addEventListener("click", (e) => {
      if (mousedownOnBackdrop && e.target === overlay) {
        overlay.hidden = true;
      }
      mousedownOnBackdrop = false;
    });
  }

  const landing = document.getElementById("landing");
  const chatSection = document.getElementById("chat");
  const messagesEl = document.getElementById("messages");
  const composerForm = document.getElementById("composerForm");
  const composerInput = document.getElementById("composerInput");
  const micBtn = document.getElementById("micBtn");
  const sidebar = document.getElementById("sidebar");
  const sidebarToggle = document.getElementById("sidebarToggle");
  const sidebarBackdrop = document.getElementById("sidebarBackdrop");
  const newChatBtn = document.getElementById("newChatBtn");
  const chatList = document.getElementById("chatList");
  const appRoot = document.querySelector(".app");

  let currentTitle = null;
  let currentConversationId = null;
  let currentModelId = null;
  let currentUser = null; // null = guest (not logged in)
  let lastUserText = null; // for regenerate

  // ---------- tiny markdown renderer ----------
  // Supports: ```code fences``` (+ hljs highlighting), `inline code`,
  // **bold**, *italic*, ![images](url), tables, headings, horizontal rules,
  // and - / 1. lists. Hand-rolled instead of a library — Gemini's output
  // only ever needs this subset, and escaping HTML first keeps it safe even
  // though the content is model-generated, not directly user-controllable.

  // Also used for every user-controlled value this file interpolates into
  // innerHTML (display names, emails, attribute values) — quotes included,
  // so it's safe inside an attribute as well as in text.
  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function renderMarkdown(raw) {
    const escaped = escapeHtml(raw);
    const blocks = escaped.split(/```(\w*)\n?([\s\S]*?)```/g);
    // split() with capture groups interleaves: [text, lang, code, text, lang, code, ...]
    let html = "";
    for (let i = 0; i < blocks.length; i += 3) {
      const text = blocks[i] || "";
      html += formatBlockText(text);
      if (blocks[i + 2] !== undefined) {
        const code = blocks[i + 2];
        const lang = blocks[i + 1] || "";
        const langClass = lang ? ` class="language-${lang}"` : "";
        html += `<pre><code${langClass}>${code}</code></pre>`;
      }
    }
    return html;
  }

  function formatInline(text) {
    return text
      .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img src="$2" alt="$1">')
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^*]+)\*/g, "<em>$1</em>");
  }

  function isTableRow(line) {
    const t = line.trim();
    return t.startsWith("|") && t.endsWith("|") && t.length > 1;
  }
  function isSeparatorRow(line) {
    const t = line.trim();
    return /^\|?[\s:|-]+\|[\s:|-]*\|?$/.test(t) && t.includes("-");
  }
  function splitRow(line) {
    return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
  }

  function formatBlockText(text) {
    const lines = text.split("\n");
    let html = "";
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];

      // table: header row + separator row + body rows
      if (isTableRow(line) && lines[i + 1] !== undefined && isSeparatorRow(lines[i + 1])) {
        const header = splitRow(line);
        i += 2;
        const rows = [];
        while (i < lines.length && isTableRow(lines[i])) {
          rows.push(splitRow(lines[i]));
          i++;
        }
        html += "<table><thead><tr>" +
          header.map((c) => `<th>${formatInline(c)}</th>`).join("") +
          "</tr></thead><tbody>" +
          rows.map((r) => "<tr>" + r.map((c) => `<td>${formatInline(c)}</td>`).join("") + "</tr>").join("") +
          "</tbody></table>";
        continue;
      }

      // heading
      const headingMatch = line.match(/^\s{0,3}(#{1,6})\s+(.*)$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        html += `<h${level}>${formatInline(headingMatch[2])}</h${level}>`;
        i++;
        continue;
      }

      // horizontal rule (--- or *** or ___ alone on a line)
      if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
        html += "<hr>";
        i++;
        continue;
      }

      // unordered list
      if (/^\s*[-*]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^\s*[-*]\s+/, ""));
          i++;
        }
        html += "<ul>" + items.map((it) => `<li>${formatInline(it)}</li>`).join("") + "</ul>";
        continue;
      }

      // ordered list
      if (/^\s*\d+\.\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^\s*\d+\.\s+/, ""));
          i++;
        }
        html += "<ol>" + items.map((it) => `<li>${formatInline(it)}</li>`).join("") + "</ol>";
        continue;
      }

      // plain line
      html += formatInline(line);
      if (i < lines.length - 1) html += "<br>";
      i++;
    }
    return html;
  }

  function highlightCodeBlocks(container) {
    if (window.hljs) {
      container.querySelectorAll("pre code").forEach((block) => {
        window.hljs.highlightElement(block);
      });
    }
  }

  // ---------- view transitions ----------

  let landingHideTimer = null;

  function activateChatView() {
    if (conversationStarted) return;
    conversationStarted = true;
    landing.classList.add("landing-exit");
    chatSection.hidden = false;
    appRoot.classList.add("chat-active");
    landingHideTimer = setTimeout(() => {
      landingHideTimer = null;
      landing.hidden = true;
      // Only one orb is ever visible at a time (landing vs. docked chat) —
      // pausing the hidden one's per-particle tick (220 points, every
      // frame) is a real, previously-unused saving, especially on mobile
      // GPUs. Paused after the crossfade finishes, not immediately, so the
      // outgoing orb doesn't visibly freeze mid-transition.
      landingSphere.setPaused(true);
    }, 520);
    // hand off orb state from landing to the docked chat orb
    chatSphere.setState(landingSphere.getState());
    chatSphere.setPaused(false);
  }

  function resetToLanding() {
    conversationStarted = false;
    // The crossfade's pending "hide the landing section" timer would
    // otherwise still fire after we've just shown it again, blanking both
    // sections at once.
    if (landingHideTimer) {
      clearTimeout(landingHideTimer);
      landingHideTimer = null;
    }
    landing.hidden = false;
    landing.classList.remove("landing-exit");
    chatSection.hidden = true;
    appRoot.classList.remove("chat-active");
    messagesEl.innerHTML = "";
    landingSphere.setState("idle");
    chatSphere.setState("idle");
    landingSphere.setPaused(false);
    chatSphere.setPaused(true);
    currentTitle = null;
    currentConversationId = null;
    lastUserText = null;
    hideAttachmentChip();
    closeAttachMenu();
    fetch("/api/attachment", { method: "DELETE" }).catch(() => {});
    renderSidebarActive();
  }

  // ---------- sidebar ----------
  // Below 860px the sidebar switches to an overlay drawer (see the
  // matching CSS media query) — closed by default there, with a tap-to-
  // close backdrop and auto-close after picking something inside it.
  // Desktop keeps the plain collapse/expand toggle it already had.

  const MOBILE_BREAKPOINT = 860;
  function isMobileViewport() {
    return window.innerWidth <= MOBILE_BREAKPOINT;
  }

  function openSidebarDrawer() {
    sidebar.classList.remove("collapsed");
    if (isMobileViewport()) sidebarBackdrop.hidden = false;
  }

  function closeSidebarDrawer() {
    sidebar.classList.add("collapsed");
    sidebarBackdrop.hidden = true;
  }

  sidebarToggle.addEventListener("click", () => {
    if (sidebar.classList.contains("collapsed")) {
      openSidebarDrawer();
    } else {
      closeSidebarDrawer();
    }
  });

  sidebarBackdrop.addEventListener("click", closeSidebarDrawer);

  // Delegated so every current and future nav item (new chat, a
  // conversation in the list, Explore items, the footer buttons) gets
  // this without a separate listener each — only acts on mobile, and
  // never on the toggle button itself (it already manages its own state).
  sidebar.addEventListener("click", (e) => {
    if (!isMobileViewport()) return;
    if (sidebarToggle.contains(e.target)) return;
    if (e.target.closest('button, li[data-action], .chat-list li:not(.chat-list-empty)')) {
      closeSidebarDrawer();
    }
  });

  function applyResponsiveSidebarDefault() {
    if (isMobileViewport()) {
      closeSidebarDrawer();
    } else {
      sidebar.classList.remove("collapsed");
      sidebarBackdrop.hidden = true;
    }
  }
  applyResponsiveSidebarDefault();

  // Only react to genuinely crossing the breakpoint (rotating a phone/
  // tablet, resizing across it) — not every resize tick within the same
  // side of it, which would otherwise stomp on a desktop user's manual
  // collapse/expand choice every time their window resizes slightly.
  let wasMobileViewport = isMobileViewport();
  window.addEventListener("resize", () => {
    const nowMobile = isMobileViewport();
    if (nowMobile !== wasMobileViewport) {
      wasMobileViewport = nowMobile;
      applyResponsiveSidebarDefault();
    }
  });

  newChatBtn.addEventListener("click", resetToLanding);

  async function refreshConversationList() {
    try {
      const res = await fetch("/api/conversations");
      const list = res.ok ? await res.json() : null;
      // Guard the shape before clearing — a non-array body (error payload)
      // used to fall through and render "No conversations yet".
      if (!Array.isArray(list)) {
        chatList.innerHTML = '<li class="chat-list-empty">Couldn\'t load conversations.</li>';
        return;
      }
      chatList.innerHTML = "";
      if (!list.length) {
        chatList.innerHTML = `<li class="chat-list-empty" data-i18n="chatList.empty">${window.CindrixI18n.t("chatList.empty", "No conversations yet")}</li>`;
        return;
      }
      list.forEach((conv) => {
        const li = document.createElement("li");
        li.dataset.id = conv.id;

        const label = document.createElement("span");
        label.className = "chat-list-title";
        label.textContent = conv.title;
        li.appendChild(label);

        const del = document.createElement("button");
        del.type = "button";
        del.className = "chat-list-delete";
        del.innerHTML = icon("trash");
        del.title = "Delete conversation";
        del.setAttribute("aria-label", `Delete conversation: ${conv.title}`);
        del.addEventListener("click", (e) => {
          // Without this the row's own click handler also fires and opens the
          // conversation the user is trying to delete.
          e.stopPropagation();
          deleteConversation(conv.id, conv.title);
        });
        li.appendChild(del);

        li.tabIndex = 0;
        li.setAttribute("role", "button");
        li.addEventListener("click", () => loadConversationIntoView(conv.id));
        li.addEventListener("keydown", (e) => {
          if ((e.key === "Enter" || e.key === " ") && e.target === li) {
            e.preventDefault();
            loadConversationIntoView(conv.id);
          }
        });
        chatList.appendChild(li);
      });
      renderSidebarActive();
    } catch (err) {
      chatList.innerHTML = '<li class="chat-list-empty">Couldn\'t load conversations.</li>';
    }
  }

  async function deleteConversation(convId, title) {
    if (!window.confirm(`Delete "${title}"? This can't be undone.`)) return;
    try {
      const res = await fetch(`/api/conversations/${convId}`, { method: "DELETE" });
      if (!res.ok) {
        flashStateMessage("Couldn't delete that conversation", 2500);
        return;
      }
      // Deleting the conversation on screen would otherwise leave the view
      // showing messages that no longer exist server-side.
      if (convId === currentConversationId) resetToLanding();
      refreshConversationList();
    } catch (err) {
      flashStateMessage("Couldn't reach the server", 2500);
    }
  }

  function renderSidebarActive() {
    chatList.querySelectorAll("li[data-id]").forEach((li) => {
      li.classList.toggle("active", li.dataset.id === currentConversationId);
    });
  }

  async function loadConversationIntoView(convId) {
    if (convId === currentConversationId) return;
    try {
      const res = await fetch(`/api/conversations/${convId}`);
      if (!res.ok) {
        flashStateMessage("Couldn't load that conversation", 2500);
        return;
      }
      const conv = await res.json();

      messagesEl.innerHTML = "";
      currentConversationId = conv.id;
      currentTitle = conv.title;
      activateChatView();
      renderSidebarActive();

      let precedingUser = null;
      conv.messages.forEach((m) => {
        if (m.role === "user") {
          const { bubble } = buildMessageGroup("user");
          bubble.textContent = m.content;
          bubble.dataset.raw = m.content;
          precedingUser = m.content;
        } else {
          const { group, bubble } = buildMessageGroup("assistant");
          if (precedingUser) group.dataset.precedingUser = precedingUser;
          setAssistantContent(bubble, m.content);
        }
      });
      window.scrollTo({ top: document.body.scrollHeight });

      // Each conversation has its own attachment now — show whatever this
      // one has (or hide the chip if it has none), rather than leaving
      // whatever chip state was showing from wherever the user was before.
      try {
        const attRes = await fetch(`/api/attachment?conversation_id=${convId}`);
        const att = await attRes.json();
        if (att.active) {
          showAttachmentChip(att.kind, att.filename);
        } else {
          hideAttachmentChip();
        }
      } catch (err) {
        hideAttachmentChip();
      }
    } catch (err) {
      flashStateMessage("Couldn't load that conversation", 2500);
    }
  }

  refreshConversationList();

  // ---------- quick-action prompts (landing chips + attach menu items) ----------

  function fillComposer(prompt) {
    composerInput.value = prompt;
    composerInput.focus();
    const end = composerInput.value.length;
    try { composerInput.setSelectionRange(end, end); } catch (err) { /* ignore */ }
  }

  document.querySelectorAll(".chip[data-action]").forEach((chip) => {
    chip.addEventListener("click", (e) => {
      if (chip.dataset.action === "upload") fileInput.click();
      else if (chip.dataset.action === "voice") openVoiceMode(e.currentTarget);
    });
  });

  // Location-based prompts (e.g. "Weather near me"): if we don't know where the
  // user is yet, ask the browser once before sending. If they block it, the
  // message still goes and Cindrix asks for a city with a one-tap location button.
  async function runQuickPrompt(el) {
    const prompt = el.dataset.prompt;
    if (el.dataset.needsLocation && !locPrefs.homeCity && !locPrefs.useLocation) {
      await enableLocation();
    }
    if (/[?.]$/.test(prompt)) sendMessage(prompt, false);
    else fillComposer(prompt);
  }

  document.querySelectorAll(".chip[data-prompt]").forEach((chip) => {
    chip.addEventListener("click", () => runQuickPrompt(chip));
  });

  // ---------- messages ----------

  function buildMessageGroup(role) {
    const group = document.createElement("div");
    group.className = `msg-group ${role}`;

    const bubble = document.createElement("div");
    bubble.className = `msg msg-${role}`;
    group.appendChild(bubble);

    const actions = document.createElement("div");
    actions.className = "msg-actions";

    if (role === "assistant") {
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "msg-action-btn";
      copyBtn.title = "Copy response";
      copyBtn.setAttribute("aria-label", "Copy response");
      copyBtn.innerHTML = icon("copy");
      copyBtn.addEventListener("click", () => {
        navigator.clipboard.writeText(bubble.dataset.raw || "").then(() => {
          copyBtn.classList.add("copied");
          copyBtn.innerHTML = icon("check");
          setTimeout(() => {
            copyBtn.classList.remove("copied");
            copyBtn.innerHTML = icon("copy");
          }, 1400);
        });
      });
      actions.appendChild(copyBtn);

      const regenBtn = document.createElement("button");
      regenBtn.type = "button";
      regenBtn.className = "msg-action-btn";
      regenBtn.title = "Regenerate response";
      regenBtn.setAttribute("aria-label", "Regenerate response");
      regenBtn.innerHTML = icon("redo");
      regenBtn.addEventListener("click", () => {
        const precedingUser = group.dataset.precedingUser;
        if (precedingUser) regenerateInto(group, bubble, precedingUser);
      });
      actions.appendChild(regenBtn);
    } else {
      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "msg-action-btn";
      editBtn.title = "Edit message";
      editBtn.setAttribute("aria-label", "Edit message");
      editBtn.innerHTML = icon("pencil");
      editBtn.addEventListener("click", () => {
        // Simplification: edit refills the composer rather than truncating
        // and replaying conversation history (the backend has no message
        // IDs to support true branching yet — see docs/Memory.md).
        composerInput.value = bubble.dataset.raw || bubble.textContent;
        composerInput.focus();
      });
      actions.appendChild(editBtn);
    }

    group.appendChild(actions);
    messagesEl.appendChild(group);
    bubble.scrollIntoView && bubble.scrollIntoView({ block: "end", behavior: "smooth" });
    window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
    return { group, bubble };
  }

  function setAssistantContent(bubble, rawText, { pending } = {}) {
    bubble.dataset.raw = rawText;
    bubble.classList.toggle("pending", !!pending);
    if (pending && !rawText) {
      bubble.innerHTML = '<span class="typing-dots"><span></span><span></span><span></span></span>';
    } else {
      bubble.innerHTML = renderMarkdown(rawText);
      highlightCodeBlocks(bubble);
      if (pending && !reduceMotion) fadeInNewWords(bubble);
    }
    if (pending && !rawText) bubble._shownChars = 0;
  }

  // While a reply streams in, wrap only the newly arrived words so they fade in.
  function fadeInNewWords(root) {
    const shown = root._shownChars || 0;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    let count = 0;
    let n = 0;
    nodes.forEach((node) => {
      const text = node.nodeValue;
      const start = count;
      count += text.length;
      if (count <= shown || !node.parentNode || node.parentElement.closest("pre")) return;
      const cut = Math.max(0, shown - start);
      const frag = document.createDocumentFragment();
      if (cut) frag.appendChild(document.createTextNode(text.slice(0, cut)));
      text.slice(cut).split(/(\s+)/).forEach((part) => {
        if (!part) return;
        if (/^\s+$/.test(part)) { frag.appendChild(document.createTextNode(part)); return; }
        const span = document.createElement("span");
        span.className = "fw";
        span.style.animationDelay = `${Math.min(n++, 12) * 28}ms`;
        span.textContent = part;
        frag.appendChild(span);
      });
      node.parentNode.replaceChild(frag, node);
    });
    root._shownChars = count;
  }

  // ---------- location (home city + optional device location) ----------

  const LOC_KEY = "cindrix-location";
  let locPrefs = { homeCity: "", useLocation: false };
  try { locPrefs = Object.assign(locPrefs, JSON.parse(localStorage.getItem(LOC_KEY)) || {}); } catch (err) { /* ignore */ }
  let lastCoords = null;
  const ASK_CITY_PREFIX = "Which city should I check?";

  function saveLocPrefs() {
    try { localStorage.setItem(LOC_KEY, JSON.stringify(locPrefs)); } catch (err) { /* private mode */ }
  }

  function requestDeviceLocation() {
    return new Promise((resolve) => {
      if (!navigator.geolocation) return resolve(null);
      navigator.geolocation.getCurrentPosition(
        (p) => {
          lastCoords = { lat: p.coords.latitude, lon: p.coords.longitude, t: Date.now() };
          resolve(lastCoords);
        },
        () => resolve(null),
        { enableHighAccuracy: false, timeout: 10000, maximumAge: 15 * 60 * 1000 }
      );
    });
  }

  async function clientContext() {
    const ctx = { homeCity: locPrefs.homeCity || "" };
    try { ctx.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (err) { /* ignore */ }
    if (locPrefs.useLocation) {
      // Only block on the first fix; after that, send the last known position
      // and refresh it in the background so messages aren't held up.
      if (!lastCoords) {
        await Promise.race([requestDeviceLocation(), new Promise((r) => setTimeout(r, 2500))]);
      } else if (Date.now() - lastCoords.t > 15 * 60 * 1000) {
        requestDeviceLocation();
      }
      if (lastCoords) { ctx.lat = lastCoords.lat; ctx.lon = lastCoords.lon; }
    }
    return ctx;
  }

  async function enableLocation() {
    const coords = await requestDeviceLocation();
    locPrefs.useLocation = !!coords;
    saveLocPrefs();
    syncLocationUI(coords ? "" : "Location was blocked. Allow it in your browser's site settings, or type a home city.");
    return !!coords;
  }

  const homeCityInput = document.getElementById("homeCityInput");
  const useLocationToggle = document.getElementById("useLocationToggle");
  const useLocationHint = document.getElementById("useLocationHint");
  const LOCATION_HINT = useLocationHint.textContent;

  function syncLocationUI(error) {
    homeCityInput.value = locPrefs.homeCity || "";
    useLocationToggle.setAttribute("aria-checked", String(!!locPrefs.useLocation));
    useLocationHint.textContent = error || LOCATION_HINT;
    useLocationHint.style.color = error ? "var(--danger)" : "";
  }
  homeCityInput.addEventListener("change", () => {
    locPrefs.homeCity = homeCityInput.value.trim();
    saveLocPrefs();
  });
  useLocationToggle.addEventListener("click", async () => {
    if (locPrefs.useLocation) {
      locPrefs.useLocation = false;
      lastCoords = null;
      saveLocPrefs();
      syncLocationUI();
    } else {
      useLocationHint.textContent = "Asking your browser…";
      await enableLocation();
    }
  });
  syncLocationUI();

  // When Cindrix asks which city, offer a one-tap "Use my location" under the reply.
  function offerLocationButton(group, bubble) {
    if (!navigator.geolocation || group.querySelector(".msg-inline-btn")) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "msg-inline-btn";
    btn.innerHTML = `${icon("pin")}<span>Use my location</span>`;
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      btn.lastElementChild.textContent = "Getting location…";
      if (await enableLocation()) {
        btn.remove();
        regenerateInto(group, bubble, group.dataset.precedingUser);
      } else {
        btn.disabled = false;
        btn.lastElementChild.textContent = "Location blocked — add a home city in Settings";
      }
    });
    bubble.after(btn);
  }

  // ---------- send flow ----------
  // viaVoice controls whether the reply gets spoken: true only when this
  // turn came from the mic, never for typed messages.

  const composerSendBtn = composerForm.querySelector(".composer-send");
  // One generation at a time: currentConversationId is only learned from the
  // response's X-Conversation-Id header, so a second send started before the
  // first one's headers arrive would post conversation_id: null again and the
  // backend would create a second conversation.
  let generationInFlight = false;

  function setGenerating(active) {
    generationInFlight = active;
    if (composerSendBtn) composerSendBtn.disabled = active;
  }

  async function sendMessage(text, viaVoice = false) {
    if (!text.trim()) return;
    if (generationInFlight) {
      flashStateMessage("Still answering — one moment", 2000);
      return;
    }
    closeAttachMenu();

    activateChatView();
    if (!currentTitle) {
      currentTitle = text.length > 34 ? text.slice(0, 34) + "…" : text;
    }
    lastUserText = text;

    if (viaVoice) vmOnUser(text);
    const { bubble: userBubble } = buildMessageGroup("user");
    userBubble.textContent = text;
    userBubble.dataset.raw = text;
    composerInput.value = "";

    const { group: assistantGroup, bubble: assistantBubble } = buildMessageGroup("assistant");
    assistantGroup.dataset.precedingUser = text;
    setAssistantContent(assistantBubble, "", { pending: true });
    activeSphere().setState("thinking");

    await streamInto(assistantBubble, text, viaVoice);
  }

  async function streamInto(assistantBubble, userText, viaVoice, regenerate = false) {
    setGenerating(true);
    if (viaVoice) vmOnAssistantStart();
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: userText,
          conversation_id: currentConversationId,
          model: currentModelId,
          // Tells the backend this turn is already in history: re-answer it
          // instead of appending the same user message a second time.
          regenerate,
          client: await clientContext(),
        }),
      });

      if (!res.ok || !res.body) {
        setAssistantContent(assistantBubble, "Something went wrong reaching Cindrix. Try again in a moment.");
        activeSphere().setState("idle");
        // Otherwise the mic button keeps showing an active voice session that
        // has no loop left to continue it.
        return;
      }

      const returnedId = res.headers.get("X-Conversation-Id");
      if (returnedId) currentConversationId = returnedId;

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let full = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        // Stay in "thinking" for the whole generation, regardless of
        // voice vs. typed input — "speaking" only starts once actual TTS
        // audio plays, via speak() below, after the full reply is in.
        full += decoder.decode(value, { stream: true });
        setAssistantContent(assistantBubble, full, { pending: true });
        if (viaVoice) vmOnAssistantUpdate(full);
        if (!voiceModeOpen) window.scrollTo({ top: document.body.scrollHeight, behavior: "auto" });
      }
      setAssistantContent(assistantBubble, full);
      refreshConversationList();
      if (full.startsWith(ASK_CITY_PREFIX)) offerLocationButton(assistantBubble.parentElement, assistantBubble);

      if (viaVoice) {
        speak(full, () => {
          if (voiceChatActive && voiceModeOpen && voicePrefs.handsFree) window.CindrixVoice.startListening();
        });
      } else {
        activeSphere().setState("idle");
      }
    } catch (err) {
      setAssistantContent(assistantBubble, "Couldn't reach the Cindrix backend — is it running?");
      activeSphere().setState("idle");
      if (voiceChatActive) setVoiceChatUI(false);
    } finally {
      setGenerating(false);
    }
  }

  function regenerateInto(group, bubble, precedingUserText) {
    if (generationInFlight) {
      flashStateMessage("Still answering — one moment", 2000);
      return;
    }
    setAssistantContent(bubble, "", { pending: true });
    activeSphere().setState("thinking");
    streamInto(bubble, precedingUserText, false, true);
  }

  composerForm.addEventListener("submit", (e) => {
    e.preventDefault();
    dictation.cancel();
    sendMessage(composerInput.value, false);
  });

  // ---------- attach button + menu (Phase 2b: quick actions move here once
  // the conversation has started; before that, the landing chips already
  // show them, so the button just opens the file picker directly) ----------

  const attachBtn = document.getElementById("attachBtn");
  const fileInput = document.getElementById("fileInput");
  const attachMenu = document.getElementById("attachMenu");
  const attachmentChip = document.getElementById("attachmentChip");
  const attachmentChipLabel = document.getElementById("attachmentChipLabel");
  const attachmentChipRemove = document.getElementById("attachmentChipRemove");

  function openAttachMenu() { attachMenu.hidden = false; }
  function closeAttachMenu() { attachMenu.hidden = true; attachBtn.setAttribute("aria-expanded", "false"); }
  function toggleAttachMenu() { attachMenu.hidden = !attachMenu.hidden; }

  attachMenu.querySelectorAll(".menu-item[data-prompt]").forEach((item) => {
    item.addEventListener("click", () => {
      closeAttachMenu();
      runQuickPrompt(item);
    });
  });
  const cameraInput = document.getElementById("cameraInput");
  document.getElementById("attachMenuCamera").addEventListener("click", () => {
    closeAttachMenu();
    cameraInput.click();
  });
  document.getElementById("attachMenuVoice").addEventListener("click", () => {
    closeAttachMenu();
    openVoiceMode(attachBtn);
  });

  document.getElementById("attachMenuUpload").addEventListener("click", () => {
    closeAttachMenu();
    fileInput.click();
  });

  attachBtn.addEventListener("click", () => {
    toggleAttachMenu();
    attachBtn.setAttribute("aria-expanded", String(!attachMenu.hidden));
  });

  document.addEventListener("click", (e) => {
    if (!attachMenu.hidden && !attachMenu.contains(e.target) && !attachBtn.contains(e.target)) {
      closeAttachMenu();
    }
  });

  let toastTimer = null;
  function flashStateMessage(text, ms = 2500) {
    const label = activeStateLabelEl();
    if (!label) {
      let toast = document.getElementById("toast");
      if (!toast) {
        toast = document.createElement("div");
        toast.id = "toast";
        toast.className = "toast";
        toast.setAttribute("role", "status");
        document.body.appendChild(toast);
      }
      toast.textContent = text;
      toast.classList.add("show");
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => toast.classList.remove("show"), ms);
      return;
    }
    label.textContent = text;
    clearTimeout(label._flashTimer);
    label._flashTimer = setTimeout(() => {
      label._flashTimer = null;
      label.textContent = label.dataset.default || "";
    }, ms);
  }

  function showAttachmentChip(kind, filename) {
    attachmentChip.querySelector("use").setAttribute("href", kind === "image" ? "#i-image" : "#i-file");
    attachmentChipLabel.textContent = filename;
    attachmentChip.hidden = false;
  }

  function hideAttachmentChip() {
    attachmentChip.hidden = true;
    attachmentChipLabel.textContent = "";
  }

  async function handlePickedFile(input) {
    const file = input.files[0];
    input.value = "";
    if (!file) return;

    activeSphere().setState("thinking");
    flashStateMessage(`Reading ${file.name}…`, 60000);

    const formData = new FormData();
    formData.append("file", file);
    if (currentConversationId) formData.append("conversation_id", currentConversationId);

    try {
      const res = await fetch("/api/upload", { method: "POST", body: formData });
      const data = await res.json();

      if (!res.ok) {
        flashStateMessage(data.error || "Upload failed", 3000);
        activeSphere().setState("idle");
        return;
      }

      showAttachmentChip(data.kind, data.filename);
      const label = activeStateLabelEl();
      if (label) label.textContent = "";
      activeSphere().setState("idle");
    } catch (err) {
      flashStateMessage("Couldn't reach the server to upload that file", 3000);
      activeSphere().setState("idle");
    }
  }
  fileInput.addEventListener("change", () => handlePickedFile(fileInput));
  document.getElementById("cameraInput").addEventListener("change", (e) => handlePickedFile(e.target));

  attachmentChipRemove.addEventListener("click", async () => {
    try {
      await fetch("/api/attachment", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversation_id: currentConversationId }),
      });
    } catch (err) {
      // best-effort — hide the chip either way, it's just UI state
    }
    hideAttachmentChip();
  });

  // ---------- voice: preferences ----------

  const VOICE_PREFS_KEY = "cindrix-voice";
  const SARVAM_KEY_STORE = "cindrix-sarvam-key";

  function readStoredJSON(key) {
    try { return JSON.parse(localStorage.getItem(key)) || {}; } catch (err) { return {}; }
  }
  const voicePrefs = Object.assign(
    { provider: "auto", piperEn: "", piperHi: "", sarvamSpeaker: "shubh", browserVoice: "", listenLang: "en-IN", captions: true, handsFree: true },
    readStoredJSON(VOICE_PREFS_KEY)
  );
  if (voicePrefs.provider === "browser") voicePrefs.provider = "device";
  if (!["auto", "device", "piper", "sarvam"].includes(voicePrefs.provider)) voicePrefs.provider = "auto";
  function saveVoicePrefs() {
    try { localStorage.setItem(VOICE_PREFS_KEY, JSON.stringify(voicePrefs)); } catch (err) { /* private mode */ }
  }
  function getSarvamKey() {
    try { return localStorage.getItem(SARVAM_KEY_STORE) || ""; } catch (err) { return ""; }
  }
  function setSarvamKey(value) {
    try {
      if (value) localStorage.setItem(SARVAM_KEY_STORE, value);
      else localStorage.removeItem(SARVAM_KEY_STORE);
    } catch (err) { /* private mode */ }
  }
  function sarvamHeaders() {
    const key = getSarvamKey();
    return key ? { "X-Sarvam-Key": key } : {};
  }

  const ttsProviderSelect = document.getElementById("ttsProviderSelect");
  const piperEnSelect = document.getElementById("piperEnSelect");
  const piperHiSelect = document.getElementById("piperHiSelect");
  const sarvamSpeakerSelect = document.getElementById("sarvamSpeakerSelect");
  const voiceSelect = document.getElementById("voiceSelect");
  const listenLangSelect = document.getElementById("listenLangSelect");
  const voicePreviewBtn = document.getElementById("voicePreviewBtn");
  const sarvamKeyInput = document.getElementById("sarvamKeyInput");
  const sarvamKeySave = document.getElementById("sarvamKeySave");
  const sarvamKeyRemove = document.getElementById("sarvamKeyRemove");
  const sarvamKeyStatus = document.getElementById("sarvamKeyStatus");
  const SARVAM_KEY_HELP = sarvamKeyStatus.textContent;

  function fillSelect(select, items, value) {
    select.innerHTML = "";
    items.forEach((item) => {
      const opt = document.createElement("option");
      opt.value = item.id;
      opt.textContent = item.label;
      select.appendChild(opt);
    });
    if (value && items.some((i) => i.id === value)) select.value = value;
  }

  async function loadVoiceCatalog() {
    try {
      const res = await fetch("/api/voices");
      if (!res.ok) throw new Error();
      const data = await res.json();
      fillSelect(piperEnSelect, data.piper.filter((v) => v.lang === "en"), voicePrefs.piperEn || data.piperDefaults.en);
      fillSelect(piperHiSelect, data.piper.filter((v) => v.lang === "hi"), voicePrefs.piperHi || data.piperDefaults.hi);
      fillSelect(sarvamSpeakerSelect, data.sarvam, voicePrefs.sarvamSpeaker);
      voicePrefs.piperEn = piperEnSelect.value;
      voicePrefs.piperHi = piperHiSelect.value;
      voicePrefs.sarvamSpeaker = sarvamSpeakerSelect.value;
    } catch (err) {
      // Server voices unavailable; the device voice still works.
    }
    syncVoiceSettingsUI();
  }

  function syncVoiceSettingsUI() {
    ttsProviderSelect.value = voicePrefs.provider;
    listenLangSelect.value = voicePrefs.listenLang;
    document.querySelectorAll("[data-engine]").forEach((el) => {
      el.hidden = !el.dataset.engine.split(" ").includes(voicePrefs.provider);
    });
    const key = getSarvamKey();
    sarvamKeyRemove.hidden = !key;
    sarvamKeyInput.value = "";
    sarvamKeyInput.placeholder = key ? `Saved key ending in ${key.slice(-4)}` : "Paste your key";
    sarvamKeyStatus.className = "ts-muted";
    if (voicePrefs.provider === "sarvam" && !key) {
      sarvamKeyStatus.textContent = "Sarvam needs a key. Until you add one, Cindrix uses the automatic voice.";
      sarvamKeyStatus.className = "ts-muted err";
    } else if (key) {
      sarvamKeyStatus.textContent = "Key saved in this browser. Voice input now uses Sarvam speech recognition.";
      sarvamKeyStatus.className = "ts-muted ok";
    } else {
      sarvamKeyStatus.textContent = SARVAM_KEY_HELP;
    }
  }

  ttsProviderSelect.addEventListener("change", () => {
    voicePrefs.provider = ttsProviderSelect.value;
    saveVoicePrefs();
    syncVoiceSettingsUI();
    warmUpPiper();
  });
  piperEnSelect.addEventListener("change", () => { voicePrefs.piperEn = piperEnSelect.value; saveVoicePrefs(); });
  piperHiSelect.addEventListener("change", () => { voicePrefs.piperHi = piperHiSelect.value; saveVoicePrefs(); });
  sarvamSpeakerSelect.addEventListener("change", () => { voicePrefs.sarvamSpeaker = sarvamSpeakerSelect.value; saveVoicePrefs(); });
  voiceSelect.addEventListener("change", () => { voicePrefs.browserVoice = voiceSelect.value; saveVoicePrefs(); });
  listenLangSelect.addEventListener("change", () => { voicePrefs.listenLang = listenLangSelect.value; saveVoicePrefs(); });

  sarvamKeySave.addEventListener("click", () => {
    const value = sarvamKeyInput.value.trim();
    if (!value) {
      sarvamKeyStatus.textContent = "Paste a key first.";
      sarvamKeyStatus.className = "ts-muted err";
      return;
    }
    setSarvamKey(value);
    syncVoiceSettingsUI();
  });
  sarvamKeyRemove.addEventListener("click", () => {
    setSarvamKey("");
    if (voicePrefs.provider === "sarvam") { voicePrefs.provider = "auto"; saveVoicePrefs(); }
    syncVoiceSettingsUI();
  });

  voicePreviewBtn.addEventListener("click", () => {
    unlockAudio();
    const hindi = voicePrefs.listenLang === "hi-IN";
    voicePreviewBtn.disabled = true;
    setTimeout(() => { voicePreviewBtn.disabled = false; }, 1500);
    speak(hindi ? "नमस्ते, मैं सिंड्रिक्स हूँ। मैं आपकी क्या मदद कर सकता हूँ?" : "Hello, I'm Cindrix. All systems are online. How can I help?");
  });

  // ---------- voice: device voices ----------

  let availableVoices = [];
  const NATURAL_VOICE = /natural|neural|online|premium|enhanced|siri|google|samantha|daniel|karen|moira|rishi|veena|lekha|swara|madhur|neerja|prabhat|kalpana|hemant/i;

  function scoreVoice(v, lang) {
    const l = (v.lang || "").replace("_", "-").toLowerCase();
    let s = 0;
    if (lang === "hi") {
      if (!l.startsWith("hi")) return -1;
      s += 10;
    } else {
      if (!l.startsWith("en")) return -1;
      s += l === "en-in" ? 4 : l === "en-gb" ? 3 : l === "en-us" ? 2 : 1;
    }
    if (NATURAL_VOICE.test(v.name)) s += 6;
    if (v.default) s += 1;
    return s;
  }

  function bestDeviceVoice(lang, naturalOnly) {
    let best = null;
    let bestScore = -1;
    availableVoices.forEach((v) => {
      const sc = scoreVoice(v, lang);
      if (sc < 0 || (naturalOnly && !NATURAL_VOICE.test(v.name))) return;
      if (sc > bestScore) { best = v; bestScore = sc; }
    });
    return best;
  }

  function deviceVoiceFor(lang) {
    if (lang === "en" && voicePrefs.browserVoice) {
      const picked = availableVoices.find((v) => v.name === voicePrefs.browserVoice);
      if (picked) return picked;
    }
    return bestDeviceVoice(lang, false);
  }

  function loadVoices() {
    availableVoices = window.speechSynthesis ? window.speechSynthesis.getVoices() : [];
    voiceSelect.innerHTML = "";
    const auto = document.createElement("option");
    auto.value = "";
    auto.textContent = "Best available";
    voiceSelect.appendChild(auto);
    availableVoices
      .filter((v) => /^(en|hi)/i.test(v.lang))
      .sort((a, b) => scoreVoice(b, "en") - scoreVoice(a, "en"))
      .forEach((v) => {
        const opt = document.createElement("option");
        opt.value = v.name;
        opt.textContent = `${v.name} (${v.lang})`;
        voiceSelect.appendChild(opt);
      });
    voiceSelect.value = availableVoices.some((v) => v.name === voicePrefs.browserVoice) ? voicePrefs.browserVoice : "";
  }
  if ("speechSynthesis" in window) {
    loadVoices();
    if (window.speechSynthesis.addEventListener) window.speechSynthesis.addEventListener("voiceschanged", loadVoices);
    else window.speechSynthesis.onvoiceschanged = loadVoices;
  }

  // ---------- voice output ----------
  // Engines: device (the browser's or phone's own voices, instant), Piper (free,
  // runs on the server), Sarvam (user's own key). Anything that fails or is too
  // slow falls back to the device voice, so a reply is never silent.

  const SILENT_WAV = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";
  const FIRST_CLIP_TIMEOUT_MS = 4500;
  const ttsAudio = new Audio();
  ttsAudio.preload = "auto";
  ttsAudio.setAttribute("playsinline", "");
  let speakToken = 0;
  let audioUnlocked = false;
  let piperSlow = 0;
  const liveUtterances = new Set(); // keeps Chrome from dropping utterances mid-speech

  function unlockAudio() {
    if (audioUnlocked) return;
    audioUnlocked = true;
    try {
      ttsAudio.src = SILENT_WAV;
      ttsAudio.play().catch(() => {});
    } catch (err) { /* ignore */ }
    if ("speechSynthesis" in window) {
      try {
        const u = new SpeechSynthesisUtterance(" ");
        u.volume = 0;
        window.speechSynthesis.speak(u);
      } catch (err) { /* ignore */ }
    }
  }

  function isPredominantlyDevanagari(text) {
    const deva = (text.match(/[ऀ-ॿ]/g) || []).length;
    if (!deva) return false;
    return deva >= (text.match(/[A-Za-z]/g) || []).length;
  }

  function stripMarkdownForSpeech(text) {
    return text
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/!\[[^\]]*\]\([^)]+\)/g, " ")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/\*([^*]+)\*/g, "$1")
      .replace(/^\s{0,3}#{1,6}\s+/gm, "")
      .replace(/^\s{0,3}[*+-]\s+/gm, "")
      .replace(/^\s*\|.*\|\s*$/gm, " ")
      .replace(/https?:\/\/\S+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  // Whole sentences, short enough to read as a caption.
  function splitForSpeech(text) {
    const sentences = text.match(/[^.!?।]+[.!?।]+["')\]]*\s*|[^.!?।]+$/g) || [text];
    const chunks = [];
    let current = "";
    sentences.forEach((s) => {
      const limit = chunks.length === 0 ? 120 : 190;
      if (current && (current + s).length > limit) {
        chunks.push(current.trim());
        current = s;
      } else {
        current += s;
      }
    });
    if (current.trim()) chunks.push(current.trim());
    return chunks;
  }

  function resolveEngine(lang) {
    const p = voicePrefs.provider;
    if (p === "sarvam" && getSarvamKey()) return "sarvam";
    if (p === "piper") return "piper";
    const device = bestDeviceVoice(lang, false);
    if (p === "device") return device ? "device" : "piper";
    // Automatic: a natural-sounding device voice is instant, so prefer it.
    if (bestDeviceVoice(lang, true)) return "device";
    if (piperSlow >= 2 && device) return "device";
    return "piper";
  }

  function warmUpPiper() {
    const p = voicePrefs.provider;
    if (p !== "piper" && resolveEngine("en") !== "piper") return;
    fetch("/api/tts/warmup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ voice: voicePrefs.listenLang === "hi-IN" ? voicePrefs.piperHi : voicePrefs.piperEn }),
    }).catch(() => {});
  }

  // Loudness envelope of a WAV clip (one value per 40 ms), read straight from
  // the PCM data so the orb can pulse with the voice without touching playback.
  function wavEnvelope(buf) {
    try {
      const dv = new DataView(buf);
      if (dv.getUint32(0, false) !== 0x52494646) return null;
      let off = 12, rate = 22050, bits = 16, channels = 1, dataStart = 0, dataLen = 0;
      while (off + 8 <= dv.byteLength) {
        const id = dv.getUint32(off, false);
        const size = dv.getUint32(off + 4, true);
        if (id === 0x666d7420) {
          channels = dv.getUint16(off + 10, true);
          rate = dv.getUint32(off + 12, true);
          bits = dv.getUint16(off + 22, true);
        } else if (id === 0x64617461) {
          dataStart = off + 8;
          dataLen = Math.min(size, dv.byteLength - dataStart);
          break;
        }
        off += 8 + size + (size % 2);
      }
      if (!dataStart || bits !== 16) return null;
      const step = Math.max(1, Math.floor(rate * 0.04)) * channels;
      const total = dataLen / 2;
      const env = [];
      for (let i = 0; i < total; i += step) {
        let sum = 0, n = 0;
        for (let j = i; j < Math.min(total, i + step); j += channels * 4) {
          const v = dv.getInt16(dataStart + j * 2, true) / 32768;
          sum += v * v;
          n++;
        }
        env.push(Math.min(1, Math.sqrt(sum / Math.max(1, n)) * 4));
      }
      return env;
    } catch (err) {
      return null;
    }
  }

  async function fetchSpeech(text, engine, timeoutMs) {
    const ctrl = new AbortController();
    const timer = timeoutMs ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const res = await fetch("/api/tts", {
        method: "POST",
        signal: ctrl.signal,
        headers: Object.assign({ "Content-Type": "application/json" }, engine === "sarvam" ? sarvamHeaders() : {}),
        body: JSON.stringify({
          text,
          provider: engine,
          voiceEn: voicePrefs.piperEn,
          voiceHi: voicePrefs.piperHi,
          speaker: voicePrefs.sarvamSpeaker,
        }),
      });
      if (!res.ok) {
        let message = "Voice unavailable";
        try { message = (await res.json()).error || message; } catch (err) { /* not JSON */ }
        throw new Error(message);
      }
      const buf = await res.arrayBuffer();
      return { url: URL.createObjectURL(new Blob([buf], { type: "audio/wav" })), env: wavEnvelope(buf) };
    } catch (err) {
      if (err.name === "AbortError") { const e = new Error("slow"); e.slow = true; throw e; }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function playClip(clip, token) {
    return new Promise((resolve, reject) => {
      let raf = 0;
      const orb = activeSphere();
      const pump = () => {
        if (token !== speakToken) return;
        if (clip.env && orb.setLevel) {
          const idx = Math.floor(ttsAudio.currentTime / 0.04);
          orb.setLevel(clip.env[idx] || 0);
        }
        raf = requestAnimationFrame(pump);
      };
      const done = (fn) => () => {
        cancelAnimationFrame(raf);
        URL.revokeObjectURL(clip.url);
        fn();
      };
      ttsAudio.onended = done(resolve);
      ttsAudio.onerror = done(() => reject(new Error("Couldn't play the audio")));
      ttsAudio.src = clip.url;
      ttsAudio.play().then(() => { raf = requestAnimationFrame(pump); }).catch((err) => {
        cancelAnimationFrame(raf);
        reject(err);
      });
    });
  }

  function speakUtterance(text, lang, token) {
    return new Promise((resolve) => {
      if (!("speechSynthesis" in window) || token !== speakToken) return resolve();
      const utter = new SpeechSynthesisUtterance(text);
      const voice = deviceVoiceFor(lang);
      if (voice) {
        utter.voice = voice;
        utter.lang = voice.lang;
      } else {
        utter.lang = lang === "hi" ? "hi-IN" : "en-IN";
      }
      const orb = activeSphere();
      let pulse = 0;
      const end = () => {
        clearInterval(pulse);
        liveUtterances.delete(utter);
        resolve();
      };
      utter.onstart = () => {
        if (token !== speakToken) return;
        orb.setState("speaking");
        // No audio stream to measure, so pulse the orb on a speech-like rhythm.
        pulse = setInterval(() => { if (orb.setLevel) orb.setLevel(0.25 + Math.random() * 0.55); }, 110);
      };
      utter.onboundary = () => { if (orb.setLevel) orb.setLevel(0.85); };
      utter.onend = end;
      utter.onerror = end;
      liveUtterances.add(utter);
      try { window.speechSynthesis.resume(); } catch (err) { /* ignore */ }
      window.speechSynthesis.speak(utter);
    });
  }

  function stopSpeaking() {
    speakToken++;
    try { ttsAudio.pause(); } catch (err) { /* ignore */ }
    if ("speechSynthesis" in window && (window.speechSynthesis.speaking || window.speechSynthesis.pending)) {
      window.speechSynthesis.cancel();
    }
    liveUtterances.clear();
  }

  async function runSpeech(chunks, lang, token) {
    let i = 0;
    let engine = resolveEngine(lang);
    if (engine !== "device") {
      try {
        let pending = fetchSpeech(chunks[0], engine, FIRST_CLIP_TIMEOUT_MS);
        while (i < chunks.length) {
          const clip = await pending;
          if (token !== speakToken) { URL.revokeObjectURL(clip.url); return; }
          const chunk = chunks[i];
          i++;
          pending = i < chunks.length ? fetchSpeech(chunks[i], engine, 20000) : null;
          if (pending) pending.catch(() => {});
          vmCaption(chunk);
          activeSphere().setState("speaking");
          await playClip(clip, token);
          if (token !== speakToken) return;
        }
        if (engine === "piper") piperSlow = 0;
        return;
      } catch (err) {
        if (token !== speakToken) return;
        if (engine === "piper") piperSlow++;
        if (engine === "sarvam") flashStateMessage(err.message || "Sarvam voice unavailable", 3500);
        engine = "device";
      }
    }
    if (!("speechSynthesis" in window)) {
      vmCaption(chunks.slice(i).join(" "));
      return;
    }
    for (; i < chunks.length; i++) {
      if (token !== speakToken) return;
      vmCaption(chunks[i]);
      await speakUtterance(chunks[i], lang, token);
    }
  }

  function speak(text, onDone) {
    stopSpeaking();
    const token = speakToken;
    const clean = stripMarkdownForSpeech(text || "");
    const finish = () => {
      if (token !== speakToken) return;
      const orb = activeSphere();
      if (orb.clearLevel) orb.clearLevel();
      orb.setState("idle");
      vmCaptionDone();
      if (onDone) onDone();
    };
    if (!clean) return finish();
    const lang = isPredominantlyDevanagari(clean) ? "hi" : "en";
    runSpeech(splitForSpeech(clean), lang, token).then(finish, finish);
  }

  // ---------- voice input ----------
  // Sarvam speech recognition when the user has saved their own key (or the
  // server shares one); otherwise the browser's built-in recognition.

  let serverSarvam = false;
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const canRecord = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
  let voiceChatActive = false;

  function useSarvamStt() {
    return canRecord && (!!getSarvamKey() || serverSarvam);
  }
  function voiceInputAvailable() {
    return useSarvamStt() || !!SpeechRecognition;
  }
  function stt() {
    return useSarvamStt() ? sarvamStt : webSpeechStt;
  }

  function showMicError(message) {
    console.error("Cindrix mic error:", message);
    flashStateMessage(`Mic: ${message}`, 3500);
  }

  function voiceNotSupportedMessage() {
    return window.CindrixI18n.t(
      "composer.voiceNotSupported",
      "Voice input isn't supported in this browser. Add a Sarvam key in Settings, or use Chrome, Edge or Safari."
    );
  }

  function setVoiceChatUI(active) {
    voiceChatActive = active;
  }

  // Browser speech recognition
  const webSpeechStt = (function () {
    if (!SpeechRecognition) return { start() {}, stop() {}, finishNow() {} };
    let recognizer = null;
    let listening = false;
    let gotFinal = false;
    let lastError = "";
    let empties = 0;

    function build() {
      recognizer = new SpeechRecognition();
      recognizer.continuous = false;
      recognizer.interimResults = true;
      recognizer.onstart = () => {
        listening = true;
        gotFinal = false;
        lastError = "";
        activeSphere().setState("listening");
        chime();
      };
      recognizer.onresult = (event) => {
        let interim = "";
        let final = "";
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const r = event.results[i];
          if (r.isFinal) final += r[0].transcript; else interim += r[0].transcript;
        }
        if (interim) vmShowInterim(interim);
        if (final) {
          gotFinal = true;
          empties = 0;
          vmShowInterim("");
          sendMessage(final.trim(), true);
        }
      };
      recognizer.onerror = (event) => {
        listening = false;
        lastError = event.error || "";
        if (event.error === "no-speech" || event.error === "aborted") return;
        activeSphere().setState("idle");
        showMicError(event.error === "not-allowed" ? "microphone permission denied" : event.error || "unknown");
      };
      recognizer.onend = () => {
        listening = false;
        const canRetry = !gotFinal && voiceChatActive && voiceModeOpen && voicePrefs.handsFree
          && (lastError === "" || lastError === "no-speech");
        if (canRetry) {
          empties++;
          if (empties < 4) {
            setTimeout(() => { if (voiceChatActive && !listening && !generationInFlight) api.start(); }, 250);
            return;
          }
          empties = 0;
          flashStateMessage("Paused. Tap the orb to keep talking.", 4000);
        }
        if (activeSphere().getState() === "listening") activeSphere().setState("idle");
      };
    }

    const api = {
      start() {
        if (listening) return;
        if (!recognizer) build();
        recognizer.lang = voicePrefs.listenLang;
        try { recognizer.start(); } catch (err) { /* already started */ }
      },
      stop() {
        if (recognizer && listening) recognizer.abort();
        listening = false;
      },
      finishNow() {
        if (recognizer && listening) recognizer.stop();
      },
    };
    return api;
  })();

  // Sarvam speech recognition (records audio, detects end of speech, posts it)
  const sarvamStt = (function () {
    const SILENCE_RMS_THRESHOLD = 0.02;
    const SILENCE_STOP_MS = 1100;
    const MAX_RECORDING_MS = 20000;
    const MAX_SILENT_ATTEMPTS = 3;

    let mediaStream = null;
    let mediaRecorder = null;
    let audioChunks = [];
    let audioCtx = null;
    let analyser = null;
    let silenceTimer = null;
    let maxTimer = null;
    let heardSpeech = false;
    let recording = false;
    let silentAttempts = 0;
    let cancelled = false;

    function teardown() {
      clearTimeout(silenceTimer); silenceTimer = null;
      clearTimeout(maxTimer); maxTimer = null;
      if (audioCtx) { audioCtx.close().catch(() => {}); audioCtx = null; }
      analyser = null;
      if (mediaStream) { mediaStream.getTracks().forEach((t) => t.stop()); mediaStream = null; }
    }

    function monitor() {
      if (!analyser) return;
      const data = new Uint8Array(analyser.fftSize);
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) {
        const n = (data[i] - 128) / 128;
        sum += n * n;
      }
      const rms = Math.sqrt(sum / data.length);
      const orb = activeSphere();
      if (orb.setLevel) orb.setLevel(Math.min(1, rms * 9));
      if (rms > SILENCE_RMS_THRESHOLD) {
        heardSpeech = true;
        clearTimeout(silenceTimer); silenceTimer = null;
      } else if (heardSpeech && !silenceTimer) {
        silenceTimer = setTimeout(finishNow, SILENCE_STOP_MS);
      }
      if (mediaRecorder && mediaRecorder.state === "recording") requestAnimationFrame(monitor);
    }

    async function start() {
      if (recording) return;
      cancelled = false;
      try {
        mediaStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      } catch (err) {
        showMicError("microphone permission denied");
        activeSphere().setState("idle");
        return;
      }
      if (cancelled || !voiceChatActive) { teardown(); return; }
      audioChunks = [];
      heardSpeech = false;
      const mimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported(t)) || "";
      mediaRecorder = mimeType ? new MediaRecorder(mediaStream, { mimeType }) : new MediaRecorder(mediaStream);
      mediaRecorder.ondataavailable = (e) => { if (e.data.size > 0) audioChunks.push(e.data); };
      mediaRecorder.onstop = onStopped;

      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const source = audioCtx.createMediaStreamSource(mediaStream);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);

      recording = true;
      activeSphere().setState("listening");
      chime();
      mediaRecorder.start();
      requestAnimationFrame(monitor);
      maxTimer = setTimeout(finishNow, MAX_RECORDING_MS);
    }

    function finishNow() {
      if (!recording || !mediaRecorder) return;
      recording = false;
      if (mediaRecorder.state === "recording") mediaRecorder.stop();
    }

    function stop() {
      cancelled = true;
      silentAttempts = 0;
      if (recording) finishNow(); else teardown();
    }

    function emptyCapture() {
      activeSphere().setState("idle");
      silentAttempts++;
      if (silentAttempts >= MAX_SILENT_ATTEMPTS) {
        silentAttempts = 0;
        flashStateMessage("Didn't hear anything. Tap the orb to try again.", 3500);
        return;
      }
      if (voiceChatActive && voicePrefs.handsFree) start();
    }

    async function onStopped() {
      teardown();
      if (cancelled || !voiceChatActive) return;
      if (!heardSpeech || !audioChunks.length) return emptyCapture();
      silentAttempts = 0;
      activeSphere().setState("thinking");
      const type = audioChunks[0].type || "audio/webm";
      const blob = new Blob(audioChunks, { type });
      const form = new FormData();
      form.append("audio", blob, type.includes("mp4") ? "voice-input.mp4" : "voice-input.webm");
      try {
        const res = await fetch("/api/stt", { method: "POST", body: form, headers: sarvamHeaders() });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          showMicError(data.error || `transcription failed (${res.status})`);
          activeSphere().setState("idle");
          return;
        }
        if (!data.transcript) return emptyCapture();
        sendMessage(data.transcript, true);
      } catch (err) {
        showMicError("couldn't reach the transcription service");
        activeSphere().setState("idle");
      }
    }

    return { start, stop, finishNow, isRecording: () => recording };
  })();

  window.CindrixVoice = {
    startListening() { if (voiceChatActive) stt().start(); },
    stopVoiceChat() { closeVoiceMode(); },
  };

  // ---------- dictation: mic button turns speech into text in the message box ----------

  const dictation = (function () {
    let active = false;
    let rec = null;
    let base = "";
    let finalText = "";
    let recorder = null;
    let stream = null;
    let chunks = [];
    let ctx = null;
    let analyser = null;
    let silenceTimer = null;
    let maxTimer = null;
    let heard = false;
    let discard = false;

    function join(a, b) {
      if (!a) return b || "";
      if (!b) return a;
      return /\s$/.test(a) ? a + b : `${a} ${b}`;
    }

    function setUI(on, label) {
      active = on;
      micBtn.classList.toggle("listening", on);
      micBtn.classList.remove("busy");
      micBtn.setAttribute("aria-pressed", String(on));
      composerInput.placeholder = label || (on
        ? "Listening… tap the mic to stop"
        : window.CindrixI18n.t("composer.placeholder", "Ask Cindrix anything"));
    }

    function startBrowser() {
      rec = new SpeechRecognition();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = voicePrefs.listenLang;
      base = composerInput.value.trim();
      finalText = "";
      rec.onresult = (e) => {
        let interim = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const r = e.results[i];
          if (r.isFinal) finalText = join(finalText, r[0].transcript.trim());
          else interim += r[0].transcript;
        }
        composerInput.value = join(base, join(finalText, interim.trim()));
        composerInput.scrollLeft = composerInput.scrollWidth;
      };
      rec.onerror = (e) => {
        if (e.error === "no-speech" || e.error === "aborted") return;
        showMicError(e.error === "not-allowed" ? "microphone permission denied" : e.error);
      };
      rec.onend = () => {
        rec = null;
        if (!discard) composerInput.value = join(base, finalText);
        discard = false;
        setUI(false);
        composerInput.focus({ preventScroll: true });
      };
      try {
        rec.start();
        setUI(true);
      } catch (err) {
        rec = null;
        setUI(false);
      }
    }

    function teardown() {
      clearTimeout(silenceTimer);
      clearTimeout(maxTimer);
      if (ctx) { ctx.close().catch(() => {}); ctx = null; }
      analyser = null;
      if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
    }

    function watchSilence() {
      if (!analyser || !recorder || recorder.state !== "recording") return;
      const data = new Uint8Array(analyser.fftSize);
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) { const n = (data[i] - 128) / 128; sum += n * n; }
      const rms = Math.sqrt(sum / data.length);
      micBtn.style.setProperty("--level", Math.min(1, rms * 10).toFixed(2));
      if (rms > 0.02) {
        heard = true;
        clearTimeout(silenceTimer);
        silenceTimer = null;
      } else if (heard && !silenceTimer) {
        silenceTimer = setTimeout(stop, 2200);
      }
      requestAnimationFrame(watchSilence);
    }

    async function startRecording() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      } catch (err) {
        showMicError("microphone permission denied");
        return;
      }
      chunks = [];
      heard = false;
      discard = false;
      const type = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported(t)) || "";
      recorder = type ? new MediaRecorder(stream, { mimeType: type }) : new MediaRecorder(stream);
      recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      recorder.onstop = transcribe;
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      ctx.createMediaStreamSource(stream).connect(analyser);
      recorder.start();
      setUI(true);
      requestAnimationFrame(watchSilence);
      maxTimer = setTimeout(stop, 28000);
    }

    async function transcribe() {
      teardown();
      const rec = recorder;
      recorder = null;
      if (discard || !heard || !chunks.length) {
        discard = false;
        setUI(false);
        return;
      }
      setUI(false, "Transcribing…");
      micBtn.classList.add("busy");
      const mime = chunks[0].type || (rec && rec.mimeType) || "audio/webm";
      const form = new FormData();
      form.append("audio", new Blob(chunks, { type: mime }), mime.includes("mp4") ? "dictation.mp4" : "dictation.webm");
      try {
        const res = await fetch("/api/stt", { method: "POST", body: form, headers: sarvamHeaders() });
        const data = await res.json();
        if (!res.ok || !data.ok) showMicError(data.error || "transcription failed");
        else if (data.transcript) composerInput.value = join(composerInput.value.trim(), data.transcript.trim());
      } catch (err) {
        showMicError("couldn't reach the transcription service");
      }
      setUI(false);
      composerInput.focus({ preventScroll: true });
    }

    function stop() {
      if (rec) { try { rec.stop(); } catch (err) { /* ignore */ } }
      if (recorder && recorder.state === "recording") recorder.stop();
    }

    // Stop without touching the message box (used when the message is sent).
    function cancel() {
      if (!active) return;
      discard = true;
      if (rec) { try { rec.abort(); } catch (err) { /* ignore */ } }
      if (recorder && recorder.state === "recording") recorder.stop();
      setUI(false);
    }

    function toggle() {
      if (active) { stop(); return; }
      if (micBtn.classList.contains("busy")) return;
      if (useSarvamStt()) startRecording();
      else if (SpeechRecognition) startBrowser();
      else flashStateMessage(voiceNotSupportedMessage(), 4000);
    }

    return { toggle, stop, cancel, isActive: () => active };
  })();

  micBtn.addEventListener("click", dictation.toggle);

  // ---------- hands-free ----------

  const handsFreeMenuItem = document.getElementById("attachMenuHandsFree");
  const vmHandsFreeBtn = document.getElementById("vmHandsFreeBtn");
  function syncHandsFreeUI() {
    handsFreeMenuItem.setAttribute("aria-checked", String(voicePrefs.handsFree));
    vmHandsFreeBtn.setAttribute("aria-pressed", String(voicePrefs.handsFree));
    vmHandsFreeBtn.classList.toggle("on", voicePrefs.handsFree);
    vmHint.dataset.default = voicePrefs.handsFree
      ? "Hands-free is on · tap the orb to interrupt · Esc to close"
      : "Tap the orb each time you want to talk · Esc to close";
    if (!vmHint._flashTimer) vmHint.textContent = vmHint.dataset.default;
  }
  function toggleHandsFree() {
    voicePrefs.handsFree = !voicePrefs.handsFree;
    saveVoicePrefs();
    syncHandsFreeUI();
    if (voiceModeOpen && voicePrefs.handsFree && voiceOrb.getState() === "idle" && !generationInFlight) stt().start();
  }
  handsFreeMenuItem.addEventListener("click", toggleHandsFree);
  vmHandsFreeBtn.addEventListener("click", toggleHandsFree);

  // A soft two-note chime when voice mode starts listening.
  let chimeCtx = null;
  function chime() {
    if (!voiceModeOpen) return;
    try {
      if (!chimeCtx) chimeCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (chimeCtx.state === "suspended") chimeCtx.resume();
      const now = chimeCtx.currentTime;
      [660, 990].forEach((f, i) => {
        const o = chimeCtx.createOscillator();
        const g = chimeCtx.createGain();
        o.frequency.value = f;
        o.type = "sine";
        g.gain.setValueAtTime(0, now + i * 0.09);
        g.gain.linearRampToValueAtTime(0.05, now + i * 0.09 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.09 + 0.18);
        o.connect(g).connect(chimeCtx.destination);
        o.start(now + i * 0.09);
        o.stop(now + i * 0.09 + 0.2);
      });
    } catch (err) { /* audio not available */ }
  }

  fetch("/api/config")
    .then((res) => res.json())
    .then((data) => { serverSarvam = !!data.sarvamServerKey; })
    .catch(() => {});

  // ---------- voice mode ----------

  const voiceModeEl = document.getElementById("voiceMode");
  const vmCaptions = document.getElementById("vmCaptions");
  const vmYou = document.getElementById("vmYou");
  const vmSay = document.getElementById("vmSay");
  const vmStage = document.getElementById("vmStage");
  const vmStateEl = document.getElementById("vmState");
  const vmHint = document.getElementById("vmHint");
  const vmEngine = document.getElementById("vmEngine");
  const vmClose = document.getElementById("vmClose");
  const vmCcBtn = document.getElementById("vmCcBtn");
  const voiceModeBtn = document.getElementById("voiceModeBtn");
  vmHint.dataset.default = vmHint.textContent;

  const voiceSphere = window.createCindrixSphere("sphereVoice", null);
  voiceSphere.setPaused(true);
  let lastFocusBeforeVoice = null;

  const VM_STATE_TEXT = {
    idle: "Tap the orb to talk",
    listening: "Listening",
    thinking: "Thinking",
    speaking: "Speaking",
  };

  const voiceOrb = {
    setState(state) {
      voiceSphere.setState(state);
      voiceModeEl.dataset.state = state;
      vmStateEl.textContent = VM_STATE_TEXT[state] || "";
      if (state === "listening") vmCaptionsFade(true);
    },
    getState() { return voiceSphere.getState(); },
    setPaused(p) { voiceSphere.setPaused(p); },
    setLevel(v) { voiceSphere.setLevel(v); },
    clearLevel() { voiceSphere.clearLevel(); },
  };

  function engineLabel() {
    const names = { device: "DEVICE VOICE", piper: "PIPER", sarvam: "SARVAM" };
    const lang = voicePrefs.listenLang === "hi-IN" ? "HI" : "EN";
    return `${names[resolveEngine(lang.toLowerCase())]} · ${lang}`;
  }

  // Captions: what you said (small) and the sentence being spoken (large).
  let captionFadeTimer = null;
  function setCaption(el, text) {
    el.textContent = text;
    el.classList.remove("in");
    void el.offsetWidth;
    if (text) el.classList.add("in");
  }
  function vmCaptionsFade(fade) {
    clearTimeout(captionFadeTimer);
    vmCaptions.classList.toggle("faded", !!fade);
  }
  function vmShowInterim(text) {
    if (!voiceModeOpen) return;
    vmCaptionsFade(false);
    vmYou.classList.add("interim");
    vmYou.textContent = text;
    if (text) vmSay.textContent = "";
  }
  function vmOnUser(text) {
    if (!voiceModeOpen) return;
    vmCaptionsFade(false);
    vmYou.classList.remove("interim");
    setCaption(vmYou, text);
    vmSay.textContent = "";
  }
  function vmOnAssistantStart() {}
  function vmOnAssistantUpdate() {}
  function vmCaption(text) {
    if (!voiceModeOpen) return;
    vmCaptionsFade(false);
    setCaption(vmSay, text);
  }
  function vmCaptionDone() {
    if (!voiceModeOpen) return;
    clearTimeout(captionFadeTimer);
    captionFadeTimer = setTimeout(() => vmCaptions.classList.add("faded"), 7000);
  }
  function syncCaptionsUI() {
    vmCaptions.hidden = !voicePrefs.captions;
    vmCcBtn.classList.toggle("on", voicePrefs.captions);
    vmCcBtn.setAttribute("aria-pressed", String(voicePrefs.captions));
  }
  vmCcBtn.addEventListener("click", () => {
    voicePrefs.captions = !voicePrefs.captions;
    saveVoicePrefs();
    syncCaptionsUI();
  });
  syncCaptionsUI();

  function openVoiceMode(originEl) {
    if (voiceModeOpen) return;
    if (!voiceInputAvailable()) {
      flashStateMessage(voiceNotSupportedMessage(), 4000);
      return;
    }
    unlockAudio();
    dictation.cancel();
    syncHandsFreeUI();
    lastFocusBeforeVoice = document.activeElement;
    voiceModeOpen = true;
    vmEngine.textContent = engineLabel();
    vmYou.textContent = "";
    vmSay.textContent = "";
    vmCaptionsFade(false);
    warmUpPiper();
    voiceModeEl.hidden = false;
    voiceModeEl.classList.remove("closing");
    document.body.style.overflow = "hidden";
    voiceSphere.setPaused(false);
    voiceSphere.resize && voiceSphere.resize();
    voiceOrb.setState("idle");
    splashReveal(voiceModeEl, originEl, 650);
    setVoiceChatUI(true);
    vmClose.focus({ preventScroll: true });
    stt().start();
  }

  function closeVoiceMode() {
    if (!voiceModeOpen) return;
    setVoiceChatUI(false);
    webSpeechStt.stop();
    sarvamStt.stop();
    stopSpeaking();
    voiceModeOpen = false;
    voiceModeEl.classList.add("closing");
    setTimeout(() => {
      if (voiceModeOpen) return;
      voiceModeEl.hidden = true;
      voiceModeEl.classList.remove("closing");
      voiceSphere.setPaused(true);
    }, 260);
    document.body.style.overflow = "";
    activeSphere().setState("idle");
    if (lastFocusBeforeVoice && lastFocusBeforeVoice.focus) lastFocusBeforeVoice.focus({ preventScroll: true });
  }

  vmClose.addEventListener("click", closeVoiceMode);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && voiceModeOpen) closeVoiceMode();
  });

  // Tap the orb: interrupt while speaking, send now while listening, or start listening.
  vmStage.addEventListener("click", () => {
    const state = voiceOrb.getState();
    if (state === "speaking") {
      stopSpeaking();
      voiceOrb.setState("idle");
      stt().start();
    } else if (state === "listening") {
      stt().finishNow();
    } else if (state === "idle" && !generationInFlight) {
      stt().start();
    }
  });

  function requestVoiceChatToggle(e) {
    if (voiceModeOpen) closeVoiceMode();
    else openVoiceMode(e && e.currentTarget ? e.currentTarget : micBtn);
  }
  voiceModeBtn.addEventListener("click", requestVoiceChatToggle);

  loadVoiceCatalog();

  // ---------- export ----------

  const exportBtn = document.getElementById("exportBtn");
  const exportMenu = document.getElementById("exportMenu");

  exportBtn.addEventListener("click", () => {
    if (!currentConversationId) {
      flashStateMessage("Nothing to export yet", 2000);
      return;
    }
    exportMenu.hidden = !exportMenu.hidden;
  });

  exportMenu.querySelectorAll(".menu-item[data-format]").forEach((item) => {
    item.addEventListener("click", () => {
      if (!currentConversationId) return;
      const a = document.createElement("a");
      a.href = `/api/conversations/${currentConversationId}/export?format=${item.dataset.format}`;
      a.click();
      exportMenu.hidden = true;
    });
  });

  document.addEventListener("click", (e) => {
    if (!exportMenu.hidden && !exportMenu.contains(e.target) && !exportBtn.contains(e.target)) {
      exportMenu.hidden = true;
    }
  });

  // ---------- analytics dashboard ----------

  const analyticsBtn = document.getElementById("analyticsBtn");
  const analyticsOverlay = document.getElementById("analyticsOverlay");
  const analyticsClose = document.getElementById("analyticsClose");
  const analyticsBody = document.getElementById("analyticsBody");

  function renderAnalytics(data) {
    const toolEntries = Object.entries(data.tool_usage || {});
    const maxToolCount = Math.max(1, ...toolEntries.map(([, c]) => c));

    const days = data.daily_message_counts || [];
    const maxDay = Math.max(1, ...days.map((d) => d.count));

    analyticsBody.innerHTML = `
      <div class="stat-grid">
        <div class="stat-card">
          <div class="stat-value">${data.total_messages}</div>
          <div class="stat-label">Total messages</div>
        </div>
        <div class="stat-card">
          <div class="stat-value">${data.average_latency_ms}ms</div>
          <div class="stat-label">Average latency</div>
        </div>
      </div>

      <div>
        <p class="ts-muted" style="margin:0 0 8px;">Tool usage</p>
        ${
          toolEntries.length
            ? toolEntries
                .map(
                  ([tool, count]) => `
          <div class="bar-row">
            <span class="bar-label">${tool.replace(/_/g, " ")}</span>
            <span class="bar-track"><span class="bar-fill" style="width:${(count / maxToolCount) * 100}%"></span></span>
            <span class="bar-count">${count}</span>
          </div>`
                )
                .join("")
            : '<p class="ts-muted">No messages yet.</p>'
        }
      </div>

      <div>
        <p class="ts-muted" style="margin:0 0 8px;">Messages per day (last ${days.length || 0})</p>
        ${
          days.length
            ? `<div class="daily-chart">${days
                .map((d) => `<div class="daily-bar" style="height:${(d.count / maxDay) * 100}%" title="${d.date}: ${d.count}"></div>`)
                .join("")}</div>`
            : '<p class="ts-muted">No data yet.</p>'
        }
      </div>
    `;
  }

  analyticsBtn.addEventListener("click", async () => {
    analyticsOverlay.hidden = false;
    analyticsBody.innerHTML = '<p class="ts-muted">Loading…</p>';
    try {
      const res = await fetch("/api/analytics/summary");
      if (!res.ok) {
        analyticsBody.innerHTML = '<p class="ts-muted">Couldn\'t load analytics.</p>';
        return;
      }
      const data = await res.json();
      renderAnalytics(data);
    } catch (err) {
      analyticsBody.innerHTML = '<p class="ts-muted">Couldn\'t load analytics.</p>';
    }
  });

  analyticsClose.addEventListener("click", () => { analyticsOverlay.hidden = true; });
  wireOverlayClose(analyticsOverlay);

  // ---------- model selector ----------

  const modelSelect = document.getElementById("modelSelect");
  const modelNameEl = document.getElementById("modelName");

  async function loadModels() {
    try {
      const res = await fetch("/api/models");
      const models = res.ok ? await res.json() : null;
      // Check the shape before clearing the <select> — a non-array body would
      // otherwise leave the dropdown permanently empty.
      if (!Array.isArray(models) || !models.length) {
        flashStateMessage("Couldn't load the model list — using the server default", 3000);
        return;
      }
      modelSelect.innerHTML = "";
      models.forEach((m) => {
        const opt = document.createElement("option");
        opt.value = m.id;
        opt.textContent = m.label;
        modelSelect.appendChild(opt);
      });
      currentModelId = models[0].id;
      buildModelMenu(models);
      modelNameEl.textContent = models[0].label.replace(" (recommended)", "");
    } catch (err) {
      flashStateMessage("Couldn't load the model list — using the server default", 3000);
    }
  }

  const modelPickerBtn = document.getElementById("modelPickerBtn");
  const modelMenu = document.getElementById("modelMenu");

  function cleanModelName(label) {
    return label.replace(/\s*\((recommended|fastest)\)\s*/i, "");
  }

  function buildModelMenu(models) {
    modelMenu.innerHTML = '<p class="menu-label">Model</p>';
    models.forEach((m) => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "menu-item model-item";
      item.setAttribute("role", "option");
      item.dataset.id = m.id;
      const recommended = /recommended/i.test(m.label);
      const note = /fastest/i.test(m.label) ? "Quickest replies"
        : recommended ? "Best mix of speed and quality"
        : m.provider === "gemini" ? "Google Gemini" : "Groq";
      item.innerHTML = `<span class="mi-text"><span>${escapeHtml(cleanModelName(m.label))}${recommended ? ' <em class="mi-badge">Recommended</em>' : ""}</span><small>${escapeHtml(note)}</small></span>${icon("check")}`;
      item.addEventListener("click", () => {
        modelSelect.value = m.id;
        modelSelect.dispatchEvent(new Event("change"));
        closeModelMenu();
        modelPickerBtn.focus({ preventScroll: true });
      });
      modelMenu.appendChild(item);
    });
    modelNameEl.textContent = cleanModelName(models[0].label);
    syncModelMenu();
  }
  function syncModelMenu() {
    modelMenu.querySelectorAll(".model-item").forEach((b) => {
      const on = b.dataset.id === modelSelect.value;
      b.classList.toggle("selected", on);
      b.setAttribute("aria-selected", String(on));
    });
  }
  function closeModelMenu() {
    modelMenu.hidden = true;
    modelPickerBtn.setAttribute("aria-expanded", "false");
  }
  modelPickerBtn.addEventListener("click", () => {
    const open = modelMenu.hidden;
    modelMenu.hidden = !open;
    modelPickerBtn.setAttribute("aria-expanded", String(open));
    if (open) {
      const sel = modelMenu.querySelector(".selected") || modelMenu.querySelector(".model-item");
      if (sel) sel.focus({ preventScroll: true });
    }
  });
  modelMenu.addEventListener("keydown", (e) => {
    const items = Array.from(modelMenu.querySelectorAll(".model-item"));
    const i = items.indexOf(document.activeElement);
    if (e.key === "ArrowDown") { e.preventDefault(); (items[i + 1] || items[0]).focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); (items[i - 1] || items[items.length - 1]).focus(); }
  });
  document.addEventListener("click", (e) => {
    if (!modelMenu.hidden && !modelMenu.contains(e.target) && !modelPickerBtn.contains(e.target)) closeModelMenu();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!modelMenu.hidden) { closeModelMenu(); modelPickerBtn.focus(); }
    if (!attachMenu.hidden) { closeAttachMenu(); attachBtn.focus(); }
    if (!exportMenu.hidden) exportMenu.hidden = true;
  });

  modelSelect.addEventListener("change", () => {
    currentModelId = modelSelect.value;
    const label = modelSelect.options[modelSelect.selectedIndex].textContent;
    modelNameEl.textContent = cleanModelName(label);
    syncModelMenu();
  });

  loadModels();

  // ---------- auth (login / signup) ----------

  const authOverlay = document.getElementById("authOverlay");
  const authClose = document.getElementById("authClose");
  const authTitle = document.getElementById("authTitle");
  const loginForm = document.getElementById("loginForm");
  const signupForm = document.getElementById("signupForm");
  const loginError = document.getElementById("loginError");
  const signupError = document.getElementById("signupError");

  function openAuthModal(tab = "login") {
    authOverlay.hidden = false;
    setAuthTab(tab);
  }

  function setAuthTab(tab) {
    document.querySelectorAll(".auth-tab").forEach((t) => {
      t.classList.toggle("active", t.dataset.tab === tab);
    });
    loginForm.hidden = tab !== "login";
    signupForm.hidden = tab !== "signup";
    authTitle.textContent = tab === "login" ? "Sign in" : "Create account";
    loginError.textContent = "";
    signupError.textContent = "";
  }

  document.querySelectorAll(".auth-tab").forEach((tab) => {
    tab.addEventListener("click", () => setAuthTab(tab.dataset.tab));
  });

  authClose.addEventListener("click", () => { authOverlay.hidden = true; });
  wireOverlayClose(authOverlay);

  async function afterAuthChange() {
    await loadCurrentUser();
    resetToLanding();
    await refreshConversationList();
  }

  loginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    loginError.textContent = "";
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identifier: document.getElementById("loginIdentifier").value,
          password: document.getElementById("loginPassword").value,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        loginError.textContent = data.error || "Couldn't sign in.";
        return;
      }
      authOverlay.hidden = true;
      loginForm.reset();
      await afterAuthChange();
    } catch (err) {
      loginError.textContent = "Couldn't reach the server.";
    }
  });

  signupForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    signupError.textContent = "";
    try {
      const res = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: document.getElementById("signupUsername").value,
          email: document.getElementById("signupEmail").value,
          password: document.getElementById("signupPassword").value,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        signupError.textContent = data.error || "Couldn't create account.";
        return;
      }
      authOverlay.hidden = true;
      signupForm.reset();
      await afterAuthChange();
    } catch (err) {
      signupError.textContent = "Couldn't reach the server.";
    }
  });

  async function loadCurrentUser() {
    try {
      const res = await fetch("/api/auth/me");
      const data = await res.json();
      currentUser = data.loggedIn ? data : null;
    } catch (err) {
      currentUser = null;
    }
    document.getElementById("adminBtn").hidden = !(currentUser && currentUser.is_admin);
  }

  // ---------- profile modal ----------

  const profileBtn = document.getElementById("profileBtn");
  const profileOverlay = document.getElementById("profileOverlay");
  const profileClose = document.getElementById("profileClose");
  const profileBody = document.getElementById("profileBody");

  function renderProfile() {
    if (!currentUser) {
      profileBody.innerHTML = `
        <p class="ts-muted">You're using Cindrix as a guest — sign in to keep your own conversation history, attachments, and settings.</p>
        <button type="button" class="form-submit" id="profileSignInBtn">Sign in / Create account</button>
      `;
      document.getElementById("profileSignInBtn").addEventListener("click", () => {
        profileOverlay.hidden = true;
        openAuthModal("login");
      });
      return;
    }
    const initial = (currentUser.display_name || currentUser.username || "?")[0].toUpperCase();
    const joined = new Date(currentUser.created_at).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
    profileBody.innerHTML = `
      <div class="profile-row">
        <div class="profile-avatar">${escapeHtml(initial)}</div>
        <div>
          <div class="profile-name">${escapeHtml(currentUser.display_name || currentUser.username)}${currentUser.is_admin ? ' <span class="admin-badge">Admin</span>' : ""}</div>
          <div class="profile-email">${escapeHtml(currentUser.email)}</div>
        </div>
      </div>
      <p class="ts-muted" style="margin:0;">Member since ${joined}</p>
      <div class="form-divider"></div>
      <button type="button" class="form-submit secondary" id="profileLogoutBtn">Log out</button>
      <p class="form-error" id="profileError"></p>
    `;
    document.getElementById("profileLogoutBtn").addEventListener("click", async () => {
      const errorEl = document.getElementById("profileError");
      errorEl.textContent = "";
      try {
        const res = await fetch("/api/auth/logout", { method: "POST" });
        if (!res.ok) {
          errorEl.textContent = "Couldn't log out. Try again.";
          return;
        }
      } catch (err) {
        errorEl.textContent = "Couldn't reach the server to log out.";
        return;
      }
      profileOverlay.hidden = true;
      await afterAuthChange();
    });
  }

  profileBtn.addEventListener("click", () => {
    renderProfile();
    profileOverlay.hidden = false;
  });
  profileClose.addEventListener("click", () => { profileOverlay.hidden = true; });
  wireOverlayClose(profileOverlay);

  // ---------- settings modal ----------

  const settingsBtn = document.getElementById("settingsBtn");
  const settingsOverlay = document.getElementById("settingsOverlay");
  const settingsClose = document.getElementById("settingsClose");
  const settingsBody = document.getElementById("settingsBody");

  function renderSettings() {
    if (!currentUser) {
      settingsBody.innerHTML = `
        <p class="ts-muted">Sign in to change your display name and password.</p>
        <button type="button" class="form-submit secondary" id="settingsSignInBtn">Sign in or create account</button>
      `;
      document.getElementById("settingsSignInBtn").addEventListener("click", () => {
        settingsOverlay.hidden = true;
        openAuthModal("login");
      });
      return;
    }

    settingsBody.innerHTML = `
      <form class="form" id="profileForm">
        <label class="form-label">Display name
          <input type="text" id="displayNameInput" class="form-input" value="${escapeHtml(currentUser.display_name || "")}" />
        </label>
        <p class="form-error" id="profileFormError"></p>
        <p class="form-success" id="profileFormSuccess"></p>
        <button type="submit" class="form-submit">Save changes</button>
      </form>

      <div class="form-divider"></div>

      <form class="form" id="passwordForm">
        <label class="form-label">Current password
          <div class="password-field">
            <input type="password" id="currentPasswordInput" class="form-input" autocomplete="current-password" required />
            <button type="button" class="password-toggle" data-target="currentPasswordInput" aria-label="Show password">${icon("eye")}</button>
          </div>
        </label>
        <label class="form-label">New password
          <div class="password-field">
            <input type="password" id="newPasswordInput" class="form-input" autocomplete="new-password" required minlength="8" />
            <button type="button" class="password-toggle" data-target="newPasswordInput" aria-label="Show password">${icon("eye")}</button>
          </div>
        </label>
        <ul class="password-requirements" id="newPasswordReqs">
          <li data-rule="length">At least 8 characters</li>
          <li data-rule="lower">One lowercase letter</li>
          <li data-rule="upper">One uppercase letter</li>
          <li data-rule="digit">One number</li>
          <li data-rule="special">One special character</li>
        </ul>
        <p class="form-error" id="passwordFormError"></p>
        <p class="form-success" id="passwordFormSuccess"></p>
        <button type="submit" class="form-submit secondary">Change password</button>
      </form>
    `;

    document.getElementById("profileForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const successEl = document.getElementById("profileFormSuccess");
      const errorEl = document.getElementById("profileFormError");
      errorEl.textContent = "";
      try {
        const res = await fetch("/api/auth/me", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ display_name: document.getElementById("displayNameInput").value }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          errorEl.textContent = data.error || "Couldn't save changes.";
          return;
        }
        currentUser = { ...currentUser, ...data };
        successEl.textContent = "Saved.";
        setTimeout(() => { successEl.textContent = ""; }, 2000);
      } catch (err) {
        errorEl.textContent = "Couldn't reach the server.";
      }
    });

    document.getElementById("passwordForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const errorEl = document.getElementById("passwordFormError");
      const successEl = document.getElementById("passwordFormSuccess");
      errorEl.textContent = "";
      try {
        const res = await fetch("/api/auth/change-password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            current_password: document.getElementById("currentPasswordInput").value,
            new_password: document.getElementById("newPasswordInput").value,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          errorEl.textContent = data.error || "Couldn't change password.";
          return;
        }
        successEl.textContent = "Password changed.";
        document.getElementById("passwordForm").reset();
        setTimeout(() => { successEl.textContent = ""; }, 2000);
      } catch (err) {
        errorEl.textContent = "Couldn't reach the server.";
      }
    });
  }

  settingsBtn.addEventListener("click", () => {
    renderSettings();
    settingsOverlay.hidden = false;
  });
  settingsClose.addEventListener("click", () => { settingsOverlay.hidden = true; });
  wireOverlayClose(settingsOverlay);

  // ---------- admin panel ----------

  const adminBtn = document.getElementById("adminBtn");
  const adminOverlay = document.getElementById("adminOverlay");
  const adminClose = document.getElementById("adminClose");
  const adminBody = document.getElementById("adminBody");

  adminBtn.addEventListener("click", async () => {
    adminOverlay.hidden = false;
    adminBody.innerHTML = '<p class="ts-muted">Loading…</p>';
    try {
      const res = await fetch("/api/admin/users");
      if (!res.ok) {
        adminBody.innerHTML = '<p class="ts-muted">Admin access required.</p>';
        return;
      }
      const users = await res.json();
      adminBody.innerHTML = `
        <table class="admin-table">
          <thead><tr><th>User</th><th>Email</th><th>Conversations</th><th>Messages</th></tr></thead>
          <tbody>
            ${users.map((u) => `
              <tr>
                <td>${escapeHtml(u.display_name || u.username)}${u.is_admin ? ' <span class="admin-badge">Admin</span>' : ""}</td>
                <td>${escapeHtml(u.email)}</td>
                <td>${u.conversation_count}</td>
                <td>${u.message_count}</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      `;
    } catch (err) {
      adminBody.innerHTML = '<p class="ts-muted">Couldn\'t load admin data.</p>';
    }
  });
  adminClose.addEventListener("click", () => { adminOverlay.hidden = true; });
  wireOverlayClose(adminOverlay);

  // ---------- initial load ----------

  // ---------- password show/hide toggle + live requirements checklist ----------
  // Delegated on document (not the individual buttons) because the Settings
  // modal's password fields are created dynamically via innerHTML — a
  // direct listener wouldn't exist yet at page-load time.

  document.addEventListener("click", (e) => {
    const btn = e.target.closest(".password-toggle");
    if (!btn) return;
    const input = document.getElementById(btn.dataset.target);
    if (!input) return;
    const showing = input.type === "text";
    input.type = showing ? "password" : "text";
    btn.innerHTML = icon(showing ? "eye" : "eye-off");
    btn.setAttribute("aria-label", showing ? "Show password" : "Hide password");
  });

  const PASSWORD_RULES = {
    length: (p) => p.length >= 8,
    lower: (p) => /[a-z]/.test(p),
    upper: (p) => /[A-Z]/.test(p),
    digit: (p) => /\d/.test(p),
    special: (p) => /[^a-zA-Z0-9]/.test(p),
  };

  function updatePasswordChecklist(password, listEl) {
    if (!listEl) return;
    listEl.querySelectorAll("li[data-rule]").forEach((li) => {
      const rule = PASSWORD_RULES[li.dataset.rule];
      li.classList.toggle("met", rule ? rule(password) : false);
    });
  }

  document.addEventListener("input", (e) => {
    if (e.target.id === "signupPassword") {
      updatePasswordChecklist(e.target.value, document.getElementById("signupPasswordReqs"));
    }
    if (e.target.id === "newPasswordInput") {
      updatePasswordChecklist(e.target.value, document.getElementById("newPasswordReqs"));
    }
  });

  // ---------- headline letters follow the cursor ----------

  (function followText() {
    const title = document.getElementById("landingTitle");
    if (!title || reduceMotion || !matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    let chars = [];
    let splitting = false;

    function split() {
      splitting = true;
      const text = title.textContent.trim();
      title.setAttribute("aria-label", text);
      title.textContent = "";
      text.split(/(\s+)/).forEach((part) => {
        if (!part) return;
        if (/^\s+$/.test(part)) { title.appendChild(document.createTextNode(" ")); return; }
        const word = document.createElement("span");
        word.className = "ft-word";
        word.setAttribute("aria-hidden", "true");
        for (const ch of part) {
          const span = document.createElement("span");
          span.className = "ft-ch";
          span.textContent = ch;
          word.appendChild(span);
        }
        title.appendChild(word);
      });
      chars = Array.from(title.querySelectorAll(".ft-ch"));
      splitting = false;
    }

    new MutationObserver(() => {
      if (!splitting && !title.querySelector(".ft-ch")) split();
    }).observe(title, { childList: true });
    split();

    let mx = 0, my = 0, frame = 0;
    function update() {
      frame = 0;
      if (landing.hidden || conversationStarted) return;
      const centers = chars.map((c) => {
        const r = c.getBoundingClientRect();
        return [r.left + r.width / 2, r.top + r.height / 2];
      });
      chars.forEach((c, i) => {
        const dx = mx - centers[i][0];
        const dy = my - centers[i][1];
        const near = Math.max(0, 1 - Math.hypot(dx, dy) / 520);
        const ry = Math.max(-38, Math.min(38, dx * 0.12)) * near;
        const rx = Math.max(-30, Math.min(30, -dy * 0.12)) * near;
        c.style.transform = `perspective(400px) rotateY(${ry.toFixed(1)}deg) rotateX(${rx.toFixed(1)}deg)`;
        c.style.color = near > 0.82 ? "var(--accent-text)" : "";
      });
    }
    window.addEventListener("mousemove", (e) => {
      mx = e.clientX;
      my = e.clientY;
      if (!frame) frame = requestAnimationFrame(update);
    }, { passive: true });
    document.addEventListener("mouseleave", () => {
      chars.forEach((c) => { c.style.transform = ""; c.style.color = ""; });
    });
  })();

  // ---------- liquid glass refraction (Chromium desktop only) ----------

  (function liquidGlass() {
    const brands = (navigator.userAgentData && navigator.userAgentData.brands) || [];
    const chromium = brands.some((b) => /Chromium/.test(b.brand));
    if (!chromium || reduceMotion || !matchMedia("(pointer: fine)").matches) return;
    document.querySelectorAll(".glass").forEach((el) => el.classList.add("lg-refract"));
  })();

  loadCurrentUser();
})();
