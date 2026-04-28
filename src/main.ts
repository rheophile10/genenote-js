import "./style.css";
import type { GraphData } from "./types";
import {
  ensureProjectStructure,
  loadProjectGraph,
  loadProjectViewport,
  saveProjectViewport,
  writeProjectGraph,
  materializeNode,
  saveMaterializedNode,
  loadMaterializedNodeDetail,
  copyFilesIntoNodeAttachments,
  saveNodeHidden,
} from "./projectio";
import { bootAndSnapshot, celsBySegment, persistAllSegments, persistDerivedEdges } from "./runtime";
import * as nodebrowser from "./nodebrowser";
import type { State, Cel } from "plastron/state/index.js";

declare global {
  interface Window {
    showDirectoryPicker?: (options?: {
      mode?: "read" | "readwrite";
    }) => Promise<FileSystemDirectoryHandle>;
  }
  interface FileSystemHandle {
    queryPermission?: (descriptor: { mode: "read" | "readwrite" }) => Promise<PermissionState>;
    requestPermission?: (descriptor: { mode: "read" | "readwrite" }) => Promise<PermissionState>;
  }
}

interface AppState {
  rootDir: FileSystemDirectoryHandle | null;
  projectDir: FileSystemDirectoryHandle | null;
  graph: GraphData;
  runtime: State | null;
  selectedNodeId: string | null;
  currentDetailNodeId: string | null;
}

const state: AppState = {
  rootDir: null,
  projectDir: null,
  graph: { nodes: {}, edges: [] },
  runtime: null,
  selectedNodeId: null,
  currentDetailNodeId: null,
};

const els = {
  openProjectButton: byId<HTMLButtonElement>("open-project"),
  closeProjectButton: byId<HTMLButtonElement>("close-project"),
  filterToggle: byId<HTMLButtonElement>("filter-toggle"),
  playButton: byId<HTMLButtonElement>("play-button"),
  landingOpenButton: byId<HTMLButtonElement>("landing-open"),
  landing: byId<HTMLElement>("landing"),
  bubbles: byId<HTMLElement>("bubbles"),
  projectPath: byId<HTMLSpanElement>("project-path"),
  status: byId<HTMLSpanElement>("status"),
  main: byId<HTMLDivElement>("main"),
  canvas: byId<SVGSVGElement>("canvas"),
  placeholder: byId<HTMLDivElement>("placeholder"),
  form: byId<HTMLDivElement>("form"),
  titleInput: byId<HTMLInputElement>("title-input"),
  hideSegmentCheckbox: byId<HTMLInputElement>("hide-segment-checkbox"),
  materializeButton: byId<HTMLButtonElement>("materialize-button"),
  createdText: byId<HTMLDivElement>("created-text"),
  folderPath: byId<HTMLDivElement>("folder-path"),
  notesText: byId<HTMLTextAreaElement>("notes-text"),
  attachmentsList: byId<HTMLUListElement>("attachments-list"),
  celsEditor: byId<HTMLDivElement>("cels-editor"),
  saveButton: byId<HTMLButtonElement>("save-button"),
};

const pendingEdits = new Map<string, unknown>();
let showHidden = false;

function byId<T extends Element>(id: string): T {
  const el = document.getElementById(id);
  if (el === null) throw new Error(`missing element #${id}`);
  return el as unknown as T;
}

async function main() {
  window.addEventListener("unhandledrejection", (e) => {
    console.error("unhandled rejection", e.reason);
    setStatus(`Error: ${(e.reason as Error)?.message ?? String(e.reason)}`);
  });
  window.addEventListener("error", (e) => {
    console.error("uncaught error", e.error);
    setStatus(`Error: ${e.message}`);
  });

  if (typeof window.showDirectoryPicker !== "function") {
    setStatus("Requires a Chromium browser (File System Access API).");
    els.openProjectButton.disabled = true;
    return;
  }

  els.openProjectButton.addEventListener("click", () => openProject());
  els.landingOpenButton.addEventListener("click", () => openProject());
  els.closeProjectButton.addEventListener("click", () => closeProject());
  els.playButton.addEventListener("click", () => handlePlay());
  els.filterToggle.addEventListener("click", () => toggleShowHidden());
  els.hideSegmentCheckbox.addEventListener("change", () => handleHideToggle());
  els.materializeButton.addEventListener("click", handleMaterialize);
  els.saveButton.addEventListener("click", saveSelectedNode);
  els.titleInput.addEventListener("input", handleTitleChanged);
  els.notesText.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.key === "Enter") {
      e.preventDefault();
      saveSelectedNode();
    }
  });

  wireFileDrop();
  startBubbleStream(els.bubbles);

  nodebrowser.resetRuntime();
  nodebrowser.useGraphData(state.graph);
  nodebrowser.useCanvas(els.canvas);
  nodebrowser.setCallback("onSingleSelectionChanged", handleSelectionChanged);
  nodebrowser.setCallback("onGraphMutated", handleGraphMutated);
  nodebrowser.setCallback("onViewportChanged", handleViewportChanged);
  nodebrowser.setCallback("generateNodeId", generateNodeId);

  await tryResume();
}

async function tryResume(): Promise<void> {
  const saved = await loadStoredHandle();
  if (saved === null) return;
  if (await verifyPermission(saved, false)) {
    await useRoot(saved);
    return;
  }
  setStatus("Reconnect to resume your last project.");
  els.openProjectButton.textContent = "Reconnect Project…";
  els.openProjectButton.onclick = async () => {
    if (!(await verifyPermission(saved, true))) {
      setStatus("Permission denied.");
      return;
    }
    els.openProjectButton.textContent = "Open Project Folder…";
    els.openProjectButton.onclick = () => openProject();
    await useRoot(saved);
  };
}

async function openProject(): Promise<void> {
  try {
    const picker = window.showDirectoryPicker;
    if (!picker) return;
    const handle = await picker({ mode: "readwrite" });
    await storeHandle(handle);
    await useRoot(handle);
  } catch (err) {
    if ((err as Error).name !== "AbortError") {
      setStatus(`Open failed: ${(err as Error).message}`);
    }
  }
}

async function useRoot(rootDir: FileSystemDirectoryHandle): Promise<void> {
  state.rootDir = rootDir;
  els.projectPath.textContent = rootDir.name;
  state.projectDir = await rootDir.getDirectoryHandle(".genenote", { create: true });
  await ensureProjectStructure(state.projectDir);
  state.runtime = await bootAndSnapshot(state.projectDir);
  state.graph = await loadProjectGraph(state.projectDir);
  const vp = await loadProjectViewport(state.projectDir);
  nodebrowser.setViewport(vp.x, vp.y);
  nodebrowser.useGraphData(state.graph);
  els.landing.hidden = true;
  stopBubbleStream(els.bubbles);
  els.bubbles.hidden = true;
  els.main.hidden = false;
  els.closeProjectButton.hidden = false;
  els.filterToggle.hidden = false;
  els.playButton.hidden = false;
  applyShowHidden();
  els.canvas.focus();
  setStatus("Ready.");
}

function toggleShowHidden(): void {
  showHidden = !showHidden;
  applyShowHidden();
}

function applyShowHidden(): void {
  nodebrowser.setShowHidden(showHidden);
  els.filterToggle.textContent = showHidden ? "Hide hidden" : "Show hidden";
  els.filterToggle.classList.toggle("active", showHidden);
}

async function handleHideToggle(): Promise<void> {
  const nodeId = state.selectedNodeId;
  if (nodeId === null || state.projectDir === null) return;
  const node = state.graph.nodes[nodeId];
  if (!node) return;
  const next = els.hideSegmentCheckbox.checked;
  node.hidden = next;
  if (node.materialized) {
    try {
      await saveNodeHidden(state.projectDir, nodeId, next);
    } catch (err) {
      setStatus(`Save failed: ${(err as Error).message}`);
    }
  }
  nodebrowser.redrawAll();
}

async function handlePlay(): Promise<void> {
  if (state.runtime === null || state.projectDir === null) return;
  const writes: [string, unknown][] = Array.from(pendingEdits.entries());
  try {
    if (writes.length > 0 && state.runtime.input) {
      await state.runtime.input.batch(writes);
    }
    pendingEdits.clear();
    refreshPlayDirty();
    await persistAllSegments(state.projectDir, state.runtime);
    await persistDerivedEdges(state.projectDir, state.runtime);
    state.graph = await loadProjectGraph(state.projectDir);
    nodebrowser.useGraphData(state.graph);
    nodebrowser.redrawAll();
    await refreshDetailPane();
    setStatus(
      writes.length > 0
        ? `Recalculated (${writes.length} write${writes.length === 1 ? "" : "s"}).`
        : "Recalculated (no pending edits).",
    );
  } catch (err) {
    console.error("play failed", err);
    setStatus(`Play failed: ${(err as Error).message}`);
  }
}

function refreshPlayDirty(): void {
  els.playButton.classList.toggle("dirty", pendingEdits.size > 0);
}

async function closeProject(): Promise<void> {
  commitDetailChanges();
  if (pendingGraphTimer) clearTimeout(pendingGraphTimer);
  if (pendingViewportTimer) clearTimeout(pendingViewportTimer);
  pendingGraphTimer = 0;
  pendingViewportTimer = 0;

  state.rootDir = null;
  state.projectDir = null;
  state.runtime = null;
  state.graph = { nodes: {}, edges: [] };
  state.selectedNodeId = null;
  state.currentDetailNodeId = null;

  nodebrowser.useGraphData(state.graph);
  nodebrowser.setViewport(0, 0);

  await clearStoredHandle();

  pendingEdits.clear();
  refreshPlayDirty();
  els.projectPath.textContent = "";
  els.main.hidden = true;
  els.closeProjectButton.hidden = true;
  els.filterToggle.hidden = true;
  els.playButton.hidden = true;
  showHidden = false;
  els.bubbles.hidden = false;
  els.landing.hidden = false;
  startBubbleStream(els.bubbles);
  setStatus("Open a folder to begin.");
}

async function clearStoredHandle(): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("handles", "readwrite");
    tx.objectStore("handles").delete("root");
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

let bubbleTimer = 0;

function startBubbleStream(container: HTMLElement): void {
  for (let i = 0; i < 24; i++) spawnBubble(container, Math.random());
  const tick = () => {
    spawnBubble(container, 0);
    bubbleTimer = setTimeout(tick, 180 + Math.random() * 380) as unknown as number;
  };
  tick();
}

function stopBubbleStream(container: HTMLElement): void {
  if (bubbleTimer) clearTimeout(bubbleTimer);
  bubbleTimer = 0;
  container.innerHTML = "";
}

function spawnBubble(container: HTMLElement, midflightRatio: number): void {
  const depth = Math.random();
  const size = 12 + depth * 72;
  const x = Math.random() * 100;
  const opacity = 0.05 + Math.random() * 0.7;
  const duration = 22 - depth * 14;
  const drift = (Math.random() - 0.5) * 120;
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  bubble.style.left = `${x}%`;
  bubble.style.width = `${size}px`;
  bubble.style.height = `${size}px`;
  bubble.style.animationDuration = `${duration}s`;
  if (midflightRatio > 0) bubble.style.animationDelay = `${-midflightRatio * duration}s`;
  bubble.style.setProperty("--bubble-opacity", String(opacity));
  bubble.style.setProperty("--bubble-drift", `${drift}px`);
  bubble.addEventListener("animationend", () => bubble.remove());
  container.appendChild(bubble);
}

function handleSelectionChanged(nodeId: string | null): void {
  commitDetailChanges();
  state.selectedNodeId = nodeId;
  void refreshDetailPane();
}

let pendingGraphTimer = 0;
let pendingViewportTimer = 0;

function handleGraphMutated(): void {
  if (state.projectDir === null) return;
  if (pendingGraphTimer) clearTimeout(pendingGraphTimer);
  pendingGraphTimer = setTimeout(async () => {
    pendingGraphTimer = 0;
    if (state.projectDir === null) return;
    try {
      await writeProjectGraph(state.projectDir, state.graph);
    } catch (err) {
      setStatus(`Write failed: ${(err as Error).message}`);
    }
  }, 250) as unknown as number;
  void refreshDetailPane();
}

function handleViewportChanged(x: number, y: number): void {
  if (state.projectDir === null) return;
  if (pendingViewportTimer) clearTimeout(pendingViewportTimer);
  pendingViewportTimer = setTimeout(async () => {
    pendingViewportTimer = 0;
    if (state.projectDir === null) return;
    try {
      await saveProjectViewport(state.projectDir, x, y);
    } catch (err) {
      setStatus(`Write failed: ${(err as Error).message}`);
    }
  }, 250) as unknown as number;
}

function generateNodeId(): string {
  let i = 1;
  while (true) {
    const id = `node-${String(i).padStart(4, "0")}`;
    if (!(id in state.graph.nodes)) return id;
    i++;
  }
}

async function refreshDetailPane(): Promise<void> {
  const nodeId = state.selectedNodeId;
  state.currentDetailNodeId = nodeId;

  if (nodeId === null || !(nodeId in state.graph.nodes)) {
    els.placeholder.hidden = false;
    els.form.hidden = true;
    return;
  }

  els.placeholder.hidden = true;
  els.form.hidden = false;

  const node = state.graph.nodes[nodeId];
  els.titleInput.value = node.title ?? "";
  els.hideSegmentCheckbox.checked = Boolean(node.hidden);

  if (node.materialized && state.projectDir !== null) {
    const detail = await loadMaterializedNodeDetail(state.projectDir, nodeId);
    const createdAt = detail.nodeJson.created_at as number | undefined;
    els.createdText.textContent = formatCreated(createdAt);
    els.folderPath.textContent = `${state.rootDir?.name ?? ""}/.genenote/${detail.folderName}`;
    els.notesText.value = detail.notesText;
    populateAttachments(detail.attachments);
    renderCelsEditor(nodeId);
    els.materializeButton.hidden = true;
    els.createdText.hidden = false;
    els.folderPath.hidden = false;
    els.notesText.hidden = false;
    els.attachmentsList.hidden = false;
    els.celsEditor.hidden = false;
    els.saveButton.hidden = false;
    els.notesText.disabled = false;
  } else {
    els.createdText.textContent = "";
    els.folderPath.textContent = "";
    els.notesText.value = "";
    populateAttachments([]);
    els.celsEditor.innerHTML = "";
    els.materializeButton.hidden = false;
    els.createdText.hidden = true;
    els.folderPath.hidden = true;
    els.notesText.hidden = true;
    els.attachmentsList.hidden = true;
    els.celsEditor.hidden = true;
    els.saveButton.hidden = true;
    els.notesText.disabled = true;
  }
}

function renderCelsEditor(segmentName: string): void {
  els.celsEditor.innerHTML = "";
  if (state.runtime === null) return;
  const cels = celsBySegment(state.runtime, segmentName);
  for (const cel of cels) renderCelRow(cel);
}

function renderCelRow(cel: Cel): void {
  const row = document.createElement("div");
  row.className = "cel-row";
  row.dataset.celKey = cel.key;

  const keyEl = document.createElement("span");
  keyEl.className = "cel-key";
  keyEl.textContent = cel.key;
  row.appendChild(keyEl);

  const isFunction = typeof cel.v === "function";
  const isComputed = cel.l !== undefined || cel.f !== undefined;
  const editable = !isComputed && !cel.readOnly && !isFunction;

  const input = document.createElement("input");
  input.className =
    "cel-value" + (isComputed || isFunction ? " computed" : "");
  input.type = "text";
  input.value = isFunction ? "[function]" : formatValue(cel.v);
  input.disabled = !editable;
  input.dataset.celKey = cel.key;
  if (pendingEdits.has(cel.key)) {
    input.value = formatValue(pendingEdits.get(cel.key));
    input.classList.add("dirty");
  }
  if (editable) {
    input.addEventListener("input", () => {
      const parsed = parseValue(input.value);
      pendingEdits.set(cel.key, parsed);
      input.classList.add("dirty");
      refreshPlayDirty();
    });
  }
  row.appendChild(input);

  const meta: string[] = [];
  if (cel.l) meta.push(`λ ${cel.l}`);
  if (cel.f) meta.push(`f: ${cel.f}`);
  if (isFunction) meta.push("function");
  if (cel.readOnly) meta.push("readOnly");
  if (cel.dynamic) meta.push("dynamic");
  if (cel.description) meta.push(cel.description);
  if (meta.length > 0) {
    const metaEl = document.createElement("span");
    metaEl.className = "cel-meta";
    metaEl.textContent = meta.join(" · ");
    row.appendChild(metaEl);
  }

  els.celsEditor.appendChild(row);
}

function formatValue(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function parseValue(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed === "") return "";
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "null") return null;
  const asNumber = Number(trimmed);
  if (!Number.isNaN(asNumber) && trimmed.match(/^-?\d+(\.\d+)?$/)) return asNumber;
  if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return text;
    }
  }
  return text;
}

function populateAttachments(attachments: { name: string }[]): void {
  els.attachmentsList.innerHTML = "";
  for (const a of attachments) {
    const li = document.createElement("li");
    li.textContent = a.name;
    els.attachmentsList.appendChild(li);
  }
}

function handleTitleChanged(): void {
  const nodeId = state.currentDetailNodeId;
  if (nodeId === null || !(nodeId in state.graph.nodes)) return;
  const title = els.titleInput.value.trim();
  state.graph.nodes[nodeId].title = title;
  nodebrowser.redrawAll();
}

async function handleMaterialize(): Promise<void> {
  const nodeId = state.selectedNodeId;
  if (nodeId === null) {
    setStatus("No node selected.");
    return;
  }
  if (state.projectDir === null) {
    setStatus("No project open.");
    return;
  }
  const node = state.graph.nodes[nodeId];
  if (!node) {
    setStatus(`Node ${nodeId} not found in graph.`);
    return;
  }
  try {
    node.title = els.titleInput.value.trim() || nodeId;
    await materializeNode(state.projectDir, node);
    await saveMaterializedNode(state.projectDir, nodeId, node.title, "");
    await writeProjectGraph(state.projectDir, state.graph);
    nodebrowser.redrawAll();
    await refreshDetailPane();
    setStatus(`Materialized ${nodeId}.`);
  } catch (err) {
    console.error("materialize failed", err);
    setStatus(`Materialize failed: ${(err as Error).message}`);
  }
}

async function saveSelectedNode(): Promise<void> {
  const nodeId = state.selectedNodeId;
  if (nodeId === null || state.projectDir === null) return;
  const node = state.graph.nodes[nodeId];
  if (!node || !node.materialized) return;
  const title = els.titleInput.value.trim() || nodeId;
  const notes = els.notesText.value;
  node.title = title;
  await saveMaterializedNode(state.projectDir, nodeId, title, notes);
  await writeProjectGraph(state.projectDir, state.graph);
  nodebrowser.redrawAll();
  await refreshDetailPane();
  setStatus(`Saved ${nodeId}.`);
}

function commitDetailChanges(): void {
  const nodeId = state.currentDetailNodeId;
  if (nodeId === null || !(nodeId in state.graph.nodes) || state.projectDir === null) return;
  const node = state.graph.nodes[nodeId];
  const title = els.titleInput.value.trim();
  node.title = title;
  if (node.materialized) {
    const notes = els.notesText.value;
    void saveMaterializedNode(state.projectDir, nodeId, title || nodeId, notes);
    void writeProjectGraph(state.projectDir, state.graph);
  }
}

function wireFileDrop(): void {
  window.addEventListener("dragenter", (e) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    document.body.classList.add("dragging-files");
  });
  window.addEventListener("dragleave", (e) => {
    if ((e.target as Element) === document.body) {
      document.body.classList.remove("dragging-files");
    }
  });
  window.addEventListener("dragover", (e) => {
    if (e.dataTransfer?.types.includes("Files")) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    }
  });
  window.addEventListener("drop", async (e) => {
    document.body.classList.remove("dragging-files");
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault();
    await handleDropFiles(Array.from(e.dataTransfer.files));
  });
}

async function handleDropFiles(files: File[]): Promise<void> {
  if (state.projectDir === null) return;
  const nodeId = state.selectedNodeId;
  if (nodeId === null) {
    setStatus("Select a node before dropping files.");
    return;
  }
  const node = state.graph.nodes[nodeId];
  if (!node) {
    setStatus("Selected node is no longer available.");
    return;
  }
  if (!node.materialized) {
    node.title = els.titleInput.value.trim() || nodeId;
    await materializeNode(state.projectDir, node);
    await saveMaterializedNode(state.projectDir, nodeId, node.title, "");
    await writeProjectGraph(state.projectDir, state.graph);
  } else {
    await saveSelectedNode();
  }
  const copied = await copyFilesIntoNodeAttachments(state.projectDir, nodeId, files);
  await refreshDetailPane();
  nodebrowser.redrawAll();
  setStatus(copied.length > 0 ? `Attached ${copied.length} file(s) to ${nodeId}.` : "No files attached.");
}

function formatCreated(createdAt: number | undefined): string {
  if (!createdAt) return "created: unknown";
  const dt = new Date(createdAt * 1000);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `created: ${y}-${m}-${d}`;
}

function setStatus(text: string): void {
  els.status.textContent = text;
}

async function verifyPermission(
  handle: FileSystemDirectoryHandle,
  prompt: boolean,
): Promise<boolean> {
  const opts = { mode: "readwrite" as const };
  const current = await handle.queryPermission?.(opts);
  if (current === "granted") return true;
  if (!prompt) return false;
  const result = await handle.requestPermission?.(opts);
  return result === "granted";
}

async function storeHandle(handle: FileSystemDirectoryHandle): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("handles", "readwrite");
    tx.objectStore("handles").put(handle, "root");
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function loadStoredHandle(): Promise<FileSystemDirectoryHandle | null> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("handles", "readonly");
    const req = tx.objectStore("handles").get("root");
    req.onsuccess = () => resolve((req.result as FileSystemDirectoryHandle | undefined) ?? null);
    req.onerror = () => reject(req.error);
  });
}

async function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("genenote", 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("handles");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

void main();
