// Chica (Tontonan) Rich Media UI + Player Tools for IINA WebView.
(function () {
  let state = {
    serverUrl: "https://tontonan.invitee.app",
    loggedIn: false,
    user: null,
    premiumOn: true,
    effectivePremium: false,
    autoSub: true,
    autoQueue: false,
    nobarName: "IINA",
    history: [],
    nowPlaying: null,
    isPlayer: false,
  };
  let tracksState = { tracks: [], speed: 1, subDelay: 0, pause: false, timePos: 0, duration: 0 };
  let activeTab = "home";
  let reqSeq = 0;
  const pendingReqs = new Map();
  const pendingGuestReqs = new Map();
  const mpvListeners = new Map();
  let loadWaiter = null;

  // Nobar / Syncroom state
  let syncroomUrl = "https://syncroom.invitee.app";
  let lobbyRooms = [];
  let nobar = null; // { code, client, sync, status, syncStatus, drift, error, pin, locked, reactions, ... }

  // Browse state
  let browseState = { type: "all", genre: "", sort: "", page: 1, genres: [], results: [], totalPages: 1 };
  let searchResults = [];
  let watchlistItems = [];
  let currentDetail = null;
  let onlineSubs = [];

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

  function imgUrl(path, size) {
    if (!path) return "";
    if (path.startsWith("http")) return path;
    return `https://image.tmdb.org/t/p/${size || "w342"}${path.startsWith("/") ? path : `/${path}`}`;
  }

  function api(method, path, body) {
    return new Promise((resolve) => {
      const reqId = ++reqSeq;
      pendingReqs.set(reqId, resolve);
      iina.postMessage("api", { reqId, method, path, body });
    });
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    return h > 0
      ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`
      : `${m}:${String(r).padStart(2, "0")}`;
  }

  // --- Messaging from IINA plugin ---
  iina.onMessage("api-res", (msg) => {
    const fn = pendingReqs.get(msg && msg.reqId);
    if (fn) {
      pendingReqs.delete(msg.reqId);
      fn(msg);
    }
  });

  iina.onMessage("state", (next) => {
    const wasLoggedIn = state.loggedIn;
    state = next || state;
    renderShell();
    if (!wasLoggedIn && state.loggedIn) {
      void loadHome();
      void loadWatchlist();
    }
    if (activeTab === "tools") renderTools();
  });

  iina.onMessage("tracks", (next) => {
    tracksState = next || tracksState;
    if (activeTab === "tools") renderTools();
  });

  iina.onMessage("sync-guest-res", (msg) => {
    const fn = pendingGuestReqs.get(msg && msg.reqId);
    if (fn) {
      pendingGuestReqs.delete(msg.reqId);
      fn(msg);
    }
  });

  iina.onMessage("mpv-ev", (msg) => {
    if (!msg || !msg.ev) return;
    tracksState = {
      tracks: msg.tracks || tracksState.tracks,
      speed: msg.speed !== undefined ? msg.speed : tracksState.speed,
      subDelay: msg.subDelay !== undefined ? msg.subDelay : tracksState.subDelay,
      pause: msg.pause !== undefined ? msg.pause : tracksState.pause,
      timePos: msg.timePos !== undefined ? msg.timePos : tracksState.timePos,
      duration: msg.duration !== undefined ? msg.duration : tracksState.duration,
    };
    if ((msg.ev === "play" || msg.ev === "pause") && loadWaiter) {
      const done = loadWaiter;
      loadWaiter = null;
      done();
    }
    const set = mpvListeners.get(msg.ev);
    if (set) {
      for (const cb of set) {
        try { cb(); } catch (_) {}
      }
    }
  });

  iina.onMessage("auth-device-res", (msg) => {
    if (!msg || !msg.ok) {
      alert((msg && msg.error) || "Gagal memulai pairing");
      return;
    }
    $("device-code-box").classList.remove("hidden");
    $("btn-start-device").classList.add("hidden");
    $("device-code").textContent = msg.userCode || "------";
    $("device-status").textContent = "Menunggu persetujuan di browser...";
    $("btn-open-tv").onclick = () => iina.postMessage("open-url", { url: msg.url });
  });

  iina.onMessage("auth-poll", (msg) => {
    if (!msg) return;
    if (msg.status === "expired") {
      $("device-status").textContent = "Kode kedaluwarsa. Silakan minta ulang.";
    } else if (msg.status === "error") {
      $("device-status").textContent = msg.error || "Login ditolak.";
    } else if (msg.status === "approved") {
      $("device-code-box").classList.add("hidden");
      $("btn-start-device").classList.remove("hidden");
    }
  });

  // --- Shell & Navigation ---
  function renderShell() {
    $("input-server").value = state.serverUrl || "https://tontonan.invitee.app";
    if (!state.loggedIn) {
      $("topbar").classList.add("hidden");
      $("main-view").classList.add("hidden");
      $("login-view").classList.remove("hidden");
      return;
    }
    $("login-view").classList.add("hidden");
    $("topbar").classList.remove("hidden");
    $("main-view").classList.remove("hidden");

    const role = (state.user && state.user.role) || "viewer";
    const badge = $("role-badge");
    badge.textContent = role === "premium" ? (state.effectivePremium ? "PREMIUM" : "PREM OFF") : "VIEWER";
    badge.className = `badge ${role === "premium" && state.effectivePremium ? "premium" : ""}`;
  }

  function switchTab(tab) {
    activeTab = tab;
    document.querySelectorAll(".tab").forEach((el) => {
      el.classList.toggle("active", el.dataset.tab === tab);
    });
    document.querySelectorAll(".tab-pane").forEach((el) => {
      el.classList.toggle("active", el.id === `tab-${tab}`);
    });
    if (tab === "home" && !$("tab-home").innerHTML) void loadHome();
    if (tab === "browse") void ensureBrowseLoaded();
    if (tab === "search" && !$("tab-search").innerHTML) renderSearch();
    if (tab === "watchlist") void loadWatchlist();
    if (tab === "nobar") void refreshLobbyAndRenderNobar();
    if (tab === "tools") renderTools();
  }

  document.querySelectorAll(".tab").forEach((el) => {
    el.addEventListener("click", () => switchTab(el.dataset.tab));
  });
  $("brand-home").addEventListener("click", () => switchTab("home"));

  $("btn-start-device").addEventListener("click", () => iina.postMessage("auth-device-start", {}));
  $("btn-cancel-device").addEventListener("click", () => {
    iina.postMessage("auth-device-stop", {});
    $("device-code-box").classList.add("hidden");
    $("btn-start-device").classList.remove("hidden");
  });
  $("btn-save-token").addEventListener("click", () => {
    const serverUrl = $("input-server").value.trim();
    const token = $("input-token").value.trim();
    if (serverUrl) iina.postMessage("set-prefs", { serverUrl });
    if (token) iina.postMessage("auth-token-set", { token });
  });

  // --- Card Rendering ---
  function renderCard(item, opts) {
    const o = opts || {};
    const poster = imgUrl(item.posterPath || item.poster, "w342");
    const year = item.year || "";
    const kind = item.contentType === "tv_series" || item.kind === "series" ? "Series" : "Film";
    const pct = o.progress && o.duration > 0 ? Math.min(100, Math.round((o.progress / o.duration) * 100)) : 0;
    return `
      <div class="card" data-open='${esc(JSON.stringify({
        id: item.id,
        slug: item.slug || item.seriesSlug || "",
        title: item.title,
        contentType: item.contentType || (item.kind === "series" || item.kind === "episode" ? "tv_series" : "movie"),
        posterPath: item.posterPath || item.poster || "",
        backdropPath: item.backdropPath || "",
        year: item.year || "",
        rating: item.rating || "",
        overview: item.overview || "",
        tmdbId: item.tmdbId || null,
        resumeKind: o.resumeKind || "",
        resumeId: o.resumeId || "",
        resumeLabel: o.resumeLabel || "",
        resumePos: o.progress || 0,
      }))}'>
        <div class="poster-wrap">
          ${poster ? `<img src="${esc(poster)}" loading="lazy" alt="" />` : ""}
          ${item.rating ? `<span class="poster-badge">★ ${esc(Number(item.rating).toFixed(1))}</span>` : ""}
          ${pct > 0 ? `<div class="progress-bar"><div class="progress-fill" style="width:${pct}%"></div></div>` : ""}
        </div>
        <div class="card-title">${esc(item.title)}</div>
        <div class="card-sub">${esc(o.sub || [kind, year].filter(Boolean).join(" · "))}</div>
      </div>
    `;
  }

  function bindCards(container) {
    container.querySelectorAll("[data-open]").forEach((el) => {
      el.addEventListener("click", () => {
        try {
          const item = JSON.parse(el.getAttribute("data-open"));
          if (item.resumeKind && item.resumeId && item.resumePos > 0) {
            void playDirect(item);
          } else {
            void openDetail(item);
          }
        } catch (_) {}
      });
    });
  }

  function playDirect(item) {
    iina.postMessage("play", {
      item: {
        kind: item.resumeKind || (item.contentType === "tv_series" ? "series" : "movie"),
        id: item.resumeId || item.id,
        title: item.title,
        label: item.resumeLabel || null,
        poster: item.posterPath || item.poster || null,
        seriesSlug: item.slug || null,
        startAt: item.resumePos || 0,
      },
    });
  }

  // --- Home ---
  async function loadHome() {
    const pane = $("tab-home");
    pane.innerHTML = `<p class="muted">Memuat beranda...</p>`;
    const [homeRes, lbRes] = await Promise.all([
      api("GET", "/api/v1/homepage"),
      api("GET", "/api/v1/leaderboard"),
    ]);

    const sections = [];
    if (homeRes.ok && homeRes.data) {
      sections.push(...(homeRes.data.above || []), ...(homeRes.data.below || []));
    }
    const validSections = sections.filter((s) => Array.isArray(s.data) && s.data.length > 0);
    const featured = validSections.find((s) => s.type === "featured") || validSections[0];
    const heroItem = featured && featured.data && featured.data[0];

    let html = "";
    if (heroItem) {
      const bg = imgUrl(heroItem.backdropPath || heroItem.posterPath, "w780");
      html += `
        <div class="hero">
          ${bg ? `<img class="hero-bg" src="${esc(bg)}" alt="" />` : ""}
          <div class="hero-grad"></div>
          <div class="hero-body">
            <div class="hero-title">${esc(heroItem.title)}</div>
            <div class="hero-meta">${esc([heroItem.contentType === "tv_series" ? "Serial TV" : "Film", heroItem.year, heroItem.rating ? `★ ${Number(heroItem.rating).toFixed(1)}` : ""].filter(Boolean).join(" · "))}</div>
            ${heroItem.overview ? `<p class="hero-overview">${esc(heroItem.overview)}</p>` : ""}
            <div class="hero-actions">
              <button class="btn btn-primary" id="hero-play-btn">▶ Putar / Detail</button>
            </div>
          </div>
        </div>
      `;
    }

    if (state.history && state.history.length > 0) {
      html += `<div class="section-head"><h3>Lanjutkan Menonton</h3></div><div class="row-scroll">`;
      for (const h of state.history.slice(0, 12)) {
        html += renderCard(
          { id: h.id, slug: h.seriesSlug, title: h.title, posterPath: h.poster, contentType: h.kind === "episode" ? "tv_series" : "movie" },
          {
            progress: h.position,
            duration: h.duration,
            sub: [h.label, formatTime(h.position)].filter(Boolean).join(" · "),
            resumeKind: h.kind,
            resumeId: h.id,
            resumeLabel: h.label,
          }
        );
      }
      html += `</div>`;
    }

    for (const sec of validSections) {
      html += `<div class="section-head"><h3>${esc(sec.title)}</h3></div><div class="row-scroll">`;
      for (const item of sec.data.slice(0, 16)) {
        html += renderCard(item);
      }
      html += `</div>`;
    }

    if (lbRes.ok && lbRes.data) {
      const topMovies = lbRes.data.movies || [];
      const topSeries = lbRes.data.tvSeries || lbRes.data.series || [];
      if (topMovies.length) {
        html += `<div class="section-head"><h3>Top Film</h3></div><div class="row-scroll">${topMovies.slice(0, 12).map((m) => renderCard(m)).join("")}</div>`;
      }
      if (topSeries.length) {
        html += `<div class="section-head"><h3>Top Serial TV</h3></div><div class="row-scroll">${topSeries.slice(0, 12).map((s) => renderCard(s)).join("")}</div>`;
      }
    }

    pane.innerHTML = html || `<p class="muted">Gagal memuat katalog. Cek koneksi atau login ulang.</p>`;
    if (heroItem && $("hero-play-btn")) {
      $("hero-play-btn").addEventListener("click", () => void openDetail(heroItem));
    }
    bindCards(pane);
  }

  // --- Browse ---
  async function ensureBrowseLoaded() {
    if (browseState.genres.length === 0) {
      const g = await api("GET", "/api/v1/genres");
      if (g.ok && Array.isArray(g.data)) browseState.genres = g.data;
    }
    if (browseState.results.length === 0) {
      await fetchBrowse();
    } else {
      renderBrowse();
    }
  }

  async function fetchBrowse() {
    const pane = $("tab-browse");
    pane.innerHTML = `<p class="muted">Memuat jelajah...</p>`;
    const q = `/api/v1/browse?type=${encodeURIComponent(browseState.type)}&page=${browseState.page}${browseState.genre ? `&genre=${encodeURIComponent(browseState.genre)}` : ""}`;
    const r = await api("GET", q);
    if (r.ok && r.data) {
      browseState.results = r.data.results || [];
      browseState.totalPages = (r.data.pagination && r.data.pagination.totalPages) || 1;
    }
    renderBrowse();
  }

  function renderBrowse() {
    const pane = $("tab-browse");
    const types = [
      { id: "all", label: "Semua" },
      { id: "movie", label: "Film" },
      { id: "tv_series", label: "Serial TV" },
    ];
    let html = `
      <div class="chips">
        ${types.map((t) => `<button class="chip ${browseState.type === t.id ? "active" : ""}" data-btype="${t.id}">${t.label}</button>`).join("")}
      </div>
      <div class="chips">
        <button class="chip ${browseState.genre === "" ? "active" : ""}" data-bgenre="">Semua Genre</button>
        ${browseState.genres.map((g) => `<button class="chip ${browseState.genre === g.slug ? "active" : ""}" data-bgenre="${esc(g.slug)}">${esc(g.name)}</button>`).join("")}
      </div>
      <div class="grid-cards">
        ${browseState.results.map((item) => renderCard(item)).join("")}
      </div>
      <div class="pager">
        <button class="btn btn-secondary btn-sm" id="b-prev" ${browseState.page <= 1 ? "disabled" : ""}>‹ Prev</button>
        <span class="muted small">Hal ${browseState.page} / ${browseState.totalPages}</span>
        <button class="btn btn-secondary btn-sm" id="b-next" ${browseState.page >= browseState.totalPages ? "disabled" : ""}>Next ›</button>
      </div>
    `;
    pane.innerHTML = html;
    pane.querySelectorAll("[data-btype]").forEach((el) => {
      el.addEventListener("click", () => {
        browseState.type = el.dataset.btype;
        browseState.page = 1;
        void fetchBrowse();
      });
    });
    pane.querySelectorAll("[data-bgenre]").forEach((el) => {
      el.addEventListener("click", () => {
        browseState.genre = el.dataset.bgenre;
        browseState.page = 1;
        void fetchBrowse();
      });
    });
    if ($("b-prev")) $("b-prev").addEventListener("click", () => { if (browseState.page > 1) { browseState.page--; void fetchBrowse(); } });
    if ($("b-next")) $("b-next").addEventListener("click", () => { if (browseState.page < browseState.totalPages) { browseState.page++; void fetchBrowse(); } });
    bindCards(pane);
  }

  // --- Search ---
  function renderSearch() {
    const pane = $("tab-search");
    pane.innerHTML = `
      <div class="search-bar">
        <input type="text" id="search-input" class="input" placeholder="Cari film atau serial TV..." />
        <button class="btn btn-primary" id="search-btn">Cari</button>
      </div>
      <div id="search-results" class="grid-cards">
        ${searchResults.map((item) => renderCard(item)).join("")}
      </div>
    `;
    const run = async () => {
      const q = $("search-input").value.trim();
      if (!q) return;
      $("search-results").innerHTML = `<p class="muted">Mencari...</p>`;
      const r = await api("GET", `/api/v1/search?q=${encodeURIComponent(q)}`);
      searchResults = (r.ok && r.data && r.data.results) || [];
      $("search-results").innerHTML = searchResults.length
        ? searchResults.map((item) => renderCard(item)).join("")
        : `<p class="muted">Tidak ada hasil untuk "${esc(q)}".</p>`;
      bindCards($("search-results"));
    };
    $("search-btn").addEventListener("click", run);
    $("search-input").addEventListener("keydown", (e) => { if (e.key === "Enter") void run(); });
    bindCards(pane);
  }

  // --- Watchlist ---
  async function loadWatchlist() {
    const pane = $("tab-watchlist");
    const r = await api("GET", "/me/watchlist");
    if (r.ok && r.data && Array.isArray(r.data.items)) {
      watchlistItems = r.data.items;
    }
    pane.innerHTML = `
      <div class="section-head"><h3>Watchlist Akun</h3></div>
      ${watchlistItems.length
        ? `<div class="grid-cards">${watchlistItems.map((w) => renderCard({
            id: w.id || w.key,
            slug: w.slug,
            title: w.title,
            posterPath: w.poster,
            contentType: w.kind === "series" ? "tv_series" : "movie",
            year: w.year,
          })).join("")}</div>`
        : `<p class="muted">Watchlist masih kosong.</p>`}
    `;
    bindCards(pane);
  }

  // --- Rich Media Detail ---
  async function openDetail(item) {
    const overlay = $("detail-overlay");
    const sheet = $("detail-sheet");
    overlay.classList.remove("hidden");
    sheet.innerHTML = `<div class="detail-body"><p class="muted">Memuat detail...</p></div>`;

    const isSeries = item.contentType === "tv_series" || item.kind === "series";
    let detail = { ...item };
    let seasons = [];
    let episodes = [];

    if (isSeries && item.slug) {
      const sRes = await api("GET", `/api/v1/series/${encodeURIComponent(item.slug)}`);
      if (sRes.ok && sRes.data) {
        detail = { ...detail, ...sRes.data };
        seasons = sRes.data.seasons || [];
        if (seasons.length > 0) {
          const epRes = await api("GET", `/api/v1/series/${encodeURIComponent(item.slug)}/season/${seasons[0].seasonNumber}`);
          if (epRes.ok && epRes.data && epRes.data.season) {
            episodes = epRes.data.season.episodes || [];
          }
        }
      }
    }

    // Fetch TMDB rich media (logo, backdrop, cast, runtime) if tmdbId exists
    let tmdb = null;
    if (detail.tmdbId) {
      const tRes = await api("GET", `/api/tmdb/${isSeries ? "tv" : "movie"}/${detail.tmdbId}?append_to_response=images,credits`);
      if (tRes.ok && tRes.data) tmdb = tRes.data;
    }

    currentDetail = { detail, isSeries, seasons, episodes, selectedSeason: seasons[0] ? seasons[0].seasonNumber : 1 };
    renderDetailSheet(tmdb);
  }

  function renderDetailSheet(tmdb) {
    const { detail, isSeries, seasons, episodes, selectedSeason } = currentDetail;
    const sheet = $("detail-sheet");
    const backdrop = imgUrl((tmdb && tmdb.backdrop_path) || detail.backdropPath || detail.posterPath, "w780");
    const logoObj = tmdb && tmdb.images && Array.isArray(tmdb.images.logos)
      ? tmdb.images.logos.find((l) => l.iso_639_1 === "en") || tmdb.images.logos[0]
      : null;
    const logoUrl = logoObj ? imgUrl(logoObj.file_path, "w500") : "";
    const cast = tmdb && tmdb.credits && Array.isArray(tmdb.credits.cast)
      ? tmdb.credits.cast.slice(0, 6).map((c) => c.name).join(", ")
      : "";
    const overview = detail.overview || (tmdb && tmdb.overview) || "";
    const runtime = tmdb && tmdb.runtime ? `${tmdb.runtime} mnt` : "";
    const inWatchlist = watchlistItems.some((w) => (w.slug && w.slug === detail.slug) || (w.id && w.id === detail.id));

    sheet.innerHTML = `
      <div class="detail-banner">
        ${backdrop ? `<img class="backdrop" src="${esc(backdrop)}" alt="" />` : ""}
        <div class="hero-grad"></div>
        <button class="detail-close" id="detail-close">✕</button>
        <div class="hero-body" style="padding:0">
          ${logoUrl ? `<img class="detail-logo" src="${esc(logoUrl)}" alt="${esc(detail.title)}" />` : `<h2 class="hero-title">${esc(detail.title)}</h2>`}
          <div class="hero-meta">${esc([isSeries ? "Serial TV" : "Film", detail.year, runtime, detail.rating ? `★ ${Number(detail.rating).toFixed(1)}` : ""].filter(Boolean).join(" · "))}</div>
        </div>
      </div>
      <div class="detail-body">
        <div class="hero-actions" style="margin-bottom:10px">
          ${!isSeries ? `<button class="btn btn-primary" id="detail-play-movie">▶ Putar Film</button>` : ""}
          <button class="btn btn-secondary" id="detail-watchlist">${inWatchlist ? "✓ Tersimpan" : "+ Watchlist"}</button>
        </div>
        ${overview ? `<p style="margin:0 0 8px;color:#cdd4e0;font-size:12px">${esc(overview)}</p>` : ""}
        ${cast ? `<p class="muted small" style="margin:0 0 10px"><b>Pemeran:</b> ${esc(cast)}</p>` : ""}
        ${isSeries ? `
          <div class="chips">
            ${seasons.map((s) => `<button class="chip ${s.seasonNumber === selectedSeason ? "active" : ""}" data-season="${s.seasonNumber}">Season ${s.seasonNumber}</button>`).join("")}
          </div>
          <div class="episode-list" id="detail-episodes">
            ${episodes.map((ep, idx) => `
              <div class="episode-item" data-ep="${idx}">
                <div>
                  <div style="font-weight:600;font-size:12px">E${ep.episodeNumber || idx + 1} · ${esc(ep.title || `Episode ${ep.episodeNumber || idx + 1}`)}</div>
                  ${ep.overview ? `<div class="muted small">${esc(ep.overview.slice(0, 90))}</div>` : ""}
                </div>
                <span class="btn btn-primary btn-sm">▶</span>
              </div>
            `).join("")}
          </div>
        ` : ""}
      </div>
    `;

    $("detail-close").addEventListener("click", () => $("detail-overlay").classList.add("hidden"));
    if ($("detail-play-movie")) {
      $("detail-play-movie").addEventListener("click", () => {
        iina.postMessage("play", {
          item: {
            kind: "movie",
            id: detail.id,
            title: detail.title,
            poster: detail.posterPath,
            startAt: 0,
          },
        });
        $("detail-overlay").classList.add("hidden");
      });
    }
    $("detail-watchlist").addEventListener("click", async () => {
      const action = inWatchlist ? "remove" : "add";
      const key = isSeries ? `s:${detail.slug}` : `m:${detail.id}`;
      await api("POST", "/me/watchlist", {
        action,
        item: {
          key,
          src: "idlix",
          kind: isSeries ? "series" : "movie",
          title: detail.title,
          id: isSeries ? undefined : detail.id,
          slug: isSeries ? detail.slug : undefined,
          poster: detail.posterPath,
          year: detail.year,
        },
      });
      await loadWatchlist();
      renderDetailSheet(tmdb);
    });

    sheet.querySelectorAll("[data-season]").forEach((el) => {
      el.addEventListener("click", async () => {
        const sn = Number(el.dataset.season);
        currentDetail.selectedSeason = sn;
        const epRes = await api("GET", `/api/v1/series/${encodeURIComponent(detail.slug)}/season/${sn}`);
        currentDetail.episodes = (epRes.ok && epRes.data && epRes.data.season && epRes.data.season.episodes) || [];
        renderDetailSheet(tmdb);
      });
    });

    sheet.querySelectorAll("[data-ep]").forEach((el) => {
      el.addEventListener("click", () => {
        const idx = Number(el.dataset.ep);
        const ep = currentDetail.episodes[idx];
        if (!ep) return;
        iina.postMessage("play", {
          item: {
            kind: "episode",
            id: ep.id,
            title: detail.title,
            label: `S${selectedSeason}E${ep.episodeNumber || idx + 1}`,
            poster: detail.posterPath,
            seriesSlug: detail.slug,
            season: selectedSeason,
            episode: ep.episodeNumber || idx + 1,
            episodes: currentDetail.episodes.map((x, i) => ({
              id: x.id,
              episodeNumber: x.episodeNumber || i + 1,
              label: `S${selectedSeason}E${x.episodeNumber || i + 1}`,
            })),
            startAt: 0,
          },
        });
        $("detail-overlay").classList.add("hidden");
      });
    });
  }

  // --- Player Tools & Settings ---
  function renderTools() {
    const pane = $("tab-tools");
    const np = state.nowPlaying;
    const tracks = tracksState.tracks || [];
    const videoTracks = tracks.filter((t) => t.type === "video");
    const audioTracks = tracks.filter((t) => t.type === "audio");
    const subTracks = tracks.filter((t) => t.type === "sub");
    const user = state.user || {};
    const canPremium = user.role === "premium";

    let nextEp = null;
    let prevEp = null;
    if (np && Array.isArray(np.episodes)) {
      const idx = np.episodes.findIndex((e) => e.id === np.id);
      if (idx > 0) prevEp = np.episodes[idx - 1];
      if (idx >= 0 && idx + 1 < np.episodes.length) nextEp = np.episodes[idx + 1];
    }

    pane.innerHTML = `
      ${np ? `
        <div class="panel">
          <h4>Sedang Diputar</h4>
          <div style="font-weight:700">${esc(np.title)} ${np.label ? `<span class="badge">${esc(np.label)}</span>` : ""}</div>
          <div class="muted small" style="margin:4px 0 8px">
            ${np.usedPremium ? "Mode Premium" : "Mode Free"} · ${formatTime(tracksState.timePos)} / ${formatTime(tracksState.duration)}
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            ${prevEp ? `<button class="btn btn-secondary btn-sm" id="t-prev">‹ Eps Sebelumnya</button>` : ""}
            ${nextEp ? `<button class="btn btn-primary btn-sm" id="t-next">Eps Berikutnya ›</button>` : ""}
            <button class="btn btn-ghost btn-sm" id="t-refresh">↻ Refresh Track</button>
          </div>
        </div>
      ` : ""}

      ${state.isPlayer ? `
        <div class="panel">
          <h4>Kontrol Cepat</h4>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px">
            <button class="btn btn-secondary btn-sm" data-speed="0.75">0.75x</button>
            <button class="btn btn-secondary btn-sm" data-speed="1">1.0x</button>
            <button class="btn btn-secondary btn-sm" data-speed="1.25">1.25x</button>
            <button class="btn btn-secondary btn-sm" data-speed="1.5">1.5x</button>
            <button class="btn btn-secondary btn-sm" data-speed="2">2.0x</button>
          </div>
          <div style="display:flex;align-items:center;gap:6px">
            <span class="muted small">Sub Delay (${tracksState.subDelay.toFixed(1)}s):</span>
            <button class="btn btn-ghost btn-sm" id="sub-minus">-0.5s</button>
            <button class="btn btn-ghost btn-sm" id="sub-reset">0s</button>
            <button class="btn btn-ghost btn-sm" id="sub-plus">+0.5s</button>
          </div>
        </div>

        ${videoTracks.length > 1 ? `
          <div class="panel">
            <h4>Kualitas Video</h4>
            ${videoTracks.map((t) => `
              <div class="track-row ${t.selected ? "selected" : ""}" data-track="vid" data-tid="${t.id}">
                <span>${esc(t.title || `${t["demux-w"] || "?"}x${t["demux-h"] || "?"}`)}</span>
                <span class="muted small">${t["demux-h"] ? `${t["demux-h"]}p` : ""}</span>
              </div>
            `).join("")}
          </div>
        ` : ""}

        ${audioTracks.length > 0 ? `
          <div class="panel">
            <h4>Audio Track</h4>
            ${audioTracks.map((t) => `
              <div class="track-row ${t.selected ? "selected" : ""}" data-track="aid" data-tid="${t.id}">
                <span>${esc(t.title || t.lang || `Audio ${t.id}`)}</span>
                <span class="muted small">${esc(t.lang || "")}</span>
              </div>
            `).join("")}
          </div>
        ` : ""}

        <div class="panel">
          <h4>Subtitle Aktif</h4>
          <div class="track-row ${subTracks.every((t) => !t.selected) ? "selected" : ""}" data-track="sid" data-tid="no">
            <span>Matikan Subtitle</span>
          </div>
          ${subTracks.map((t) => `
            <div class="track-row ${t.selected ? "selected" : ""}" data-track="sid" data-tid="${t.id}">
              <span>${esc(t.title || t.lang || `Sub ${t.id}`)}</span>
              <span class="muted small">${esc(t.lang || "")}</span>
            </div>
          `).join("")}
        </div>

        <div class="panel">
          <h4>Cari Subtitle Online</h4>
          <div class="search-bar">
            <input type="text" id="sub-q" class="input" placeholder="Judul film / series..." value="${esc((np && np.title) || "")}" />
            <button class="btn btn-primary btn-sm" id="sub-search-btn">Cari</button>
          </div>
          <div id="sub-results">
            ${onlineSubs.map((s, idx) => `
              <div class="track-row" data-onlinesub="${idx}">
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(s.label || s.name || s.release || "Subtitle")}</span>
                <span class="badge">${esc(s.lang || "id")}</span>
              </div>
            `).join("")}
          </div>
        </div>
      ` : ""}

      <div class="panel">
        <h4>Akun & Pengaturan</h4>
        <div class="muted small" style="margin-bottom:8px">${esc(user.email || user.name || "Pengguna Chica")} · Role: <b>${esc(user.role || "viewer")}</b></div>
        ${canPremium ? `
          <div class="switch-row">
            <span>Mode Premium (tanpa gate)</span>
            <input type="checkbox" id="pref-prem" ${state.premiumOn ? "checked" : ""} />
          </div>
        ` : ""}
        <div class="switch-row">
          <span>Muat Subtitle Otomatis</span>
          <input type="checkbox" id="pref-autosub" ${state.autoSub ? "checked" : ""} />
        </div>
        <div class="switch-row">
          <span>Lanjut Episode Otomatis</span>
          <input type="checkbox" id="pref-autoqueue" ${state.autoQueue ? "checked" : ""} />
        </div>
        <button class="btn btn-ghost btn-full" id="btn-logout" style="margin-top:10px">Keluar Akun</button>
      </div>
    `;

    if ($("t-prev") && prevEp) $("t-prev").addEventListener("click", () => iina.postMessage("play", { item: { ...np, id: prevEp.id, label: prevEp.label, episode: prevEp.episodeNumber, startAt: 0 } }));
    if ($("t-next") && nextEp) $("t-next").addEventListener("click", () => iina.postMessage("play", { item: { ...np, id: nextEp.id, label: nextEp.label, episode: nextEp.episodeNumber, startAt: 0 } }));
    if ($("t-refresh")) $("t-refresh").addEventListener("click", () => iina.postMessage("tracks-refresh", {}));

    pane.querySelectorAll("[data-speed]").forEach((el) => {
      el.addEventListener("click", () => iina.postMessage("mpv-set", { prop: "speed", value: Number(el.dataset.speed) }));
    });
    if ($("sub-minus")) $("sub-minus").addEventListener("click", () => iina.postMessage("mpv-set", { prop: "sub-delay", value: Number((tracksState.subDelay - 0.5).toFixed(2)) }));
    if ($("sub-reset")) $("sub-reset").addEventListener("click", () => iina.postMessage("mpv-set", { prop: "sub-delay", value: 0 }));
    if ($("sub-plus")) $("sub-plus").addEventListener("click", () => iina.postMessage("mpv-set", { prop: "sub-delay", value: Number((tracksState.subDelay + 0.5).toFixed(2)) }));

    pane.querySelectorAll("[data-track]").forEach((el) => {
      el.addEventListener("click", () => {
        const val = el.dataset.tid === "no" ? "no" : Number(el.dataset.tid);
        iina.postMessage("mpv-set", { prop: el.dataset.track, value: val });
      });
    });

    if ($("sub-search-btn")) {
      $("sub-search-btn").addEventListener("click", async () => {
        const title = $("sub-q").value.trim();
        if (!title) return;
        $("sub-results").innerHTML = `<p class="muted small">Mencari subtitle...</p>`;
        const kind = np && np.kind === "episode" ? "tv" : "movie";
        const extra = np && np.kind === "episode" ? `&season=${np.season || 1}&episode=${np.episode || 1}` : "";
        const r = await api("GET", `/subs/search?title=${encodeURIComponent(title)}&kind=${kind}&langs=id,en${extra}`);
        onlineSubs = (r.ok && r.data && (r.data.results || r.data.items || (Array.isArray(r.data) ? r.data : []))) || [];
        renderTools();
      });
    }

    pane.querySelectorAll("[data-onlinesub]").forEach((el) => {
      el.addEventListener("click", () => {
        const s = onlineSubs[Number(el.dataset.onlinesub)];
        if (!s) return;
        const url = s.url || (s.token ? `/subs/file/${s.token}.vtt` : "");
        if (url) iina.postMessage("sub-add-online", { url, label: s.label || s.name || "Online", lang: s.lang || "id" });
      });
    });

    if ($("pref-prem")) $("pref-prem").addEventListener("change", (e) => iina.postMessage("set-prefs", { premiumOn: e.target.checked }));
    if ($("pref-autosub")) $("pref-autosub").addEventListener("change", (e) => iina.postMessage("set-prefs", { autoSub: e.target.checked }));
    if ($("pref-autoqueue")) $("pref-autoqueue").addEventListener("change", (e) => iina.postMessage("set-prefs", { autoQueue: e.target.checked }));
    $("btn-logout").addEventListener("click", () => iina.postMessage("auth-logout", {}));
  }

  // --- Nobar / Syncroom ---
  function getSyncGuestToken(server, name) {
    return new Promise((resolve, reject) => {
      const reqId = ++reqSeq;
      pendingGuestReqs.set(reqId, (res) => {
        if (res && res.ok && res.token) resolve(res.token);
        else reject(new Error((res && res.error) || "syncroom guest error"));
      });
      iina.postMessage("sync-guest", { reqId, serverUrl: server, name });
    });
  }

  function mediaRefOf(item) {
    if (!item || !item.id) return null;
    return {
      id: `idlix:${item.kind}:${item.id}`,
      title: item.title,
      durationSec: tracksState.duration > 0 ? Math.round(tracksState.duration) : undefined,
      meta: {
        app: "tontonan",
        kind: item.kind,
        id: item.id,
        title: item.title,
        label: item.label || null,
        poster: item.poster || null,
        seriesSlug: item.seriesSlug || null,
      },
    };
  }

  const mpvAdapter = {
    capabilities: { rateControl: true, seekable: true },
    load(media, opts) {
      const meta = media && media.meta;
      if (!meta || !meta.id) return Promise.resolve();
      const startAt = typeof opts.startAt === "function" ? opts.startAt() : 0;
      return new Promise((resolve) => {
        loadWaiter = resolve;
        setTimeout(() => {
          if (loadWaiter === resolve) {
            loadWaiter = null;
            resolve();
          }
        }, 10000);
        iina.postMessage("play", {
          item: {
            kind: meta.kind || "movie",
            id: meta.id,
            title: meta.title || media.title || "Tontonan",
            label: meta.label || null,
            poster: meta.poster || null,
            seriesSlug: meta.seriesSlug || null,
            startAt: Number(startAt || 0),
            autoplay: opts.autoplay !== false,
          },
        });
      });
    },
    getTime() { return tracksState.timePos || 0; },
    isPaused() { return Boolean(tracksState.pause); },
    isBuffering() { return false; },
    play() {
      iina.postMessage("mpv-set", { prop: "pause", value: false });
      return Promise.resolve("ok");
    },
    pause() { iina.postMessage("mpv-set", { prop: "pause", value: true }); },
    seek(t) { iina.postMessage("mpv-cmd", { cmd: "seek", args: [String(t), "absolute"] }); },
    setRate(r) { iina.postMessage("mpv-set", { prop: "speed", value: r }); },
    on(ev, cb) {
      if (!mpvListeners.has(ev)) mpvListeners.set(ev, new Set());
      mpvListeners.get(ev).add(cb);
      return () => mpvListeners.get(ev).delete(cb);
    },
  };

  function randomRoomCode() {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let out = "";
    for (let i = 0; i < 6; i++) out += chars[Math.floor(Math.random() * chars.length)];
    return out;
  }

  function leaveRoom() {
    if (!nobar) return;
    try { if (nobar.sync) nobar.sync.stop(); } catch (_) {}
    try { if (nobar.statsTimer) clearInterval(nobar.statsTimer); } catch (_) {}
    try { if (nobar.client) nobar.client.close(); } catch (_) {}
    nobar = null;
    if (activeTab === "nobar") renderNobar();
  }

  async function joinOrCreateRoom(code, create, pin) {
    if (!window.Syncroom || !window.Syncroom.RoomClient) {
      alert("Syncroom SDK belum termuat");
      return;
    }
    leaveRoom();

    const cfg = await api("GET", "/config");
    if (cfg.ok && cfg.data && cfg.data.syncroomUrl) {
      syncroomUrl = cfg.data.syncroomUrl.replace(/\/+$/, "");
    }

    const cleanCode = (code || randomRoomCode()).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
    const client = new window.Syncroom.RoomClient({
      url: syncroomUrl.replace(/^http/, "ws") + "/v1/ws",
      token: () => getSyncGuestToken(syncroomUrl, state.nobarName || "IINA"),
      room: cleanCode,
      name: state.nobarName || "IINA",
      create: Boolean(create),
      pin: pin || undefined,
    });

    const session = {
      code: cleanCode,
      client,
      sync: null,
      status: "connecting",
      syncStatus: "idle",
      drift: null,
      error: null,
      pin: null,
      stats: {},
      reactions: [],
      statsTimer: null,
    };
    nobar = session;

    client.on("status", (s) => {
      if (nobar !== session) return;
      session.status = s;
      if (s === "joined" && !session.sync) {
        session.sync = new window.Syncroom.SyncController(client, mpvAdapter);
        session.sync.onStatus((st) => {
          if (nobar !== session) return;
          session.syncStatus = st.status;
          session.drift = st.drift;
          if (activeTab === "nobar") renderNobar();
        });
        session.sync.start();
        if (state.nowPlaying && client.view && client.view.isHost && !client.view.media) {
          const ref = mediaRefOf(state.nowPlaying);
          if (ref) client.setMedia(ref, tracksState.timePos || 0);
        }
      }
      if (activeTab === "nobar") renderNobar();
    });

    client.on("snapshot", () => { if (nobar === session && activeTab === "nobar") renderNobar(); });
    client.on("event", () => { if (nobar === session && activeTab === "nobar") renderNobar(); });
    client.on("private", (e) => {
      if (nobar !== session) return;
      if (e.type === "pin") session.pin = e.pin;
      if (e.type === "stats") session.stats = Object.fromEntries(client.memberStats);
      if (e.type === "ephemeral" && e.channel === "react" && e.payload) {
        session.reactions.push(`${e.payload} (${e.from || "?"})`);
        if (session.reactions.length > 5) session.reactions.shift();
      }
      if (activeTab === "nobar") renderNobar();
    });
    client.on("joinError", (reason) => {
      if (nobar !== session) return;
      session.error = `Gagal masuk room: ${reason}`;
      if (activeTab === "nobar") renderNobar();
    });
    client.on("kicked", ({ blocked }) => {
      if (nobar !== session) return;
      session.error = blocked ? "Kamu diblokir dari room ini" : "Kamu dikeluarkan dari room";
      if (activeTab === "nobar") renderNobar();
    });

    session.statsTimer = setInterval(() => {
      if (nobar === session && activeTab === "nobar") renderNobar();
    }, 2500);

    renderNobar();
  }

  async function refreshLobbyAndRenderNobar() {
    if (!nobar) {
      const r = await api("GET", "/lobby");
      if (r.ok && r.data && Array.isArray(r.data.rooms)) {
        lobbyRooms = r.data.rooms;
      }
    }
    renderNobar();
  }

  function renderNobar() {
    const pane = $("tab-nobar");
    if (!nobar) {
      pane.innerHTML = `
        <div class="panel">
          <h4>Profil Nobar</h4>
          <div class="search-bar" style="margin-bottom:0">
            <input type="text" id="nobar-name" class="input" value="${esc(state.nobarName || "IINA")}" placeholder="Nama tampilan..." />
            <button class="btn btn-secondary btn-sm" id="nobar-save-name">Simpan</button>
          </div>
        </div>

        <div class="panel">
          <h4>Buat atau Gabung Room</h4>
          <div class="search-bar">
            <input type="text" id="nobar-code" class="input" placeholder="Kode 6 huruf (mis. ABC123)" maxlength="6" style="text-transform:uppercase" />
            <input type="password" id="nobar-pin" class="input" placeholder="PIN (opsional)" style="max-width:110px" />
          </div>
          <div style="display:flex;gap:8px">
            <button class="btn btn-primary" id="nobar-join" style="flex:1">Gabung Room</button>
            <button class="btn btn-secondary" id="nobar-create" style="flex:1">Buat Room Baru</button>
          </div>
        </div>

        <div class="panel">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
            <h4 style="margin:0">Room Terbuka (Lobby)</h4>
            <button class="btn btn-ghost btn-sm" id="nobar-refresh-lobby">↻</button>
          </div>
          ${lobbyRooms.length
            ? lobbyRooms.map((r) => `
              <div class="lobby-card">
                <div style="min-width:0">
                  <div style="font-weight:700;font-size:12px">${esc(r.title || "Belum ada film")}</div>
                  <div class="muted small">${esc(r.code)} · ${r.members || 1} orang ${r.label ? `· ${esc(r.label)}` : ""}</div>
                </div>
                <button class="btn btn-primary btn-sm" data-lobby-join="${esc(r.code)}">Gabung</button>
              </div>
            `).join("")
            : `<p class="muted small" style="margin:0">Belum ada room publik yang aktif.</p>`}
        </div>
      `;

      $("nobar-save-name").addEventListener("click", () => {
        const name = $("nobar-name").value.trim();
        if (name) iina.postMessage("set-prefs", { nobarName: name });
      });
      $("nobar-join").addEventListener("click", () => {
        const c = $("nobar-code").value.trim();
        const p = $("nobar-pin").value.trim();
        if (c) void joinOrCreateRoom(c, false, p);
      });
      $("nobar-create").addEventListener("click", () => {
        const p = $("nobar-pin").value.trim();
        void joinOrCreateRoom(randomRoomCode(), true, p);
      });
      $("nobar-refresh-lobby").addEventListener("click", () => void refreshLobbyAndRenderNobar());
      pane.querySelectorAll("[data-lobby-join]").forEach((el) => {
        el.addEventListener("click", () => void joinOrCreateRoom(el.dataset.lobbyJoin, false, ""));
      });
      return;
    }

    const v = nobar.client && nobar.client.view;
    const isHost = Boolean(v && v.isHost);
    const canControl = Boolean(v && v.canControl);
    const members = (v && v.members) || [];
    const chat = (v && v.chat) || [];
    const requests = (v && v.requests) || [];
    const mediaTitle = (v && v.media && v.media.title) || "Belum ada video dipilih";
    const driftTxt = nobar.drift != null ? `${Math.round(nobar.drift * 1000)}ms` : "-";
    const shareUrl = `${state.serverUrl}/nonton?room=${nobar.code}${nobar.pin ? `#pin=${nobar.pin}` : ""}`;

    pane.innerHTML = `
      <div class="panel">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px">
          <div>
            <div class="room-code">${esc(nobar.code)}</div>
            <div class="muted small">${esc(nobar.status)} · sync: <b>${esc(nobar.syncStatus)}</b> (${driftTxt})</div>
          </div>
          <button class="btn btn-ghost btn-sm" id="nobar-leave">Keluar</button>
        </div>
        ${nobar.error ? `<p style="color:#f87171;font-size:12px;margin:6px 0">${esc(nobar.error)}</p>` : ""}
        ${nobar.pin ? `<div class="muted small" style="margin-bottom:6px">PIN Room: <b>${esc(nobar.pin)}</b></div>` : ""}
        <div style="font-size:12px;margin-bottom:8px"><b>Video Room:</b> ${esc(mediaTitle)}</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button class="btn btn-secondary btn-sm" id="nobar-share">Buka Link Undangan</button>
          ${isHost && state.nowPlaying ? `<button class="btn btn-primary btn-sm" id="nobar-push-media">Putar Video Ini ke Room</button>` : ""}
          ${!canControl ? `<button class="btn btn-secondary btn-sm" id="nobar-req-ctrl">Minta Kontrol</button>` : ""}
        </div>
      </div>

      ${isHost ? `
        <div class="panel">
          <h4>Pengaturan Host</h4>
          <div class="switch-row">
            <span>Semua anggota boleh kontrol</span>
            <input type="checkbox" id="nobar-anyone" ${v && v.anyoneCanControl ? "checked" : ""} />
          </div>
          ${requests.length ? `
            <div style="margin-top:8px">
              <div class="muted small" style="margin-bottom:4px">Permintaan Kontrol:</div>
              ${requests.map((r) => `
                <div class="member-row">
                  <span>${esc(r.name)} (${esc(r.action)})</span>
                  <button class="btn btn-primary btn-sm" data-grant="${esc(r.from)}">Izinkan</button>
                </div>
              `).join("")}
            </div>
          ` : ""}
        </div>
      ` : ""}

      <div class="panel">
        <h4>Anggota (${members.length})</h4>
        ${members.map((m) => {
          const st = nobar.stats[m.id];
          const ping = st && st.pingMs != null ? `${Math.round(st.pingMs)}ms` : "";
          return `
            <div class="member-row">
              <span>${esc(m.name)} ${v && v.hostId === m.id ? `<span class="badge premium">HOST</span>` : ""} ${ping ? `<span class="muted small">${ping}</span>` : ""}</span>
              ${isHost && v && v.hostId !== m.id ? `<button class="btn btn-ghost btn-sm" data-kick="${esc(m.id)}">Kick</button>` : ""}
            </div>
          `;
        }).join("")}
      </div>

      <div class="panel">
        <h4>Chat & Reaksi</h4>
        ${nobar.reactions.length ? `<div class="muted small" style="margin-bottom:6px">${esc(nobar.reactions.join(" · "))}</div>` : ""}
        <div class="react-row">
          ${["🔥", "😂", "😮", "😭", "❤️"].map((e) => `<button class="btn btn-secondary btn-sm" data-react="${e}">${e}</button>`).join("")}
        </div>
        <div class="chat-box" id="nobar-chat-box">
          ${chat.length
            ? chat.slice(-30).map((c) => `<div class="chat-msg"><b>${esc(c.name || "User")}:</b> ${esc(c.text)}</div>`).join("")
            : `<div class="muted small">Belum ada chat.</div>`}
        </div>
        <div class="search-bar" style="margin-bottom:0">
          <input type="text" id="nobar-chat-input" class="input" placeholder="Tulis pesan..." />
          <button class="btn btn-primary btn-sm" id="nobar-chat-send">Kirim</button>
        </div>
      </div>
    `;

    $("nobar-leave").addEventListener("click", leaveRoom);
    $("nobar-share").addEventListener("click", () => iina.postMessage("open-url", { url: shareUrl }));
    if ($("nobar-push-media")) {
      $("nobar-push-media").addEventListener("click", () => {
        const ref = mediaRefOf(state.nowPlaying);
        if (ref) nobar.client.setMedia(ref, tracksState.timePos || 0);
      });
    }
    if ($("nobar-req-ctrl")) {
      $("nobar-req-ctrl").addEventListener("click", () => nobar.client.requestControl("play"));
    }
    if ($("nobar-anyone")) {
      $("nobar-anyone").addEventListener("change", (e) => {
        nobar.client.setPolicy({ anyoneCanControl: e.target.checked });
      });
    }
    pane.querySelectorAll("[data-grant]").forEach((el) => {
      el.addEventListener("click", () => nobar.client.grantControl(el.dataset.grant, true));
    });
    pane.querySelectorAll("[data-kick]").forEach((el) => {
      el.addEventListener("click", () => nobar.client.kick(el.dataset.kick, false));
    });
    pane.querySelectorAll("[data-react]").forEach((el) => {
      el.addEventListener("click", () => nobar.client.ephemeral("react", el.dataset.react));
    });
    const sendChat = () => {
      const text = $("nobar-chat-input").value.trim();
      if (!text) return;
      nobar.client.chat(text);
      $("nobar-chat-input").value = "";
    };
    $("nobar-chat-send").addEventListener("click", sendChat);
    $("nobar-chat-input").addEventListener("keydown", (e) => { if (e.key === "Enter") sendChat(); });
  }

  iina.postMessage("ready", {});
})();
