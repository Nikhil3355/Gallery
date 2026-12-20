"use strict";

/*
 * My Gallery direct Google API connector.
 * OAuth access tokens stay in memory only; no client secret is used here.
 * The full Drive scope is required because the destination folder already exists
 * and was not necessarily created by this OAuth application.
 */
const GalleryAPI = (() => {
  const CONFIG = {
    clientId: "654272049639-gkqqeu5pp1inhcv0n9b8h0llpg3pvhqq.apps.googleusercontent.com",
    spreadsheetId: "13ZZYRUIyyMvhPwywAXKth_G6dJVcjSoGatFR27_HyzY",
    imagesFolderId: "1jP9PVyHyd2B6KUpmRefMcOy1C1FEg7Gz",
    actressesSheet: "Actresses",
    imagesSheet: "Images",
    favoritesSheet: "Favorites",
    scopes: "https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/spreadsheets"
  };

  let tokenClient = null;
  let accessToken = null;
  let tokenExpiresAt = 0;
  let authReady = false;
  let imageRecordsCache = null;
  let imageRecordsCacheAt = 0;
  let imageTablePromise = null, imageGen = 0;
  function invalidateImages() { imageRecordsCache = null; imageTablePromise = null; imageGen++; }
  // One shared read of the Images sheet (kept 5 minutes). Every write calls invalidateImages(); Refresh does too.
  function getImageTableCached() {
    if (imageRecordsCache && Date.now() - imageRecordsCacheAt < 300000) return Promise.resolve(imageRecordsCache);
    if (!imageTablePromise) {
      const gen = imageGen;
      imageTablePromise = getSheetTable(CONFIG.imagesSheet).then(t => { if (gen === imageGen) { imageRecordsCache = t; imageRecordsCacheAt = Date.now(); } return t; }).finally(() => { if (gen === imageGen) imageTablePromise = null; });
    }
    return imageTablePromise;
  }

  function loadGoogleIdentity() {
    return new Promise((resolve, reject) => {
      if (window.google?.accounts?.oauth2) return resolve();
      const existing = document.querySelector('script[data-google-identity]');
      if (existing) {
        existing.addEventListener("load", () => resolve(), { once: true });
        existing.addEventListener("error", () => reject(new Error("Google sign-in library could not load.")), { once: true });
        return;
      }
      const script = document.createElement("script");
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.defer = true;
      script.dataset.googleIdentity = "true";
      script.onload = resolve;
      script.onerror = () => reject(new Error("Google sign-in library could not load."));
      document.head.appendChild(script);
    });
  }

  async function signIn() {
    await loadGoogleIdentity();
    return new Promise((resolve, reject) => {
      tokenClient = window.google.accounts.oauth2.initTokenClient({
        client_id: CONFIG.clientId,
        scope: CONFIG.scopes,
        include_granted_scopes: true,
        callback: (response) => {
          if (response.error || !response.access_token) {
            reject(new Error(response.error_description || response.error || "Google sign-in was not completed."));
            return;
          }
          accessToken = response.access_token;
          tokenExpiresAt = Date.now() + (Number(response.expires_in || 3600) * 1000);
          authReady = true;
          resolve({ signedIn: true, expiresIn: Number(response.expires_in || 3600) });
        },
        error_callback: (error) => reject(new Error(error?.message || "Google sign-in popup failed. Allow pop-ups and try again."))
      });
      tokenClient.requestAccessToken({ prompt: accessToken && Date.now() < tokenExpiresAt ? "" : "consent" });
    });
  }

  function signOut() {
    if (accessToken && window.google?.accounts?.oauth2) {
      window.google.accounts.oauth2.revoke(accessToken, () => {});
    }
    accessToken = null;
    tokenExpiresAt = 0;
    authReady = false;
  }

  async function getToken() {
    if (!accessToken || Date.now() > tokenExpiresAt - 30000) {
      throw new Error("Please click Sign in with Google again to authorize this session.");
    }
    return accessToken;
  }

  async function googleFetch(url, options = {}) {
    const token = await getToken();
    const headers = new Headers(options.headers || {});
    headers.set("Authorization", `Bearer ${token}`);
    const response = await fetch(url, { ...options, headers });
    if (response.status === 401) {
      accessToken = null;
      authReady = false;
      throw new Error("Google authorization expired. Sign in again and retry.");
    }
    if (!response.ok) {
      let detail = "";
      try { detail = (await response.json())?.error?.message || ""; } catch (_) {}
      throw new Error(detail || `Google API request failed (${response.status}).`);
    }
    return response;
  }

  function normalizeHeader(value) {
    return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  }

  async function getSheetTable(sheetName) {
    const range = encodeURIComponent(`${sheetName}!A:Z`);
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${CONFIG.spreadsheetId}/values/${range}`;
    const response = await googleFetch(url);
    const result = await response.json();
    const values = result.values || [];
    const known = sheetName === CONFIG.actressesSheet
      ? ["actressid", "actressname", "sortname", "dateadded"]
      : sheetName === CONFIG.favoritesSheet
        ? ["itemtype", "itemid", "itemname", "dateadded"]
        : ["imageid", "actressid", "drivefileid", "category", "filesize", "encryptionversion", "dateadded"];
    let headerIndex = values.findIndex(row => {
      const normalized = row.map(normalizeHeader);
      return known.some(key => normalized.includes(key)) &&
        (sheetName !== CONFIG.actressesSheet || normalized.includes("actressname")) &&
        (sheetName !== CONFIG.imagesSheet || normalized.includes("drivefileid")) &&
        (sheetName !== CONFIG.favoritesSheet || normalized.includes("itemtype"));
    });
    if (headerIndex < 0) {
      throw new Error(`Could not find the expected column headers in the '${sheetName}' sheet. Please check its first 10 rows; no data was written.`);
    }
    const headers = values[headerIndex].map(value => String(value || "").trim());
    const rows = [], rowNums = [];
    for (let i = headerIndex + 1; i < values.length; i++) {
      const row = values[i] || [];
      if (row.some(cell => String(cell || "").trim() !== "")) { rows.push(row); rowNums.push(i + 1); }   // rowNums = real 1-based sheet row
    }
    return { headers, rows, rowNums, headerRow: headerIndex + 1 };
  }

  function colIndex(headers, names) {
    const normalized = headers.map(normalizeHeader);
    for (const name of names) {
      const index = normalized.indexOf(normalizeHeader(name));
      if (index >= 0) return index;
    }
    return -1;
  }

  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => {
      const r = Math.random() * 16 | 0;
      return (c === "x" ? r : (r & 3 | 8)).toString(16);
    });
  }

  function dateStamp() { return new Date().toISOString(); }

  async function appendRow(sheetName, headers, valuesByHeader) {
    const row = headers.map(header => {
      const key = normalizeHeader(header);
      return Object.prototype.hasOwnProperty.call(valuesByHeader, key) ? valuesByHeader[key] : "";
    });
    const range = encodeURIComponent(`${sheetName}!A:Z`);
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${CONFIG.spreadsheetId}/values/${range}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`;
    await googleFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ values: [row] })
    });
  }


  let favSheetId = null, favQueue = Promise.resolve();
  const sheetsBase = () => `https://sheets.googleapis.com/v4/spreadsheets/${CONFIG.spreadsheetId}`;

  async function ensureFavoritesSheet() {
    if (favSheetId !== null) return;               // checked once per session, not on every click
    const meta = await (await googleFetch(`${sheetsBase()}?fields=sheets.properties(sheetId,title)`)).json();
    let props = (meta.sheets || []).find(s => s.properties?.title === CONFIG.favoritesSheet)?.properties;
    if (!props) {
      const created = await (await googleFetch(`${sheetsBase()}:batchUpdate`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requests: [{ addSheet: { properties: { title: CONFIG.favoritesSheet } } }] })
      })).json();
      props = created.replies?.[0]?.addSheet?.properties;
    }
    if (!props) throw new Error("Could not create the Favorites sheet.");
    const range = encodeURIComponent(`${CONFIG.favoritesSheet}!A1:D1`);
    const values = (await (await googleFetch(`${sheetsBase()}/values/${range}`)).json()).values || [];
    if (!values.length || !values[0].some(Boolean)) {
      await googleFetch(`${sheetsBase()}/values/${range}?valueInputOption=RAW`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ values: [["ItemType", "ItemID", "ItemName", "DateAdded"]] })
      });
    }
    favSheetId = props.sheetId;
  }

  // Reads the Favorites sheet once, keeping the true sheet row index of every entry (blank rows included).
  async function readFavoriteRows() {
    await ensureFavoritesSheet();
    const range = encodeURIComponent(`${CONFIG.favoritesSheet}!A:D`);
    const values = (await (await googleFetch(`${sheetsBase()}/values/${range}`)).json()).values || [];
    let h = values.findIndex(r => r.map(normalizeHeader).includes("itemtype")); if (h < 0) h = 0;
    const headers = (values[h] || []).map(v => String(v || "").trim());
    const ti = colIndex(headers, ["ItemType"]), ii = colIndex(headers, ["ItemID"]), ni = colIndex(headers, ["ItemName"]);
    if (ti < 0 || ii < 0) throw new Error("Favorites sheet headers are invalid.");
    const items = [];
    for (let i = h + 1; i < values.length; i++) {
      const r = values[i] || [], type = String(r[ti] || ""), id = String(r[ii] || "");
      if (type && id) items.push({ type, id, name: ni >= 0 ? String(r[ni] || "") : "", rowIndex: i });
    }
    return { headers, items };
  }

  async function getFavorites() {
    const { items } = await readFavoriteRows();
    return items.map(({ type, id, name }) => ({ type, id, name }));
  }

  // Writes are queued so quick taps can never race each other. One read + one write per tap.
  function setFavorite(type, id, name, isFavorite) {
    const run = async () => {
      const { headers, items } = await readFavoriteRows();
      const matches = items.filter(i => i.type === String(type) && i.id === String(id));
      if (isFavorite) {
        if (!matches.length) await appendRow(CONFIG.favoritesSheet, headers, { itemtype: type, itemid: String(id), itemname: String(name || ""), dateadded: dateStamp() });
      } else if (matches.length) {
        const requests = matches.map(m => m.rowIndex).sort((a, b) => b - a).map(r => ({
          deleteDimension: { range: { sheetId: favSheetId, dimension: "ROWS", startIndex: r, endIndex: r + 1 } }
        }));
        await googleFetch(`${sheetsBase()}:batchUpdate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requests }) });
      }
    };
    const p = favQueue.then(run, run); favQueue = p.catch(() => {}); return p;
  }

  async function getCatalogue() {
    invalidateImages();                      // Refresh must really re-read the sheets
    const [actressTable, imageTable] = await Promise.all([
      getSheetTable(CONFIG.actressesSheet), getSheetTable(CONFIG.imagesSheet)
    ]);
    const aId = colIndex(actressTable.headers, ["ActressID"]);
    const aName = colIndex(actressTable.headers, ["ActressName", "Name"]);
    const aDate = colIndex(actressTable.headers, ["DateAdded"]);
    const aInstagramUsername = colIndex(actressTable.headers, ["InstagramUsername", "InstagramHandle", "Instagram"]);
    const aInstagramURL = colIndex(actressTable.headers, ["InstagramURL", "InstagramLink", "InstagramProfileURL"]);
    const aCover = colIndex(actressTable.headers, ["CoverImageID"]);
    const iActressId = colIndex(imageTable.headers, ["ActressID"]);
    if (aName < 0) throw new Error("ActressName column was not found in the Actresses sheet.");
    const counts = new Map();
    imageTable.rows.forEach(row => {
      const id = iActressId >= 0 ? String(row[iActressId] || "") : "";
      if (id) counts.set(id, (counts.get(id) || 0) + 1);
    });
    return actressTable.rows.map(row => {
      const name = String(row[aName] || "").trim();
      const id = (aId >= 0 ? String(row[aId] || "") : "") || name;
      const instagramUsername = aInstagramUsername >= 0 ? String(row[aInstagramUsername] || "").trim().replace(/^@/, "") : "";
      const instagramRawUrl = aInstagramURL >= 0 ? String(row[aInstagramURL] || "").trim() : "";
      let instagramURL = "";
      if (instagramRawUrl) {
        try {
          const candidate = new URL(/^https?:\/\//i.test(instagramRawUrl) ? instagramRawUrl : `https://${instagramRawUrl}`);
          if (candidate.hostname === "instagram.com" || candidate.hostname.endsWith(".instagram.com")) instagramURL = `https://www.instagram.com/${candidate.pathname.split("/").filter(Boolean)[0] || ""}/`;
        } catch (_) {}
      }
      if (!instagramURL && instagramUsername && /^[A-Za-z0-9._]{1,30}$/.test(instagramUsername)) {
        instagramURL = `https://www.instagram.com/${encodeURIComponent(instagramUsername)}/`;
      }
      return {
        id, name, imageCount: counts.get(id) || 0,
        dateAdded: aDate >= 0 ? String(row[aDate] || "") : "",
        instagramUsername, instagramURL,
        coverImageId: aCover >= 0 ? String(row[aCover] || "").trim() : ""
      };
    }).filter(row => row.name).sort((a, b) => a.name.localeCompare(b.name));
  }

  async function getImagesForActress(actressId) {
    const table = await getImageTableCached();
    const idx = {
      imageId: colIndex(table.headers, ["ImageID"]),
      actressId: colIndex(table.headers, ["ActressID"]),
      driveFileId: colIndex(table.headers, ["DriveFileID"]),
      category: colIndex(table.headers, ["Category"]),
      fileSize: colIndex(table.headers, ["FileSize"]),
      encryptionVersion: colIndex(table.headers, ["EncryptionVersion"]),
      dateAdded: colIndex(table.headers, ["DateAdded"]),
      thumbFileId: colIndex(table.headers, ["ThumbFileID"])
    };
    if (idx.actressId < 0 || idx.driveFileId < 0) throw new Error("Images sheet needs ActressID and DriveFileID columns.");
    return table.rows.map((row, n) => ({
      id: idx.imageId >= 0 ? String(row[idx.imageId] || `${actressId}-${n}`) : `${actressId}-${n}`,
      actressId: String(row[idx.actressId] || ""),
      driveFileId: String(row[idx.driveFileId] || ""),
      thumbFileId: idx.thumbFileId >= 0 ? String(row[idx.thumbFileId] || "").trim() : "",
      category: idx.category >= 0 ? String(row[idx.category] || "Photo") : "Photo",
      fileSize: idx.fileSize >= 0 ? Number(row[idx.fileSize] || 0) : 0,
      encryptionVersion: idx.encryptionVersion >= 0 ? String(row[idx.encryptionVersion] || "PG02") : "PG02",
      dateAdded: idx.dateAdded >= 0 ? String(row[idx.dateAdded] || "") : ""
    })).filter(item => item.actressId === String(actressId) && item.driveFileId && item.encryptionVersion === "PG02")
      .sort((a,b) => String(a.dateAdded).localeCompare(String(b.dateAdded)));
  }

  // Used by the Favourites tab: look up photo records across all actresses by ImageID.
  async function getImagesByIds(ids) {
    const wanted = ids ? new Set(ids.map(String)) : null;      // null = every photo
    const table = await getImageTableCached();
    const idx = {
      imageId: colIndex(table.headers, ["ImageID"]), actressId: colIndex(table.headers, ["ActressID"]),
      driveFileId: colIndex(table.headers, ["DriveFileID"]), category: colIndex(table.headers, ["Category"]),
      fileSize: colIndex(table.headers, ["FileSize"]), encryptionVersion: colIndex(table.headers, ["EncryptionVersion"]),
      dateAdded: colIndex(table.headers, ["DateAdded"]),
      thumbFileId: colIndex(table.headers, ["ThumbFileID"])
    };
    if (idx.actressId < 0 || idx.driveFileId < 0) throw new Error("Images sheet needs ActressID and DriveFileID columns.");
    return table.rows.map((row, n) => {
      const actressId = String(row[idx.actressId] || "");
      return {
        id: idx.imageId >= 0 ? String(row[idx.imageId] || `${actressId}-${n}`) : `${actressId}-${n}`,
        actressId, driveFileId: String(row[idx.driveFileId] || ""),
        thumbFileId: idx.thumbFileId >= 0 ? String(row[idx.thumbFileId] || "").trim() : "",
        category: idx.category >= 0 ? String(row[idx.category] || "Photo") : "Photo",
        fileSize: idx.fileSize >= 0 ? Number(row[idx.fileSize] || 0) : 0,
        encryptionVersion: idx.encryptionVersion >= 0 ? String(row[idx.encryptionVersion] || "PG02") : "PG02",
        dateAdded: idx.dateAdded >= 0 ? String(row[idx.dateAdded] || "") : ""
      };
    }).filter(item => (!wanted || wanted.has(item.id)) && item.driveFileId && item.encryptionVersion === "PG02")
      .sort((a, b) => String(a.dateAdded).localeCompare(String(b.dateAdded)));
  }

  const getAllImages = () => getImagesByIds(null);
  const colLetter = i => String.fromCharCode(65 + i);      // columns A..Z

  // Saves the chosen cover photo for an actress in a CoverImageID column (created on first use). Pass "" to reset.
  async function setActressCover(actressId, imageId) {
    const table = await getSheetTable(CONFIG.actressesSheet);
    const idI = colIndex(table.headers, ["ActressID"]), nameI = colIndex(table.headers, ["ActressName", "Name"]);
    const pos = table.rows.findIndex(r => ((idI >= 0 ? String(r[idI] || "") : "") || String(r[nameI] || "").trim()) === String(actressId));
    if (pos < 0) throw new Error("That actress was not found in the sheet. Refresh the gallery and try again.");
    let ci = colIndex(table.headers, ["CoverImageID"]);
    const put = async (a1, value) => googleFetch(`${sheetsBase()}/values/${encodeURIComponent(a1)}?valueInputOption=RAW`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values: [[value]] })
    });
    if (ci < 0) {
      ci = table.headers.length;
      if (ci > 25) throw new Error("The Actresses sheet has no free column for CoverImageID.");
      await put(`${CONFIG.actressesSheet}!${colLetter(ci)}${table.headerRow}`, "CoverImageID");
    }
    await put(`${CONFIG.actressesSheet}!${colLetter(ci)}${table.rowNums[pos]}`, String(imageId || ""));
  }

  /* ================= Photo / actress management ================= */
  const sheetIdCache = new Map();
  async function getSheetIdByTitle(title) {
    if (!sheetIdCache.has(title)) {
      const meta = await (await googleFetch(`${sheetsBase()}?fields=sheets.properties(sheetId,title)`)).json();
      (meta.sheets || []).forEach(sh => sheetIdCache.set(sh.properties.title, sh.properties.sheetId));
    }
    if (!sheetIdCache.has(title)) throw new Error(`Sheet '${title}' was not found.`);
    return sheetIdCache.get(title);
  }
  async function pool(items, fn, size = 4) {
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => { while (next < items.length) await fn(items[next++]); }));
  }
  // cells: [{col (0-based), row (1-based), value}] -> written in batches
  async function updateCells(sheetName, cells) {
    for (let i = 0; i < cells.length; i += 200) {
      const chunk = cells.slice(i, i + 200);
      await googleFetch(`${sheetsBase()}/values:batchUpdate`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ valueInputOption: "RAW", data: chunk.map(c => ({ range: `${sheetName}!${colLetter(c.col)}${c.row}`, values: [[c.value]] })) })
      });
    }
  }
  // rowNums: 1-based sheet rows. Deleted bottom-up so row numbers stay valid.
  async function deleteSheetRows(sheetName, rowNums) {
    const sheetId = await getSheetIdByTitle(sheetName);
    const requests = [...new Set(rowNums)].sort((a, b) => b - a).map(r => ({ deleteDimension: { range: { sheetId, dimension: "ROWS", startIndex: r - 1, endIndex: r } } }));
    for (let i = 0; i < requests.length; i += 100) {
      await googleFetch(`${sheetsBase()}:batchUpdate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requests: requests.slice(i, i + 100) }) });
    }
  }
  const setTrashed = (fileId, trashed) => googleFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trashed })
  });
  function imageRowsByDriveId(table, driveIds) {
    const di = colIndex(table.headers, ["DriveFileID"]), want = new Set(driveIds.map(String)), out = [];
    table.rows.forEach((row, i) => { const id = String(row[di] || ""); if (want.has(id)) out.push({ row, num: table.rowNums[i], driveId: id }); });
    return out;
  }
  function findActressRow(table, actressId) {
    const idI = colIndex(table.headers, ["ActressID"]), nameI = colIndex(table.headers, ["ActressName", "Name"]);
    return table.rows.findIndex(r => ((idI >= 0 ? String(r[idI] || "") : "") || String(r[nameI] || "").trim()) === String(actressId));
  }
  // Removes favourite rows of one type (queued with the other favourite writes).
  function removeFavorites(type, ids) {
    const run = async () => {
      const { items } = await readFavoriteRows(); const want = new Set(ids.map(String));
      const rows = items.filter(i => i.type === type && want.has(i.id)).map(i => i.rowIndex).sort((a, b) => b - a);
      for (let i = 0; i < rows.length; i += 100) {
        const requests = rows.slice(i, i + 100).map(r => ({ deleteDimension: { range: { sheetId: favSheetId, dimension: "ROWS", startIndex: r, endIndex: r + 1 } } }));
        await googleFetch(`${sheetsBase()}:batchUpdate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requests }) });
      }
    };
    const p = favQueue.then(run, run); favQueue = p.catch(() => {}); return p;
  }
  async function clearCoversFor(imageIds) {
    const t = await getSheetTable(CONFIG.actressesSheet), ci = colIndex(t.headers, ["CoverImageID"]); if (ci < 0) return;
    const want = new Set(imageIds.map(String)), cells = [];
    t.rows.forEach((r, i) => { if (want.has(String(r[ci] || ""))) cells.push({ col: ci, row: t.rowNums[i], value: "" }); });
    await updateCells(CONFIG.actressesSheet, cells);
  }

  // Delete: sheet rows go first, then the Drive files move to Trash (restorable). Returns a snapshot for Undo.
  async function deleteImages(records) {
    const t = await getSheetTable(CONFIG.imagesSheet); invalidateImages();
    const hits = imageRowsByDriveId(t, records.map(r => r.driveFileId));
    if (!hits.length) throw new Error("Those photos were not found in the Images sheet (already deleted?). Refresh and try again.");
    const ti = colIndex(t.headers, ["ThumbFileID"]);
    const snapshot = { rows: hits.map(h => ({ values: t.headers.map((_, i) => String(h.row[i] ?? "")), driveId: h.driveId, thumbId: ti >= 0 ? String(h.row[ti] || "") : "" })) };
    await deleteSheetRows(CONFIG.imagesSheet, hits.map(h => h.num));
    let trashFailed = 0;
    await pool(snapshot.rows.flatMap(r => [r.driveId, r.thumbId]).filter(Boolean), async id => { try { await setTrashed(id, true); } catch (_) { trashFailed++; } });
    try { await removeFavorites("photo", records.map(r => r.id)); } catch (_) {}
    try { await clearCoversFor(records.map(r => r.id)); } catch (_) {}
    return { deleted: hits.length, trashFailed, snapshot };
  }
  async function restoreImages(snapshot) {
    await pool(snapshot.rows.flatMap(r => [r.driveId, r.thumbId]).filter(Boolean), async id => { try { await setTrashed(id, false); } catch (_) {} });
    const t = await getSheetTable(CONFIG.imagesSheet), di = colIndex(t.headers, ["DriveFileID"]), have = new Set(t.rows.map(r => String(r[di] || "")));
    const rows = snapshot.rows.filter(r => !have.has(r.driveId)).map(r => r.values);       // never create duplicates
    if (rows.length) {
      await googleFetch(`${sheetsBase()}/values/${encodeURIComponent(CONFIG.imagesSheet + "!A:Z")}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values: rows })
      });
    }
    invalidateImages(); return { restored: rows.length };
  }

  // Move: only changes ActressID on the photo rows. pairs: [{driveFileId, actressId}]. Returns the previous owners for Undo.
  async function assignImages(pairs) {
    const t = await getSheetTable(CONFIG.imagesSheet), ai = colIndex(t.headers, ["ActressID"]);
    if (ai < 0) throw new Error("The Images sheet has no ActressID column.");
    const target = new Map(pairs.map(p => [String(p.driveFileId), String(p.actressId)]));
    const hits = imageRowsByDriveId(t, [...target.keys()]);
    if (!hits.length) throw new Error("Those photos were not found in the Images sheet. Refresh and try again.");
    const previous = hits.map(h => ({ driveFileId: h.driveId, actressId: String(h.row[ai] || "") }));
    await updateCells(CONFIG.imagesSheet, hits.map(h => ({ col: ai, row: h.num, value: target.get(h.driveId) })));
    invalidateImages(); return { moved: hits.length, previous };
  }
  const moveImages = (records, actressId) => assignImages(records.map(r => ({ driveFileId: r.driveFileId, actressId })));

  async function renameActress(actressId, newName) {
    const clean = String(newName || "").replace(/\s+/g, " ").trim();
    if (!clean) throw new Error("Enter a name."); if (clean.length > 120) throw new Error("That name is too long (120 characters max).");
    const t = await getSheetTable(CONFIG.actressesSheet), pos = findActressRow(t, actressId);
    const idI = colIndex(t.headers, ["ActressID"]), nameI = colIndex(t.headers, ["ActressName", "Name"]), sortI = colIndex(t.headers, ["SortName"]);
    if (pos < 0) throw new Error("That actress was not found in the sheet. Refresh the gallery and try again.");
    if (idI < 0 || !String(t.rows[pos][idI] || "").trim()) throw new Error("This actress has no ActressID in the sheet, so renaming would break her photos. Add an ActressID first.");
    const dup = t.rows.findIndex((r, i) => i !== pos && String(r[nameI] || "").trim().toLocaleLowerCase() === clean.toLocaleLowerCase());
    if (dup >= 0) { const e = new Error(`"${clean}" already exists.`); e.code = "DUPLICATE"; e.existingId = String(t.rows[dup][idI] || "") || String(t.rows[dup][nameI] || "").trim(); throw e; }
    const cells = [{ col: nameI, row: t.rowNums[pos], value: clean }];
    if (sortI >= 0) cells.push({ col: sortI, row: t.rowNums[pos], value: clean.toLocaleLowerCase() });
    await updateCells(CONFIG.actressesSheet, cells); return clean;
  }
  // Merge: move every photo of source into target, then remove the (now empty) source actress.
  async function mergeActresses(sourceId, targetId) {
    if (String(sourceId) === String(targetId)) throw new Error("Choose two different actresses.");
    const it = await getSheetTable(CONFIG.imagesSheet), ai = colIndex(it.headers, ["ActressID"]);
    if (ai < 0) throw new Error("The Images sheet has no ActressID column.");
    const cells = []; it.rows.forEach((r, i) => { if (String(r[ai] || "") === String(sourceId)) cells.push({ col: ai, row: it.rowNums[i], value: String(targetId) }); });
    await updateCells(CONFIG.imagesSheet, cells); invalidateImages();
    const at = await getSheetTable(CONFIG.actressesSheet), pos = findActressRow(at, sourceId);
    if (pos >= 0) await deleteSheetRows(CONFIG.actressesSheet, [at.rowNums[pos]]);
    try { await removeFavorites("actress", [String(sourceId)]); } catch (_) {}
    return { moved: cells.length };
  }
  // Accepts "@name", "name" or a profile link. Empty input removes the link.
  async function setInstagram(actressId, input) {
    const raw = String(input || "").trim(); let username = "";
    if (raw) {
      if (/instagram\.com/i.test(raw)) { try { username = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).pathname.split("/").filter(Boolean)[0] || ""; } catch (_) {} }
      else username = raw.replace(/^@/, "");
      if (!/^[A-Za-z0-9._]{1,30}$/.test(username)) throw new Error("That doesn't look like an Instagram username or profile link.");
    }
    const t = await getSheetTable(CONFIG.actressesSheet), pos = findActressRow(t, actressId);
    if (pos < 0) throw new Error("That actress was not found in the sheet. Refresh the gallery and try again.");
    let uCol = colIndex(t.headers, ["InstagramUsername", "InstagramHandle", "Instagram"]); const lCol = colIndex(t.headers, ["InstagramURL", "InstagramLink", "InstagramProfileURL"]);
    if (uCol < 0 && lCol < 0) {
      uCol = t.headers.length; if (uCol > 25) throw new Error("The Actresses sheet has no free column for the Instagram link.");
      await updateCells(CONFIG.actressesSheet, [{ col: uCol, row: t.headerRow, value: "InstagramUsername" }]);
    }
    const cells = [], row = t.rowNums[pos], url = username ? `https://www.instagram.com/${username}/` : "";
    if (uCol >= 0) cells.push({ col: uCol, row, value: username }); if (lCol >= 0) cells.push({ col: lCol, row, value: url });
    await updateCells(CONFIG.actressesSheet, cells); return { username, url };
  }

  async function getEncryptedFile(driveFileId) {
    if (!driveFileId) throw new Error("Missing Drive file ID.");
    const response = await googleFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}?alt=media`);
    return await response.arrayBuffer();
  }

  async function ensureActress(name) {
    const cleanName = String(name || "").trim();
    if (!cleanName) throw new Error("Enter an actress name.");
    const table = await getSheetTable(CONFIG.actressesSheet);
    const idIndex = colIndex(table.headers, ["ActressID"]);
    const nameIndex = colIndex(table.headers, ["ActressName", "Name"]);
    if (nameIndex < 0) throw new Error("ActressName column is missing in the Actresses sheet.");
    const existing = table.rows.find(row => String(row[nameIndex] || "").trim().toLocaleLowerCase() === cleanName.toLocaleLowerCase());
    if (existing) return { id: idIndex >= 0 ? String(existing[idIndex] || "") : "", name: String(existing[nameIndex]) };
    const id = uuid();
    const values = {
      actressid: id,
      actressname: cleanName,
      sortname: cleanName.toLocaleLowerCase(),
      dateadded: dateStamp()
    };
    await appendRow(CONFIG.actressesSheet, table.headers, values);
    return { id, name: cleanName };
  }

  async function uploadOne(file, actress) {
    if (!file.name.toLowerCase().endsWith(".enc")) throw new Error(`${file.name}: only .enc files are accepted.`);
    if (file.size < 4) throw new Error(`${file.name}: file is too small to be a valid encrypted file.`);
    const marker = new TextDecoder().decode(await file.slice(0, 4).arrayBuffer());
    if (marker !== "PG02") throw new Error(`${file.name}: PG02 encryption marker not found. This file was not uploaded.`);

    const table = await getSheetTable(CONFIG.imagesSheet);

    const safeName = `${uuid()}.enc`;
    const metadata = { name: safeName, mimeType: "application/octet-stream", parents: [CONFIG.imagesFolderId], appProperties: { encryptionVersion: "PG02" } };
    const initResponse = await googleFetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,size", {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": "application/octet-stream", "X-Upload-Content-Length": String(file.size) },
      body: JSON.stringify(metadata)
    });
    const uploadUrl = initResponse.headers.get("Location");
    if (!uploadUrl) throw new Error("Google Drive did not return an upload URL. Check browser permissions and try again.");
    const finalResponse = await googleFetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: file
    });
    const driveFile = await finalResponse.json();

    try {
      invalidateImages();
      const values = {
        imageid: uuid(),
        actressid: actress.id,
        drivefileid: driveFile.id,
        category: "Photo",
        filesize: file.size,
        encryptionversion: "PG02",
        dateadded: dateStamp()
      };
      await appendRow(CONFIG.imagesSheet, table.headers, values);
    } catch (error) {
      throw new Error(`${file.name} uploaded to Drive, but its spreadsheet row failed. Drive file ID: ${driveFile.id}. Error: ${error.message}`);
    }
    return { name: file.name, size: file.size, driveFileId: driveFile.id };
  }

  async function uploadEncryptedFiles(files, actressId, newActressName, onProgress = () => {}) {
    if (!files?.length) throw new Error("Select at least one .enc file.");
    let actress;
    if (newActressName) {
      actress = await ensureActress(newActressName);
    } else {
      const catalogue = await getSheetTable(CONFIG.actressesSheet);
      const idIndex = colIndex(catalogue.headers, ["ActressID"]);
      const nameIndex = colIndex(catalogue.headers, ["ActressName", "Name"]);
      const row = catalogue.rows.find(r => String(r[idIndex] || "") === String(actressId) || String(r[nameIndex] || "") === String(actressId));
      if (!row) throw new Error("The selected actress could not be found in the spreadsheet. Reload the catalogue and try again.");
      actress = { id: (String(row[idIndex] || "") || String(row[nameIndex] || "")), name: String(row[nameIndex] || "") };
    }
    const completed = [];
    for (let i = 0; i < files.length; i++) {
      onProgress({ current: i + 1, total: files.length, percent: Math.round((i / files.length) * 100), fileName: files[i].name, stage: "Uploading" });
      const result = await uploadOne(files[i], actress);
      completed.push(result);
      onProgress({ current: i + 1, total: files.length, percent: Math.round(((i + 1) / files.length) * 100), fileName: files[i].name, stage: "Saved to Drive and Sheets" });
    }
    return completed;
  }

  return { config: CONFIG, signIn, signOut, getCatalogue, getImagesForActress, getImagesByIds, getAllImages, setActressCover, deleteImages, restoreImages, moveImages, assignImages, renameActress, mergeActresses, setInstagram, getEncryptedFile, uploadEncryptedFiles, getFavorites, setFavorite, isSignedIn: () => authReady && !!accessToken && Date.now() < tokenExpiresAt };
})();

window.GalleryAPI = GalleryAPI;
window.PrivateGalleryAPI = GalleryAPI;