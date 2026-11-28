// Shared Chica (tontonan.invitee.app) core controller for IINA (player + global window).

function createChica(iina, isPlayer) {
  const { http, preferences, core, mpv, event, utils, file, global: iinaGlobal, console: log } = iina;

  function showOsd(msg) {
    try {
      if (core && typeof core.osd === "function") core.osd(msg);
    } catch (_) {}
  }

  let currentPlaying = null; // { kind, id, title, label, poster, seriesSlug, season, episode, episodes, startAt, usedPremium, fellBack }
  let pendingPlay = null;
  let pollTimer = null;
  let heartbeatTimer = null;
  let cachedProxyPort = 0;
  let proxyStarting = null;
  const views = new Set();

  function getPref(key, fallback) {
    const v = preferences.get(key);
    return v === undefined || v === null || v === "" ? fallback : v;
  }

  function getServerUrl() {
    return String(getPref("serverUrl", "https://tontonan.invitee.app")).replace(/\/+$/, "");
  }

  function getToken() {
    return String(preferences.get("token") || "");
  }

  function getUser() {
    try {
      const raw = preferences.get("userJson");
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function getHistory() {
    try {
      const raw = preferences.get("historyJson");
      return raw ? JSON.parse(raw) : {};
    } catch (_) {
      return {};
    }
  }

  function saveHistoryItem(item) {
    if (!item || !item.id) return;
    const hist = getHistory();
    const key = `${item.kind}:${item.id}`;
    hist[key] = {
      kind: item.kind,
      id: item.id,
      title: item.title,
      label: item.label || null,
      poster: item.poster || null,
      seriesSlug: item.seriesSlug || null,
      season: item.season || null,
      episode: item.episode || null,
      position: item.position || 0,
      duration: item.duration || 0,
      updatedAt: Date.now(),
    };
    // Keep newest 60 items
    const entries = Object.entries(hist)
      .sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0))
      .slice(0, 60);
    preferences.set("historyJson", JSON.stringify(Object.fromEntries(entries)));
    preferences.sync();
  }

  function broadcast(type, payload) {
    for (const view of views) {
      try {
        view.postMessage(type, payload);
      } catch (_) {}
    }
  }

  function authHeaders(extra) {
    const h = Object.assign({ Accept: "application/json" }, extra || {});
    const token = getToken();
    if (token) h.Authorization = `Bearer ${token}`;
    return h;
  }

  async function request(method, path, body) {
    const url = path.startsWith("http") ? path : `${getServerUrl()}${path}`;
    const headers = authHeaders(body !== undefined ? { "Content-Type": "application/json" } : {});
    const opts = { headers };
    if (body !== undefined) opts.data = body;

    const res = method === "POST"
      ? await http.post(url, opts)
      : method === "DELETE"
        ? await http.delete(url, opts)
        : await http.get(url, opts);

    const text = res.text || "";
    let data = res.data !== undefined && res.data !== null ? res.data : null;
    if (data === null && text) {
      try {
        data = JSON.parse(text);
      } catch (_) {
        data = text;
      }
    }
    return {
      ok: res.statusCode >= 200 && res.statusCode < 300,
      status: res.statusCode,
      data,
      text,
    };
  }

  function buildPlaylistUrl(kind, id, premium) {
    return `${getServerUrl()}/api/v1/playlist/${encodeURIComponent(kind)}/${encodeURIComponent(id)}.m3u8${premium ? "?tier=premium" : ""}`;
  }

  function buildSubtitleUrl(kind, id, index, premium) {
    return `${getServerUrl()}/api/sub/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/${index}${premium ? "?tier=premium" : ""}`;
  }

  function getStateSnapshot() {
    const user = getUser();
    const isPremium = Boolean(user && user.role === "premium" && preferences.get("premiumOn") !== false);
    return {
      serverUrl: getServerUrl(),
      loggedIn: Boolean(getToken()),
      user,
      premiumOn: preferences.get("premiumOn") !== false,
      effectivePremium: isPremium,
      autoSub: preferences.get("autoSub") !== false,
      autoQueue: Boolean(preferences.get("autoQueue")),
      nobarName: String(getPref("nobarName", (user && (user.name || user.email)) || "IINA")),
      history: Object.values(getHistory()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)),
      nowPlaying: currentPlaying,
      isPlayer,
    };
  }

  async function refreshSession() {
    if (!getToken()) return getStateSnapshot();
    try {
      const r = await request("GET", "/auth/me");
      if (r.ok && r.data) {
        preferences.set("userJson", JSON.stringify(r.data));
        preferences.sync();
      } else if (r.status === 401) {
        preferences.set("token", "");
        preferences.set("userJson", "");
        preferences.sync();
      }
    } catch (e) {
      log.error("refreshSession error:", e);
    }
    const snap = getStateSnapshot();
    broadcast("state", snap);
    return snap;
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  async function startDeviceLogin() {
    stopPolling();
    const r = await request("POST", "/auth/device/start", { platform: "other" });
    if (!r.ok || !r.data) {
      return { ok: false, error: (r.data && r.data.error) || `HTTP ${r.status}` };
    }
    const { deviceCode, userCode, url, shortUrl, expiresIn, interval } = r.data;
    const pollMs = Math.max(2000, (Number(interval) || 3) * 1000);
    const deadline = Date.now() + (Number(expiresIn) || 300) * 1000;

    pollTimer = setInterval(async () => {
      if (Date.now() > deadline) {
        stopPolling();
        broadcast("auth-poll", { status: "expired" });
        return;
      }
      try {
        const p = await request("POST", "/auth/device/poll", { deviceCode });
        if (p.ok && p.data && p.data.status === "approved" && p.data.token) {
          stopPolling();
          preferences.set("token", p.data.token);
          preferences.set("userJson", JSON.stringify({
            email: p.data.email || null,
            name: p.data.name || null,
            role: p.data.role || "viewer",
          }));
          preferences.sync();
          showOsd(`Login berhasil (${p.data.role || "viewer"})`);
          broadcast("auth-poll", { status: "approved" });
          broadcast("state", getStateSnapshot());
        } else if (p.status === 410 || (p.data && p.data.status === "expired")) {
          stopPolling();
          broadcast("auth-poll", { status: "expired" });
        } else if (p.status === 403) {
          stopPolling();
          broadcast("auth-poll", { status: "error", error: (p.data && p.data.error) || "Akun diblokir" });
        }
      } catch (_) {}
    }, pollMs);

    return { ok: true, userCode, url, shortUrl, expiresIn };
  }

  async function openExternalUrl(url) {
    try {
      await utils.exec("/usr/bin/open", [url]);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  }

  async function loadSubtitlesForItem(kind, id, premium) {
    if (!isPlayer || preferences.get("autoSub") === false) return;
    try {
      let r = await request("GET", `/api/v1/stream/${encodeURIComponent(kind)}/${encodeURIComponent(id)}${premium ? "?tier=premium" : ""}`);
      if (!r.ok && premium) {
        r = await request("GET", `/api/v1/stream/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`);
      }
      if (!r.ok || !r.data || !Array.isArray(r.data.subtitles)) return;
      const subs = r.data.subtitles;
      const usedPrem = premium && r.ok;
      // Put Indonesian first
      const sorted = [...subs].map((s, idx) => ({ ...s, idx })).sort((a, b) => {
        const aId = a.lang === "id" || a.lang === "ind" ? 0 : 1;
        const bId = b.lang === "id" || b.lang === "ind" ? 0 : 1;
        return aId - bId;
      });
      for (let k = 0; k < sorted.length; k++) {
        const s = sorted[k];
        const rawSubUrl = buildSubtitleUrl(kind, id, s.idx, usedPrem);
        const subUrl = await resolveSubtitleUrl(rawSubUrl);
        try {
          mpv.command("sub-add", [subUrl, k === 0 ? "select" : "auto", s.label || s.lang || "Sub", s.lang || "und"]);
        } catch (e) {
          log.error("sub-add failed:", e);
        }
      }
      broadcast("tracks", getTracksSnapshot());
    } catch (e) {
      log.error("loadSubtitlesForItem error:", e);
    }
  }

  async function isProxyAlive(port) {
    if (!port) return false;
    try {
      const r = await http.get(`http://127.0.0.1:${port}/health`, { headers: { Accept: "application/json" } });
      return r.statusCode === 200;
    } catch (_) {
      return false;
    }
  }

  function readPortFile(portFilePath) {
    try {
      if (file && file.exists(portFilePath)) {
        const raw = String(file.read(portFilePath) || "").trim();
        const n = Number(raw);
        return Number.isInteger(n) && n > 0 ? n : 0;
      }
    } catch (_) {}
    return 0;
  }

  async function ensureHlsProxy() {
    if (cachedProxyPort && (await isProxyAlive(cachedProxyPort))) return cachedProxyPort;
    if (proxyStarting) return proxyStarting;

    proxyStarting = (async () => {
      try {
        const portFile = utils.resolvePath("@tmp/chica-hls-port.txt");
        const existingPort = readPortFile(portFile);
        if (existingPort && (await isProxyAlive(existingPort))) {
          cachedProxyPort = existingPort;
          return existingPort;
        }

        const scriptPath = utils.resolvePath("scripts/hls_proxy.py");
        const candidates = ["/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3"];
        let py = "";
        for (const c of candidates) {
          if (file && file.exists(c)) {
            py = c;
            break;
          }
        }
        if (!py && typeof utils.fileInPath === "function" && utils.fileInPath("python3")) {
          py = "python3";
        }
        if (!py) return 0;

        // Launch detached background sidecar
        const cmd = `nohup "${py}" "${scriptPath}" "${portFile}" >/dev/null 2>&1 &`;
        await utils.exec("/bin/sh", ["-c", cmd]);

        for (let i = 0; i < 15; i++) {
          await new Promise((r) => setTimeout(r, 120));
          const p = readPortFile(portFile);
          if (p && (await isProxyAlive(p))) {
            cachedProxyPort = p;
            log.log(`HLS sidecar proxy ready on 127.0.0.1:${p}`);
            return p;
          }
        }
      } catch (e) {
        log.error("ensureHlsProxy error:", e);
      } finally {
        proxyStarting = null;
      }
      return 0;
    })();

    return proxyStarting;
  }

  async function resolvePlaybackUrl(rawUrl) {
    const port = await ensureHlsProxy();
    if (!port) return { url: rawUrl, proxied: false };
    const token = getToken();
    const proxiedUrl = `http://127.0.0.1:${port}/master.m3u8?url=${encodeURIComponent(rawUrl)}&token=${encodeURIComponent(token)}`;
    return { url: proxiedUrl, proxied: true };
  }

  async function resolveSubtitleUrl(rawUrl) {
    const port = await ensureHlsProxy();
    if (!port) return rawUrl;
    const token = getToken();
    return `http://127.0.0.1:${port}/sub.vtt?url=${encodeURIComponent(rawUrl)}&token=${encodeURIComponent(token)}`;
  }

  function applyMpvOptions(proxied) {
    const token = getToken();
    try {
      mpv.set("force-window", "yes");
      mpv.set("vid", "auto");
      if (!proxied) {
        mpv.set("demuxer-lavf-o", "allowed_extensions=ALL,allowed_segment_extensions=ALL");
        mpv.set("hwdec", "no");
        if (token) {
          mpv.set("http-header-fields", `Authorization: Bearer ${token}`);
        }
      } else {
        mpv.set("http-header-fields", "");
      }
    } catch (e) {
      log.error("failed to configure mpv options:", e);
    }
  }

  async function openInPlayer(rawUrl, title, label, autoplay) {
    const { url, proxied } = await resolvePlaybackUrl(rawUrl);
    applyMpvOptions(proxied);
    mpv.set("pause", !autoplay);
    mpv.set("force-media-title", label ? `${title} · ${label}` : title);
    core.open(url);
    showOsd(`Memutar: ${title}${label ? ` · ${label}` : ""}`);
  }

  async function playItem(item) {
    const user = getUser();
    const usePremium = Boolean(user && user.role === "premium" && preferences.get("premiumOn") !== false);
    const rawUrl = buildPlaylistUrl(item.kind, item.id, usePremium);

    const playState = {
      kind: item.kind,
      id: item.id,
      title: item.title || "Tontonan",
      label: item.label || null,
      poster: item.poster || null,
      seriesSlug: item.seriesSlug || null,
      season: item.season || null,
      episode: item.episode || null,
      episodes: Array.isArray(item.episodes) ? item.episodes : null,
      startAt: Number(item.startAt || 0),
      autoplay: item.autoplay !== false,
      usedPremium: usePremium,
      fellBack: false,
    };

    pendingPlay = playState;
    currentPlaying = playState;

    saveHistoryItem({ ...playState, position: playState.startAt, duration: 0 });
    broadcast("state", getStateSnapshot());

    if (isPlayer) {
      await openInPlayer(rawUrl, playState.title, playState.label, playState.autoplay);
    } else {
      // From global standalone window: spawn an empty player instance and let src/index.js open via sidecar proxy
      preferences.set("pendingPlayJson", JSON.stringify(playState));
      preferences.sync();
      if (iinaGlobal && typeof iinaGlobal.createPlayerInstance === "function") {
        iinaGlobal.createPlayerInstance({ enablePlugins: true });
      }
    }
    return { ok: true };
  }

  function getTracksSnapshot() {
    if (!isPlayer) return { tracks: [], speed: 1, subDelay: 0, pause: false, timePos: 0, duration: 0 };
    try {
      const tracks = mpv.getNative("track-list") || [];
      return {
        tracks: Array.isArray(tracks) ? tracks : [],
        speed: Number(mpv.getNative("speed") || 1),
        subDelay: Number(mpv.getNative("sub-delay") || 0),
        pause: Boolean(mpv.getNative("pause")),
        timePos: Number(mpv.getNative("time-pos") || 0),
        duration: Number(mpv.getNative("duration") || 0),
      };
    } catch (_) {
      return { tracks: [], speed: 1, subDelay: 0, pause: false, timePos: 0, duration: 0 };
    }
  }

  function saveCurrentProgress() {
    if (!isPlayer || !currentPlaying) return;
    try {
      const pos = Number(mpv.getNative("time-pos") || 0);
      const dur = Number(mpv.getNative("duration") || 0);
      if (pos > 0) {
        saveHistoryItem({ ...currentPlaying, position: pos, duration: dur });
      }
    } catch (_) {}
  }

  function sendPlayActivity() {
    if (!currentPlaying || !getToken()) return;
    request("POST", "/me/play", {
      source: "idlix",
      kind: currentPlaying.kind,
      title: currentPlaying.title,
      label: currentPlaying.label || undefined,
      ref: currentPlaying.seriesSlug || currentPlaying.id,
    }).catch(() => {});
  }

  if (isPlayer) {
    // Check if opened from global standalone window
    try {
      const rawPending = preferences.get("pendingPlayJson");
      if (rawPending) {
        const parsed = JSON.parse(rawPending);
        preferences.set("pendingPlayJson", "");
        preferences.sync();
        if (parsed && parsed.id) {
          pendingPlay = parsed;
          currentPlaying = parsed;
          const pendingUrl = buildPlaylistUrl(parsed.kind, parsed.id, parsed.usedPremium);
          void openInPlayer(pendingUrl, parsed.title, parsed.label, parsed.autoplay !== false);
        }
      }
    } catch (_) {}

    event.on("mpv.file-loaded", () => {
      const active = pendingPlay || currentPlaying;
      if (!active) return;
      pendingPlay = null;
      currentPlaying = active;

      if (active.startAt > 10) {
        try {
          mpv.command("seek", [String(Math.floor(active.startAt)), "absolute"]);
          core.osd(`Lanjut dari ${Math.floor(active.startAt / 60)}:${String(Math.floor(active.startAt % 60)).padStart(2, "0")}`);
        } catch (_) {}
      }
      if (active.autoplay === false) {
        try { mpv.set("pause", true); } catch (_) {}
      }

      void loadSubtitlesForItem(active.kind, active.id, active.usedPremium);
      sendPlayActivity();
      broadcast("state", getStateSnapshot());
      broadcast("tracks", getTracksSnapshot());
      broadcast("mpv-ev", { ev: active.autoplay === false ? "pause" : "play", ...getTracksSnapshot() });

      if (heartbeatTimer) clearInterval(heartbeatTimer);
      heartbeatTimer = setInterval(() => {
        saveCurrentProgress();
        broadcast("tracks", getTracksSnapshot());
      }, 1000);
    });

    event.on("mpv.pause.changed", () => {
      const snap = getTracksSnapshot();
      broadcast("tracks", snap);
      broadcast("mpv-ev", { ev: snap.pause ? "pause" : "play", ...snap });
    });

    event.on("mpv.seek", () => {
      const snap = getTracksSnapshot();
      broadcast("tracks", snap);
      broadcast("mpv-ev", { ev: "seeked", ...snap });
    });

    event.on("mpv.core-idle.changed", () => {
      try {
        const idle = Boolean(mpv.getNative("core-idle"));
        const snap = getTracksSnapshot();
        broadcast("mpv-ev", { ev: idle ? "waiting" : "playing", ...snap });
      } catch (_) {}
    });

    event.on("mpv.end-file", (reason) => {
      saveCurrentProgress();
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (reason && reason.reason === "eof") {
        broadcast("mpv-ev", { ev: "ended" });
      }
      // Auto-fallback from premium to free if playback failed immediately
      if (reason && reason.reason === "error" && currentPlaying && currentPlaying.usedPremium && !currentPlaying.fellBack) {
        currentPlaying.usedPremium = false;
        currentPlaying.fellBack = true;
        showOsd("Premium gagal, mencoba stream Free...");
        const freeUrl = buildPlaylistUrl(currentPlaying.kind, currentPlaying.id, false);
        void openInPlayer(freeUrl, currentPlaying.title, currentPlaying.label, true);
        broadcast("state", getStateSnapshot());
        return;
      }
      // Auto-next episode if enabled
      if (reason && reason.reason === "eof" && preferences.get("autoQueue") && currentPlaying && Array.isArray(currentPlaying.episodes)) {
        const idx = currentPlaying.episodes.findIndex((e) => e.id === currentPlaying.id);
        if (idx >= 0 && idx + 1 < currentPlaying.episodes.length) {
          const next = currentPlaying.episodes[idx + 1];
          void playItem({
            ...currentPlaying,
            kind: "episode",
            id: next.id,
            label: next.label || `S${currentPlaying.season || 1}E${next.episodeNumber || idx + 2}`,
            episode: next.episodeNumber,
            startAt: 0,
          });
        }
      }
    });
  }

  function attachView(view) {
    views.add(view);
    view.onMessage("ready", () => {
      view.postMessage("state", getStateSnapshot());
      if (isPlayer) view.postMessage("tracks", getTracksSnapshot());
      void refreshSession();
    });

    view.onMessage("api", async (msg) => {
      const { reqId, method, path, body } = msg || {};
      try {
        const res = await request(method || "GET", path, body);
        if (res.status === 401 && path !== "/auth/login") {
          await refreshSession();
        }
        view.postMessage("api-res", { reqId, ...res });
      } catch (e) {
        view.postMessage("api-res", { reqId, ok: false, status: 0, error: String(e) });
      }
    });

    view.onMessage("auth-device-start", async (msg) => {
      try {
        const res = await startDeviceLogin();
        view.postMessage("auth-device-res", { reqId: msg && msg.reqId, ...res });
      } catch (e) {
        log.error("auth-device-start error:", e);
        view.postMessage("auth-device-res", { reqId: msg && msg.reqId, ok: false, error: String(e) });
      }
    });

    view.onMessage("auth-device-stop", () => {
      stopPolling();
    });

    view.onMessage("auth-logout", () => {
      stopPolling();
      preferences.set("token", "");
      preferences.set("userJson", "");
      preferences.sync();
      broadcast("state", getStateSnapshot());
    });

    view.onMessage("auth-token-set", async (msg) => {
      if (msg && msg.token) {
        preferences.set("token", String(msg.token).trim());
        preferences.sync();
        await refreshSession();
      }
    });

    view.onMessage("set-prefs", (msg) => {
      if (!msg) return;
      if (typeof msg.serverUrl === "string" && msg.serverUrl.trim()) {
        preferences.set("serverUrl", msg.serverUrl.trim().replace(/\/+$/, ""));
      }
      if (typeof msg.premiumOn === "boolean") preferences.set("premiumOn", msg.premiumOn);
      if (typeof msg.autoSub === "boolean") preferences.set("autoSub", msg.autoSub);
      if (typeof msg.autoQueue === "boolean") preferences.set("autoQueue", msg.autoQueue);
      if (typeof msg.nobarName === "string" && msg.nobarName.trim()) {
        preferences.set("nobarName", msg.nobarName.trim().slice(0, 32));
      }
      preferences.sync();
      broadcast("state", getStateSnapshot());
    });

    view.onMessage("sync-guest", async (msg) => {
      const { reqId, serverUrl, name } = msg || {};
      const base = String(serverUrl || "https://syncroom.invitee.app").replace(/\/+$/, "");
      const oldToken = String(preferences.get("syncGuestToken") || "");
      const body = { name: String(name || getPref("nobarName", "IINA")) };
      if (oldToken) body.token = oldToken;
      try {
        const res = await request("POST", `${base}/v1/guest`, body);
        if (res.ok && res.data && res.data.token) {
          preferences.set("syncGuestToken", res.data.token);
          preferences.sync();
          view.postMessage("sync-guest-res", { reqId, ok: true, token: res.data.token });
        } else {
          view.postMessage("sync-guest-res", { reqId, ok: false, error: `HTTP ${res.status}` });
        }
      } catch (e) {
        view.postMessage("sync-guest-res", { reqId, ok: false, error: String(e) });
      }
    });

    view.onMessage("open-url", async (msg) => {
      if (msg && msg.url) await openExternalUrl(String(msg.url));
    });

    view.onMessage("play", async (msg) => {
      if (msg && msg.item) await playItem(msg.item);
    });

    view.onMessage("sub-add-online", async (msg) => {
      if (!isPlayer || !msg || !msg.url) return;
      try {
        const rawUrl = msg.url.startsWith("http") ? msg.url : `${getServerUrl()}${msg.url}`;
        const fullUrl = await resolveSubtitleUrl(rawUrl);
        mpv.command("sub-add", [fullUrl, "select", msg.label || "Online Sub", msg.lang || "id"]);
        showOsd(`Subtitle dimuat: ${msg.label || "Online"}`);
        view.postMessage("tracks", getTracksSnapshot());
      } catch (e) {
        showOsd(`Gagal muat subtitle: ${e}`);
      }
    });

    view.onMessage("mpv-set", (msg) => {
      if (!isPlayer || !msg || !msg.prop) return;
      try {
        mpv.set(msg.prop, msg.value);
        view.postMessage("tracks", getTracksSnapshot());
      } catch (_) {}
    });

    view.onMessage("mpv-cmd", (msg) => {
      if (!isPlayer || !msg || !msg.cmd) return;
      try {
        mpv.command(msg.cmd, msg.args || []);
        view.postMessage("tracks", getTracksSnapshot());
      } catch (_) {}
    });

    view.onMessage("tracks-refresh", () => {
      view.postMessage("tracks", getTracksSnapshot());
    });
  }

  return { attachView, getStateSnapshot };
}

module.exports = { createChica };
