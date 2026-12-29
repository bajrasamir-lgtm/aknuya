/**
 * Staging contract for the existing Akunya page to read/write the canonical board.
 *
 * Pure by design. This module does not fetch, load browser data, or enable the
 * canonical live path. An authorized server adapter must exist before wiring it.
 * The server—not these UI assertions—must authenticate, scope and authorize.
 */

export const canonicalBoardRollout = false;

const statuses = [
  "collected", "preparing", "approval", "released", "working", "review", "changes", "done",
] as const;
const actions = ["start", "requestReview", "accept", "requestChanges", "comment"] as const;
const roles = ["owner", "it", "viewer"] as const;
const priorities = ["urgent", "high", "normal"] as const;

export type CanonicalState = typeof statuses[number];
export type CanonicalAction = typeof actions[number];
type Role = typeof roles[number];
type Priority = typeof priorities[number];

export type CanonicalTask = {
  id: string;
  taskNo: string;
  projectCode: string;
  title: string;
  state: CanonicalState;
  priority: Priority;
  role: Role;
  version: number;
  commentCount: number;
  actions: CanonicalAction[];
};

export type CanonicalBoard = {
  schema: "akunya.canonical-board.v1";
  projects: {code: string; name: string}[];
  tasks: CanonicalTask[];
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const taskNoPattern = /^[A-Z0-9]+(?:-[A-Z0-9]+)+$/;
const projectCodePattern = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function shape(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Ungültiges Akunya-Datenformat.");
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== keys.length || keys.some(key => !Object.hasOwn(record, key))) {
    throw Error("Unerwartete Akunya-Datenfelder.");
  }
  return record;
}

function str(value: unknown, max: number, pattern?: RegExp): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || (pattern && !pattern.test(value))) {
    throw Error("Ungültiges Akunya-Textfeld.");
  }
  return value;
}

function nonnegativeInt(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw Error("Ungültige Akunya-Version oder Kommentaranzahl.");
  }
  return value;
}

function allowed<T extends string>(value: unknown, values: readonly T[]): T {
  const match = values.find(item => item === value);
  if (!match) throw Error("Unbekannter Akunya-Status oder unbekannte Berechtigung.");
  return match;
}

function allowedHere(action: CanonicalAction, role: Role, state: CanonicalState): boolean {
  if (action === "comment") return role !== "viewer";
  if (action === "start") return role === "it" && (state === "released" || state === "changes");
  if (action === "requestReview") return role === "it" && state === "working";
  return role === "owner" && state === "review";
}

/** Reject an unavailable or incompatible response; never fall back to a second store. */
export function parseCanonicalBoard(value: unknown): CanonicalBoard {
  const record = shape(value, ["schema", "projects", "tasks"]);
  if (record.schema !== "akunya.canonical-board.v1" || !Array.isArray(record.projects) || !Array.isArray(record.tasks)) {
    throw Error("Der gemeinsame Akunya-Stand konnte nicht geladen werden.");
  }
  const projectCodes = new Set<string>();
  const projects = record.projects.map(value => {
    const row = shape(value, ["code", "name"]);
    const code = str(row.code, 64, projectCodePattern);
    if (projectCodes.has(code)) throw Error("Mehrdeutiges Akunya-Projekt.");
    projectCodes.add(code);
    return {code, name: str(row.name, 200)};
  });
  const taskIds = new Set<string>();
  const taskNos = new Set<string>();
  const tasks = record.tasks.map(value => {
    const row = shape(value, ["id", "taskNo", "projectCode", "title", "state", "priority", "role", "version", "commentCount", "actions"]);
    const id = str(row.id, 36, uuid).toLowerCase();
    const taskNo = str(row.taskNo, 80, taskNoPattern);
    const projectCode = str(row.projectCode, 64, projectCodePattern);
    if (!projectCodes.has(projectCode) || taskIds.has(id) || taskNos.has(taskNo)) {
      throw Error("Aufgabe konnte nicht eindeutig einem sichtbaren Projekt zugeordnet werden.");
    }
    taskIds.add(id);
    taskNos.add(taskNo);
    const role = allowed(row.role, roles);
    const state = allowed(row.state, statuses);
    if (!Array.isArray(row.actions)) throw Error("Ungültige Akunya-Berechtigungen.");
    const taskActions = row.actions.map(action => allowed(action, actions));
    if (new Set(taskActions).size !== taskActions.length || taskActions.some(action => !allowedHere(action, role, state))) {
      throw Error("Aktionen passen nicht zur zugewiesenen Rolle oder zum Aufgabenstatus.");
    }
    return {
      id, taskNo, projectCode, role, state, actions: taskActions, title: str(row.title, 400),
      priority: allowed(row.priority, priorities), version: nonnegativeInt(row.version), commentCount: nonnegativeInt(row.commentCount),
    };
  });
  return {schema: "akunya.canonical-board.v1", projects, tasks};
}

/** Presentation only: initial cards open from a stable canonical UUID, never from their array position. */
export function resolveCanonicalTask(board: CanonicalBoard, taskIdOrNo: string): CanonicalTask | null {
  return board.tasks.find(task => task.id === taskIdOrNo || task.taskNo === taskIdOrNo) ?? null;
}

export type CanonicalMutation = {
  taskId: string;
  expectedVersion: number;
  mutationId: string;
  action: CanonicalAction;
  comment?: string;
};

/** Supply the same mutation ID for retries of the same operation. No network call is made. */
export function canonicalMutation(
  task: CanonicalTask, action: CanonicalAction, mutationId: string, comment = "",
): CanonicalMutation {
  if (!task.actions.includes(action) || !allowedHere(action, task.role, task.state)) throw Error("Aktion ist nicht verfügbar.");
  const body = comment.trim();
  if ((action === "comment" || action === "requestChanges") && !body) throw Error("Bitte einen Kommentar eingeben.");
  if (body.length > 4000 || (body && action !== "comment" && action !== "requestChanges" && action !== "requestReview")) {
    throw Error("Dieser Kommentar kann so nicht gespeichert werden.");
  }
  return {
    taskId: task.id, expectedVersion: task.version, action, mutationId: str(mutationId, 36, uuid).toLowerCase(),
    ...(body ? {comment: body} : {}),
  };
}
