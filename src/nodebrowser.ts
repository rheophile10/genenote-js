import type { GraphData, GraphNode, GraphEdge } from "./types";

const SVG_NS = "http://www.w3.org/2000/svg";

type Rect = { x1: number; y1: number; x2: number; y2: number };
type PreviewEdge = { from: string; to_x: number; to_y: number; color: string };
type Mode = "IDLE" | "CREATE_NODE";
type EventName =
  | "button-1-press"
  | "button-1-motion"
  | "button-1-release"
  | "key-press"
  | "key-release"
  | null;

interface Organism {
  NAME: string;
  ACTIVE: boolean;
  STATE: string;
  HELD: Record<string, unknown>;
  DATA: Record<string, unknown>;
  FN: (organism: Organism) => void;
}

interface Tokenizer {
  NAME: string;
  ACTIVE: boolean;
  FN: () => void;
}

interface Effect {
  type: string;
  payload: Record<string, unknown>;
}

let svg: SVGSVGElement | null = null;
let graph: GraphData | null = null;
let canvasHasFocus = false;
let showHidden = false;
const effects: Effect[] = [];

export function setShowHidden(value: boolean): void {
  showHidden = value;
  redrawAll();
}

function isFiltered(node: GraphNode | undefined): boolean {
  if (!node) return true;
  return Boolean(node.hidden) && !showHidden;
}

const callbacks: {
  generateNodeId: (() => string) | null;
  onSingleSelectionChanged: ((nodeId: string | null) => void) | null;
  onGraphMutated: (() => void) | null;
  onViewportChanged: ((x: number, y: number) => void) | null;
} = {
  generateNodeId: null,
  onSingleSelectionChanged: null,
  onGraphMutated: null,
  onViewportChanged: null,
};

const g = {
  mode: "IDLE" as Mode,
  selected_node_id: null as string | null,
  quantizing: false,
};

const raw = {
  event_name: null as EventName,
  x: 0,
  y: 0,
  ms: 0,
  key: null as string | null,
  shift_down: false,
  button_1_down: false,
  canvas_has_focus: false,
  pointer_node_id: null as string | null,
};

const raw_prev = { ...raw };

const derived = {
  pointer_dx: 0,
  pointer_dy: 0,
  press_started: false,
  press_released: false,
  drag_started: false,
  dragging: false,
  drag_ended: false,
  hover_node_id: null as string | null,
  press_node_id: null as string | null,
  over_empty: true,
  click_completed: false,
  click_empty: false,
  double_click_completed: false,
  double_click_node_id: null as string | null,
  drag_rect: null as Rect | null,
  drag_distance: 0,
  drag_threshold_crossed: false,
};

const derived_prev = { ...derived };

const interaction = {
  mouse_down_x: 0,
  mouse_down_y: 0,
  last_mouse_x: 0,
  last_mouse_y: 0,
  drag_node_id: null as string | null,
  group_drag_origin: null as string | null,
  edge_drag_source_id: null as string | null,
  edge_drag_current_pos: null as [number, number] | null,
  press_node_id: null as string | null,
  press_consumed: false,
  ignore_release: false,
  last_click_release_ms: null as number | null,
  last_click_node_id: null as string | null,
};

const selection = {
  group_selected_ids: [] as string[],
};

const viewport = {
  offset_x: 0,
  offset_y: 0,
};

const render = {
  node_radius: 25,
  selected_inner_radius: 20,
  node_outline_width: 5,
  selected_inner_width: 1,
  marquee_outline_width: 1,
  hit_slop: 3,
  node_title_offset_y: 42,
  drag_threshold: 4,
  quantize_step: 20,
  double_click_window_ms: 500,
  edge_vertical_pull: 60,
  preview_edge_width: 2,
  group_halo_radius_offset: 6,
  group_halo_width: 3,
  group_preview_halo_radius_offset: 6,
  group_preview_halo_width: 2,
  materialized_outline_color: "#f2f2f2",
  unmaterialized_outline_color: "#3a3a3a",
  materialized_fill_color: "#13361d",
  unmaterialized_fill_color: "#101010",
  materialized_edge_color: "#dcdcdc",
  unmaterialized_edge_color: "#5f5f5f",
  node_title_color: "#f4f4f4",
  node_title_dim_color: "#8d8d8d",
  selected_fill_color: "#1dc14f",
  selected_inner_color: "#79ff9a",
  marquee_outline_color: "white",
  marquee_dash: "4 4",
  group_halo_color: "blue",
  group_preview_halo_color: "#6fd3ff",
  preview_edge_color: "#7fdfff",
  preview_create_edge_color: "#6dff8a",
  preview_unlink_edge_color: "#ff6b6b",
};

const coordination = {
  pointer_owner: null as string | null,
  resource_holds: new Map<string, string>(),
  leases: new Map<string, { resources: Set<string>; kind: string; valid: boolean }>(),
};

let currentOrganism: Organism | null = null;
const tokenizers: Tokenizer[] = [];
const organisms: Organism[] = [];

function derivedDefaults(): typeof derived {
  return {
    pointer_dx: 0,
    pointer_dy: 0,
    press_started: false,
    press_released: false,
    drag_started: false,
    dragging: false,
    drag_ended: false,
    hover_node_id: null,
    press_node_id: null,
    over_empty: true,
    click_completed: false,
    click_empty: false,
    double_click_completed: false,
    double_click_node_id: null,
    drag_rect: null,
    drag_distance: 0,
    drag_threshold_crossed: false,
  };
}

export function useCanvas(svgEl: SVGSVGElement | null): void {
  if (svg !== null) unbindEvents();
  svg = svgEl;
  if (svg !== null) {
    bindEvents();
    redrawAll();
  }
}

export function useGraphData(data: GraphData | null): void {
  graph = data;
  if (graph !== null) {
    if (!graph.nodes) graph.nodes = {};
    if (!graph.edges) graph.edges = [];
  }
  redrawAll();
}

export function setCallback<K extends keyof typeof callbacks>(name: K, fn: (typeof callbacks)[K]): void {
  callbacks[name] = fn;
}

export function setViewport(x: number, y: number): void {
  viewport.offset_x = Math.trunc(x);
  viewport.offset_y = Math.trunc(y);
}

export function getViewport(): { x: number; y: number } {
  return { x: viewport.offset_x, y: viewport.offset_y };
}

export function resetRuntime(): void {
  svg = null;
  graph = null;
  currentOrganism = null;
  effects.length = 0;
  callbacks.generateNodeId = null;
  callbacks.onSingleSelectionChanged = null;
  callbacks.onGraphMutated = null;
  callbacks.onViewportChanged = null;

  g.mode = "IDLE";
  g.selected_node_id = null;
  g.quantizing = false;

  viewport.offset_x = 0;
  viewport.offset_y = 0;

  resetRawLike(raw);
  resetRawLike(raw_prev);
  Object.assign(derived, derivedDefaults());
  Object.assign(derived_prev, derivedDefaults());

  interaction.mouse_down_x = 0;
  interaction.mouse_down_y = 0;
  interaction.last_mouse_x = 0;
  interaction.last_mouse_y = 0;
  interaction.drag_node_id = null;
  interaction.group_drag_origin = null;
  interaction.edge_drag_source_id = null;
  interaction.edge_drag_current_pos = null;
  interaction.press_node_id = null;
  interaction.press_consumed = false;
  interaction.ignore_release = false;
  interaction.last_click_release_ms = null;
  interaction.last_click_node_id = null;

  selection.group_selected_ids = [];

  coordination.pointer_owner = null;
  coordination.resource_holds.clear();
  coordination.leases.clear();

  initTokenizers();
  initOrganisms();
}

function resetRawLike(target: typeof raw): void {
  target.event_name = null;
  target.x = 0;
  target.y = 0;
  target.ms = 0;
  target.key = null;
  target.shift_down = false;
  target.button_1_down = false;
  target.canvas_has_focus = false;
  target.pointer_node_id = null;
}

function initTokenizers(): void {
  tokenizers.length = 0;
  tokenizers.push(
    { NAME: "pointer-delta", ACTIVE: true, FN: runPointerDeltaTokenizer },
    { NAME: "drag-lifecycle", ACTIVE: true, FN: runDragLifecycleTokenizer },
    { NAME: "hit-test", ACTIVE: true, FN: runHitTestTokenizer },
    { NAME: "empty-space", ACTIVE: true, FN: runEmptySpaceTokenizer },
    { NAME: "click", ACTIVE: true, FN: runClickTokenizer },
    { NAME: "double-click", ACTIVE: true, FN: runDoubleClickTokenizer },
  );
}

function initOrganisms(): void {
  organisms.length = 0;
  organisms.push(
    makeOrganism("pointer-focus-organism", runPointerFocusOrganism),
    makeOrganism("mode-key-organism", runModeKeyOrganism),
    makeOrganism("quantize-key-organism", runQuantizeKeyOrganism),
    makeOrganism("layout-key-organism", runLayoutKeyOrganism),
    makeOrganism("node-create-organism", runNodeCreateOrganism),
    makeOrganism("edge-create-organism", runEdgeCreateOrganism),
    makeOrganism("pan-organism", runPanOrganism),
    makeOrganism("group-drag-organism", runGroupDragOrganism),
    makeOrganism("node-drag-organism", runNodeDragOrganism),
    makeOrganism("marquee-select-organism", runMarqueeSelectOrganism),
    makeOrganism("node-click-select-organism", runNodeClickSelectOrganism),
    makeOrganism("empty-click-clear-selection-organism", runEmptyClickClearSelectionOrganism),
    makeOrganism("delete-organism", runDeleteOrganism),
  );
}

function makeOrganism(name: string, fn: (organism: Organism) => void): Organism {
  return { NAME: name, ACTIVE: true, STATE: "IDLE", HELD: {}, DATA: {}, FN: fn };
}

function bindEvents(): void {
  if (svg === null) return;
  svg.addEventListener("pointerdown", handlePointerDown);
  svg.addEventListener("pointermove", handlePointerMove);
  svg.addEventListener("pointerup", handlePointerUp);
  svg.addEventListener("pointercancel", handlePointerUp);
  svg.addEventListener("keydown", handleKeyDown);
  svg.addEventListener("keyup", handleKeyUp);
  svg.addEventListener("focus", () => {
    canvasHasFocus = true;
  });
  svg.addEventListener("blur", () => {
    canvasHasFocus = false;
  });
  svg.addEventListener("contextmenu", (e) => e.preventDefault());
}

function unbindEvents(): void {
  if (svg === null) return;
  svg.removeEventListener("pointerdown", handlePointerDown);
  svg.removeEventListener("pointermove", handlePointerMove);
  svg.removeEventListener("pointerup", handlePointerUp);
  svg.removeEventListener("pointercancel", handlePointerUp);
  svg.removeEventListener("keydown", handleKeyDown);
  svg.removeEventListener("keyup", handleKeyUp);
}

function handlePointerDown(e: PointerEvent): void {
  if (e.button !== 0) return;
  (e.target as Element).setPointerCapture?.(e.pointerId);
  svg?.focus();
  const [x, y] = localCoords(e);
  preserveSnapshots();
  interaction.mouse_down_x = x;
  interaction.mouse_down_y = y;
  interaction.last_mouse_x = x;
  interaction.last_mouse_y = y;
  interaction.press_node_id = findNodeAt(x, y);
  interaction.press_consumed = false;
  interaction.ignore_release = false;
  updateRaw("button-1-press", e, x, y);
  runCycle();
}

function handlePointerMove(e: PointerEvent): void {
  const [x, y] = localCoords(e);
  preserveSnapshots();
  interaction.last_mouse_x = x;
  interaction.last_mouse_y = y;
  const eventName: EventName = raw.button_1_down ? "button-1-motion" : null;
  if (eventName === null) return;
  updateRaw(eventName, e, x, y);
  runCycle();
}

function handlePointerUp(e: PointerEvent): void {
  if (!raw.button_1_down) return;
  const [x, y] = localCoords(e);
  preserveSnapshots();
  interaction.last_mouse_x = x;
  interaction.last_mouse_y = y;
  updateRaw("button-1-release", e, x, y);
  runCycle();
}

function handleKeyDown(e: KeyboardEvent): void {
  if (shouldIgnoreKey(e)) return;
  preserveSnapshots();
  updateRawKey("key-press", e);
  runCycle();
}

function handleKeyUp(e: KeyboardEvent): void {
  if (shouldIgnoreKey(e)) return;
  preserveSnapshots();
  updateRawKey("key-release", e);
  runCycle();
}

function shouldIgnoreKey(e: KeyboardEvent): boolean {
  const target = e.target as HTMLElement | null;
  if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return true;
  return false;
}

function localCoords(e: PointerEvent): [number, number] {
  if (svg === null) return [0, 0];
  const rect = svg.getBoundingClientRect();
  return [e.clientX - rect.left, e.clientY - rect.top];
}

function preserveSnapshots(): void {
  Object.assign(raw_prev, raw);
  Object.assign(derived_prev, derived);
}

function updateRaw(eventName: EventName, e: PointerEvent, x: number, y: number): void {
  raw.event_name = eventName;
  raw.x = x;
  raw.y = y;
  raw.ms = performance.now();
  raw.key = null;
  raw.shift_down = e.shiftKey;
  if (eventName === "button-1-press") raw.button_1_down = true;
  else if (eventName === "button-1-release") raw.button_1_down = false;
  raw.canvas_has_focus = canvasHasFocus;
  raw.pointer_node_id = findNodeAt(raw.x, raw.y);
}

function updateRawKey(eventName: EventName, e: KeyboardEvent): void {
  raw.event_name = eventName;
  raw.ms = performance.now();
  raw.key = e.key;
  raw.shift_down = e.shiftKey;
  raw.canvas_has_focus = canvasHasFocus;
}

function runCycle(): void {
  if (svg === null || graph === null) return;
  runTokenizers();
  maintainJudge();
  for (const organism of organisms) {
    if (!organism.ACTIVE) continue;
    runOrganism(organism);
  }
  maintainJudge();
  applyEffects();
  finishCycle();
}

function runOrganism(organism: Organism): void {
  currentOrganism = organism;
  organism.FN(organism);
  currentOrganism = null;
}

function runTokenizers(): void {
  Object.assign(derived, derivedDefaults());
  for (const t of tokenizers) if (t.ACTIVE) t.FN();
}

function runPointerDeltaTokenizer(): void {
  derived.pointer_dx = raw.x - raw_prev.x;
  derived.pointer_dy = raw.y - raw_prev.y;
}

function runDragLifecycleTokenizer(): void {
  const dx = raw.x - interaction.mouse_down_x;
  const dy = raw.y - interaction.mouse_down_y;
  const distance = Math.hypot(dx, dy);
  const crossed = distance >= render.drag_threshold;
  const episodeContinues =
    raw.button_1_down && derived_prev.dragging && raw.event_name !== "button-1-release";
  const dragging = (raw.event_name === "button-1-motion" && crossed) || episodeContinues;

  derived.press_started = raw.event_name === "button-1-press";
  derived.press_released = raw.event_name === "button-1-release";
  derived.drag_distance = distance;
  derived.drag_threshold_crossed = crossed;
  derived.drag_started =
    raw.event_name === "button-1-motion" && crossed && !derived_prev.drag_threshold_crossed;
  derived.dragging = dragging;
  derived.drag_ended = raw.event_name === "button-1-release" && derived_prev.drag_threshold_crossed;

  if (dragging || derived.drag_ended) {
    derived.drag_rect = {
      x1: interaction.mouse_down_x,
      y1: interaction.mouse_down_y,
      x2: raw.x,
      y2: raw.y,
    };
  }
}

function runHitTestTokenizer(): void {
  derived.hover_node_id = raw.pointer_node_id;
  derived.press_node_id = interaction.press_node_id;
}

function runEmptySpaceTokenizer(): void {
  derived.over_empty = raw.pointer_node_id === null;
}

function runClickTokenizer(): void {
  if (raw.event_name !== "button-1-release") return;
  if (interaction.ignore_release || interaction.press_consumed) return;
  if (derived.drag_threshold_crossed) return;
  derived.click_completed = true;
  if (derived.press_node_id === null && derived.over_empty) derived.click_empty = true;
}

function runDoubleClickTokenizer(): void {
  if (!derived.click_completed) return;
  let clickTarget: string | null = derived.hover_node_id;
  if (clickTarget === null && derived.click_empty) clickTarget = "__empty__";
  if (clickTarget === null) {
    interaction.last_click_release_ms = raw.ms;
    interaction.last_click_node_id = null;
    return;
  }
  const last = interaction.last_click_release_ms;
  const lastId = interaction.last_click_node_id;
  if (
    last !== null &&
    lastId === clickTarget &&
    raw.ms - last <= render.double_click_window_ms
  ) {
    derived.double_click_completed = true;
    derived.double_click_node_id = derived.hover_node_id;
  }
  interaction.last_click_release_ms = raw.ms;
  interaction.last_click_node_id = clickTarget;
}

function maintainJudge(): void {
  const active = new Set<string>();
  for (const o of organisms) if (o.STATE !== "IDLE") active.add(o.NAME);
  for (const name of Array.from(coordination.leases.keys())) {
    if (!active.has(name)) releaseLease(name);
  }
  if (coordination.pointer_owner !== null && !coordination.leases.has(coordination.pointer_owner)) {
    coordination.pointer_owner = null;
  }
}

function getPermission(requestType: "START" | "HOLD-RESOURCE", resources: string[] = []): boolean {
  if (currentOrganism === null) return false;
  const owner = currentOrganism.NAME;
  if (requestType !== "START" && requestType !== "HOLD-RESOURCE") return false;
  if (requestType === "START" && judgeDeniesStart(owner)) return false;
  for (const resource of resources) {
    const heldBy = coordination.resource_holds.get(resource);
    if (heldBy !== undefined && heldBy !== owner) return false;
  }
  ensureLease(owner);
  const lease = coordination.leases.get(owner)!;
  for (const resource of resources) {
    coordination.resource_holds.set(resource, owner);
    lease.resources.add(resource);
    if (resource === "pointer") coordination.pointer_owner = owner;
  }
  return true;
}

function judgeDeniesStart(owner: string): boolean {
  if (owner === "edge-create-organism") return false;
  if (owner === "marquee-select-organism") {
    if (raw.shift_down && interaction.press_node_id === null) return true;
  }
  if (owner === "node-drag-organism" || owner === "group-drag-organism") {
    if (raw.shift_down && interaction.press_node_id !== null) return true;
  }
  if (owner === "node-drag-organism") {
    if (
      interaction.press_node_id !== null &&
      selection.group_selected_ids.includes(interaction.press_node_id)
    )
      return true;
  }
  return false;
}

function emitEffect(type: string, payload: Record<string, unknown> = {}): void {
  effects.push({ type, payload });
}

function notifyDone(organism: Organism): void {
  organism.STATE = "IDLE";
  organism.HELD = {};
  organism.DATA = {};
  releaseLease(organism.NAME);
}

function ensureLease(owner: string): void {
  if (!coordination.leases.has(owner)) {
    coordination.leases.set(owner, { resources: new Set(), kind: "exclusive", valid: true });
  }
}

function releaseLease(owner: string): void {
  const lease = coordination.leases.get(owner);
  if (lease === undefined) return;
  coordination.leases.delete(owner);
  for (const resource of lease.resources) {
    if (coordination.resource_holds.get(resource) === owner) {
      coordination.resource_holds.delete(resource);
    }
  }
  if (coordination.pointer_owner === owner) coordination.pointer_owner = null;
}

function worldToScreen(x: number, y: number): [number, number] {
  return [x + viewport.offset_x, y + viewport.offset_y];
}

function screenToWorld(x: number, y: number): [number, number] {
  return [x - viewport.offset_x, y - viewport.offset_y];
}

function quantizeValue(value: number): number {
  const step = render.quantize_step;
  return Math.floor(value / step + 0.5) * step;
}

function quantizePoint(x: number, y: number): [number, number] {
  return [quantizeValue(x), quantizeValue(y)];
}

function desiredDragDelta(baseX: number, baseY: number): [number, number] {
  const totalDx = raw.x - interaction.mouse_down_x;
  const totalDy = raw.y - interaction.mouse_down_y;
  if (!g.quantizing) return [totalDx, totalDy];
  const qx = quantizeValue(baseX + totalDx);
  const qy = quantizeValue(baseY + totalDy);
  return [qx - baseX, qy - baseY];
}

function applyEffects(): void {
  if (graph === null) return;
  let changedSelection = false;
  let changedGraph = false;
  const frame: { previewMarquee: Rect | null; previewEdge: PreviewEdge | null } = {
    previewMarquee: null,
    previewEdge: null,
  };

  while (effects.length > 0) {
    const { type, payload } = effects.shift()!;
    if (type === "focus-canvas") {
      svg?.focus();
    } else if (type === "consume-pointer-gesture") {
      interaction.press_consumed = true;
      interaction.ignore_release = true;
    } else if (type === "set-mode") {
      g.mode = payload.mode as Mode;
    } else if (type === "toggle-quantizing") {
      g.quantizing = !g.quantizing;
    } else if (type === "pan-viewport") {
      viewport.offset_x += payload.dx as number;
      viewport.offset_y += payload.dy as number;
      callbacks.onViewportChanged?.(viewport.offset_x, viewport.offset_y);
    } else if (type === "move-group") {
      moveGroupBy(payload.node_ids as string[], payload.dx as number, payload.dy as number);
      changedGraph = true;
    } else if (type === "move-node") {
      moveNodeBy(payload.node_id as string, payload.dx as number, payload.dy as number);
      changedGraph = true;
    } else if (type === "align-nodes-horizontal") {
      alignNodesHorizontal(payload.node_ids as string[], payload.anchor_node_id as string | null);
      changedGraph = true;
    } else if (type === "distribute-nodes-horizontal") {
      distributeNodesHorizontal(payload.node_ids as string[]);
      changedGraph = true;
    } else if (type === "align-nodes-vertical") {
      alignNodesVertical(payload.node_ids as string[], payload.anchor_node_id as string | null);
      changedGraph = true;
    } else if (type === "distribute-nodes-vertical") {
      distributeNodesVertical(payload.node_ids as string[]);
      changedGraph = true;
    } else if (type === "create-edge") {
      makeEdge(payload.from as string, payload.to as string);
      changedGraph = true;
    } else if (type === "delete-edge") {
      deleteEdge(payload.from as string, payload.to as string);
      changedGraph = true;
    } else if (type === "preview-marquee") {
      frame.previewMarquee = { ...(payload as unknown as Rect) };
    } else if (type === "preview-edge") {
      frame.previewEdge = { ...(payload as unknown as PreviewEdge) };
    } else if (type === "create-node") {
      const nodeId = (payload.node_id as string) || generateNodeId();
      graph.nodes[nodeId] = {
        id: nodeId,
        x: payload.x as number,
        y: payload.y as number,
        title: (payload.title as string) ?? nodeId,
        materialized: Boolean(payload.materialized),
      };
      changedGraph = true;
    } else if (type === "set-single-selection") {
      g.selected_node_id = payload.node_id as string;
      changedSelection = true;
    } else if (type === "clear-single-selection") {
      g.selected_node_id = null;
      changedSelection = true;
    } else if (type === "clear-group-selection") {
      selection.group_selected_ids = [];
      changedSelection = true;
    } else if (type === "set-group-selection") {
      selection.group_selected_ids = [...(payload.node_ids as string[])];
      changedSelection = true;
    } else if (type === "delete-nodes") {
      deleteNodeIds(payload.node_ids as string[]);
      changedGraph = true;
      changedSelection = true;
    }
  }

  if (changedSelection) callbacks.onSingleSelectionChanged?.(g.selected_node_id);
  if (changedGraph) callbacks.onGraphMutated?.();
  redrawAll(frame);
}

export function redrawAll(frame?: { previewMarquee: Rect | null; previewEdge: PreviewEdge | null }): void {
  if (svg === null) return;
  while (svg.firstChild) svg.removeChild(svg.firstChild);
  if (graph === null) return;

  const previewIds = frame?.previewMarquee ? getPreviewGroupSelectionIds(frame.previewMarquee) : new Set<string>();

  for (const edge of graph.edges) {
    if (isFiltered(graph.nodes[edge.from]) || isFiltered(graph.nodes[edge.to])) continue;
    drawEdge(edge);
  }
  for (const node of Object.values(graph.nodes)) {
    if (isFiltered(node)) continue;
    drawNode(node, previewIds);
  }
  if (frame?.previewMarquee) drawMarquee(frame.previewMarquee);
  if (frame?.previewEdge) drawPreviewEdge(frame.previewEdge);
}

function drawEdge(edge: GraphEdge): void {
  if (graph === null || svg === null) return;
  const from = graph.nodes[edge.from];
  const to = graph.nodes[edge.to];
  if (!from || !to) return;
  const r = render.node_radius;
  const pull = render.edge_vertical_pull;
  const [fx, fy] = worldToScreen(from.x, from.y);
  const [tx, ty] = worldToScreen(to.x, to.y);
  const p0 = [fx, fy + r];
  const p1 = [fx, fy + r + pull];
  const p2 = [tx, ty - r - pull];
  const p3 = [tx, ty - r];
  const color =
    from.materialized && to.materialized ? render.materialized_edge_color : render.unmaterialized_edge_color;
  const path = svgNode("path", {
    d: `M ${p0[0]} ${p0[1]} C ${p1[0]} ${p1[1]}, ${p2[0]} ${p2[1]}, ${p3[0]} ${p3[1]}`,
    stroke: color,
    "stroke-width": "2",
    fill: "none",
  });
  svg.appendChild(path);
}

function drawNode(node: GraphNode, previewIds: Set<string>): void {
  if (svg === null) return;
  const [x, y] = worldToScreen(node.x, node.y);
  const r = render.node_radius;
  const groupAttrs: Record<string, string> = { "data-node-id": node.id };
  if (node.hidden) groupAttrs.opacity = "0.4";
  const group = svgNode("g", groupAttrs);
  group.appendChild(
    svgNode("circle", {
      cx: `${x}`,
      cy: `${y}`,
      r: `${r}`,
      stroke: node.materialized ? render.materialized_outline_color : render.unmaterialized_outline_color,
      "stroke-width": `${render.node_outline_width}`,
      fill: node.materialized ? render.materialized_fill_color : render.unmaterialized_fill_color,
    }),
  );
  if (previewIds.has(node.id) && !selection.group_selected_ids.includes(node.id)) {
    group.appendChild(
      svgNode("circle", {
        cx: `${x}`,
        cy: `${y}`,
        r: `${r + render.group_preview_halo_radius_offset}`,
        stroke: render.group_preview_halo_color,
        "stroke-width": `${render.group_preview_halo_width}`,
        fill: "none",
      }),
    );
  }
  if (selection.group_selected_ids.includes(node.id)) {
    group.appendChild(
      svgNode("circle", {
        cx: `${x}`,
        cy: `${y}`,
        r: `${r + render.group_halo_radius_offset}`,
        stroke: render.group_halo_color,
        "stroke-width": `${render.group_halo_width}`,
        fill: "none",
      }),
    );
  }
  if (node.id === g.selected_node_id) {
    group.appendChild(
      svgNode("circle", {
        cx: `${x}`,
        cy: `${y}`,
        r: `${render.selected_inner_radius}`,
        stroke: render.selected_inner_color,
        "stroke-width": `${render.selected_inner_width}`,
        fill: render.selected_fill_color,
      }),
    );
  }
  const label = svgNode("text", {
    x: `${x}`,
    y: `${y + render.node_title_offset_y}`,
    fill: node.materialized ? render.node_title_color : render.node_title_dim_color,
    "text-anchor": "middle",
    "font-size": "12",
    "font-family": "system-ui, sans-serif",
  });
  label.textContent = node.title || node.id;
  group.appendChild(label);
  svg.appendChild(group);
}

function drawMarquee(rect: Rect): void {
  if (svg === null) return;
  const x = Math.min(rect.x1, rect.x2);
  const y = Math.min(rect.y1, rect.y2);
  const w = Math.abs(rect.x2 - rect.x1);
  const h = Math.abs(rect.y2 - rect.y1);
  svg.appendChild(
    svgNode("rect", {
      x: `${x}`,
      y: `${y}`,
      width: `${w}`,
      height: `${h}`,
      stroke: render.marquee_outline_color,
      "stroke-width": `${render.marquee_outline_width}`,
      "stroke-dasharray": render.marquee_dash,
      fill: "none",
    }),
  );
}

function drawPreviewEdge(preview: PreviewEdge): void {
  if (svg === null || graph === null) return;
  const source = graph.nodes[preview.from];
  if (!source) return;
  const r = render.node_radius;
  const pull = render.edge_vertical_pull;
  const [sx, sy] = worldToScreen(source.x, source.y);
  const p0 = [sx, sy + r];
  const p1 = [sx, sy + r + pull];
  const p2 = [preview.to_x, preview.to_y - pull];
  const p3 = [preview.to_x, preview.to_y];
  svg.appendChild(
    svgNode("path", {
      d: `M ${p0[0]} ${p0[1]} C ${p1[0]} ${p1[1]}, ${p2[0]} ${p2[1]}, ${p3[0]} ${p3[1]}`,
      stroke: preview.color,
      "stroke-width": `${render.preview_edge_width}`,
      "stroke-dasharray": "4 4",
      fill: "none",
    }),
  );
}

function svgNode(tag: string, attrs: Record<string, string>): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

function findNodeAt(x: number, y: number): string | null {
  if (graph === null) return null;
  const radius = render.node_radius + render.hit_slop;
  const nodes = Object.values(graph.nodes).slice().reverse();
  for (const node of nodes) {
    if (isFiltered(node)) continue;
    const [sx, sy] = worldToScreen(node.x, node.y);
    if (Math.hypot(x - sx, y - sy) <= radius) return node.id;
  }
  return null;
}

function deleteNodeIds(nodeIds: string[]): void {
  if (graph === null) return;
  const ids = new Set(nodeIds);
  for (const id of ids) delete graph.nodes[id];
  graph.edges = graph.edges.filter((edge) => !ids.has(edge.from) && !ids.has(edge.to));
  selection.group_selected_ids = selection.group_selected_ids.filter((id) => !ids.has(id));
  if (g.selected_node_id !== null && ids.has(g.selected_node_id)) g.selected_node_id = null;
}

function moveNodeBy(nodeId: string, dx: number, dy: number): void {
  if (graph === null) return;
  const node = graph.nodes[nodeId];
  if (!node) return;
  node.x += dx;
  node.y += dy;
}

function moveGroupBy(nodeIds: string[], dx: number, dy: number): void {
  for (const id of nodeIds) moveNodeBy(id, dx, dy);
}

function getNodesByIds(nodeIds: string[]): GraphNode[] {
  if (graph === null) return [];
  const out: GraphNode[] = [];
  for (const id of nodeIds) if (graph.nodes[id]) out.push(graph.nodes[id]);
  return out;
}

function alignNodesHorizontal(nodeIds: string[], anchorId: string | null): void {
  if (graph === null) return;
  const nodes = getNodesByIds(nodeIds);
  if (nodes.length === 0) return;
  const avgY =
    anchorId && graph.nodes[anchorId]
      ? graph.nodes[anchorId].y
      : nodes.reduce((s, n) => s + n.y, 0) / nodes.length;
  for (const n of nodes) n.y = avgY;
}

function alignNodesVertical(nodeIds: string[], anchorId: string | null): void {
  if (graph === null) return;
  const nodes = getNodesByIds(nodeIds);
  if (nodes.length === 0) return;
  const avgX =
    anchorId && graph.nodes[anchorId]
      ? graph.nodes[anchorId].x
      : nodes.reduce((s, n) => s + n.x, 0) / nodes.length;
  for (const n of nodes) n.x = avgX;
}

function distributeNodesHorizontal(nodeIds: string[]): void {
  const ordered = getNodesByIds(nodeIds)
    .slice()
    .sort((a, b) => (a.x !== b.x ? a.x - b.x : a.id < b.id ? -1 : 1));
  if (ordered.length < 3) return;
  const left = ordered[0].x;
  const right = ordered[ordered.length - 1].x;
  const step = (right - left) / (ordered.length - 1);
  for (let i = 1; i < ordered.length - 1; i++) ordered[i].x = left + step * i;
}

function distributeNodesVertical(nodeIds: string[]): void {
  const ordered = getNodesByIds(nodeIds)
    .slice()
    .sort((a, b) => (a.y !== b.y ? a.y - b.y : a.id < b.id ? -1 : 1));
  if (ordered.length < 3) return;
  const top = ordered[0].y;
  const bottom = ordered[ordered.length - 1].y;
  const step = (bottom - top) / (ordered.length - 1);
  for (let i = 1; i < ordered.length - 1; i++) ordered[i].y = top + step * i;
}

function makeEdge(fromId: string, toId: string): void {
  if (graph === null) return;
  graph.edges.push({ from: fromId, to: toId });
}

function deleteEdge(fromId: string, toId: string): void {
  if (graph === null) return;
  for (let i = 0; i < graph.edges.length; i++) {
    const edge = graph.edges[i];
    if (edge.from === fromId && edge.to === toId) {
      graph.edges.splice(i, 1);
      return;
    }
  }
}

function hasEdge(fromId: string, toId: string): boolean {
  if (graph === null) return false;
  return graph.edges.some((e) => e.from === fromId && e.to === toId);
}

function getPreviewGroupSelectionIds(rect: Rect): Set<string> {
  return new Set(findNodesInScreenRect(rect.x1, rect.y1, rect.x2, rect.y2));
}

function findNodesInScreenRect(x1: number, y1: number, x2: number, y2: number): string[] {
  if (graph === null) return [];
  const left = Math.min(x1, x2);
  const right = Math.max(x1, x2);
  const top = Math.min(y1, y2);
  const bottom = Math.max(y1, y2);
  const r = render.node_radius;
  const out: string[] = [];
  for (const [id, node] of Object.entries(graph.nodes)) {
    if (isFiltered(node)) continue;
    const [sx, sy] = worldToScreen(node.x, node.y);
    if (circleIntersectsRect(sx, sy, r, left, top, right, bottom)) out.push(id);
  }
  return out;
}

function circleIntersectsRect(
  cx: number,
  cy: number,
  r: number,
  left: number,
  top: number,
  right: number,
  bottom: number,
): boolean {
  const nx = Math.min(Math.max(cx, left), right);
  const ny = Math.min(Math.max(cy, top), bottom);
  const dx = cx - nx;
  const dy = cy - ny;
  return dx * dx + dy * dy <= r * r;
}

function finishCycle(): void {
  if (raw.event_name === "button-1-release") {
    interaction.press_node_id = null;
    interaction.press_consumed = false;
    interaction.ignore_release = false;
  }
}

function generateNodeId(): string {
  if (callbacks.generateNodeId !== null) return callbacks.generateNodeId();
  return peekNextNodeId();
}

function peekNextNodeId(): string {
  if (graph === null) return "node-0001";
  let i = 1;
  while (true) {
    const id = `node-${String(i).padStart(4, "0")}`;
    if (!(id in graph.nodes)) return id;
    i++;
  }
}

function clearEdgeCreateInteraction(): void {
  interaction.edge_drag_source_id = null;
  interaction.edge_drag_current_pos = null;
}

function clearGroupDragInteraction(): void {
  interaction.group_drag_origin = null;
}

function clearNodeDragInteraction(): void {
  interaction.drag_node_id = null;
}

function runPointerFocusOrganism(_organism: Organism): void {
  if (raw.event_name !== "button-1-press") return;
  if (raw.canvas_has_focus) return;
  if (!getPermission("START", ["pointer"])) return;
  emitEffect("focus-canvas");
}

function runModeKeyOrganism(_organism: Organism): void {
  if (raw.event_name !== "key-press") return;
  if (!raw.canvas_has_focus) return;
  let mode: Mode | null = null;
  if (raw.key === "n" || raw.key === "N") mode = "CREATE_NODE";
  else if (raw.key === "Escape") mode = "IDLE";
  if (mode === null) return;
  if (!getPermission("START", ["interaction-mode"])) return;
  emitEffect("set-mode", { mode });
}

function runQuantizeKeyOrganism(_organism: Organism): void {
  if (raw.event_name !== "key-press") return;
  if (!raw.canvas_has_focus) return;
  if (raw.key !== "q") return;
  if (!getPermission("START", ["quantize-mode"])) return;
  emitEffect("toggle-quantizing");
}

function runLayoutKeyOrganism(_organism: Organism): void {
  if (raw.event_name !== "key-press") return;
  if (!raw.canvas_has_focus) return;
  let effectType: string | null = null;
  if (raw.key === "h") effectType = "align-nodes-horizontal";
  else if (raw.key === "H") effectType = "distribute-nodes-horizontal";
  else if (raw.key === "v") effectType = "align-nodes-vertical";
  else if (raw.key === "V") effectType = "distribute-nodes-vertical";
  if (effectType === null) return;
  const nodeIds = [...selection.group_selected_ids];
  if (nodeIds.length === 0) return;
  if (!getPermission("START", ["graph-layout"])) return;
  emitEffect(effectType, { node_ids: nodeIds, anchor_node_id: g.selected_node_id });
}

function runPanOrganism(organism: Organism): void {
  if (raw.shift_down && derived.press_started && derived.press_node_id === null) {
    if (!getPermission("START", ["pointer", "viewport"])) return;
    organism.STATE = "ACTIVE";
    return;
  }
  if (organism.STATE !== "ACTIVE") return;
  if (derived.press_released) {
    notifyDone(organism);
    return;
  }
  const dx = derived.pointer_dx;
  const dy = derived.pointer_dy;
  if (dx || dy) emitEffect("pan-viewport", { dx, dy });
}

function runNodeCreateOrganism(_organism: Organism): void {
  const wantsMode = raw.event_name === "button-1-release" && g.mode === "CREATE_NODE";
  const wantsDoubleClick =
    derived.double_click_completed &&
    derived.double_click_node_id === null &&
    derived.over_empty &&
    g.mode === "IDLE";
  if (!wantsMode && !wantsDoubleClick) return;
  if (interaction.ignore_release || interaction.press_consumed) return;
  if (interaction.press_node_id !== null) return;
  if (!getPermission("START", ["selection:single"])) return;
  let [nx, ny] = screenToWorld(raw.x, raw.y);
  if (g.quantizing) [nx, ny] = quantizePoint(nx, ny);
  emitEffect("create-node", { x: nx, y: ny });
  const nextId = peekNextNodeId();
  emitEffect("set-single-selection", { node_id: nextId });
  if (g.mode === "CREATE_NODE") emitEffect("set-mode", { mode: "IDLE" });
}

function runEdgeCreateOrganism(organism: Organism): void {
  if (g.mode !== "IDLE") {
    notifyDone(organism);
    clearEdgeCreateInteraction();
    return;
  }
  if (raw.event_name === "button-1-release") {
    if (organism.STATE === "ACTIVE") {
      const targetId = raw.pointer_node_id;
      const sourceId = interaction.edge_drag_source_id;
      if (targetId !== null && sourceId !== null && targetId !== sourceId) {
        const type = hasEdge(sourceId, targetId) ? "delete-edge" : "create-edge";
        emitEffect(type, { from: sourceId, to: targetId });
      }
    }
    notifyDone(organism);
    clearEdgeCreateInteraction();
    return;
  }
  const isStart = raw.event_name === "button-1-press";
  const isDrag = raw.event_name === "button-1-motion";
  if (organism.STATE !== "ACTIVE" && !(isStart || isDrag)) return;
  if (interaction.ignore_release || interaction.press_consumed) {
    notifyDone(organism);
    clearEdgeCreateInteraction();
    return;
  }
  if (!raw.shift_down) {
    notifyDone(organism);
    clearEdgeCreateInteraction();
    return;
  }
  const sourceId = interaction.press_node_id;
  if (sourceId === null) {
    notifyDone(organism);
    clearEdgeCreateInteraction();
    return;
  }
  if (isDrag && !derived.drag_threshold_crossed) {
    notifyDone(organism);
    clearEdgeCreateInteraction();
    return;
  }
  if (organism.STATE !== "ACTIVE") {
    if (!getPermission("START", ["pointer", "edge-create"])) return;
    interaction.edge_drag_source_id = sourceId;
    organism.STATE = "ACTIVE";
  }
  interaction.edge_drag_current_pos = [raw.x, raw.y];
  const targetId = raw.pointer_node_id;
  const source = interaction.edge_drag_source_id!;
  const willCreate = targetId !== null && targetId !== source && !hasEdge(source, targetId);
  const willUnlink = targetId !== null && targetId !== source && hasEdge(source, targetId);
  let color = render.preview_edge_color;
  if (willCreate) color = render.preview_create_edge_color;
  else if (willUnlink) color = render.preview_unlink_edge_color;
  emitEffect("preview-edge", { from: source, to_x: raw.x, to_y: raw.y, color });
}

function runGroupDragOrganism(organism: Organism): void {
  if (g.mode !== "IDLE") {
    notifyDone(organism);
    clearGroupDragInteraction();
    return;
  }
  if (raw.event_name === "button-1-release") {
    notifyDone(organism);
    clearGroupDragInteraction();
    return;
  }
  if (raw.event_name !== "button-1-motion") return;
  if (interaction.ignore_release || interaction.press_consumed) {
    notifyDone(organism);
    clearGroupDragInteraction();
    return;
  }
  const nodeId = interaction.press_node_id;
  if (nodeId === null || !selection.group_selected_ids.includes(nodeId)) {
    notifyDone(organism);
    clearGroupDragInteraction();
    return;
  }
  if (!derived.drag_threshold_crossed) {
    if (organism.STATE !== "ACTIVE") organism.STATE = "IDLE";
    return;
  }
  if (organism.STATE !== "ACTIVE") {
    if (!getPermission("START", ["pointer", "group-selection"])) return;
    interaction.group_drag_origin = nodeId;
    if (graph === null) return;
    organism.DATA = {
      anchor_origin: [graph.nodes[nodeId].x, graph.nodes[nodeId].y],
      applied_dx: 0,
      applied_dy: 0,
    };
    organism.STATE = "ACTIVE";
  }
  const [ax, ay] = organism.DATA.anchor_origin as [number, number];
  const [desiredDx, desiredDy] = desiredDragDelta(ax, ay);
  const dx = desiredDx - (organism.DATA.applied_dx as number);
  const dy = desiredDy - (organism.DATA.applied_dy as number);
  if (dx || dy) {
    organism.DATA.applied_dx = desiredDx;
    organism.DATA.applied_dy = desiredDy;
    emitEffect("move-group", {
      node_ids: [...selection.group_selected_ids],
      dx,
      dy,
    });
  }
}

function runNodeDragOrganism(organism: Organism): void {
  if (g.mode !== "IDLE") {
    notifyDone(organism);
    clearNodeDragInteraction();
    return;
  }
  if (raw.event_name === "button-1-release") {
    notifyDone(organism);
    clearNodeDragInteraction();
    return;
  }
  if (!derived.dragging) {
    if (organism.STATE !== "ACTIVE") organism.STATE = "IDLE";
    return;
  }
  if (interaction.ignore_release || interaction.press_consumed) {
    notifyDone(organism);
    clearNodeDragInteraction();
    return;
  }
  const nodeId = derived.press_node_id;
  if (nodeId === null) {
    notifyDone(organism);
    clearNodeDragInteraction();
    return;
  }
  if (organism.STATE !== "ACTIVE") {
    if (!getPermission("START", ["pointer", `node:${nodeId}`])) return;
    interaction.drag_node_id = nodeId;
    if (graph === null) return;
    organism.DATA = {
      origin: [graph.nodes[nodeId].x, graph.nodes[nodeId].y],
      applied_dx: 0,
      applied_dy: 0,
    };
    organism.STATE = "ACTIVE";
  }
  const dragNodeId = interaction.drag_node_id;
  if (dragNodeId === null) return;
  const [ox, oy] = organism.DATA.origin as [number, number];
  const [desiredDx, desiredDy] = desiredDragDelta(ox, oy);
  const dx = desiredDx - (organism.DATA.applied_dx as number);
  const dy = desiredDy - (organism.DATA.applied_dy as number);
  if (dx || dy) {
    organism.DATA.applied_dx = desiredDx;
    organism.DATA.applied_dy = desiredDy;
    emitEffect("move-node", { node_id: dragNodeId, dx, dy });
  }
}

function runMarqueeSelectOrganism(organism: Organism): void {
  if (derived.press_started && derived.press_node_id === null) {
    if (!getPermission("START", ["pointer", "group-selection"])) {
      notifyDone(organism);
      return;
    }
    organism.STATE = "ARMED";
    return;
  }
  if (organism.STATE === "ARMED") {
    if (derived.drag_threshold_crossed) organism.STATE = "ACTIVE";
    else if (derived.press_released) {
      notifyDone(organism);
      return;
    }
  }
  if (organism.STATE !== "ACTIVE") return;
  const rect = derived.drag_rect;
  if (rect === null) {
    notifyDone(organism);
    return;
  }
  if (derived.press_released) {
    const ids = findNodesInScreenRect(rect.x1, rect.y1, rect.x2, rect.y2);
    emitEffect("set-group-selection", { node_ids: ids });
    notifyDone(organism);
    return;
  }
  emitEffect("preview-marquee", rect as unknown as Record<string, unknown>);
}

function runNodeClickSelectOrganism(_organism: Organism): void {
  const nodeId = derived.hover_node_id;
  if (!derived.click_completed || nodeId === null) return;
  if (!getPermission("START", ["selection:single"])) return;
  emitEffect("set-single-selection", { node_id: nodeId });
}

function runEmptyClickClearSelectionOrganism(_organism: Organism): void {
  if (!derived.click_empty) return;
  if (!getPermission("START", ["selection:single"])) return;
  emitEffect("clear-single-selection");
  emitEffect("clear-group-selection");
}

function runDeleteOrganism(_organism: Organism): void {
  if (raw.event_name !== "key-press" || raw.key !== "Delete") return;
  if (!raw.canvas_has_focus) return;
  let nodeIds: string[] = [];
  if (selection.group_selected_ids.length > 0) nodeIds = [...selection.group_selected_ids];
  else if (g.selected_node_id !== null) nodeIds = [g.selected_node_id];
  if (nodeIds.length === 0) return;
  if (!getPermission("START")) return;
  emitEffect("delete-nodes", { node_ids: nodeIds });
}

resetRuntime();
