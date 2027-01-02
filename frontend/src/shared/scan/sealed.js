/**
 * Text kept on this computer sealed (AES-GCM, owner 2027-01-01): the key is made here, one a person, and kept by the
 * browser in a form no script can read out, so a copy of the browser's storage says nothing. Needs a secure page (https)
 */
const DB = "parthoffset-scan";
const STORE = "keys";
const b64 = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer)));
const bytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const asked = (request) => new Promise((done, fail) => { request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error); });

const openDb = () => {
  const request = indexedDB.open(DB, 1);
  request.onupgradeneeded = () => request.result.createObjectStore(STORE);
  return asked(request);
};
const keys = new Map();
const makeKey = async (who) => {
  const db = await openDb();
  try {
    const had = await asked(db.transaction(STORE).objectStore(STORE).get(who));
    if (had) return had;
    const made = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    // Another tab may have made one meanwhile: the first one kept is the one used
    const store = db.transaction(STORE, "readwrite").objectStore(STORE);
    try { await asked(store.add(made, who)); return made; } catch { return await asked(db.transaction(STORE).objectStore(STORE).get(who)); }
  } finally {
    db.close();
  }
};
const keyOf = (who) => {
  if (!crypto.subtle) return Promise.reject(new Error("No internet: this page is not secure (https), so the scan is not kept. Scan it again later"));
  if (!keys.has(who)) keys.set(who, makeKey(who).catch((e) => { keys.delete(who); throw e; }));
  return keys.get(who);
};

export const seal = async (who, text) => {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return `1.${b64(iv)}.${b64(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyOf(who), new TextEncoder().encode(text)))}`;
};
export const unseal = async (who, sealed) => {
  const [, iv, body] = sealed.split(".");
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(iv) }, await keyOf(who), bytes(body)));
};
