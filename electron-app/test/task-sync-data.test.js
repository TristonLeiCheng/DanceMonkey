const test = require("node:test");
const assert = require("node:assert/strict");
const { assertTaskReferences, planTaskMerge, finishTaskMerge } = require("../electron/task-sync-data");

const state = (tasks = [], projects = []) => ({ tasks, projects });
const bytes = value => Buffer.from(JSON.stringify(value));

test("task merges preserve legacy metadata, independent deletions and another device's ordering", () => {
  const a = { id: "a", Extra: { list: [3] } }, b = { id: "b" }, c = { id: "c" }, d = { id: "d" };
  const pack = (items, version = 1) => bytes({ items, schemaVersion: version, custom: ["legacy"] });
  const plan = planTaskMerge(pack([a, b, c, d]), pack([{ ...a, title: "edited" }, b, c, d], 2), pack([b, a, d]));
  assert.equal(plan.conflicts.size, 0);
  assert.deepEqual(JSON.parse(finishTaskMerge(plan)), { items: [b, { ...a, title: "edited" }, d], schemaVersion: 2, custom: ["legacy"] });
});

test("ambiguous IDs, envelope metadata and incompatible task orders require a file decision", () => {
  const data = bytes([{ Id: "a" }, { Id: "b" }, { Id: "c" }]);
  for (const ambiguous of [[{ Title: "无 ID" }], [{ Id: "a" }, { id: "a" }], [{ Id: "a", id: "b" }]]) {
    assert.equal(planTaskMerge(data, bytes(ambiguous), data), null);
    assert.equal(planTaskMerge(bytes(ambiguous), data, data), null);
  }
  const envelope = version => bytes({ Items: [], SchemaVersion: version });
  assert.equal(planTaskMerge(data, Buffer.from('[{"Id":"a","externalId":9007199254740993}]'), data), null);
  assert.equal(planTaskMerge(envelope(1), envelope(2), envelope(3)), null);
  assert.equal(planTaskMerge(data, bytes([{ Id: "b" }, { Id: "a" }, { Id: "c" }]), bytes([{ Id: "c" }, { Id: "a" }, { Id: "b" }])), null);
});

test("identical concurrent edits and deletions need no choice, while a same-ID addition needs one", () => {
  const a = { id: "a", title: "existing" }, b = { id: "b" };
  const base = bytes([a, b]), first = { ...a, title: "same change" }, added = { id: "c", title: "new" };
  const remote = bytes([first, added]);
  const plan = planTaskMerge(base, bytes([first, { ...added, title: "other" }]), remote);
  assert.deepEqual([...plan.conflicts.keys()], ["c"]);
  assert.deepEqual(finishTaskMerge(plan, [{ id: "c", strategy: "remote" }]), remote);
});

test("rejects a new task combined with deletion of its project without changing input", () => {
  const input = {
    local: state([{ Id: "t", ProjectId: "p", Extra: { keep: true } }], [{ Id: "p" }]),
    remote: state(),
    merged: state([{ Id: "t", ProjectId: "p", Extra: { keep: true } }]),
  };
  const before = structuredClone(input);
  assert.throws(() => assertTaskReferences(input), /项目 p 不存在.*请先协调任务和项目/);
  assert.deepEqual(input, before);
});

test("preserves dangling project references already present on either side", () => {
  const broken = state([{ Id: "old", ProjectId: "missing" }]);
  assert.doesNotThrow(() => assertTaskReferences({ local: broken, remote: state(), merged: broken }));
  assert.doesNotThrow(() => assertTaskReferences({ local: state(), remote: broken, merged: broken }));
});

test("a different task pointing to the same missing project is a new broken reference", () => {
  assert.throws(() => assertTaskReferences({
    local: state([{ Id: "old", ProjectId: "p" }]),
    remote: state([{ Id: "new", ProjectId: "p" }], [{ Id: "p" }]),
    merged: state([{ Id: "old", ProjectId: "p" }, { Id: "new", ProjectId: "p" }]),
  }), /任务 new 引用的项目 p 不存在/);
});

test("allows independent task creation and project edits without rewriting raw data", () => {
  const input = {
    local: state([{ Id: "t", ProjectId: "p", Title: "新增任务" }], [{ Id: "p", Name: "原名" }, { Id: "unused" }]),
    remote: state([], [{ Id: "p", Name: "更新名称", Extra: { keep: true } }]),
    merged: state([{ Id: "t", ProjectId: "p", Title: "新增任务" }], [{ Id: "p", Name: "更新名称", Extra: { keep: true } }]),
  };
  const before = structuredClone(input);
  assert.doesNotThrow(() => assertTaskReferences(input));
  assert.deepEqual(input, before);
});

test("supports uppercase and camelCase legacy identifiers and milestone fields", () => {
  const local = state([{ id: "t", projectId: "p", milestoneId: "m" }], [{ Id: "p", Milestones: [{ id: "m" }] }]);
  const remote = state([], [{ id: "p", milestones: [{ Id: "m" }] }]);
  const merged = state(local.tasks, remote.projects);
  assert.doesNotThrow(() => assertTaskReferences({ local, remote, merged }));
  assert.throws(() => assertTaskReferences({ local, remote: state(), merged: state(local.tasks) }), /项目 p 不存在/);

  const historical = state([{ id: "old", projectId: "missing", milestoneId: "gone" }]);
  const recased = state([{ Id: "old", ProjectId: "missing", MilestoneId: "gone" }]);
  assert.doesNotThrow(() => assertTaskReferences({ local: historical, remote: state(), merged: recased }));
});

test("rejects a new task combined with deletion of its milestone", () => {
  const local = state([{ Id: "t", ProjectId: "p", MilestoneId: "m" }], [{ Id: "p", Milestones: [{ Id: "m" }] }]);
  const remote = state([], [{ Id: "p", Milestones: [] }]);
  assert.throws(() => assertTaskReferences({ local, remote, merged: state(local.tasks, remote.projects) }), /项目 p 中不存在里程碑 m.*请先协调任务和项目/);
});

test("milestone identifiers must resolve within the task's project", () => {
  const tasks = [{ Id: "t", ProjectId: "p", MilestoneId: "m" }];
  const local = state(tasks, [{ Id: "p", Milestones: [{ Id: "m" }] }]);
  const remote = state([], [{ Id: "p" }, { Id: "other", Milestones: [{ Id: "m" }] }]);
  assert.throws(() => assertTaskReferences({ local, remote, merged: state(tasks, remote.projects) }), /不存在里程碑 m/);
});

test("preserves historical dangling milestones including when their project is missing", () => {
  for (const projects of [[], [{ Id: "p", Milestones: [] }]]) {
    const broken = state([{ Id: "old", ProjectId: "p", MilestoneId: "missing" }], projects);
    assert.doesNotThrow(() => assertTaskReferences({ local: broken, remote: state(), merged: broken }));
    assert.doesNotThrow(() => assertTaskReferences({ local: state(), remote: broken, merged: broken }));
  }
});

test("unassigned tasks and legacy project names are outside reference validation", () => {
  assert.doesNotThrow(() => assertTaskReferences({
    local: state(), remote: state(),
    merged: state([{ Id: "unassigned" }, { Id: "legacy", Project: "旧项目名称", Extra: 1 }]),
  }));
});
