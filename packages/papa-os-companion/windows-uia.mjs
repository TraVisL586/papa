import { execFile, spawn } from 'node:child_process'
import readline from 'node:readline'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

// Persistent PowerShell UIA worker eliminates ~550ms cold-start + Add-Type compilation per call.
const UIA_HOST_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.Encoding]::UTF8
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class Win32Papa {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
}
"@
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker

function Get-ActiveWin {
  $h = [Win32Papa]::GetForegroundWindow()
  $sb = New-Object System.Text.StringBuilder 512
  [void][Win32Papa]::GetWindowText($h, $sb, $sb.Capacity)
  $pidOut = [uint32]0
  [void][Win32Papa]::GetWindowThreadProcessId($h, [ref]$pidOut)
  $proc = Get-Process -Id $pidOut -ErrorAction SilentlyContinue
  $rect = New-Object Win32Papa+RECT
  [void][Win32Papa]::GetWindowRect($h, [ref]$rect)
  return @{
    supported = $true
    platform = 'win32'
    title = $sb.ToString()
    processName = if ($proc) { $proc.ProcessName } else { 'unknown' }
    pid = [int]$pidOut
    bounds = @{ x = $rect.Left; y = $rect.Top; width = ($rect.Right - $rect.Left); height = ($rect.Bottom - $rect.Top) }
    capturedAt = (Get-Date).ToUniversalTime().ToString('o')
  }
}

function Get-UiTree($maxDepth, $maxNodes) {
  $hwnd = [Win32Papa]::GetForegroundWindow()
  $root = if ($hwnd -ne [IntPtr]::Zero) {
    [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  } else {
    [System.Windows.Automation.AutomationElement]::RootElement
  }
  $nodes = New-Object System.Collections.Generic.List[object]
  $queue = New-Object System.Collections.Generic.Queue[object]
  $queue.Enqueue(@{ el = $root; depth = 0 })

  while ($queue.Count -gt 0 -and $nodes.Count -lt $maxNodes) {
    $item = $queue.Dequeue()
    $el = $item.el
    $d = $item.depth
    try {
      $c = $el.Current
      $isPw = $c.IsPassword
      $name = if ($isPw) { '[REDACTED_PASSWORD]' } else { [string]$c.Name }
      if ($name.Length -gt 120) { $name = $name.Substring(0, 120) }
      $ctrl = [string]$c.ControlType.ProgrammaticName
      if ($ctrl.StartsWith('ControlType.')) { $ctrl = $ctrl.Substring(12) }
      $nodes.Add(@{
        depth = $d
        control = $ctrl
        name = $name
        automationId = if ($isPw) { '' } else { [string]$c.AutomationId }
        enabled = [bool]$c.IsEnabled
        isPassword = [bool]$isPw
      })
      if ($d -lt $maxDepth) {
        $child = $walker.GetFirstChild($el)
        while ($child -ne $null -and $queue.Count -lt ($maxNodes * 2)) {
          $queue.Enqueue(@{ el = $child; depth = ($d + 1) })
          $child = $walker.GetNextSibling($child)
        }
      }
    } catch {
      continue
    }
  }
  return @{
    supported = $true
    platform = 'win32'
    windowName = [string]$root.Current.Name
    nodeCount = $nodes.Count
    maxDepth = $maxDepth
    nodes = $nodes
    capturedAt = (Get-Date).ToUniversalTime().ToString('o')
  }
}

[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()

while ($null -ne ($line = [Console]::In.ReadLine())) {
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  try {
    $req = $line | ConvertFrom-Json
    $id = $req.id
    $op = $req.op
    if ($op -eq 'quit') { break }
    $data = $null
    if ($op -eq 'active_window') {
      $data = Get-ActiveWin
    } elseif ($op -eq 'ui_tree') {
      $d = [Math]::Min(6, [Math]::Max(1, [int]($req.maxDepth)))
      $l = [Math]::Min(150, [Math]::Max(10, [int]($req.maxNodes)))
      $data = Get-UiTree $d $l
    } elseif ($op -eq 'list_windows') {
      $lim = [Math]::Min(50, [Math]::Max(1, [int]($req.limit)))
      $wins = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } |
        Select-Object -First $lim @{n='title';e={$_.MainWindowTitle}}, @{n='processName';e={$_.ProcessName}}, @{n='pid';e={$_.Id}})
      $data = @{
        supported = $true
        platform = 'win32'
        count = $wins.Count
        windows = $wins
        capturedAt = (Get-Date).ToUniversalTime().ToString('o')
      }
    } elseif ($op -eq 'read_clipboard') {
      $maxC = [Math]::Min(8000, [Math]::Max(100, [int]($req.maxChars)))
      $txt = Get-Clipboard -Raw -ErrorAction SilentlyContinue
      if ($null -eq $txt) { $txt = '' }
      $trunc = $txt.Length -gt $maxC
      if ($trunc) { $txt = $txt.Substring(0, $maxC) }
      $data = @{ supported = $true; text = $txt; length = $txt.Length; truncated = $trunc }
    } else {
      throw "Unknown op: $op"
    }
    $out = @{ id = $id; ok = $true; data = $data } | ConvertTo-Json -Compress -Depth 6
    [Console]::Out.WriteLine($out)
    [Console]::Out.Flush()
  } catch {
    $errOut = @{ id = $id; ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
    [Console]::Out.WriteLine($errOut)
    [Console]::Out.Flush()
  }
}
`

let hostProc = null
let hostReadyPromise = null
let hostRl = null
let nextReqId = 1
const pendingReqs = new Map()

export function ensureUiaHost() {
  if (process.platform !== 'win32') return Promise.resolve(false)
  if (hostReadyPromise && hostProc && !hostProc.killed && hostProc.exitCode === null) {
    return hostReadyPromise
  }

  hostReadyPromise = new Promise((resolve) => {
    const encoded = Buffer.from(UIA_HOST_SCRIPT, 'utf16le').toString('base64')
    const proc = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      {
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
      },
    )
    hostProc = proc
    const rl = readline.createInterface({ input: proc.stdout })
    hostRl = rl
    let settled = false
    const readyTimer = setTimeout(() => {
      if (!settled) {
        settled = true
        resolve(false)
      }
    }, 10_000)

    rl.on('line', (line) => {
      const trimmed = line.trim()
      if (!trimmed) return
      try {
        const msg = JSON.parse(trimmed)
        if (!settled && msg.ready) {
          settled = true
          clearTimeout(readyTimer)
          resolve(true)
          return
        }
        const handler = pendingReqs.get(msg.id)
        if (handler) {
          pendingReqs.delete(msg.id)
          clearTimeout(handler.timer)
          if (msg.ok) handler.resolve(msg.data)
          else handler.reject(new Error(msg.error || 'UIA host error'))
        }
      } catch {
        // Ignore malformed non-JSON line.
      }
    })

    const cleanup = () => {
      clearTimeout(readyTimer)
      if (!settled) {
        settled = true
        resolve(false)
      }
      for (const [, h] of pendingReqs) {
        clearTimeout(h.timer)
        h.reject(new Error('UIA host exited'))
      }
      pendingReqs.clear()
      hostProc = null
      hostRl = null
      hostReadyPromise = null
    }
    proc.on('exit', cleanup)
    proc.on('error', cleanup)
  })
  return hostReadyPromise
}

export async function closeUiaHost() {
  const proc = hostProc
  if (!proc) return
  try {
    if (proc.stdin.writable) {
      proc.stdin.write('{"op":"quit"}\n')
      proc.stdin.end()
    }
  } catch {
    // Ignore write error during shutdown.
  }
  await new Promise((resolve) => {
    const t = setTimeout(() => {
      try {
        proc.kill()
      } catch {
        // ignore
      }
      resolve()
    }, 800)
    proc.once('exit', () => {
      clearTimeout(t)
      resolve()
    })
  })
  hostRl?.close()
  hostRl = null
  hostProc = null
  hostReadyPromise = null
}

async function sendHostOp(payload, timeoutMs = 6000) {
  const ok = await ensureUiaHost()
  if (!ok || !hostProc?.stdin.writable) {
    throw new Error('Persistent UIA host unavailable')
  }
  const id = nextReqId++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingReqs.delete(id)
      reject(new Error(`UIA host timeout for op=${payload.op}`))
    }, timeoutMs)
    pendingReqs.set(id, { resolve, reject, timer })
    hostProc.stdin.write(`${JSON.stringify({ id, ...payload })}\n`)
  })
}

async function runPowerShellJson(script, timeoutMs = 8000) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
  )
  const trimmed = stdout.trim()
  if (!trimmed) return null
  return JSON.parse(trimmed)
}

export async function getActiveWindow() {
  if (process.platform !== 'win32') {
    return {
      supported: false,
      platform: process.platform,
      message: 'Native Windows UIA active-window inspection requires Windows 10/11.',
    }
  }
  return sendHostOp({ op: 'active_window' })
}

export async function listVisibleWindows(limit = 20) {
  if (process.platform !== 'win32') {
    return { supported: false, platform: process.platform, windows: [] }
  }
  return sendHostOp({ op: 'list_windows', limit: Math.min(50, Math.max(1, Number(limit) || 20)) })
}

/**
 * Captures a bounded Windows UI Automation accessibility tree for the foreground window.
 * Automatically redacts password controls so credentials never leave the OS boundary.
 */
export async function captureWindowsUiaSnapshot({ maxDepth = 4, maxNodes = 80 } = {}) {
  if (process.platform !== 'win32') {
    return { supported: false, platform: process.platform, nodes: [], nodeCount: 0 }
  }
  return sendHostOp({
    op: 'ui_tree',
    maxDepth: Math.min(6, Math.max(1, Number(maxDepth) || 4)),
    maxNodes: Math.min(150, Math.max(10, Number(maxNodes) || 80)),
  })
}

export async function readClipboardText(maxChars = 4000) {
  if (process.platform !== 'win32') return { supported: false, text: '' }
  return sendHostOp({
    op: 'read_clipboard',
    maxChars: Math.min(8000, Math.max(100, Number(maxChars) || 4000)),
  })
}

export async function writeClipboardText(text) {
  if (process.platform !== 'win32') return { supported: false, ok: false }
  const b64 = Buffer.from(String(text ?? '').slice(0, 8000), 'utf8').toString('base64')
  const script = `
$bytes = [Convert]::FromBase64String('${b64}')
$val = [Text.Encoding]::UTF8.GetString($bytes)
Set-Clipboard -Value $val
[PSCustomObject]@{ ok = $true; length = $val.Length } | ConvertTo-Json -Compress
`
  return runPowerShellJson(script)
}

export async function sendDesktopNotification(title, body) {
  if (process.platform !== 'win32') return { supported: false, ok: false }
  const tB64 = Buffer.from(String(title ?? 'PAPA').slice(0, 120), 'utf8').toString('base64')
  const bB64 = Buffer.from(String(body ?? '').slice(0, 320), 'utf8').toString('base64')
  const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$t = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${tB64}'))
$b = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${bB64}'))
$n = New-Object System.Windows.Forms.NotifyIcon
$n.Icon = [System.Drawing.SystemIcons]::Information
$n.Visible = $true
$n.BalloonTipTitle = $t
$n.BalloonTipText = $b
$n.ShowBalloonTip(4000)
Start-Sleep -Milliseconds 300
$n.Dispose()
[PSCustomObject]@{ ok = $true; title = $t } | ConvertTo-Json -Compress
`
  return runPowerShellJson(script)
}

export async function openSafeTarget(target) {
  const value = String(target ?? '').trim()
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    throw new Error('Invalid target URL.')
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Only https:// targets are permitted via os_open_target for safety.')
  }
  const normalized = parsed.toString()
  if (process.platform === 'win32') {
    const b64 = Buffer.from(normalized, 'utf8').toString('base64')
    const script = `
$u = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}'))
Start-Process $u
[PSCustomObject]@{ ok = $true; target = $u } | ConvertTo-Json -Compress
`
    return runPowerShellJson(script)
  }
  return { supported: false, ok: false, target: normalized }
}

const NOTIF_SECRET_RE =
  /\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|\d{8,}:[A-Za-z0-9_-]{30,}|Bearer\s+[A-Za-z0-9._-]{12,}|(?:token|secret|password|apikey|api_key)\s*[:=]\s*[^\s,;]{6,})\b/gi
const NOTIF_OTP_CONTEXT_RE =
  /((?:otp|mã\s*xác\s*(?:nhận|thực)|mã\s*bảo\s*mật|mã\s*đăng\s*nhập|mật\s*khẩu\s*tạm|code|passcode|pin|verification\s*code|2fa)[^\d]{0,16})(\d{4,8})\b/gi
const NOTIF_6DIGIT_RE = /\b(\d{6})\b/g

function redactNotificationField(raw) {
  const input = String(raw ?? '')
  return input
    .replace(NOTIF_SECRET_RE, '[REDACTED_SECRET]')
    .replace(NOTIF_OTP_CONTEXT_RE, '$1[REDACTED_OTP]')
    .replace(NOTIF_6DIGIT_RE, '[REDACTED_OTP]')
}

/**
 * L0 read-only Windows 11 toast/notification reader using WinRT UserNotificationListener.
 * Applies strict on-device appAllowlist + groupKeywords filtering and OTP/token redaction
 * before returning results. Note: empty `appAllowlist: []` matches all toast apps (prefer
 * passing explicit allowlisted apps such as `["zalo", "messenger"]`). Never reads or automates
 * Zalo Web sessions.
 */
export async function listOsNotifications({
  appAllowlist = [],
  groupKeywords = [],
  limit = 20,
} = {}) {
  if (process.platform !== 'win32') {
    return {
      supported: false,
      platform: process.platform,
      accessStatus: 'unsupported_platform',
      notifications: [],
      message: 'Reading Windows notifications via UserNotificationListener requires Windows 10/11.',
    }
  }
  const safeLimit = Math.min(50, Math.max(1, Number(limit) || 20))
  const apps = Array.isArray(appAllowlist)
    ? appAllowlist.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
    : []
  const keywords = Array.isArray(groupKeywords)
    ? groupKeywords.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
    : []

  const appsB64 = Buffer.from(JSON.stringify(apps), 'utf8').toString('base64')
  const kwB64 = Buffer.from(JSON.stringify(keywords), 'utf8').toString('base64')

  const script = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.UI.Notifications.Management.UserNotificationListener, Windows.UI.Notifications, ContentType=WindowsRuntime]
  $null = [Windows.UI.Notifications.NotificationKinds, Windows.UI.Notifications, ContentType=WindowsRuntime]
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
  })[0]
  function AwaitWinRT($winRtTask, $resultType) {
    $netTask = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($winRtTask))
    if (-not $netTask.Wait(5000)) {
      throw 'WinRT timeout'
    }
    return $netTask.Result
  }

  $listener = [Windows.UI.Notifications.Management.UserNotificationListener]::Current
  $status = AwaitWinRT ($listener.RequestAccessAsync()) ([Windows.UI.Notifications.Management.UserNotificationListenerAccessStatus])
  if ($status -ne 'Allowed') {
    @{
      supported = $true
      platform = 'win32'
      accessStatus = [string]$status
      notifications = @()
      message = 'Windows Notification Access is disabled. Enable it in Settings > Privacy & security > Notifications.'
    } | ConvertTo-Json -Compress -Depth 4
    exit 0
  }

  $rawApps = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${appsB64}')) | ConvertFrom-Json
  $rawKws = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${kwB64}')) | ConvertFrom-Json
  $notifs = AwaitWinRT ($listener.GetNotificationsAsync([Windows.UI.Notifications.NotificationKinds]::Toast)) ([System.Collections.Generic.IReadOnlyList[Windows.UI.Notifications.UserNotification]])
  $items = New-Object System.Collections.Generic.List[object]

  foreach ($n in $notifs) {
    if ($items.Count -ge ${safeLimit}) { break }
    $appName = ''
    try { $appName = [string]$n.AppInfo.DisplayInfo.DisplayName } catch { $appName = 'Unknown' }
    $texts = New-Object System.Collections.Generic.List[string]
    try {
      $bindings = $n.Notification.Visual.Bindings
      foreach ($b in $bindings) {
        foreach ($t in $b.GetTextElements()) {
          if ($t.Text) { $texts.Add([string]$t.Text) }
        }
      }
    } catch {}
    $title = if ($texts.Count -gt 0) { $texts[0] } else { '' }
    $body = if ($texts.Count -gt 1) { ($texts[1..($texts.Count - 1)] -join ' ') } else { '' }
    $appLower = $appName.ToLowerInvariant()
    $combinedLower = ($title + ' ' + $body).ToLowerInvariant()

    if ($rawApps.Count -gt 0) {
      $appHit = $false
      foreach ($a in $rawApps) { if ($appLower.Contains([string]$a)) { $appHit = $true; break } }
      if (-not $appHit) { continue }
    }
    if ($rawKws.Count -gt 0) {
      $kwHit = $false
      foreach ($k in $rawKws) { if ($combinedLower.Contains([string]$k)) { $kwHit = $true; break } }
      if (-not $kwHit) { continue }
    }

    $items.Add(@{
      appName = $appName
      title = $title
      bodyPreview = if ($body.Length -gt 500) { $body.Substring(0, 500) } else { $body }
      receivedAt = $n.CreationTime.UtcDateTime.ToString('o')
    })
  }

  @{
    supported = $true
    platform = 'win32'
    accessStatus = 'Allowed'
    count = $items.Count
    notifications = $items
  } | ConvertTo-Json -Compress -Depth 5
} catch {
  @{
    supported = $true
    platform = 'win32'
    accessStatus = 'error'
    notifications = @()
    error = $_.Exception.Message
  } | ConvertTo-Json -Compress -Depth 4
}
`

  const raw = await runPowerShellJson(script, 10_000)
  if (!raw) {
    return {
      supported: true,
      platform: 'win32',
      accessStatus: 'error',
      notifications: [],
      error: 'No response from WinRT UserNotificationListener bridge.',
    }
  }
  const safeList = Array.isArray(raw.notifications)
    ? raw.notifications.map((n) => ({
        appName: String(n.appName ?? 'Unknown').slice(0, 120),
        title: redactNotificationField(n.title).slice(0, 200),
        bodyPreview: redactNotificationField(n.bodyPreview).slice(0, 500),
        receivedAt: n.receivedAt ?? new Date().toISOString(),
      }))
    : []
  return { ...raw, count: safeList.length, notifications: safeList }
}
