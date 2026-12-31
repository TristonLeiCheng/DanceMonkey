const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { fetchWithSystemProxy } = require("./system-proxy");
const { recordUpdateFailure } = require("./app-update-diagnostics");

const USER_AGENT = "DanceMonkey-Updater/1.0";

function parseVersion(text) {
  const raw = String(text || "")
    .trim()
    .replace(/^[vV]/, "");
  const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(raw);
  if (!match) return null;
  return {
    major: Number(match[1]) || 0,
    minor: Number(match[2]) || 0,
    patch: Number(match[3]) || 0,
    text: raw,
  };
}

function compareVersions(left, right) {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) return null;
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

function isHttpUrl(value) {
  try {
    const uri = new URL(String(value || ""));
    return uri.protocol === "http:" || uri.protocol === "https:";
  } catch {
    return false;
  }
}

function resolveFilePath(source) {
  try {
    const uri = new URL(String(source || ""));
    if (uri.protocol === "file:") return uri.pathname.replace(/^\/([A-Za-z]:)/, "$1");
  } catch {}
  return path.resolve(String(source || ""));
}

function resolvePackageSource(manifestSource, packageSource) {
  const pkg = String(packageSource || "").trim();
  if (!pkg) throw new Error("升级清单缺少 packageUrl 字段。");
  if (isHttpUrl(pkg)) return pkg;
  if (path.isAbsolute(pkg) || pkg.startsWith("\\\\")) return pkg;
  if (isHttpUrl(manifestSource)) return new URL(pkg, manifestSource).toString();
  const manifestPath = resolveFilePath(manifestSource);
  return path.resolve(path.dirname(manifestPath), pkg);
}

function sanitizeFileName(value) {
  return String(value || "update").replace(/[<>:"/\\|?*\x00-\x1f]/g, "_");
}

async function readText(source) {
  if (isHttpUrl(source)) {
    const response = await fetchWithSystemProxy(source, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json,text/plain,*/*" },
    });
    if (!response.ok) {
      throw new Error(`无法读取升级清单（HTTP ${response.status}）。`);
    }
    return await response.text();
  }
  const filePath = resolveFilePath(source);
  if (!fs.existsSync(filePath)) throw new Error(`未找到升级清单文件：${filePath}`);
  return fs.readFileSync(filePath, "utf8");
}

async function copySourceToFile(source, destinationPath, onProgress, {
  fetch = fetchWithSystemProxy, maxAttempts = 3, retryDelayMs = 1000,
  headersTimeoutMs = 30000, idleTimeoutMs = 120000,
} = {}) {
  fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
  if (isHttpUrl(source)) {
    // A failed GET can be downloaded again on the same configured network route.
    // Only a complete response is moved into place; partial ZIPs never reach extraction.
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const partial = `${destinationPath}.${crypto.randomUUID()}.part`;
      const controller = new AbortController();
      let timer, timedOut = false;
      const armTimeout = milliseconds => {
        clearTimeout(timer);
        timer = setTimeout(() => { timedOut = true; controller.abort(); }, milliseconds);
      };
      try {
        armTimeout(headersTimeoutMs);
        const response = await fetch(source, {
          headers: { 'User-Agent': USER_AGENT, 'Accept-Encoding': 'identity' }, signal: controller.signal,
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw Object.assign(new Error(`下载升级包失败（HTTP ${response.status}）。`), {
            retryable: [408, 429].includes(response.status) || response.status >= 500,
          });
        }
        if (!response.body) throw Object.assign(new Error('升级包响应为空。'), { retryable: true });
        const total = response.headers.get('content-encoding') ? 0 : Number(response.headers.get('content-length') || 0);
        let received = 0, lastProgress = 0;
        armTimeout(idleTimeoutMs);
        const progress = new Transform({ transform(chunk, encoding, callback) {
          received += chunk.length;
          armTimeout(idleTimeoutMs);
          const now = Date.now();
          if (now - lastProgress >= 500) {
            lastProgress = now;
            const size = `${(received / 1024 / 1024).toFixed(1)} MB`;
            onProgress?.(total > 0 ? `正在下载更新包… ${Math.min(99, Math.floor(received / total * 100))}%（${size} / ${(total / 1024 / 1024).toFixed(1)} MB）` : `正在下载更新包… ${size}`);
          }
          callback(null, chunk);
        } });
        await pipeline(Readable.from(response.body), progress, fs.createWriteStream(partial, { flags: 'wx', mode: 0o600 }), { signal: controller.signal });
        if (!received || (total > 0 && received !== total)) {
          throw Object.assign(new Error('升级包下载不完整。'), { retryable: true });
        }
        fs.renameSync(partial, destinationPath);
        onProgress?.(`更新包下载完成（${(received / 1024 / 1024).toFixed(1)} MB）`);
        return;
      } catch (error) {
        fs.rmSync(partial, { force: true });
        const codes = [error.code, error.cause?.code];
        const retryable = error.retryable ?? (timedOut || codes.some(code => [
          'DM_NETWORK_CONNECTION', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND',
          'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
        ].includes(code)));
        if (!retryable || attempt === maxAttempts) {
          error.updateStage = 'download';
          throw error;
        }
        onProgress?.(`下载中断，正在重试（${attempt + 1}/${maxAttempts}）…`);
      } finally { clearTimeout(timer); controller.abort(); }
      await new Promise(resolve => setTimeout(resolve, retryDelayMs * attempt));
    }
  }
  const filePath = resolveFilePath(source);
  if (!fs.existsSync(filePath)) throw new Error(`未找到升级包文件：${filePath}`);
  fs.copyFileSync(filePath, destinationPath);
  onProgress?.("升级包已复制到临时目录");
}

function validateSha256(filePath, expectedHash) {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(filePath, 'r'), buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    let size;
    while ((size = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, size));
  } finally { fs.closeSync(fd); }
  const actual = hash.digest("hex").toUpperCase();
  const expected = String(expectedHash || "")
    .replace(/-/g, "")
    .trim()
    .toUpperCase();
  if (actual !== expected) throw new Error("升级包校验失败：SHA256 不匹配。");
}

function walkFiles(root) {
  const results = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) results.push(full);
    }
  }
  return results;
}

function resolvePayloadRoot(extractRoot, entryExe) {
  const entryName = path.basename(entryExe || "DanceMonkey.exe");
  const direct = path.join(extractRoot, entryName);
  if (fs.existsSync(direct)) return extractRoot;
  const nested = walkFiles(extractRoot).find(
    (file) => path.basename(file).toLowerCase() === entryName.toLowerCase(),
  );
  if (nested) return path.dirname(nested);

  // Electron 便携包：有 package.json / electron/main.js 也可作为根
  if (fs.existsSync(path.join(extractRoot, "package.json"))) return extractRoot;
  const packageJson = walkFiles(extractRoot).find((file) => path.basename(file) === "package.json");
  if (packageJson) return path.dirname(packageJson);

  throw new Error(`升级包中未找到入口文件 ${entryName}。`);
}

function detectEntryName(payloadRoot, preferred) {
  const preferredName = path.basename(String(preferred || "").trim() || "DanceMonkey.exe");
  const candidates = [
    preferredName,
    "DanceMonkey.exe",
    "DM.exe",
    "desktop.mjs",
    "启动 DanceMonkey.bat",
    "启动DM.bat",
  ];
  for (const name of candidates) {
    if (fs.existsSync(path.join(payloadRoot, name))) return name;
  }
  if (fs.existsSync(path.join(payloadRoot, "package.json"))) return "desktop.mjs";
  return preferredName;
}

function validateElectronPayload(payloadRoot, exeName) {
  const entry = path.join(payloadRoot, exeName);
  if (!/\.exe$/i.test(exeName) || !fs.existsSync(entry)) {
    throw new Error("升级包不是可识别的 Windows DM 应用：缺少 .exe 入口。");
  }
  const asar = path.join(payloadRoot, "resources", "app.asar");
  const unpackedMain = path.join(payloadRoot, "resources", "app", "electron", "main.js");
  if (!fs.existsSync(asar) && !fs.existsSync(unpackedMain)) {
    throw new Error("升级包不是 Electron 版 DM（缺少 resources/app.asar），已拒绝替换当前程序。");
  }
}

// Extract in-process: Windows tar / Expand-Archive differ between machines (or are blocked)
// and failed without telling us why. Inside Electron, `fs` treats *.asar files as archives,
// so the payload's resources/app.asar must be written through original-fs.
function extractZip(packagePath, extractRoot) {
  const yauzl = require("yauzl");
  const out = process.versions.electron ? require("original-fs") : fs;
  const root = path.resolve(extractRoot);
  out.mkdirSync(root, { recursive: true });
  return new Promise((resolve, reject) => {
    yauzl.open(packagePath, { lazyEntries: true, validateEntrySizes: true }, (openError, zip) => {
      if (openError) return reject(openError);
      const fail = (error) => { zip.close(); reject(error); };
      zip.on("error", fail);
      zip.on("end", resolve);
      zip.on("entry", (entry) => {
        const target = path.resolve(root, entry.fileName);
        if (target !== root && !target.startsWith(root + path.sep)) return fail(new Error(`升级包包含无效路径：${entry.fileName}`));
        if (/\/$/.test(entry.fileName)) {
          out.mkdirSync(target, { recursive: true });
          return zip.readEntry();
        }
        out.mkdirSync(path.dirname(target), { recursive: true });
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError) return fail(streamError);
          pipeline(stream, out.createWriteStream(target)).then(() => zip.readEntry(), fail);
        });
      });
      zip.readEntry();
    });
  });
}

function buildUpdaterScript() {
  return `param(
    [string]$SourceDir,
    [string]$InstallDir,
    [string]$UpdateStartup,
    [string]$ExeName,
    [int]$CurrentPid
)
$ErrorActionPreference = 'Stop'
$logPath = Join-Path $PSScriptRoot 'apply-update.log'
function Write-UpdateLog([string]$message) {
    Add-Content -LiteralPath $logPath -Value ("$(Get-Date -Format o) $message") -Encoding UTF8
}
function Normalize-Dir([string]$p) {
    if ([string]::IsNullOrWhiteSpace($p)) { return '' }
    return [System.IO.Path]::GetFullPath($p).TrimEnd('\\','/')
}
try {
    $install = Normalize-Dir $InstallDir
    $entry = Join-Path $install $ExeName
    $deadline = (Get-Date).AddSeconds(120)
    Write-UpdateLog "Waiting for application to exit before updating $entry"
    while ($true) {
        $mainRunning = $CurrentPid -gt 0 -and $null -ne (Get-Process -Id $CurrentPid -ErrorAction SilentlyContinue)
        # Electron uses the same executable for renderer/GPU child processes.
        # Waiting only for the main PID leaves the executable locked on Windows.
        $exeProcesses = @(Get-CimInstance Win32_Process -Filter "Name = '$($ExeName.Replace("'", "''"))'" |
            Where-Object {
                $_.ExecutablePath -and [string]::Equals(
                    (Normalize-Dir $_.ExecutablePath), (Normalize-Dir $entry),
                    [StringComparison]::OrdinalIgnoreCase)
            })
        if (-not $mainRunning -and $exeProcesses.Count -eq 0) { break }
        if ((Get-Date) -ge $deadline) {
            throw "The application is still running ($($exeProcesses.Count) processes). Close all DanceMonkey windows and try again."
        }
        Start-Sleep -Milliseconds 500
    }
    Start-Sleep -Milliseconds 750
    New-Item -ItemType Directory -Force -Path $install | Out-Null
    Write-UpdateLog "Copying files from $SourceDir to $install"
    & robocopy.exe $SourceDir $install /E /R:10 /W:2 /NFL /NDL /NJH /NJS /NP ('/LOG+:' + $logPath)
    if ($LASTEXITCODE -gt 7) {
        throw "robocopy failed with exit code $LASTEXITCODE."
    }
    Write-UpdateLog "Copy finished with robocopy exit code $LASTEXITCODE"
    if ($UpdateStartup -eq '1') {
        $runKey = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
        if (Get-ItemProperty -Path $runKey -Name 'DanceMonkey' -ErrorAction SilentlyContinue) {
            if (Test-Path (Join-Path $install 'DanceMonkey.exe')) {
                Set-ItemProperty -Path $runKey -Name 'DanceMonkey' -Value ('"' + (Join-Path $install 'DanceMonkey.exe') + '"')
            } elseif (Test-Path $entry) {
                Set-ItemProperty -Path $runKey -Name 'DanceMonkey' -Value ('"' + $entry + '"')
            }
        }
    }
    if ($ExeName -like '*.exe') {
        if (-not (Test-Path $entry)) { throw "Updated executable not found: $entry" }
        Write-UpdateLog "Restarting $entry"
        Start-Process -FilePath $entry -WorkingDirectory $install | Out-Null
    } elseif ($ExeName -like '*.bat' -or $ExeName -like '*.cmd') {
        if (-not (Test-Path $entry)) { throw "Updated launcher not found: $entry" }
        Start-Process -FilePath $entry -WorkingDirectory $install | Out-Null
    } elseif ($ExeName -like '*.mjs' -or $ExeName -like '*.js') {
        $node = (Get-Command node -ErrorAction SilentlyContinue).Source
        if (-not $node) { throw '未找到 node，无法重启 Electron 版 DM。' }
        if (-not (Test-Path $entry)) {
            $electron = Join-Path $install 'node_modules\\.bin\\electron.cmd'
            if (Test-Path $electron) {
                Start-Process -FilePath $electron -ArgumentList '.' -WorkingDirectory $install | Out-Null
                return
            }
            throw "Updated entry not found: $entry"
        }
        Start-Process -FilePath $node -ArgumentList @($ExeName) -WorkingDirectory $install | Out-Null
    } else {
        $electron = Join-Path $install 'node_modules\\.bin\\electron.cmd'
        if (Test-Path $electron) {
            Start-Process -FilePath $electron -ArgumentList '.' -WorkingDirectory $install | Out-Null
        } elseif (Test-Path $entry) {
            Start-Process -FilePath $entry -WorkingDirectory $install | Out-Null
        } else {
            throw "Updated entry not found: $entry"
        }
    }
}
catch {
    $failure = $_.Exception.Message
    try { Write-UpdateLog "FAILED: $failure" } catch {}
    try {
        Add-Type -AssemblyName PresentationFramework
        [System.Windows.MessageBox]::Show("更新失败，请重新打开应用后重试。", 'DM 更新') | Out-Null
    } catch {}
    exit 1
}
`;
}

function parseRepository(repository) {
  const value = String(repository || "").trim();
  try {
    const uri = new URL(value);
    if (uri.hostname.toLowerCase().includes("github.com")) {
      const segments = uri.pathname.replace(/^\/+|\/+$/g, "").split("/");
      if (segments.length >= 2) return `${segments[0]}/${segments[1]}`;
    }
  } catch {}
  return value.replace(/^\/+|\/+$/g, "");
}

function createAppUpdateService({ getInstallDirectory, getCurrentVersion, getUserDataDirectory, isStartupEnabled, spawnUpdater = spawn }) {
  function buildCheckResult(manifest) {
    const currentVersionText = String(getCurrentVersion() || "0.0.0");
    const latestVersionText = String(manifest.version || "").trim();
    const compared = compareVersions(latestVersionText, currentVersionText);
    const isUpdateAvailable =
      compared == null
        ? currentVersionText.toLowerCase() !== latestVersionText.toLowerCase()
        : compared > 0;
    return {
      isUpdateAvailable,
      currentVersionText,
      latestVersionText,
      message: isUpdateAvailable
        ? `发现新版本 v${latestVersionText}。`
        : `当前已是最新版本 v${currentVersionText}。`,
      manifest,
    };
  }

  async function checkForUpdate(manifestSource) {
    if (!String(manifestSource || "").trim()) {
      throw new Error("在线升级清单 URL 不能为空。");
    }
    const json = await readText(manifestSource);
    let manifest;
    try {
      manifest = JSON.parse(json);
    } catch {
      throw new Error("升级清单格式无效。");
    }
    if (!String(manifest.version || "").trim()) throw new Error("升级清单缺少 version 字段。");
    if (!String(manifest.packageUrl || "").trim()) throw new Error("升级清单缺少 packageUrl 字段。");
    manifest.packageUrl = resolvePackageSource(manifestSource, manifest.packageUrl);
    manifest.entryExe = String(manifest.entryExe || "DanceMonkey.exe").trim() || "DanceMonkey.exe";
    return buildCheckResult(manifest);
  }

  async function checkForUpdateFromGitHub(repository, assetKeyword = "win-x64") {
    if (!String(repository || "").trim()) {
      throw new Error("GitHub 仓库不能为空，请使用 owner/repo 格式。");
    }
    const ownerRepo = parseRepository(repository);
    const apiUrl = `https://api.github.com/repos/${ownerRepo}/releases/latest`;
    const response = await fetchWithSystemProxy(apiUrl, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/vnd.github+json",
      },
    });
    if (!response.ok) {
      throw new Error(`无法获取 GitHub 最新发行版（HTTP ${response.status}）。请检查网络或仓库地址。`);
    }
    const release = await response.json();
    const tag = String(release.tag_name || "").trim();
    if (!tag) throw new Error("GitHub 发行版缺少 tag_name 字段。");
    const version = tag.replace(/^[vV]/, "").trim();
    const current = buildCheckResult({ version });
    if (!current.isUpdateAvailable) return current;
    const zipAssets = (Array.isArray(release.assets) ? release.assets : [])
      .map((asset) => ({
        name: String(asset.name || ""),
        url: String(asset.browser_download_url || ""),
        sha256: /^sha256:[a-f0-9]{64}$/i.test(asset.digest || "") ? asset.digest.slice(7) : "",
      }))
      .filter((asset) => asset.name && asset.url && /\.zip$/i.test(asset.name));
    if (!zipAssets.length) {
      throw new Error("GitHub 最新发行版中未找到可用的 .zip 升级包。");
    }
    let selectedAsset = zipAssets[0];
    const keyword = String(assetKeyword || "").trim();
    if (keyword) {
      const matched = zipAssets.find((asset) =>
        asset.name.toLowerCase().includes(keyword.toLowerCase()),
      );
      if (!matched) {
        throw new Error(`GitHub 最新发行版中未找到文件名包含 '${keyword}' 的 .zip 升级包。`);
      }
      selectedAsset = matched;
    }
    return buildCheckResult({
      version,
      packageUrl: selectedAsset.url,
      sha256: selectedAsset.sha256,
      entryExe: "DanceMonkey.exe",
      releaseNotes: release.body || "",
    });
  }

  async function downloadAndStage(manifest, onProgress) {
    const updateRoot = path.join(
      os.tmpdir(),
      "DanceMonkey",
      "updates",
      `${new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14)}-${sanitizeFileName(manifest.version)}`,
    );
    fs.mkdirSync(updateRoot, { recursive: true });
    const packagePath = path.join(updateRoot, "package.zip");
    const extractRoot = path.join(updateRoot, "payload");
    const scriptPath = path.join(updateRoot, "apply-update.ps1");

    let stage = "download";
    try {
      onProgress?.("正在下载更新包...");
      await copySourceToFile(manifest.packageUrl, packagePath, onProgress);
      stage = "checksum";
      if (manifest.sha256) {
        onProgress?.("正在校验 SHA256...");
        validateSha256(packagePath, manifest.sha256);
      }
      stage = "extract";
      onProgress?.("正在解压更新包...");
      await extractZip(packagePath, extractRoot);
      stage = "payload";
      const payloadRoot = resolvePayloadRoot(extractRoot, manifest.entryExe);
      const exeName = detectEntryName(payloadRoot, manifest.entryExe);
      validateElectronPayload(payloadRoot, exeName);
      stage = "copy";
      // Windows PowerShell 5.1 requires a BOM to reliably read non-ASCII scripts.
      fs.writeFileSync(scriptPath, `\uFEFF${buildUpdaterScript()}`, { encoding: "utf8" });
      return {
        scriptPath,
        sourceDirectory: payloadRoot,
        installDirectory: getInstallDirectory(),
        exeName,
        updateStartupEntry: Boolean(isStartupEnabled?.()),
      };
    } catch (error) {
      if (getUserDataDirectory) recordUpdateFailure(getUserDataDirectory(), stage, error, manifest.version);
      else error.updateStage ||= stage;
      // original-fs: Electron's fs would descend into the extracted app.asar instead of deleting it.
      try { (process.versions.electron ? require("original-fs") : fs).rmSync(updateRoot, { recursive: true, force: true }); } catch {}
      throw error;
    }
  }

  function launchUpdaterAndRestart(launchInfo) {
    const args = [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-WindowStyle",
      "Hidden",
      "-File",
      launchInfo.scriptPath,
      "-SourceDir",
      launchInfo.sourceDirectory,
      "-InstallDir",
      launchInfo.installDirectory,
      "-UpdateStartup",
      launchInfo.updateStartupEntry ? "1" : "0",
      "-ExeName",
      launchInfo.exeName,
      "-CurrentPid",
      String(process.pid),
    ];
    return new Promise((resolve, reject) => {
      const child = spawnUpdater("powershell.exe", args, {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        cwd: path.dirname(launchInfo.scriptPath),
      });
      child.once("error", reject);
      child.once("spawn", () => {
        child.unref();
        resolve();
      });
    });
  }

  async function checkAndPrepare(options = {}, onProgress) {
    const manifestUrl = String(options.updateManifestUrl || "").trim();
    const repository = String(options.updateGitHubRepo || "TristonLeiCheng/DanceMonkey").trim();
    const assetKeyword = String(options.updateAssetKeyword || "win-x64").trim();
    onProgress?.(
      "正在检查更新…",
    );
    const check = manifestUrl
      ? await checkForUpdate(manifestUrl)
      : await checkForUpdateFromGitHub(repository, assetKeyword);
    if (!check.isUpdateAvailable || !check.manifest) {
      return { ...check, launchInfo: null };
    }
    const launchInfo = await downloadAndStage(check.manifest, onProgress);
    return { ...check, launchInfo };
  }

  return {
    checkForUpdate,
    checkForUpdateFromGitHub,
    downloadAndStage,
    launchUpdaterAndRestart,
    checkAndPrepare,
    getCurrentVersion: () => String(getCurrentVersion() || "0.0.0"),
    getInstallDirectory,
  };
}

module.exports = {
  createAppUpdateService,
  buildUpdaterScript,
  parseVersion,
  compareVersions,
  resolvePayloadRoot,
  validateElectronPayload,
  copySourceToFile,
  validateSha256,
};
