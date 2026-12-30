// Local text recognition for screenshots, using the operating system's own OCR:
// the Vision framework on macOS (through JavaScript for Automation) and
// Windows.Media.Ocr on Windows (through PowerShell). Nothing leaves the device.
const { execFile } = require('node:child_process');
const fs = require('node:fs');

const MAC_SCRIPT = `ObjC.import('Vision'); ObjC.import('Foundation');
function recognize(path, languages) {
  const handler = $.VNImageRequestHandler.alloc.initWithURLOptions($.NSURL.fileURLWithPath(path), $({}));
  const request = $.VNRecognizeTextRequest.alloc.init;
  request.recognitionLevel = 0;
  request.usesLanguageCorrection = true;
  if (languages) request.recognitionLanguages = $(languages);
  const error = $();
  if (!handler.performRequestsError($([request]), error)) throw new Error(ObjC.unwrap(error.localizedDescription) || 'Vision failed');
  const lines = [];
  const results = request.results;
  for (let i = 0; i < results.count; i++) {
    const item = results.objectAtIndex(i), box = item.boundingBox;
    lines.push({ text: ObjC.unwrap(item.topCandidates(1).objectAtIndex(0).string), x: box.origin.x, y: box.origin.y, h: box.size.height });
  }
  return lines;
}
function run(argv) {
  let lines;
  try { lines = recognize(argv[0], ['zh-Hans', 'zh-Hant', 'en-US']); } catch (e) { lines = recognize(argv[0], null); }
  return JSON.stringify(lines);
}`;

function windowsScript(file) {
  const quoted = `'${file.replace(/'/g, "''")}'`;
  return `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Await($operation, [Type]$type) { $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation)); $null = $task.Wait(-1); $task.Result }
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync(${quoted})) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) { Write-Error 'NO_OCR_LANGUAGE'; exit 3 }
$result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
foreach ($line in $result.Lines) { Write-Output $line.Text }`;
}

/** Vision returns lines in reading order (block by block), which keeps columns apart. */
function joinMacLines(lines) {
  return lines.map(line => String(line.text || '').trim()).filter(Boolean).join('\n');
}

/** Windows OCR separates CJK characters with spaces; remove them. */
function tidyWindowsText(text) {
  const cjk = '\\u3000-\\u303f\\u3400-\\u9fff\\uf900-\\ufaff\\uff00-\\uffef';
  return String(text).replace(new RegExp(`(?<=[${cjk}]) +(?=[${cjk}])`, 'g'), '').replace(/\r\n/g, '\n').trim();
}

function createOcr({ platform = process.platform, run = execFile, timeoutMs = 30000 } = {}) {
  const exec = (command, args) => new Promise((resolve, reject) => {
    run(command, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, windowsHide: true, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error) { error.stderr = stderr; reject(error); } else resolve(String(stdout));
    });
  });
  const supported = platform === 'darwin' || platform === 'win32';
  async function recognize(file) {
    if (!supported) throw new Error('当前系统不支持本机文字识别。');
    if (typeof file !== 'string' || !fs.existsSync(file)) throw new Error('图片文件不存在。');
    try {
      if (platform === 'darwin') return joinMacLines(JSON.parse(await exec('osascript', ['-l', 'JavaScript', '-e', MAC_SCRIPT, file]) || '[]'));
      const script = Buffer.from(windowsScript(file), 'utf16le').toString('base64');
      return tidyWindowsText(await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', script]));
    } catch (error) {
      if (/NO_OCR_LANGUAGE/.test(error.stderr || '')) throw new Error('Windows 没有可用的文字识别语言，请在“设置 → 时间和语言 → 语言”中添加中文或英文语言包。');
      if (error.killed) throw new Error('文字识别超时，请截取较小的区域后重试。');
      throw new Error(`本机文字识别失败：${String(error.stderr || error.message || '').trim().split('\n')[0] || '未知错误'}`);
    }
  }
  return { supported, recognize };
}

module.exports = { createOcr, joinMacLines, tidyWindowsText, windowsScript };
