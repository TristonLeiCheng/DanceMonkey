const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const {
  buildUpdaterScript,
  createAppUpdateService,
  resolvePayloadRoot,
  validateElectronPayload,
} = require("../electron/app-update");

function temporaryTree() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "dm-update-test-"));
}

test("Electron update payload requires both DanceMonkey.exe and app resources", (t) => {
  const root = temporaryTree();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "DanceMonkey.exe"), "MZ");
  fs.mkdirSync(path.join(root, "resources"));
  fs.writeFileSync(path.join(root, "resources", "app.asar"), "asar");
  assert.doesNotThrow(() => validateElectronPayload(root, "DanceMonkey.exe"));
});

test("legacy or unrelated executable-only archives are rejected before replacement", (t) => {
  const root = temporaryTree();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "DanceMonkey.exe"), "not Electron");
  assert.throws(() => validateElectronPayload(root, "DanceMonkey.exe"), /不是 Electron 版 DM/);
  assert.throws(() => validateElectronPayload(root, "desktop.mjs"), /缺少 \.exe 入口/);
});

test("nested Forge zip resolves to the directory containing the requested executable", (t) => {
  const root = temporaryTree();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const payload = path.join(root, "DanceMonkey-win32-x64");
  fs.mkdirSync(payload);
  fs.writeFileSync(path.join(payload, "DanceMonkey.exe"), "MZ");
  assert.equal(resolvePayloadRoot(root, "DanceMonkey.exe"), payload);
});

test("updater waits for every process using the target executable and logs copy failures", () => {
  const script = buildUpdaterScript();
  assert.match(script, /Get-CimInstance Win32_Process/);
  assert.match(script, /ExecutablePath/);
  assert.match(script, /\$exeProcesses\.Count -eq 0/);
  assert.match(script, /\/R:10 \/W:2/);
  assert.match(script, /apply-update\.log/);
  assert.match(script, /exit 1/);
});

test("updater launch reports spawn failures instead of closing the app", async () => {
  const child = new EventEmitter();
  child.unref = () => {};
  const service = createAppUpdateService({
    getInstallDirectory: () => "C:\\DanceMonkey",
    getCurrentVersion: () => "3.3.0",
    spawnUpdater: () => {
      queueMicrotask(() => child.emit("error", new Error("powershell unavailable")));
      return child;
    },
  });
  await assert.rejects(
    service.launchUpdaterAndRestart({ scriptPath: "C:\\Temp\\apply-update.ps1" }),
    /powershell unavailable/,
  );
});

test("updater launch waits until detached process has spawned", async () => {
  const child = new EventEmitter();
  let unrefCalled = false;
  child.unref = () => { unrefCalled = true; };
  const service = createAppUpdateService({
    getInstallDirectory: () => "C:\\DanceMonkey",
    getCurrentVersion: () => "3.3.0",
    spawnUpdater: () => {
      queueMicrotask(() => child.emit("spawn"));
      return child;
    },
  });
  await service.launchUpdaterAndRestart({ scriptPath: "C:\\Temp\\apply-update.ps1" });
  assert.equal(unrefCalled, true);
});

function releaseClientFixture(release) {
  const vm = require("node:vm");
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../electron/app-update.js"), "utf8"), {
    module, URL, Buffer, process,
    require: (name) => name === "./system-proxy" ? { fetchWithSystemProxy: async () => ({ ok: true, json: async () => release }) } : require(name.startsWith("./") ? path.join(__dirname, "../electron", name) : name),
  });
  return module.exports.createAppUpdateService({ getCurrentVersion: () => "3.5.0", getInstallDirectory: () => "" });
}

test("GitHub release selects Mac architecture ZIP and retains its SHA256 digest", async () => {
  const hash = "ab".repeat(32);
  const client = releaseClientFixture({ tag_name: "v3.6.0", assets: [
    { name: "DanceMonkey-win-x64-3.6.0.zip", browser_download_url: "https://example.com/windows.zip" },
    { name: "DanceMonkey-darwin-arm64-3.6.0.zip", browser_download_url: "https://example.com/arm.zip", digest: `sha256:${hash}` },
    { name: "DanceMonkey-darwin-x64-3.6.0.zip", browser_download_url: "https://example.com/intel.zip", digest: `sha256:${hash}` },
  ] });
  for (const [arch, name] of [["arm64", "arm"], ["x64", "intel"]]) {
    const result = await client.checkForUpdateFromGitHub("owner/repo", `darwin-${arch}`);
    assert.equal(result.isUpdateAvailable, true);
    assert.equal(result.manifest.packageUrl, `https://example.com/${name}.zip`);
    assert.equal(result.manifest.sha256, hash);
  }
});

test("already-current release does not require an update asset for this platform", async () => {
  const client = releaseClientFixture({ tag_name: "v3.5.0", assets: [] });
  assert.equal((await client.checkForUpdateFromGitHub("owner/repo", "darwin-arm64")).isUpdateAvailable, false);
});

function zipTree(t, files) {
  const root = temporaryTree();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, "src", name)), { recursive: true });
    fs.writeFileSync(path.join(root, "src", name), text);
  }
  require("node:child_process").execFileSync("zip", ["-qr", path.join(root, "package.zip"), "."], { cwd: path.join(root, "src") });
  return root;
}

test("Windows update extracts the package in-process and stages the nested app folder", async (t) => {
  const root = zipTree(t, { "DanceMonkey-win32-x64/DanceMonkey.exe": "exe", "DanceMonkey-win32-x64/resources/app.asar": "asar" });
  const service = createAppUpdateService({ getCurrentVersion: () => "3.0.0", getInstallDirectory: () => "C:\\DM", getUserDataDirectory: () => path.join(root, "user-data") });
  const staged = await service.downloadAndStage({ version: "3.24.0", packageUrl: path.join(root, "package.zip"), entryExe: "DanceMonkey.exe" });
  t.after(() => fs.rmSync(path.dirname(staged.scriptPath), { recursive: true, force: true }));
  assert.equal(path.basename(staged.sourceDirectory), "DanceMonkey-win32-x64");
  assert.equal(staged.exeName, "DanceMonkey.exe");
  assert.equal(fs.readFileSync(path.join(staged.sourceDirectory, "resources", "app.asar"), "utf8"), "asar");
});

test("a failed Windows update records its stage in the update log and removes the download", async (t) => {
  const root = zipTree(t, { "DanceMonkey-win32-x64/readme.txt": "no app here" });
  const userData = path.join(root, "user-data");
  const service = createAppUpdateService({ getCurrentVersion: () => "3.0.0", getInstallDirectory: () => "C:\\DM", getUserDataDirectory: () => userData });
  const error = await service.downloadAndStage({ version: "3.24.0", packageUrl: path.join(root, "package.zip"), entryExe: "DanceMonkey.exe" }).catch(cause => cause);
  assert.equal(error.updateStage, "payload");
  const log = JSON.parse(fs.readFileSync(path.join(userData, "update-logs", "last-error.json"), "utf8"));
  assert.equal(log.stage, "payload");
  assert.equal(log.version, "3.24.0");
  const updates = path.join(os.tmpdir(), "DanceMonkey", "updates");
  assert.ok(!fs.readdirSync(updates).some(name => name.endsWith("-3.24.0") && fs.existsSync(path.join(updates, name, "package.zip"))));
});

test("a corrupt Windows update package fails at the extract stage", async (t) => {
  const root = temporaryTree();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "package.zip"), "not a zip");
  const service = createAppUpdateService({ getCurrentVersion: () => "3.0.0", getInstallDirectory: () => "C:\\DM", getUserDataDirectory: () => path.join(root, "user-data") });
  const error = await service.downloadAndStage({ version: "3.24.1", packageUrl: path.join(root, "package.zip") }).catch(cause => cause);
  assert.equal(error.updateStage, "extract");
});
