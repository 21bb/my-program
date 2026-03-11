const PREFIX = 'inventory-vision:v1'

function keyOf(key: string) {
  return `${PREFIX}:${key}`
}

export function loadFromStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(keyOf(key))
    if (!raw) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export function saveToStorage<T>(key: string, value: T) {
  try {
    localStorage.setItem(keyOf(key), JSON.stringify(value))
  } catch {
    // ignore quota / privacy mode
  }
}

export function removeFromStorage(key: string) {
  try {
    localStorage.removeItem(keyOf(key))
  } catch {
    // ignore
  }
}

