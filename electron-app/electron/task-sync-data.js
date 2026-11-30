const { isDeepStrictEqual: equal } = require("node:util");
const field = (item, name) => item?.[name] ?? item?.[name[0].toLowerCase() + name.slice(1)] ?? "";

// Keep the original records and envelope, including fields from other versions.
function taskDocument(bytes) {
  let safeNumbers = true;
  const value = JSON.parse(bytes.toString("utf8"), (_key, item) => {
    // Older extensions can store 64-bit identifiers as numeric literals.
    if (typeof item === "number" && (!Number.isFinite(item) || (Number.isInteger(item) && !Number.isSafeInteger(item)))) safeNumbers = false;
    return item;
  });
  if (!safeNumbers) return null;
  let key = null;
  if (!Array.isArray(value)) {
    if (!value || Object.hasOwn(value, "Items") === Object.hasOwn(value, "items")) return null;
    key = Object.hasOwn(value, "Items") ? "Items" : "items";
  }
  const items = key ? value[key] : value;
  if (!Array.isArray(items)) return null;
  const records = new Map();
  for (const task of items) {
    const id = field(task, "Id");
    if (typeof id !== "string" || !id.trim() || records.has(id) ||
        (task.Id !== undefined && task.id !== undefined && task.Id !== task.id)) return null;
    records.set(id, task);
  }
  return { records, key, envelope: key ? { ...value, [key]: [] } : [], value, bytes };
}

// Preserve a one-sided reorder and place additions next to their surviving
// neighbours. Incompatible reorders of shared tasks require a file choice.
function taskOrder(base, local, remote) {
  const left = [...local.keys()], right = [...remote.keys()];
  const shared = id => base?.has(id) && local.has(id) && remote.has(id);
  const original = [...(base?.keys() || [])].filter(shared);
  const leftOrder = left.filter(shared), rightOrder = right.filter(shared);
  const remoteReordered = !equal(rightOrder, original);
  if (remoteReordered && !equal(leftOrder, original) && !equal(leftOrder, rightOrder)) return null;
  const [primary, secondary, primaryMap] = remoteReordered ? [right, left, remote] : [left, right, local];
  const insertBefore = new Map();
  let pending = [];
  for (const id of secondary) {
    if (!primaryMap.has(id)) pending.push(id);
    else if (pending.length) { insertBefore.set(id, pending); pending = []; }
  }
  const ids = [];
  for (const id of primary) {
    for (const added of insertBefore.get(id) || []) ids.push(added);
    ids.push(id);
  }
  return ids.concat(pending);
}

// baseBytes === null denotes a known empty baseline, never an unreadable Git blob.
function planTaskMerge(baseBytes, localBytes, remoteBytes) {
  const base = baseBytes && taskDocument(baseBytes);
  const local = taskDocument(localBytes), remote = taskDocument(remoteBytes);
  if ((baseBytes && !base) || !local || !remote) return null;
  let format = local;
  if (!equal(local.envelope, remote.envelope)) {
    if (equal(local.envelope, base?.envelope)) format = remote;
    else if (!equal(remote.envelope, base?.envelope)) return null;
  }
  const conflicts = new Map(), records = new Map();
  let automatic = 0;
  const ids = taskOrder(base?.records, local.records, remote.records);
  if (!ids) return null;
  for (const id of ids) {
    const previous = base?.records.get(id), l = local.records.get(id), r = remote.records.get(id);
    let selected;
    if (equal(l, r)) selected = l;
    else if (equal(l, previous)) selected = r;
    else if (equal(r, previous)) selected = l;
    else {
      conflicts.set(id, { id, title: String(field(l, "Title") || field(r, "Title") || field(previous, "Title") || id),
        base: previous, local: l, remote: r });
      records.set(id, undefined); // reserve its position for the user's choice
      continue;
    }
    if (!equal(l, r)) automatic++;
    if (selected) records.set(id, selected);
  }
  return { conflicts, records, format, automatic, local, remote };
}

function finishTaskMerge(plan, choices = []) {
  const selected = new Map(choices.map(item => [item?.id, item?.strategy]));
  if (selected.size !== choices.length || selected.size !== plan.conflicts.size) throw new Error("请为每项冲突任务选择一个版本。");
  const items = [];
  for (const [id, task] of plan.records) {
    if (task) { items.push(task); continue; }
    const strategy = selected.get(id);
    if (strategy !== "local" && strategy !== "remote") throw new Error("冲突任务或处理方式无效，请重新选择。");
    const record = plan.conflicts.get(id)[strategy];
    if (record) items.push(record);
  }
  const { key, envelope } = plan.format;
  const value = key ? { ...envelope, [key]: items } : items;
  for (const side of [plan.remote, plan.local]) if (equal(side.value, value)) return side.bytes;
  return Buffer.from(JSON.stringify(value, null, 2));
}

const taskLabels = { Title: "标题", DueDate: "截止日期", WorkflowStatus: "任务状态", IsDone: "已完成", Notes: "备注",
  Project: "项目", ProjectId: "项目 ID", MilestoneId: "里程碑 ID", UpdatedAt: "更新时间", AuditTrail: "修改记录" };
function describeTaskSide(base, task) {
  if (!task) return { deleted: true };
  const display = value => value === undefined ? "（无）" : JSON.stringify(value);
  const changes = [];
  for (const key of new Set([...Object.keys(task), ...Object.keys(base || {})])) {
    const before = base && Object.hasOwn(base, key) ? base[key] : undefined;
    const after = Object.hasOwn(task, key) ? task[key] : undefined;
    if (equal(before, after)) continue;
    const label = key[0]?.toUpperCase() + key.slice(1);
    changes.push(`${Object.hasOwn(taskLabels, label) ? taskLabels[label] : key}：${base ? display(before) + " → " : ""}${display(after)}`);
  }
  const text = changes.join("\n");
  return { text: text.slice(0, 16000), truncated: text.length > 16000, deleted: false };
}

function danglingReferences({ tasks = [], projects = [] } = {}) {
  const projectById = new Map(projects.map((project) => [field(project, "Id"), project]));
  const references = new Map();
  for (const task of tasks) {
    const taskId = field(task, "Id");
    const projectId = field(task, "ProjectId");
    const milestoneId = field(task, "MilestoneId");
    const project = projectById.get(projectId);
    if (projectId !== "" && !project) {
      references.set(JSON.stringify(["project", taskId, projectId]), `任务 ${taskId} 引用的项目 ${projectId} 不存在`);
    }
    const milestones = field(project, "Milestones");
    if (milestoneId !== "" && (!Array.isArray(milestones) || !milestones.some((milestone) => field(milestone, "Id") === milestoneId))) {
      references.set(JSON.stringify(["milestone", taskId, projectId, milestoneId]), `任务 ${taskId} 引用的项目 ${projectId} 中不存在里程碑 ${milestoneId}`);
    }
  }
  return references;
}

function assertTaskReferences({ local, remote, merged }) {
  const localDangling = danglingReferences(local);
  const remoteDangling = danglingReferences(remote);
  for (const [reference, detail] of danglingReferences(merged)) {
    // Existing broken links remain editable; only the merge's new damage blocks sync.
    if (!localDangling.has(reference) && !remoteDangling.has(reference)) {
      throw new Error(`同步会产生新的悬空引用：${detail}。请先协调任务和项目后再同步。`);
    }
  }
}

module.exports = { assertTaskReferences, planTaskMerge, finishTaskMerge, describeTaskSide };
