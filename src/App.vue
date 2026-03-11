<template>
  <div class="container">
    <div class="tabs">
      <button @click="tab = 'detect'" :class="{ active: tab === 'detect' }">检测</button>
      <button @click="tab = 'inventory'" :class="{ active: tab === 'inventory' }">库存</button>
      <button @click="tab = 'ledger'" :class="{ active: tab === 'ledger' }">台帐</button>
      <button @click="tab = 'history'" :class="{ active: tab === 'history' }">历史</button>
    </div>

    <div v-if="tab === 'detect'">
      <div class="detection-form">
        <input type="file" @change="onFileChange" accept="image/*" />
        <button @click="runDetection" :disabled="!imageUrl || modelState !== 'ready' || detecting">
          {{ detecting ? '检测中...' : '检测' }}
        </button>
        <p>模型状态: {{ modelState }}</p>
      </div>

      <div v-if="imageUrl" class="image-container">
        <img ref="imgRef" :src="imageUrl" />
        <canvas ref="canvasRef"></canvas>
      </div>

      <div v-if="detections.length > 0">
        <h3>检测结果</h3>
        <ul>
          <li v-for="d in detections" :key="d.id" @click="selectedDetId = d.id" :class="{ selected: selectedDetId === d.id }">
            {{ d.label }} - {{ d.color.name }}
          </li>
        </ul>

        <h3>建议</h3>
        <ul>
          <li v-for="s in suggestionRows" :key="s.id">
            {{ s.label }} - {{ s.colorName }} ({{ s.quantity }})
          </li>
        </ul>
        <button @click="mergeSuggestions">合并建议</button>
      </div>
    </div>

    <div v-if="tab === 'inventory'">
      <h3>库存</h3>
      <button @click="exportInventory">导出 CSV</button>
      <table>
        <thead>
          <tr>
            <th>标签</th>
            <th>颜色</th>
            <th>数量</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="item in inventory" :key="item.id">
            <td>{{ item.label }}</td>
            <td>{{ item.colorName }}</td>
            <td>{{ item.quantity }}</td>
            <td>
              <button @click="adjustQuantity(item.id, 1)">+</button>
              <button @click="adjustQuantity(item.id, -1)">-</button>
              <button @click="deleteInventoryItem(item.id)">删除</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="tab === 'ledger'">
      <h3>台帐</h3>
      <ul>
        <li v-for="txn in txns" :key="txn.id">
          {{ new Date(txn.ts).toLocaleString() }} - {{ txn.label }} - {{ txn.quantity }}
        </li>
      </ul>
    </div>

    <div v-if="tab === 'history'">
      <h3>历史</h3>
      <div v-for="session in sessions" :key="session.id" class="history-item">
        <img :src="session.imageUrl" @click="loadSession(session)" />
        <p>{{ new Date(session.ts).toLocaleString() }}</p>
        <button @click="deleteSession(session.id)">删除</button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, watch, computed } from 'vue';
import type { DetectedItem, DetectSession, InventoryRow, InventoryTxn } from './lib/types';
import { getCocoModel } from './lib/coco';
import { closestNamedColor, dominantColorInBox, rgbToHex } from './lib/color';
import { uid } from './lib/id';
import { loadFromStorage, removeFromStorage, saveToStorage } from './lib/storage';
import { downloadText, toCsv } from './lib/export';
import { deleteImageBlob, getImageBlob, putImageBlob } from './lib/idb';

const imgRef = ref<HTMLImageElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);

const modelState = ref<'idle' | 'loading' | 'ready' | 'error'>('idle');
const tab = ref<'detect' | 'inventory' | 'ledger' | 'history'>('detect');
const imageUrl = ref<string | null>(null);
const pickedFile = ref<File | null>(null);
const currentImageBlobId = ref<string | null>(null);
const detecting = ref(false);
const detections = ref<DetectedItem[]>([]);
const selectedDetId = ref<string | null>(null);
const inventory = ref<InventoryRow[]>(loadFromStorage<InventoryRow[]>('inventory', []));
const txns = ref<InventoryTxn[]>(loadFromStorage<InventoryTxn[]>('txns', []));
const sessions = ref<DetectSession[]>(loadFromStorage<DetectSession[]>('sessions', []));

watch(inventory, (newInventory) => {
  saveToStorage('inventory', newInventory);
});

watch(txns, (newTxns) => {
  saveToStorage('txns', newTxns);
});

watch(sessions, (newSessions) => {
  saveToStorage('sessions', newSessions);
});

onMounted(async () => {
  try {
    modelState.value = 'loading';
    await getCocoModel();
    modelState.value = 'ready';
  } catch {
    modelState.value = 'error';
  }
});

const suggestionRows = computed((): InventoryRow[] => {
  const map = new Map<string, InventoryRow>();
  for (const d of detections.value) {
    const key = `${d.label}__${d.color.name}__${d.color.hex}`;
    const cur = map.get(key);
    if (cur) {
      cur.quantity += 1;
    } else {
      map.set(key, {
        id: uid('sug'),
        label: d.label,
        colorName: d.color.name,
        colorHex: d.color.hex,
        quantity: 1,
      });
    }
  }
  return Array.from(map.values()).sort((a, b) => b.quantity - a.quantity);
});

function mergeIntoInventory(rows: InventoryRow[]) {
  const next = [...inventory.value];
  for (const r of rows) {
    const idx = next.findIndex(
      (x) => x.label === r.label && x.colorHex === r.colorHex && x.colorName === r.colorName,
    );
    if (idx >= 0) {
      next[idx] = { ...next[idx]!, quantity: next[idx]!.quantity + r.quantity };
    } else {
      next.push({ ...r, id: uid('inv') });
    }
  }
  inventory.value = next.sort((a, b) => b.quantity - a.quantity);
}

function applyTxn(input: Omit<InventoryTxn, 'id' | 'ts'>) {
  const txn: InventoryTxn = { id: uid('txn'), ts: Date.now(), ...input };
  txns.value = [txn, ...txns.value];
}

function onFileChange(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (file) {
    pickedFile.value = file;
    const reader = new FileReader();
    reader.onload = (event) => {
      imageUrl.value = event.target?.result as string;
    };
    reader.readAsDataURL(file);
  }
}

async function runDetection() {
  if (!imgRef.value || !canvasRef.value || !pickedFile.value) return;

  detecting.value = true;
  const model = await getCocoModel();
  const newDetections = await model.detect(imgRef.value);

  const detectedItems: DetectedItem[] = [];
  const canvas = canvasRef.value;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    canvas.width = imgRef.value.width;
    canvas.height = imgRef.value.height;
    for (const det of newDetections) {
      const [x, y, width, height] = det.bbox;
      ctx.strokeStyle = '#0f0';
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, width, height);

      const dominantRgb = dominantColorInBox(imgRef.value, det.bbox);
      const colorHex = rgbToHex(dominantRgb);
      const colorName = closestNamedColor(colorHex);

      detectedItems.push({
        id: uid('det'),
        bbox: det.bbox,
        label: det.class,
        score: det.score,
        color: { hex: colorHex, name: colorName },
      });
    }
  }

  detections.value = detectedItems;
  detecting.value = false;

  const imageBlobId = await putImageBlob(pickedFile.value);
  currentImageBlobId.value = imageBlobId;

  const session: DetectSession = {
    id: uid('ses'),
    ts: Date.now(),
    imageBlobId,
    imageUrl: imageUrl.value!,
    detections: detectedItems,
  };
  sessions.value = [session, ...sessions.value];
}

function mergeSuggestions() {
  mergeIntoInventory(suggestionRows.value);
  detections.value = [];
}

function exportInventory() {
  const csv = toCsv(inventory.value);
  downloadText('inventory.csv', csv);
}

function adjustQuantity(id: string, amount: number) {
  const item = inventory.value.find((i) => i.id === id);
  if (item) {
    const newQuantity = item.quantity + amount;
    if (newQuantity > 0) {
      inventory.value = inventory.value.map((i) => (i.id === id ? { ...i, quantity: newQuantity } : i));
      applyTxn({ label: item.label, quantity: amount });
    } else {
      deleteInventoryItem(id);
    }
  }
}

function deleteInventoryItem(id: string) {
  const item = inventory.value.find((i) => i.id === id);
  if (item) {
    inventory.value = inventory.value.filter((i) => i.id !== id);
    applyTxn({ label: item.label, quantity: -item.quantity });
  }
}

async function loadSession(session: DetectSession) {
  const blob = await getImageBlob(session.imageBlobId);
  if (blob) {
    const url = URL.createObjectURL(blob);
    imageUrl.value = url;
    detections.value = session.detections;
    tab.value = 'detect';
  }
}

async function deleteSession(id: string) {
  const session = sessions.value.find((s) => s.id === id);
  if (session) {
    await deleteImageBlob(session.imageBlobId);
    sessions.value = sessions.value.filter((s) => s.id !== id);
  }
}
</script>

<style scoped>
.container {
  padding: 1rem;
}
.tabs {
  display: flex;
  gap: 1rem;
  margin-bottom: 1rem;
}
.tabs button {
  padding: 0.5rem 1rem;
  cursor: pointer;
}
.tabs button.active {
  background-color: #ccc;
}
.detection-form {
  margin-bottom: 1rem;
}
.image-container {
  position: relative;
}
.image-container canvas {
  position: absolute;
  top: 0;
  left: 0;
}
.history-item img {
  width: 100px;
  height: 100px;
  cursor: pointer;
}
</style>
