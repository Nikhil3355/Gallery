"use strict";

document.addEventListener("DOMContentLoaded", () => {
  const $ = id => document.getElementById(id);
  const API = () => window.GalleryAPI;
  const signedIn = () => !!API()?.isSignedIn();
  const DEMO_PIN = "123456", PAGE_SIZE = 24, PHOTO_PAGE_SIZE = 30, MAX_PARALLEL = 4;
  const HEART_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>';

  /* ---------- tiny helpers ---------- */
  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  const hex = u8 => Array.from(u8, b => b.toString(16).padStart(2, "0")).join("");
  const coded = (msg, code) => { const e = new Error(msg); e.code = code; return e; };
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  const fk = (type, id) => `${type}:${id}`;

  const toastBox = $("toasts");
  function toast(message, type = "info", ms = 4200, action = null) {
    const t = el("div", `toast ${type}`); t.appendChild(el("span", "", message)); toastBox.appendChild(t);
    const close = () => { t.classList.remove("show"); setTimeout(() => t.remove(), 300); };
    if (action) { const b = el("button", "toast-action", action.label); b.type = "button"; b.addEventListener("click", () => { close(); action.onClick(); }); t.appendChild(b); }
    requestAnimationFrame(() => t.classList.add("show")); setTimeout(close, ms);
  }
  function busyToast(message) {
    const t = el("div", "toast show busy"); t.appendChild(el("span", "", message)); toastBox.appendChild(t);
    return () => { t.classList.remove("show"); setTimeout(() => t.remove(), 300); };
  }

  /* ---------- element refs ---------- */
  const pinScreen = $("pinScreen"), pinForm = $("pinForm"), pinInput = $("pinInput"), pinError = $("pinError");
  const topbar = $("topbar"), connectionStatus = $("connectionStatus"), connectionLabel = $("connectionLabel");
  const googleBtn = $("googleSignInButton"), themeToggle = $("themeToggle"), lockBtn = $("lockGalleryButton");
  const galleryList = $("galleryList"), detail = $("actressDetail");
  const searchInput = $("searchInput"), sortSelect = $("sortSelect"), alphabet = $("alphabet");
  const actressGrid = $("actressGrid"), actressPager = $("actressPager"), resultCount = $("resultCount"), lastSynced = $("lastSynced");
  const photoGrid = $("photoGrid"), photoPager = $("photoPager"), detailMessage = $("detailMessage");
  const viewer = $("imageViewer"), viewerImage = $("viewerImage"), viewerCaption = $("viewerCaption"), viewerSpinner = $("viewerSpinner"), viewerFav = $("viewerFav");
  const viewerPrev = $("viewerPrev"), viewerNext = $("viewerNext");
  const unlockModal = $("unlockModal"), unlockForm = $("unlockForm"), unlockInput = $("unlockPassword"), unlockError = $("unlockError"), unlockHint = $("unlockHint");
  const UNLOCK_HINT = unlockHint.textContent;
  const unlockBar = $("unlockBar"), viewerCover = $("viewerCover"), resetCoverBtn = $("resetCover");

  /* ---------- state ---------- */
  let actresses = [], actressPage = 1, selectedLetter = "ALL";
  let selectedActress = null, photoRecords = [], photoPage = 1, photoFilter = "all";
  let detailOpen = false, detailOrigin = "gallery", currentTab = "gallery";
  let favoriteItems = new Map();          // "type:id" -> {type,id,name}
  let viewCounts = {}; try { viewCounts = JSON.parse(localStorage.getItem("gallery-view-counts") || "{}"); } catch (_) {}
  const viewedKey = id => `actress:${String(id)}`;
  function markViewed(key) { viewCounts[key] = (Number(viewCounts[key]) || 0) + 1; try { localStorage.setItem("gallery-view-counts", JSON.stringify(viewCounts)); } catch (_) {} }
  const actressById = id => actresses.find(a => String(a.id) === String(id));
  const actressName = id => actressById(id)?.name || "Photo";
  const photoLabel = r => `${actressName(r.actressId)} · photo`;

  /* ---------- theme ---------- */
  function setTheme(theme) {
    document.documentElement.dataset.theme = theme; const light = theme === "light";
    themeToggle.textContent = light ? "🌙" : "☀️";
    themeToggle.setAttribute("aria-label", light ? "Switch to dark mode" : "Switch to light mode");
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", light ? "#f3f4fa" : "#090a11");
    try { localStorage.setItem("gallery-theme", theme); } catch (_) {}
  }
  let savedTheme = "dark"; try { savedTheme = localStorage.getItem("gallery-theme") || "dark"; } catch (_) {}
  setTheme(savedTheme === "light" ? "light" : "dark");
  themeToggle.addEventListener("click", () => setTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light"));

  /* ---------- PIN screen ---------- */
  function unlockUi() { pinScreen.hidden = true; document.body.classList.remove("locked"); }
  function lockUi() { pinScreen.hidden = false; document.body.classList.add("locked"); pinInput.value = ""; pinError.textContent = ""; pinInput.focus(); }
  let pinOk = false; try { pinOk = sessionStorage.getItem("gallery-pin-ok") === "1"; } catch (_) {}
  if (pinOk) unlockUi(); else lockUi();
  pinForm.addEventListener("submit", e => {
    e.preventDefault();
    if (pinInput.value === DEMO_PIN) { try { sessionStorage.setItem("gallery-pin-ok", "1"); } catch (_) {} unlockUi(); }
    else { pinError.textContent = "Incorrect PIN. Please try again."; pinInput.value = ""; pinInput.focus(); }
  });
  lockBtn.addEventListener("click", () => lockNow());

  /* ---------- connection status ---------- */
  let everSignedIn = false, lastConn = null;
  function updateConnection() {
    const on = signedIn(); if (on) everSignedIn = true;
    updateUnlockBar();
    const state = on ? "on" : everSignedIn ? "expired" : "off";
    if (state === lastConn) return; lastConn = state;
    connectionStatus.dataset.state = state;
    connectionLabel.textContent = { on: "Connected", expired: "Session expired", off: "Not connected" }[state];
    googleBtn.textContent = on ? "Connected ✓" : state === "expired" ? "Reconnect" : "Sign in";
    if (state === "expired") toast("Your Google session expired. Tap Reconnect to continue.", "error", 6000);
  }
  setInterval(updateConnection, 15000);

  /* ---------- encryption password + key cache ---------- */
  let password = "", decryptOk = 0, decryptFail = 0;
  const keyCache = new Map();
  function updateUnlockBar() { unlockBar.hidden = !(signedIn() && !password); }   // button appears after sign-in until the password is entered
  function setPassword(v) { password = v; keyCache.clear(); decryptOk = 0; decryptFail = 0; updateUnlockBar(); }
  $("unlockPhotosButton").addEventListener("click", () => ensurePassword());
  let unlockPending = null, unlockResolve = null;
  function askPassword(hint) {
    if (unlockPending) return unlockPending;
    unlockHint.textContent = hint || UNLOCK_HINT; unlockInput.value = ""; unlockError.textContent = ""; unlockModal.hidden = false;
    setTimeout(() => unlockInput.focus(), 40);
    unlockPending = new Promise(res => { unlockResolve = res; });
    return unlockPending;
  }
  function finishUnlock(ok) { unlockModal.hidden = true; const r = unlockResolve; unlockPending = null; unlockResolve = null; r && r(ok); }
  unlockForm.addEventListener("submit", e => {
    e.preventDefault(); const v = unlockInput.value;
    if (v.length < 12) { unlockError.textContent = "The encryption password must contain at least 12 characters."; return; }
    setPassword(v); unlockInput.value = ""; finishUnlock(true);
  });
  $("unlockCancel").addEventListener("click", () => finishUnlock(false));
  async function ensurePassword() { if (password) return true; const ok = await askPassword(); if (ok) refreshViews(); return ok; }

  function getKey(salt) {
    const id = hex(salt);
    if (!keyCache.has(id)) {
      const pw = password;
      const p = (async () => {
        const mat = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveKey"]);
        return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: 600000, hash: "SHA-256" }, mat, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
      })();
      p.catch(() => keyCache.delete(id)); keyCache.set(id, p);
    }
    return keyCache.get(id);
  }
  async function decryptPG02(buffer) {
    const bytes = new Uint8Array(buffer);
    if (bytes.length < 48) throw coded("Encrypted file is too short to be PG02.", "FORMAT");
    if (new TextDecoder().decode(bytes.slice(0, 4)) !== "PG02") throw coded("PG02 marker was not found.", "FORMAT");
    const salt = bytes.slice(4, 20), iv = bytes.slice(20, 32), ciphertext = bytes.slice(32);
    const key = await getKey(salt);            // derived once per salt, not once per image
    try { const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext); decryptOk++; return new Blob([plain]); }
    catch (_) { decryptFail++; if (decryptOk === 0 && decryptFail >= 2) handleWrongPassword(); throw coded("Wrong password or damaged file.", "DECRYPT"); }
  }
  function handleWrongPassword() {
    if (!password) return; setPassword("");
    askPassword("That password didn't open your photos. Please try again.").then(ok => ok && refreshViews());
  }

  /* ---------- decrypted image cache + download queue ---------- */
  const urlCache = new Map(), queue = []; let active = 0;
  function pump() { while (active < MAX_PARALLEL && queue.length) { const j = queue.shift(); active++; j.fn().then(j.res, j.rej).finally(() => { active--; pump(); }); } }
  const limited = fn => new Promise((res, rej) => { queue.push({ fn, res, rej }); pump(); });
  let lockEpoch = 0;                       // bumps on every lock so in-flight decrypts can't leak plaintext afterwards
  function getBlobUrl(fileId, priority = false) {
    if (urlCache.has(fileId)) return urlCache.get(fileId);
    const run = async () => {
      if (!password) throw coded("Locked", "LOCKED");
      const epoch = lockEpoch;
      const enc = await API().getEncryptedFile(fileId); const blob = await decryptPG02(enc);
      if (epoch !== lockEpoch) throw coded("Locked", "LOCKED");
      return URL.createObjectURL(blob);
    };
    const p = priority ? run() : limited(run);
    urlCache.set(fileId, p); p.catch(() => urlCache.delete(fileId)); return p;
  }
  const getImageUrl = (record, priority = false) => getBlobUrl(record.driveFileId, priority);
  // Small encrypted thumbnail when one exists (fast); full photo otherwise or if the thumbnail can't be read.
  function getThumbUrl(record, priority = false) {
    if (!record.thumbFileId) return getImageUrl(record, priority);
    return getBlobUrl(record.thumbFileId, priority).catch(e => { if (e.code === "LOCKED" || e.code === "DECRYPT") throw e; return getImageUrl(record, priority); });
  }
  const friendlyError = e => e.code === "LOCKED" ? "Locked · tap to unlock" : e.code === "DECRYPT" ? "Wrong password" : (e.message || "Could not load").slice(0, 80);

  /* ---------- favourites ---------- */
  function setFavButtonState(btn, on) {
    btn.setAttribute("aria-pressed", String(on));
    btn.setAttribute("aria-label", on ? "Remove from favourites" : "Add to favourites");
  }
  function syncFavButtons(key) {
    const on = favoriteItems.has(key);
    document.querySelectorAll(".fav-btn").forEach(b => { if (b.dataset.favKey === key) setFavButtonState(b, on); });
  }
  function makeFavButton(type, id, name) {
    const b = el("button", "fav-btn"); b.type = "button"; b.dataset.favKey = fk(type, id); b.innerHTML = HEART_SVG;
    setFavButtonState(b, favoriteItems.has(b.dataset.favKey));
    b.addEventListener("click", e => { e.stopPropagation(); toggleFavorite(type, id, name); });
    return b;
  }
  const favPending = new Set();
  async function toggleFavorite(type, id, name) {
    if (!signedIn()) { toast("Sign in with Google to save favourites.", "error"); return; }
    const key = fk(type, id); if (favPending.has(key)) return; favPending.add(key);
    const prev = favoriteItems.get(key), was = !!prev;
    if (was) favoriteItems.delete(key); else favoriteItems.set(key, { type, id: String(id), name: name || "" });
    syncFavButtons(key); afterFavChange();                 // instant feedback
    try { await API().setFavorite(type, String(id), name || "", !was); }
    catch (e) {                                             // roll back and tell the user why
      if (was) favoriteItems.set(key, prev); else favoriteItems.delete(key);
      syncFavButtons(key); afterFavChange();
      toast(`Couldn't save favourite: ${e.message || e}`, "error", 6500);
    } finally { favPending.delete(key); }
  }
  function afterFavChange() {
    updateStats();
    favDirty = true; if (currentTab === "favorites" && !detailOpen) renderFavorites();
    if (detailOpen && photoFilter === "favorites") renderPhotos();
  }
  async function loadFavorites() {
    const items = await API().getFavorites();
    favoriteItems = new Map(items.map(i => [fk(i.type, i.id), i]));
  }

  /* ---------- catalogue ---------- */
  async function refreshCatalogue(announce = true) {
    if (!signedIn()) { toast("Sign in with Google first.", "error"); return; }
    $("refreshGalleryButton").disabled = true; lastSynced.textContent = "Syncing…";
    try {
      const [cat] = await Promise.all([API().getCatalogue(), loadFavorites().catch(e => toast(`Favourites unavailable: ${e.message}`, "error", 6000))]);
      actresses = cat; lastSynced.textContent = `Synced ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
      favDirty = true; renderActresses(); populateUploadActresses(); updateStats(); if (currentTab === "favorites") renderFavorites();
      if (announce) toast(`Loaded ${actresses.length} actresses.`, "success", 2500);
    } catch (e) { lastSynced.textContent = "Sync failed"; toast(`Could not load gallery: ${e.message}`, "error", 6500); }
    finally { $("refreshGalleryButton").disabled = false; updateConnection(); }
  }
  function updateStats() {
    $("heroStats").hidden = !actresses.length;
    $("statActresses").textContent = actresses.length.toLocaleString();
    $("statImages").textContent = actresses.reduce((s, a) => s + (Number(a.imageCount) || 0), 0).toLocaleString();
    $("statFavorites").textContent = favoriteItems.size.toLocaleString();
  }
  googleBtn.addEventListener("click", async () => {
    googleBtn.disabled = true;
    try { await API().signIn(); updateConnection(); await refreshCatalogue(false); if (!password) toast("Signed in. Tap “Enter decryption password” to view your photos.", "success", 5000); }
    catch (e) { toast(`Sign-in failed: ${e.message || e}`, "error", 6000); }
    finally { googleBtn.disabled = false; }
  });
  $("refreshGalleryButton").addEventListener("click", () => refreshCatalogue(true));
  function refreshViews() { favDirty = true; if (!detailOpen) renderActresses(); else { renderPhotos(); listStale = true; } if (currentTab === "favorites") renderFavorites(); }

  /* ---------- pager ---------- */
  function createPager(container, page, pageCount, onPage) {
    container.replaceChildren(); if (pageCount <= 1) return;
    const add = (label, target, disabled = false, active = false) => { const b = el("button", active ? "active" : "", label); b.type = "button"; b.disabled = disabled; b.addEventListener("click", () => onPage(target)); container.appendChild(b); };
    add("‹", page - 1, page <= 1);
    const pages = [...new Set([1, pageCount, page - 1, page, page + 1])].filter(n => n >= 1 && n <= pageCount).sort((a, b) => a - b);
    pages.forEach((n, i) => { if (i && n - pages[i - 1] > 1) container.appendChild(el("span", "pager-info", "…")); add(String(n), n, false, n === page); });
    add("›", page + 1, page >= pageCount);
  }

  /* ---------- actress list ---------- */
  ["ALL", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].forEach(l => {
    const b = el("button", "letter" + (l === "ALL" ? " active" : ""), l === "ALL" ? "All" : l); b.type = "button"; b.dataset.letter = l; alphabet.appendChild(b);
  });
  alphabet.addEventListener("click", e => {
    const b = e.target.closest("button[data-letter]"); if (!b) return;
    selectedLetter = b.dataset.letter; actressPage = 1;
    alphabet.querySelectorAll(".letter").forEach(x => x.classList.toggle("active", x === b)); renderActresses(); saveUi();
  });
  searchInput.addEventListener("input", debounce(() => { actressPage = 1; renderActresses(); }, 120));
  sortSelect.addEventListener("change", () => { actressPage = 1; renderActresses(); saveUi(); });

  function filteredSortedActresses() {
    const q = searchInput.value.trim().toLocaleLowerCase(), sort = sortSelect.value;
    const rows = actresses.filter(a => a.name.toLocaleLowerCase().includes(q) && (selectedLetter === "ALL" || a.name.toLocaleUpperCase().startsWith(selectedLetter)));
    rows.sort((a, b) => {
      if (sort === "most") return b.imageCount - a.imageCount || a.name.localeCompare(b.name);
      if (sort === "least") return a.imageCount - b.imageCount || a.name.localeCompare(b.name);
      if (sort === "viewed") return (Number(viewCounts[viewedKey(b.id)]) || 0) - (Number(viewCounts[viewedKey(a.id)]) || 0) || a.name.localeCompare(b.name);
      if (sort === "za") return b.name.localeCompare(a.name);
      if (sort === "recent") return String(b.dateAdded || "").localeCompare(String(a.dateAdded || "")) || a.name.localeCompare(b.name);
      return a.name.localeCompare(b.name);
    });
    return rows;
  }

  function createActressCard(a) {
    const card = el("article", "actress-card"); card.tabIndex = 0; card.setAttribute("role", "button");
    card.setAttribute("aria-label", `Open ${a.name}, ${a.imageCount} images`); card.dataset.actressId = a.id;
    const media = el("div", "card-media");
    media.appendChild(el("span", "cover-placeholder", a.name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join("")));
    const info = el("div", "card-info"); info.append(el("h3", "", a.name), el("p", "", `${Number(a.imageCount) || 0} images`));
    if (a.instagramURL) {
      const ig = el("a", "actress-instagram-link"); ig.href = a.instagramURL; ig.target = "_blank"; ig.rel = "noopener noreferrer";
      ig.setAttribute("aria-label", `Open ${a.name}'s Instagram profile in a new tab`); ig.addEventListener("click", e => e.stopPropagation());
      ig.append(el("span", "", "◎"), el("span", "", a.instagramUsername ? `@${a.instagramUsername}` : "Instagram")); info.appendChild(ig);
    }
    card.append(media, el("div", "card-shade"), makeFavButton("actress", a.id, a.name), info);
    if (!password) card.appendChild(el("span", "card-lock", "🔒 Locked"));
    card.addEventListener("click", () => openActress(a));
    card.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openActress(a); } });
    return card;
  }

  const coverObservers = new Map();
  function observeCovers(container) {
    coverObservers.get(container)?.disconnect(); coverObservers.delete(container);
    if (!signedIn() || !password) return;
    const cards = [...container.querySelectorAll(".actress-card")];
    const load = async card => {
      if (card.dataset.coverLoaded) return; card.dataset.coverLoaded = "1";
      const a = actressById(card.dataset.actressId); if (!a || !a.imageCount) return;
      const media = card.querySelector(".card-media");
      try {
        const records = await API().getImagesForActress(a.id); if (!records.length) return;
        const cover = (a.coverImageId && records.find(r => r.id === a.coverImageId)) || records[0];   // chosen cover, else first photo
        const url = await getThumbUrl(cover);
        const img = new Image(); img.alt = `${a.name} cover`; img.decoding = "async"; img.className = "fade-in"; img.onload = () => img.classList.add("loaded"); img.src = url; media.appendChild(img);
      } catch (_) { /* placeholder stays */ }
    };
    if ("IntersectionObserver" in window) {
      const obs = new IntersectionObserver(es => es.forEach(en => { if (en.isIntersecting) { obs.unobserve(en.target); load(en.target); } }), { rootMargin: "240px" });
      cards.forEach(c => obs.observe(c)); coverObservers.set(container, obs);
    } else cards.forEach(load);
  }

  function renderActresses() {
    const filtered = filteredSortedActresses();
    resultCount.textContent = `${filtered.length.toLocaleString()} ${filtered.length === 1 ? "entry" : "entries"}`;
    actressGrid.replaceChildren();
    const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE)); actressPage = Math.min(actressPage, pageCount);
    const rows = filtered.slice((actressPage - 1) * PAGE_SIZE, actressPage * PAGE_SIZE);
    if (!rows.length) {
      const msg = actresses.length ? "No matching actresses. Try another name or letter." : signedIn() ? "Loading your collection…" : "Sign in with Google to load your collection.";
      const box = el("div", "empty-line", msg); box.style.gridColumn = "1 / -1"; actressGrid.appendChild(box);
    }
    rows.forEach(a => actressGrid.appendChild(createActressCard(a)));
    createPager(actressPager, actressPage, pageCount, p => { actressPage = p; renderActresses(); saveUi(); window.scrollTo({ top: 0 }); });
    observeCovers(actressGrid);
  }

  /* ---------- actress detail ---------- */
  let detailPushed = false, viewerPushed = false, ignorePop = 0;
  let listStale = false, favDirty = true;   // rebuild a view only when its data actually changed
  async function openActress(actress) {
    markViewed(viewedKey(actress.id));
    if (!signedIn()) { toast("Sign in with Google first.", "error"); return; }
    if (!(await ensurePassword())) return;
    setManaging(false); selectedActress = actress; photoPage = 1; photoFilter = "all"; shuffledOrder = null; syncSegments();
    if (!detailOpen) listScrollY = window.scrollY; detailOrigin = currentTab; showPanel("gallery");
    galleryList.hidden = true; detail.hidden = false;
    if (!detailOpen) { history.pushState({ v: "detail" }, ""); detailPushed = true; }
    detailOpen = true;
    resetCoverBtn.hidden = !actress.coverImageId; $("detailActressName").textContent = actress.name; $("detailActressCount").textContent = `${(Number(actress.imageCount) || 0).toLocaleString()} images`;
    photoGrid.replaceChildren(); photoPager.replaceChildren(); detailMessage.hidden = false; detailMessage.textContent = "Loading image records…";
    window.scrollTo({ top: 0 });
    try { photoRecords = await API().getImagesForActress(actress.id); $("detailActressCount").textContent = `${photoRecords.length.toLocaleString()} images`; renderPhotos(); }
    catch (e) { detailMessage.textContent = `Could not load image records: ${e.message}`; }
  }
  function closeDetail(restoreTab = true) {
    if (!detailOpen) return; setManaging(false); detailOpen = false; selectedActress = null; detail.hidden = true; galleryList.hidden = false;
    photoGrid.replaceChildren(); photoPager.replaceChildren();
    if (detailPushed) { detailPushed = false; ignorePop++; history.back(); }
    if (restoreTab) showPanel(detailOrigin);
    if (listStale) { listStale = false; renderActresses(); }        // otherwise keep the grid (and its loaded covers) exactly as it was
    if (restoreTab) { const y = listScrollY; requestAnimationFrame(() => window.scrollTo(0, y)); }      // back to exactly where you were
  }
  $("backToActresses").addEventListener("click", () => closeDetail(true));
  document.querySelectorAll(".seg").forEach(b => b.addEventListener("click", () => { photoFilter = b.dataset.filter; photoPage = 1; syncSegments(); renderPhotos(); }));
  function syncSegments() { document.querySelectorAll(".seg").forEach(b => { const on = b.dataset.filter === photoFilter; b.classList.toggle("active", on); b.setAttribute("aria-pressed", String(on)); }); }

  /* ---------- photos ---------- */
  const tileRecord = new WeakMap();
  const photoObserver = "IntersectionObserver" in window ? new IntersectionObserver(es => es.forEach(en => { if (en.isIntersecting) { photoObserver.unobserve(en.target); loadPhotoTile(en.target); } }), { rootMargin: "280px" }) : null;
  function createPhotoCard(record, list, index, label) {
    const wrap = el("div", "photo-card"), tile = el("button", "photo-tile is-loading"); tile.type = "button"; tile.setAttribute("aria-label", `Open photo ${index + 1}`);
    tile.appendChild(el("span", "photo-placeholder", "Loading…")); tileRecord.set(tile, record);
    const chk = el("span", "sel-check", "✓"); chk.setAttribute("aria-hidden", "true");
    if (selected.has(record.driveFileId)) wrap.classList.add("selected");
    tile.addEventListener("click", () => { if (managing) toggleSelect(wrap, record); else openViewer(list, index); });
    wrap.append(tile, chk, makeFavButton("photo", record.id, label));
    if (photoObserver) photoObserver.observe(tile); else loadPhotoTile(tile);
    return wrap;
  }
  async function loadPhotoTile(tile) {
    const record = tileRecord.get(tile); if (!record) return;
    try {
      const url = await getThumbUrl(record);
      const img = new Image(); img.alt = "Gallery photo"; img.decoding = "async"; img.className = "fade-in"; img.onload = () => img.classList.add("loaded"); img.src = url;
      tile.classList.remove("is-loading"); tile.replaceChildren(img);
    } catch (e) { tile.classList.remove("is-loading"); tile.replaceChildren(el("span", "photo-placeholder", friendlyError(e))); }
  }
  function displayedRecords() {
    let list = photoFilter === "favorites" ? photoRecords.filter(r => favoriteItems.has(fk("photo", r.id))) : photoRecords;
    if (photoSort === "new" || photoSort === "old") { const t = r => Date.parse(r.dateAdded) || 0; list = [...list].sort((a, b) => photoSort === "new" ? t(b) - t(a) : t(a) - t(b)); }
    else if (photoSort === "shuffle") {
      if (!shuffledOrder) shuffledOrder = new Map(photoRecords.map(r => [r.driveFileId, Math.random()]));
      list = [...list].sort((a, b) => (shuffledOrder.get(a.driveFileId) ?? 0) - (shuffledOrder.get(b.driveFileId) ?? 0));
    }
    return list;
  }
  function renderPhotos() {
    photoGrid.replaceChildren();
    const list = displayedRecords(), count = list.length, pageCount = Math.max(1, Math.ceil(count / PHOTO_PAGE_SIZE)); photoPage = Math.min(photoPage, pageCount);
    detailMessage.hidden = count > 0; detailMessage.textContent = count ? "" : photoFilter === "favorites" ? "No favourite photos here yet. Tap the heart on a photo to add one." : "No image records found for this actress.";
    const start = (photoPage - 1) * PHOTO_PAGE_SIZE;
    list.slice(start, start + PHOTO_PAGE_SIZE).forEach((r, i) => photoGrid.appendChild(createPhotoCard(r, list, start + i, photoLabel(r))));
    createPager(photoPager, photoPage, pageCount, p => { photoPage = p; renderPhotos(); window.scrollTo({ top: 0 }); });
  }

  /* ---------- favourites tab ---------- */
  let favRenderToken = 0;
  async function renderFavorites() {
    favDirty = false; const token = ++favRenderToken, notice = $("favNotice");
    notice.hidden = signedIn() && password; notice.textContent = !signedIn() ? "Sign in with Google to see your favourites." : !password ? "Tap any photo or actress to unlock previews with your encryption password." : "";
    const favActresses = actresses.filter(a => favoriteItems.has(fk("actress", a.id)));
    $("favActressGrid").replaceChildren(...favActresses.map(createActressCard));
    $("favActressEmpty").hidden = favActresses.length > 0; $("favActressCount").textContent = favActresses.length ? `(${favActresses.length})` : "";
    observeCovers($("favActressGrid"));
    const ids = [...favoriteItems.values()].filter(i => i.type === "photo").map(i => i.id);
    $("favPhotoGrid").replaceChildren(); $("favPhotoEmpty").hidden = ids.length > 0; $("favPhotoCount").textContent = ids.length ? `(${ids.length})` : "";
    if (!ids.length || !signedIn()) return;
    try {
      const records = await API().getImagesByIds(ids); if (token !== favRenderToken) return;
      $("favPhotoGrid").replaceChildren(...records.map((r, i) => createPhotoCard(r, records, i, photoLabel(r))));
    } catch (e) { toast(`Couldn't load favourite photos: ${e.message}`, "error", 6000); }
  }

  /* ---------- viewer ---------- */
  let viewerList = [], viewerIndex = 0, viewerOpen = false, viewerToken = 0;
  viewerFav.innerHTML = HEART_SVG;
  async function openViewer(list, index) {
    if (!password && !(await ensurePassword())) return;
    viewerList = list; viewerIndex = index; viewerOpen = true; viewer.hidden = false; document.body.classList.add("viewer-open");
    history.pushState({ v: "viewer" }, ""); viewerPushed = true;
    const r = list[index]; if (r) markViewed(`photo:${r.id}`);
    updateViewer();
  }
  async function updateViewer() {
    const record = viewerList[viewerIndex]; if (!record) return; const token = ++viewerToken; clearTimeout(slideTimer); resetZoom();
    viewerImage.classList.remove("loaded"); viewerImage.removeAttribute("src"); viewerSpinner.hidden = false;
    viewerCaption.textContent = `${actressName(record.actressId)} · ${viewerIndex + 1} of ${viewerList.length}`;
    viewerFav.dataset.favKey = fk("photo", record.id); setFavButtonState(viewerFav, favoriteItems.has(viewerFav.dataset.favKey));
    viewerPrev.disabled = viewerIndex <= 0; viewerNext.disabled = viewerIndex >= viewerList.length - 1;
    updateCoverButton(record);
    try {
      const url = await getImageUrl(record, true); if (token !== viewerToken) return;
      viewerImage.onload = () => { if (token === viewerToken) { viewerImage.classList.add("loaded"); scheduleSlide(); } }; viewerImage.src = url; viewerSpinner.hidden = true;
    } catch (e) { if (token !== viewerToken) return; viewerSpinner.hidden = true; viewerCaption.textContent = friendlyError(e); scheduleSlide(); }
    [viewerIndex + 1, viewerIndex - 1].forEach(i => { const r = viewerList[i]; if (r) getImageUrl(r).catch(() => {}); });   // preload neighbours
  }
  function stepViewer(d) { const n = viewerIndex + d; if (n < 0 || n >= viewerList.length) return; viewerIndex = n; updateViewer(); }
  function closeViewer() {
    if (!viewerOpen) return; setPlaying(false); resetZoom(); viewerOpen = false; viewer.hidden = true; viewerImage.removeAttribute("src"); document.body.classList.remove("viewer-open");
    if (viewerPushed) { viewerPushed = false; ignorePop++; history.back(); }
  }
  $("viewerClose").addEventListener("click", closeViewer); viewerPrev.addEventListener("click", () => stepViewer(-1)); viewerNext.addEventListener("click", () => stepViewer(1));
  function updateCoverButton(record) {
    const a = actressById(record.actressId), isCover = !!a && a.coverImageId === record.id;
    viewerCover.classList.toggle("is-cover", isCover); viewerCover.disabled = !a || isCover;
    viewerCover.lastElementChild.textContent = isCover ? "✓ Cover" : "Set as cover";
  }
  function refreshCardCover(actressId) {
    document.querySelectorAll(".actress-card").forEach(card => {
      if (card.dataset.actressId === String(actressId)) { card.querySelector(".card-media img")?.remove(); delete card.dataset.coverLoaded; }
    });
    observeCovers(actressGrid); observeCovers($("favActressGrid"));
  }
  async function changeCover(actressId, imageId) {
    const a = actressById(actressId); if (!a) return;
    if (!signedIn()) { toast("Sign in with Google to change the cover.", "error"); return; }
    try { await API().setActressCover(a.id, imageId); a.coverImageId = imageId; refreshCardCover(a.id); toast(imageId ? `Cover updated for ${a.name}.` : `Cover reset for ${a.name}.`, "success", 2800); return true; }
    catch (e) { toast(`Couldn't change cover: ${e.message || e}`, "error", 6500); return false; }
  }
  viewerCover.addEventListener("click", async () => {
    const r = viewerList[viewerIndex]; if (!r) return; viewerCover.disabled = true;
    await changeCover(r.actressId, r.id); if (viewerList[viewerIndex] === r) updateCoverButton(r);
  });
  resetCoverBtn.addEventListener("click", async () => {
    if (!selectedActress) return; const ok = await changeCover(selectedActress.id, ""); if (ok) resetCoverBtn.hidden = true;
  });
  viewerFav.addEventListener("click", () => { const r = viewerList[viewerIndex]; if (r) toggleFavorite("photo", r.id, photoLabel(r)); });
  viewer.addEventListener("click", e => { if (gestureMoved || zoom.scale > 1) return; if (e.target === viewer || e.target.classList.contains("viewer-stage")) closeViewer(); });
  document.addEventListener("keydown", e => {
    if (!$("dialogModal").hidden) { if (e.key === "Escape") $("dialogCancel").click(); return; }
    if (!viewerOpen || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    if (e.key === "Escape") closeViewer(); else if (e.key === "ArrowLeft") stepViewer(-1); else if (e.key === "ArrowRight") stepViewer(1);
    else if (e.key.toLowerCase() === "f") viewerFav.click();
    else if (e.key === " ") { e.preventDefault(); $("viewerPlay").click(); }
    else if (e.key === "+" || e.key === "=") zoomAt(zoom.scale * 1.4, innerWidth / 2, innerHeight / 2);
    else if (e.key === "-") zoomAt(zoom.scale / 1.4, innerWidth / 2, innerHeight / 2);
    else if (e.key === "0") resetZoom();
  });

  /* back button support (phone back closes viewer / actress instead of leaving the app) */
  window.addEventListener("popstate", () => {
    if (ignorePop > 0) { ignorePop--; return; }
    if (viewerOpen) { viewerPushed = false; closeViewer(); return; }
    if (detailOpen) { detailPushed = false; closeDetail(true); }
  });

  /* ---------- tabs ---------- */
  function showPanel(name) {
    currentTab = name;
    document.querySelectorAll(".tab-panel").forEach(p => { const on = p.dataset.panel === name; p.hidden = !on; p.classList.toggle("active", on); });
    document.querySelectorAll("[data-tab]").forEach(b => { const on = b.dataset.tab === name; b.classList.toggle("active", on); b.setAttribute("aria-selected", String(on)); });
  }
  document.querySelectorAll("[data-tab]").forEach(b => b.addEventListener("click", () => {
    const name = b.dataset.tab; if (detailOpen) closeDetail(false);
    showPanel(name); window.scrollTo({ top: 0 }); if (name === "favorites" && favDirty) renderFavorites();
  }));

  /* header: hides on scroll-down (phones), returns on scroll-up so it never blocks photos */
  let lastY = 0;
  window.addEventListener("scroll", () => {
    const y = window.scrollY, down = y > lastY + 8, up = y < lastY - 8;
    if (y < 80 || up) topbar.classList.remove("hide"); else if (down) topbar.classList.add("hide");
    if (down || up) lastY = y;
  }, { passive: true });

  /* ---------- upload tab (unchanged behaviour) ---------- */
  const uploadForm = $("uploadForm"), uploadActress = $("uploadActress"), newActressFields = $("newActressFields"), newActressName = $("newActressName");
  const encryptedFiles = $("encryptedFiles"), uploadMessage = $("uploadMessage"), uploadProgressWrap = $("uploadProgressWrap");
  const uploadSubmit = $("uploadSubmit"), clearUpload = $("clearUpload"), toggleNewActress = $("toggleNewActress");
  function setUploadMessage(m, type = "") { uploadMessage.textContent = m; uploadMessage.className = `upload-message ${type}`.trim(); }
  function populateUploadActresses() {
    const old = uploadActress.value; uploadActress.replaceChildren();
    const ph = el("option", "", actresses.length ? "Choose an actress" : "Catalogue not loaded yet"); ph.value = ""; uploadActress.appendChild(ph);
    actresses.forEach(a => { const o = el("option", "", a.name); o.value = a.id || a.name; uploadActress.appendChild(o); });
    if (old) uploadActress.value = old;
  }
  toggleNewActress.addEventListener("click", () => {
    newActressFields.hidden = !newActressFields.hidden; toggleNewActress.textContent = newActressFields.hidden ? "Add new actress" : "Use existing actress";
    uploadActress.required = newActressFields.hidden; newActressName.required = !newActressFields.hidden; if (!newActressFields.hidden) newActressName.focus();
  });
  encryptedFiles.addEventListener("change", () => {
    const files = [...encryptedFiles.files];
    if (files.some(f => !f.name.toLowerCase().endsWith(".enc"))) { setUploadMessage("Please select only .enc encrypted files.", "error"); encryptedFiles.value = ""; return; }
    setUploadMessage(files.length ? `${files.length} encrypted file(s) selected.` : "");
  });
  clearUpload.addEventListener("click", () => { uploadForm.reset(); uploadProgressWrap.hidden = true; setUploadMessage(""); });
  uploadForm.addEventListener("submit", async e => {
    e.preventDefault(); const files = [...encryptedFiles.files];
    if (!signedIn()) return setUploadMessage("Sign in with Google first.", "error");
    if (!files.length) return setUploadMessage("Select one or more .enc files first.", "error");
    const isNew = !newActressFields.hidden;
    if (isNew && !newActressName.value.trim()) return setUploadMessage("Enter a name for the new actress.", "error");
    if (!isNew && !uploadActress.value) return setUploadMessage("Choose an actress first.", "error");
    uploadProgressWrap.hidden = false; uploadSubmit.disabled = true; clearUpload.disabled = true;
    try {
      setUploadMessage("Starting upload. Keep this tab open until it finishes.");
      const uploaded = await API().uploadEncryptedFiles(files, uploadActress.value, isNew ? newActressName.value.trim() : "", p => {
        $("uploadStatus").textContent = `${p.stage}: ${p.fileName} (${p.current}/${p.total})`; $("uploadPercent").textContent = `${p.percent}%`; $("uploadProgress").value = p.percent;
      });
      setUploadMessage(`Success! ${uploaded.length} encrypted file(s) saved to Google Drive and registered in Google Sheets.`, "success");
      $("uploadProgress").value = 100; $("uploadPercent").textContent = "100%"; newActressName.value = ""; encryptedFiles.value = ""; await refreshCatalogue(false);
    } catch (err) { console.error("Gallery upload failed:", err); setUploadMessage(err.message || "Upload failed. Check the browser console.", "error"); }
    finally { uploadSubmit.disabled = false; clearUpload.disabled = false; }
  });

  /* ---------- generic dialog: confirm / text fields / actress picker ---------- */
  const dialogModal = $("dialogModal"), dialogForm = $("dialogForm");
  function openDialog({ title, text = "", fields = [], confirm = "OK", danger = false }) {
    return new Promise(resolve => {
      $("dialogTitle").textContent = title; $("dialogText").textContent = text; $("dialogText").hidden = !text; $("dialogError").textContent = "";
      const box = $("dialogFields"); box.replaceChildren(); const inputs = {};
      fields.forEach(f => {
        const lab = el("label", "", f.label); lab.style.marginTop = "14px"; box.appendChild(lab);
        if (f.picker) {
          let chosen = ""; const search = el("input", "input"); search.type = "text"; search.placeholder = "Search actresses…"; const list = el("div", "picker-list");
          const draw = () => {
            list.replaceChildren(); const q = search.value.trim().toLocaleLowerCase();
            f.options.filter(o => o.name.toLocaleLowerCase().includes(q)).slice(0, 80).forEach(o => {
              const b = el("button", "picker-item" + (o.id === chosen ? " active" : ""), o.name); b.type = "button"; b.addEventListener("click", () => { chosen = o.id; draw(); }); list.appendChild(b);
            });
            if (!list.children.length) list.appendChild(el("div", "photo-placeholder", "No matches"));
          };
          search.addEventListener("input", draw); draw(); box.append(search, list); inputs[f.name] = { get value() { return chosen; } };
        } else {
          const inp = el("input", "input"); inp.type = "text"; inp.value = f.value || ""; inp.maxLength = f.maxLength || 120; inp.placeholder = f.placeholder || ""; box.appendChild(inp); inputs[f.name] = inp;
        }
      });
      $("dialogConfirm").textContent = confirm; $("dialogConfirm").className = "btn " + (danger ? "btn-danger" : "btn-primary");
      dialogModal.hidden = false; const first = box.querySelector("input"); if (first) setTimeout(() => first.focus(), 40); else setTimeout(() => $("dialogConfirm").focus(), 40);
      const close = v => { dialogModal.hidden = true; dialogForm.onsubmit = null; $("dialogCancel").onclick = null; resolve(v); };
      dialogForm.onsubmit = e => {
        e.preventDefault(); const vals = {}; for (const k in inputs) vals[k] = inputs[k].value;
        if (fields.some(f => f.required && !String(vals[f.name] || "").trim())) { $("dialogError").textContent = fields.some(f => f.picker && f.required) ? "Choose an actress first." : "Please fill this in."; return; }
        close(vals);
      };
      $("dialogCancel").onclick = () => close(null);
    });
  }

  /* ---------- Manage mode: selection ---------- */
  let managing = false; const selected = new Map();       // driveFileId -> record
  function updateSelectionBar() {
    const n = selected.size, show = managing && n > 0;
    $("selectionBar").hidden = !show; document.body.classList.toggle("has-selbar", show); $("selCount").textContent = `${n} selected`;
  }
  function clearSelection() { selected.clear(); document.querySelectorAll(".photo-card.selected").forEach(c => c.classList.remove("selected")); updateSelectionBar(); }
  function setManaging(on) {
    managing = !!on; document.body.classList.toggle("managing", managing);
    $("manageToggle").textContent = managing ? "✓ Done" : "✎ Manage"; $("manageTools").hidden = !managing; if (!managing) clearSelection(); else updateSelectionBar();
  }
  function toggleSelect(wrap, record) {
    const k = record.driveFileId; if (selected.has(k)) { selected.delete(k); wrap.classList.remove("selected"); } else { selected.set(k, record); wrap.classList.add("selected"); }
    updateSelectionBar();
  }
  $("manageToggle").addEventListener("click", () => { if (!signedIn()) { toast("Sign in with Google first.", "error"); return; } setManaging(!managing); });
  $("selCancel").addEventListener("click", clearSelection);
  $("selAll").addEventListener("click", () => {
    const list = displayedRecords(), start = (photoPage - 1) * PHOTO_PAGE_SIZE; list.slice(start, start + PHOTO_PAGE_SIZE).forEach(r => selected.set(r.driveFileId, r));
    document.querySelectorAll("#photoGrid .photo-card").forEach(c => c.classList.add("selected")); updateSelectionBar();
  });
  $("selDelete").addEventListener("click", () => deletePhotos([...selected.values()]));
  $("selMove").addEventListener("click", () => movePhotos([...selected.values()]));

  /* ---------- Manage mode: operations ---------- */
  async function afterMutation() {                           // re-read sheets and refresh whatever is on screen
    await refreshCatalogue(false);
    if (selectedActress) { const a = actressById(selectedActress.id); if (a) { selectedActress = a; $("detailActressName").textContent = a.name; resetCoverBtn.hidden = !a.coverImageId; } }
    if (detailOpen && selectedActress) {
      try { photoRecords = await API().getImagesForActress(selectedActress.id); $("detailActressCount").textContent = `${photoRecords.length.toLocaleString()} images`; renderPhotos(); }
      catch (e) { toast(`Could not reload photos: ${e.message}`, "error", 6000); }
    } else if (currentTab === "favorites") renderFavorites();
  }
  const plural = n => `${n} photo${n === 1 ? "" : "s"}`;

  async function deletePhotos(records) {
    if (!records.length) return false;
    if (!signedIn()) { toast("Sign in with Google first.", "error"); return false; }
    const n = records.length;
    const ok = await openDialog({ title: `Delete ${plural(n)}?`, text: "The encrypted files move to your Google Drive Trash (restorable for 30 days) and disappear from the gallery. You'll have a few seconds to undo.", confirm: "Delete", danger: true });
    if (!ok) return false;
    const favs = records.filter(r => favoriteItems.has(fk("photo", r.id))).map(r => ({ id: r.id, name: photoLabel(r) }));
    const done = busyToast(`Deleting ${plural(n)}…`); let result;
    try { result = await API().deleteImages(records); } catch (e) { done(); toast(`Couldn't delete: ${e.message || e}`, "error", 7000); return false; }
    done();
    const gone = new Set(records.map(r => r.driveFileId)); photoRecords = photoRecords.filter(r => !gone.has(r.driveFileId));
    records.forEach(r => { const key = fk("photo", r.id); favoriteItems.delete(key); syncFavButtons(key); selected.delete(r.driveFileId); const a = actressById(r.actressId); if (a && a.coverImageId === r.id) a.coverImageId = ""; });
    updateSelectionBar();
    toast(`Deleted ${plural(result.deleted)}.` + (result.trashFailed ? ` ${result.trashFailed} file(s) could not be moved to Trash and are still in Drive.` : ""), "success", 10000, {
      label: "Undo", onClick: async () => {
        const d = busyToast("Restoring…");
        try {
          await API().restoreImages(result.snapshot);
          await Promise.all(favs.map(f => { favoriteItems.set(fk("photo", f.id), { type: "photo", id: f.id, name: f.name }); return API().setFavorite("photo", f.id, f.name, true).catch(() => {}); }));
          d(); toast("Photos restored.", "success", 3000); await afterMutation();
        } catch (e) { d(); toast(`Undo failed: ${e.message || e}`, "error", 7000); }
      }
    });
    await afterMutation(); return true;
  }

  async function movePhotos(records) {
    if (!records.length) return false;
    if (!signedIn()) { toast("Sign in with Google first.", "error"); return false; }
    const n = records.length, from = new Set(records.map(r => String(r.actressId)));
    const options = actresses.filter(a => !(from.size === 1 && from.has(String(a.id)))).map(a => ({ id: a.id, name: a.name }));
    const res = await openDialog({ title: `Move ${plural(n)}`, text: "Choose the actress they should belong to. Nothing is re-uploaded.", fields: [{ name: "target", label: "Move to", picker: true, options, required: true }], confirm: "Move" });
    if (!res) return false; const target = actressById(res.target); if (!target) return false;
    const done = busyToast(`Moving ${plural(n)}…`); let out;
    try { out = await API().moveImages(records, target.id); } catch (e) { done(); toast(`Couldn't move: ${e.message || e}`, "error", 7000); return false; }
    done();
    for (const r of records) {                                // a moved cover photo no longer belongs to its old owner
      const src = actressById(r.actressId); if (src && src.coverImageId === r.id) { src.coverImageId = ""; API().setActressCover(src.id, "").catch(() => {}); }
      r.actressId = target.id; selected.delete(r.driveFileId);
    }
    if (detailOpen && selectedActress) photoRecords = photoRecords.filter(r => String(r.actressId) === String(selectedActress.id));
    updateSelectionBar();
    toast(`Moved ${plural(out.moved)} to ${target.name}.`, "success", 10000, {
      label: "Undo", onClick: async () => {
        const d = busyToast("Undoing…");
        try { await API().assignImages(out.previous); d(); toast("Move undone.", "success", 3000); await afterMutation(); }
        catch (e) { d(); toast(`Undo failed: ${e.message || e}`, "error", 7000); }
      }
    });
    await afterMutation(); return true;
  }

  $("renameActress").addEventListener("click", async () => {
    const a = selectedActress; if (!a) return;
    const res = await openDialog({ title: "Rename actress", fields: [{ name: "name", label: "Actress name", value: a.name, required: true }], confirm: "Save" }); if (!res) return;
    const name = res.name.replace(/\s+/g, " ").trim(); if (name === a.name) return;
    const done = busyToast("Renaming…");
    try { await API().renameActress(a.id, name); done(); toast("Renamed.", "success", 2500); await afterMutation(); }
    catch (e) {
      done();
      if (e.code !== "DUPLICATE") { toast(`Couldn't rename: ${e.message || e}`, "error", 7000); return; }
      const other = actressById(e.existingId);
      const merge = await openDialog({ title: "Merge actresses?", confirm: "Merge", danger: true,
        text: `"${name}" already exists${other ? ` with ${plural(other.imageCount)}` : ""}. Merge all ${plural(a.imageCount)} from "${a.name}" into it? "${a.name}" will be removed from the list.` });
      if (!merge) return; const d2 = busyToast("Merging…");
      try { await API().mergeActresses(a.id, e.existingId); d2(); toast("Merged.", "success", 3000); closeDetail(true); await afterMutation(); }
      catch (err) { d2(); toast(`Merge failed: ${err.message || err}`, "error", 7000); }
    }
  });

  $("editInstagram").addEventListener("click", async () => {
    const a = selectedActress; if (!a) return;
    const res = await openDialog({ title: `Instagram for ${a.name}`, text: "Enter a username or a profile link. Leave it empty to remove the link.", confirm: "Save",
      fields: [{ name: "ig", label: "Username or link", value: a.instagramUsername ? `@${a.instagramUsername}` : "", placeholder: "@username or instagram.com/username", maxLength: 200 }] });
    if (!res) return; const done = busyToast("Saving…");
    try { await API().setInstagram(a.id, res.ig); done(); toast("Instagram link saved.", "success", 2500); await afterMutation(); }
    catch (e) { done(); toast(`Couldn't save: ${e.message || e}`, "error", 7000); }
  });

  /* viewer shortcuts for a single photo */
  function afterViewerRemove(r) {
    viewerList = viewerList.filter(x => x.driveFileId !== r.driveFileId);
    if (!viewerList.length) { closeViewer(); return; }
    viewerIndex = Math.min(viewerIndex, viewerList.length - 1); updateViewer();
  }
  $("viewerDelete").addEventListener("click", async () => { const r = viewerList[viewerIndex]; if (r && await deletePhotos([r])) afterViewerRemove(r); });
  $("viewerMove").addEventListener("click", async () => { const r = viewerList[viewerIndex]; if (!r) return; if (await movePhotos([r])) { if (detailOpen) afterViewerRemove(r); else updateViewer(); } });

  /* ---------- zoom: pinch, double-tap, wheel, drag-to-pan; swipe to change photo when not zoomed ---------- */
  const stage = viewer.querySelector(".viewer-stage"), zoom = { scale: 1, x: 0, y: 0 };
  let gestureMoved = false;
  function applyZoom() { viewerImage.style.transform = zoom.scale === 1 && !zoom.x && !zoom.y ? "" : `translate(${zoom.x}px,${zoom.y}px) scale(${zoom.scale})`; stage.classList.toggle("zoomed", zoom.scale > 1); }
  function resetZoom() { zoom.scale = 1; zoom.x = 0; zoom.y = 0; applyZoom(); }
  function clampPan() {
    const mx = Math.max(0, (viewerImage.clientWidth * zoom.scale - stage.clientWidth) / 2), my = Math.max(0, (viewerImage.clientHeight * zoom.scale - stage.clientHeight) / 2);
    zoom.x = Math.min(mx, Math.max(-mx, zoom.x)); zoom.y = Math.min(my, Math.max(-my, zoom.y));
  }
  function zoomAt(next, cx, cy) {                           // keeps the point under the finger/cursor fixed
    next = Math.min(5, Math.max(1, next)); const r = viewerImage.getBoundingClientRect();
    const px = cx - (r.left + r.width / 2 - zoom.x), py = cy - (r.top + r.height / 2 - zoom.y), k = next / zoom.scale;
    zoom.x = px - (px - zoom.x) * k; zoom.y = py - (py - zoom.y) * k; zoom.scale = next;
    if (next === 1) { zoom.x = 0; zoom.y = 0; } else clampPan(); applyZoom();
  }
  const pts = new Map(); let pinch = null, panStart = null, swipeStart = null, lastTap = { t: 0, x: 0, y: 0 };
  stage.addEventListener("pointerdown", e => {
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); stage.classList.add("gesturing"); if (pts.size === 1) gestureMoved = false;
    if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, s: zoom.scale }; swipeStart = null; panStart = null; gestureMoved = true; }
    else if (pts.size === 1) { panStart = { x: e.clientX, y: e.clientY, zx: zoom.x, zy: zoom.y }; swipeStart = { x: e.clientX, y: e.clientY }; }
  });
  stage.addEventListener("pointermove", e => {
    if (!pts.has(e.pointerId)) return; pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2 && pinch) { const [a, b] = [...pts.values()]; zoomAt(pinch.s * (Math.hypot(a.x - b.x, a.y - b.y) / pinch.d), (a.x + b.x) / 2, (a.y + b.y) / 2); }
    else if (pts.size === 1 && panStart) {
      const dx = e.clientX - panStart.x, dy = e.clientY - panStart.y; if (Math.abs(dx) > 8 || Math.abs(dy) > 8) gestureMoved = true;
      if (zoom.scale > 1) { zoom.x = panStart.zx + dx; zoom.y = panStart.zy + dy; clampPan(); applyZoom(); }
    }
  });
  function endPointer(e) {
    if (!pts.has(e.pointerId)) return; pts.delete(e.pointerId);
    if (pts.size === 1) { const p = [...pts.values()][0]; panStart = { x: p.x, y: p.y, zx: zoom.x, zy: zoom.y }; pinch = null; swipeStart = null; gestureMoved = true; return; }
    if (pts.size > 0) return;
    stage.classList.remove("gesturing");
    if (e.type === "pointerup" && !pinch) {
      if (gestureMoved && swipeStart && zoom.scale === 1) { const dx = e.clientX - swipeStart.x, dy = e.clientY - swipeStart.y; if (Math.abs(dx) > 50 && Math.abs(dy) < 80) stepViewer(dx < 0 ? 1 : -1); }
      else if (!gestureMoved && e.target === viewerImage) {                       // double-tap / double-click toggles zoom
        const now = Date.now();
        if (now - lastTap.t < 300 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) { lastTap.t = 0; zoomAt(zoom.scale > 1 ? 1 : 2.5, e.clientX, e.clientY); }
        else lastTap = { t: now, x: e.clientX, y: e.clientY };
      }
    }
    pinch = null; swipeStart = null; panStart = null;
  }
  stage.addEventListener("pointerup", endPointer); stage.addEventListener("pointercancel", endPointer);
  stage.addEventListener("wheel", e => { e.preventDefault(); zoomAt(zoom.scale * Math.exp(-e.deltaY * 0.0025), e.clientX, e.clientY); }, { passive: false });

  /* ---------- slideshow ---------- */
  let playing = false, slideTimer = null, slideNextIdx = -1, slideSeen = new Set(), slideLock = null;
  const slideMs = () => Number($("slideshowSelect").value) || 5000;
  function pickNextIndex() {
    const n = viewerList.length; if (n < 2) return viewerIndex;
    if ($("slideshowShuffle").checked) {
      slideSeen.add(viewerIndex); if (slideSeen.size >= n) slideSeen = new Set([viewerIndex]);
      let i; do { i = Math.floor(Math.random() * n); } while (slideSeen.has(i)); return i;
    }
    return (viewerIndex + 1) % n;
  }
  function scheduleSlide() {                                 // runs once the current photo is on screen
    clearTimeout(slideTimer); if (!playing || !viewerOpen) return;
    slideNextIdx = pickNextIndex(); const next = viewerList[slideNextIdx]; if (next) getImageUrl(next).catch(() => {});
    slideTimer = setTimeout(() => {
      if (!playing || !viewerOpen) return;
      if (zoom.scale > 1) { scheduleSlide(); return; }       // don't yank a photo away while you're zoomed in
      viewerIndex = slideNextIdx; updateViewer();
    }, slideMs());
  }
  async function setPlaying(on) {
    playing = !!on; const b = $("viewerPlay"); b.textContent = playing ? "⏸" : "▶"; b.classList.toggle("is-on", playing);
    b.setAttribute("aria-label", playing ? "Pause slideshow" : "Start slideshow"); clearTimeout(slideTimer);
    if (playing) { slideSeen = new Set(); scheduleSlide(); try { slideLock = await navigator.wakeLock?.request("screen"); } catch (_) {} }
    else { try { await slideLock?.release(); } catch (_) {} slideLock = null; }
  }
  $("viewerPlay").addEventListener("click", () => setPlaying(!playing));
  $("slideshowSelect").addEventListener("change", () => { if (playing) scheduleSlide(); });
  $("playActress").addEventListener("click", async () => {
    const list = displayedRecords(); if (!list.length) { toast("No photos to play.", "error"); return; }
    await openViewer(list, 0); if (viewerOpen) setPlaying(true);
  });

  /* ---------- random photo ---------- */
  $("randomPhotoButton").addEventListener("click", async () => {
    if (!signedIn()) { toast("Sign in with Google first.", "error"); return; }
    if (!(await ensurePassword())) return;
    const done = busyToast("Shuffling your library…");
    try {
      const list = [...await API().getAllImages()]; done(); if (!list.length) { toast("No photos found yet.", "error"); return; }
      for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
      openViewer(list, 0);
    } catch (e) { done(); toast(`Couldn't load photos: ${e.message || e}`, "error", 6000); }
  });

  /* ---------- photo sort + remembered place (sort, letter, page survive closing the app) ---------- */
  let photoSort = "default", shuffledOrder = null, listScrollY = 0;
  function saveUi() { try { localStorage.setItem("gallery-ui-state", JSON.stringify({ sort: sortSelect.value, letter: selectedLetter, page: actressPage, photoSort })); } catch (_) {} }
  $("photoSort").addEventListener("change", () => { photoSort = $("photoSort").value; shuffledOrder = null; photoPage = 1; renderPhotos(); saveUi(); });
  (() => {
    let ui = {}; try { ui = JSON.parse(localStorage.getItem("gallery-ui-state") || "{}"); } catch (_) {}
    if (ui.sort && [...sortSelect.options].some(o => o.value === ui.sort)) sortSelect.value = ui.sort;
    if (typeof ui.letter === "string" && /^(ALL|[A-Z])$/.test(ui.letter)) { selectedLetter = ui.letter; alphabet.querySelectorAll(".letter").forEach(x => x.classList.toggle("active", x.dataset.letter === ui.letter)); }
    if (Number(ui.page) > 0) actressPage = Number(ui.page);
    if (["default", "new", "old", "shuffle"].includes(ui.photoSort)) { photoSort = ui.photoSort; $("photoSort").value = photoSort; }
  })();

  /* ---------- installable app ---------- */
  if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) navigator.serviceWorker.register("sw.js").catch(() => {});
  let deferredInstall = null;
  window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); deferredInstall = e; $("installBtn").hidden = false; });
  $("installBtn").addEventListener("click", async () => { if (!deferredInstall) return; deferredInstall.prompt(); try { await deferredInstall.userChoice; } catch (_) {} deferredInstall = null; $("installBtn").hidden = true; });
  window.addEventListener("appinstalled", () => { $("installBtn").hidden = true; toast("Installed. Open it from your home screen.", "success", 4000); });

  /* ---------- lock: wipes decrypted photos from memory, then shows the PIN screen ---------- */
  function lockNow() {
    if (document.body.classList.contains("locked")) return;
    lockEpoch++;
    if (!$("dialogModal").hidden) $("dialogCancel").click();
    if (viewerOpen) closeViewer();
    urlCache.forEach(p => p.then(u => URL.revokeObjectURL(u)).catch(() => {})); urlCache.clear(); queue.length = 0;
    setPassword("");                                         // forgets the password and derived keys
    document.querySelectorAll(".card-media img,.photo-tile img").forEach(i => i.remove());
    viewerImage.removeAttribute("src");
    if (detailOpen) closeDetail(true);
    photoGrid.replaceChildren(); $("favPhotoGrid").replaceChildren();
    try { sessionStorage.removeItem("gallery-pin-ok"); } catch (_) {}
    favDirty = true; lockUi(); renderActresses(); if (currentTab === "favorites") renderFavorites();
  }
  const autoLockSelect = $("autoLockSelect"); let autoLockMs = 300000;
  try { const v = localStorage.getItem("gallery-autolock"); if (v !== null && [...autoLockSelect.options].some(o => o.value === v)) autoLockMs = Number(v); } catch (_) {}
  autoLockSelect.value = String(autoLockMs);
  autoLockSelect.addEventListener("change", () => { autoLockMs = Number(autoLockSelect.value); lastActivity = Date.now(); try { localStorage.setItem("gallery-autolock", String(autoLockMs)); } catch (_) {} });
  const HIDDEN_LOCK_MS = 45000; let lastActivity = Date.now(), hiddenAt = 0, hiddenTimer = null;
  ["pointerdown", "keydown", "touchstart", "wheel", "scroll"].forEach(ev => window.addEventListener(ev, () => { lastActivity = Date.now(); }, { passive: true, capture: true }));
  setInterval(() => { if (autoLockMs && Date.now() - lastActivity > autoLockMs) lockNow(); }, 10000);
  document.addEventListener("visibilitychange", () => {
    clearTimeout(hiddenTimer);
    if (document.hidden) { hiddenAt = Date.now(); if (autoLockMs) hiddenTimer = setTimeout(() => { if (document.hidden) lockNow(); }, HIDDEN_LOCK_MS); }
    else { if (autoLockMs && hiddenAt && Date.now() - hiddenAt > HIDDEN_LOCK_MS) lockNow(); hiddenAt = 0; lastActivity = Date.now(); }
  });

  /* ---------- init ---------- */
  renderActresses(); updateStats(); updateConnection();
});