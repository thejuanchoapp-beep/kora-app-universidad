import { openDb } from "./storage.js";

const STORE_FILES = "files";

export async function saveFileRecord(record) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_FILES, "readwrite");
      tx.objectStore(STORE_FILES).put(record);
      tx.oncomplete = () => { db.close(); resolve(true); };
      tx.onerror = () => { const err = tx.error; db.close(); reject(err); };
      tx.onabort = () => { const err = tx.error || new Error("No se pudo guardar el archivo."); db.close(); reject(err); };
    } catch (e) {
      db.close();
      reject(e);
    }
  });
}

export async function getFileRecord(id) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_FILES, "readonly");
      const req = tx.objectStore(STORE_FILES).get(id);
      req.onsuccess = () => { const val = req.result || null; db.close(); resolve(val); };
      req.onerror = () => { const err = req.error; db.close(); reject(err); };
    } catch (e) {
      db.close();
      reject(e);
    }
  });
}

export async function deleteFileRecord(id) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_FILES, "readwrite");
      tx.objectStore(STORE_FILES).delete(id);
      tx.oncomplete = () => { db.close(); resolve(true); };
      tx.onerror = () => { const err = tx.error; db.close(); reject(err); };
      tx.onabort = () => { const err = tx.error || new Error("No se pudo eliminar el archivo."); db.close(); reject(err); };
    } catch (e) {
      db.close();
      reject(e);
    }
  });
}

export async function getAllFileKeys() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_FILES, "readonly");
      const req = tx.objectStore(STORE_FILES).getAllKeys();
      req.onsuccess = () => { const val = req.result || []; db.close(); resolve(val); };
      req.onerror = () => { const err = req.error; db.close(); reject(err); };
    } catch (e) {
      db.close();
      reject(e);
    }
  });
}
