import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const WORKER_SRC = join(__dirname, 'fake-render-worker.cjs')
const CSC_PATH = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'

const SHIM_CS_SOURCE = `
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

internal static class FakePythonShim
{
    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct IO_COUNTERS
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr hJob, int infoType, IntPtr lpJobObjectInfo, uint cbJobObjectInfoLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

    static string QuoteArg(string arg)
    {
        if (arg == null) return "\\"\\"";
        if (arg.Length == 0) return "\\"\\"";
        bool needsQuote = false;
        foreach (char c in arg)
        {
            if (char.IsWhiteSpace(c) || c == '"' || c == '&' || c == '|' || c == '<' || c == '>' || c == '^')
            {
                needsQuote = true;
                break;
            }
        }
        if (!needsQuote) return arg;
        var sb = new StringBuilder();
        sb.Append('"');
        int backslashes = 0;
        foreach (char c in arg)
        {
            if (c == '\\\\')
            {
                backslashes++;
            }
            else if (c == '"')
            {
                sb.Append('\\\\', backslashes * 2 + 1);
                sb.Append('"');
                backslashes = 0;
            }
            else
            {
                if (backslashes > 0) { sb.Append('\\\\', backslashes); backslashes = 0; }
                sb.Append(c);
            }
        }
        if (backslashes > 0) sb.Append('\\\\', backslashes * 2);
        sb.Append('"');
        return sb.ToString();
    }

    static string JsonEscape(string s)
    {
        var sb = new StringBuilder();
        sb.Append('"');
        foreach (char c in s)
        {
            if (c == '"') sb.Append("\\\\\\"");
            else if (c == '\\\\') sb.Append("\\\\\\\\");
            else if (c == '\\b') sb.Append("\\\\b");
            else if (c == '\\f') sb.Append("\\\\f");
            else if (c == '\\n') sb.Append("\\\\n");
            else if (c == '\\r') sb.Append("\\\\r");
            else if (c == '\\t') sb.Append("\\\\t");
            else if (c < 0x20) sb.AppendFormat("\\\\u{0:x4}", (int)c);
            else sb.Append(c);
        }
        sb.Append('"');
        return sb.ToString();
    }

    static int Main(string[] args)
    {
        try
        {
            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string nodePath = File.ReadAllText(Path.Combine(baseDir, "shim.node.txt"), Encoding.UTF8).Trim();
            int scriptIdx = -1;
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "-I" || args[i] == "-B") continue;
                if (args[i] == "-X" && i + 1 < args.Length) { i++; continue; }
                scriptIdx = i;
                break;
            }
            if (scriptIdx < 0)
            {
                Console.Out.WriteLine("{\\"ok\\":false,\\"code\\":\\"args\\",\\"error\\":\\"missing script\\"}");
                return 2;
            }

            var jsonArr = new StringBuilder("[");
            for (int i = 0; i < args.Length; i++)
            {
                if (i > 0) jsonArr.Append(',');
                jsonArr.Append(JsonEscape(args[i]));
            }
            jsonArr.Append(']');
            string rawB64 = Convert.ToBase64String(Encoding.UTF8.GetBytes(jsonArr.ToString()));

            var forward = new List<string>();
            forward.Add(args[scriptIdx]);
            forward.Add("--fake-raw-argv-b64");
            forward.Add(rawB64);
            for (int i = scriptIdx + 1; i < args.Length; i++) forward.Add(args[i]);

            var argLine = new StringBuilder();
            for (int i = 0; i < forward.Count; i++)
            {
                if (i > 0) argLine.Append(' ');
                argLine.Append(QuoteArg(forward[i]));
            }

            IntPtr job = CreateJobObject(IntPtr.Zero, null);
            if (job != IntPtr.Zero)
            {
                var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
                info.BasicLimitInformation.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                int len = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
                IntPtr ptr = Marshal.AllocHGlobal(len);
                try
                {
                    Marshal.StructureToPtr(info, ptr, false);
                    SetInformationJobObject(job, 9, ptr, (uint)len);
                }
                finally { Marshal.FreeHGlobal(ptr); }
            }

            var psi = new ProcessStartInfo
            {
                FileName = nodePath,
                Arguments = argLine.ToString(),
                UseShellExecute = false,
                CreateNoWindow = false
            };

            using (var proc = Process.Start(psi))
            {
                if (proc == null) return 7;
                if (job != IntPtr.Zero) AssignProcessToJobObject(job, proc.Handle);
                proc.WaitForExit();
                return proc.ExitCode;
            }
        }
        catch (Exception ex)
        {
            Console.Out.WriteLine("{\\"ok\\":false,\\"code\\":\\"shim\\",\\"error\\":" + JsonEscape(ex.Message) + "}");
            return 7;
        }
    }
}
`

function resolveRealNodeExe() {
  const exeName = process.execPath.toLowerCase()
  if (exeName.endsWith('\\node.exe') || exeName.endsWith('/node')) {
    return process.execPath
  }
  const out = execFileSync('where.exe', ['node.exe'], { encoding: 'utf8' }).trim().split(/\r?\n/)[0].trim()
  if (!out || !existsSync(out)) throw new Error('Unable to locate real node.exe for fake Render shim')
  return out
}

export function ensureFakePythonShimExe() {
  const cacheBase = process.env.LCA_TEST_CACHE_ROOT || join(tmpdir(), 'lca-fake-shim-cache')
  mkdirSync(cacheBase, { recursive: true })
  const shimExe = join(cacheBase, 'fake-python-shim-v2.exe')
  if (existsSync(shimExe)) return shimExe
  if (!existsSync(CSC_PATH)) {
    throw new Error(`csc.exe not found at ${CSC_PATH}`)
  }
  const csFile = join(cacheBase, `fake-python-shim-v2-${process.pid}.cs`)
  const tmpExe = join(cacheBase, `fake-python-shim-v2-${process.pid}.exe`)
  writeFileSync(csFile, SHIM_CS_SOURCE, 'utf8')
  execFileSync(CSC_PATH, ['/nologo', '/optimize+', '/target:exe', `/out:${tmpExe}`, csFile], { stdio: 'pipe' })
  if (!existsSync(shimExe)) {
    copyFileSync(tmpExe, shimExe)
  }
  return shimExe
}

/**
 * Provisions a realistic Windows fake Atelier install root:
 *   <installRoot>\.local\atelier-v2\runtime\python\python.exe (compiled C# shim)
 *   <installRoot>\v2\render.py (self-contained Node CJS worker)
 * Backed by an external ledger directory that persists across LCA restarts and
 * supports fault injection without mutating render.py's SHA-256.
 */
export function createFakeRenderInstall(options) {
  const installRoot = resolve(options.installRoot)
  const ledgerDir = resolve(options.ledgerDir)
  const pyDir = join(installRoot, '.local', 'atelier-v2', 'runtime', 'python')
  const v2Dir = join(installRoot, 'v2')
  mkdirSync(pyDir, { recursive: true })
  mkdirSync(v2Dir, { recursive: true })
  mkdirSync(ledgerDir, { recursive: true })

  const shimExe = ensureFakePythonShimExe()
  const pythonPath = join(pyDir, 'python.exe')
  const renderPyPath = join(v2Dir, 'render.py')

  copyFileSync(shimExe, pythonPath)
  copyFileSync(WORKER_SRC, renderPyPath)
  writeFileSync(join(pyDir, 'shim.node.txt'), resolveRealNodeExe(), 'utf8')
  writeFileSync(join(pyDir, 'shim.ledger.txt'), ledgerDir, 'utf8')

  const controlPath = join(ledgerDir, 'control.json')
  const ledgerPath = join(ledgerDir, 'ledger.json')
  const invocationsPath = join(ledgerDir, 'invocations.jsonl')

  const initialControl = {
    target: {
      workspace_id: '11111111111111111111111111111111',
      release: 'V2',
      epoch: 2,
      mode: 'local',
    },
    schemas: ['legacy', 'lca.scene/1'],
    ...(options.initialControl || {}),
  }
  writeFileSync(controlPath, JSON.stringify(initialControl, null, 2) + '\n', 'utf8')

  const readControl = () => JSON.parse(readFileSync(controlPath, 'utf8'))
  const setControl = patch => {
    const cur = existsSync(controlPath) ? readControl() : {}
    const next = { ...cur, ...patch }
    writeFileSync(controlPath, JSON.stringify(next, null, 2) + '\n', 'utf8')
    return next
  }
  const readLedger = () => existsSync(ledgerPath)
    ? JSON.parse(readFileSync(ledgerPath, 'utf8'))
    : { version: 1, counters: { capabilities: 0, submit: 0, accepted: 0, lookup: 0, status: 0, image: 0 }, ordersById: {}, idByWorkspaceKey: {}, trace: [] }
  const readInvocations = () => {
    if (!existsSync(invocationsPath)) return []
    return readFileSync(invocationsPath, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
  }

  return {
    installRoot,
    ledgerDir,
    pythonPath,
    renderPyPath,
    controlPath,
    ledgerPath,
    invocationsPath,
    readControl,
    setControl,
    readLedger,
    readInvocations,
  }
}
