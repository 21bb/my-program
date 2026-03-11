const DB_NAME = 'inventory-vision'
const DB_VERSION = 1
const STORE_IMAGES = 'images'

type StoreName = typeof STORE_IMAGES

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_IMAGES)) {
        db.createObjectStore(STORE_IMAGES)
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('failed to open indexedDB'))
  })
}

function withStore<T>(
  store: StoreName,
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(store, mode)
        const s = tx.objectStore(store)
        const req = fn(s)
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error ?? new Error('indexedDB request failed'))
        tx.oncomplete = () => db.close()
        tx.onerror = () => reject(tx.error ?? new Error('indexedDB transaction failed'))
      }),
  )
}

export async function putImageBlob(id: string, blob: Blob) {
  await withStore(STORE_IMAGES, 'readwrite', (s) => s.put(blob, id))
}

export async function getImageBlob(id: string): Promise<Blob | null> {
  const blob = await withStore<Blob | undefined>(STORE_IMAGES, 'readonly', (s) => s.get(id))
  return blob ?? null
}

export async function deleteImageBlob(id: string) {
  await withStore(STORE_IMAGES, 'readwrite', (s) => s.delete(id))
}

