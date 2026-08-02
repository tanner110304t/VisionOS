/**
 * Builds the PowerShell that registers a Start Menu shortcut carrying an
 * AppUserModelID.
 *
 * Separated from the script that runs it so the generated code can be asserted
 * without a Windows machine. That separation is not academic: the first version
 * of this created the shortcut, declared the interop needed to set the identity,
 * and then never called it — producing a shortcut with no AppUserModelID while
 * printing that it had set one. The whole point of the shortcut is the identity,
 * so it silently did nothing at all.
 *
 * `WScript.Shell` can create a shortcut but cannot reach its property store,
 * which is where the identity lives. That needs `IPropertyStore` on the
 * ShellLink COM object, reached through `IPersistFile`. The script below sets
 * the value, commits it, saves the link, and then **reads it back** — because
 * an operation that can silently do nothing must be verified, not trusted.
 */

/**
 * @param {object} options
 * @param {string} options.electronExe Absolute path to the Electron binary.
 * @param {string} options.projectRoot Absolute path passed as the launch argument.
 * @param {string} options.appId The AppUserModelID to attach.
 * @param {string} options.shortcutName File name, without the .lnk extension.
 * @returns {string} PowerShell source.
 */
export function buildShortcutScript({ electronExe, projectRoot, appId, shortcutName }) {
  const exe = quote(electronExe);
  const root = quote(projectRoot);
  const id = quote(appId);
  const name = quote(shortcutName);

  return `
$ErrorActionPreference = 'Stop'

$startMenu = [Environment]::GetFolderPath('Programs')
$linkPath  = Join-Path $startMenu (${name} + '.lnk')

Add-Type -Language CSharp -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class AumidWriter {
  [StructLayout(LayoutKind.Sequential, Pack = 4)]
  public struct PropertyKey {
    public Guid fmtid;
    public uint pid;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct PropVariant {
    public ushort vt;
    public ushort r1;
    public ushort r2;
    public ushort r3;
    public IntPtr p;
    public IntPtr p2;
  }

  [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"),
   InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IPropertyStore {
    void GetCount(out uint count);
    void GetAt(uint index, out PropertyKey key);
    void GetValue(ref PropertyKey key, out PropVariant value);
    void SetValue(ref PropertyKey key, ref PropVariant value);
    void Commit();
  }

  [ComImport, Guid("0000010b-0000-0000-C000-000000000046"),
   InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IPersistFile {
    void GetClassID(out Guid classId);
    [PreserveSig] int IsDirty();
    void Load([MarshalAs(UnmanagedType.LPWStr)] string fileName, uint mode);
    void Save([MarshalAs(UnmanagedType.LPWStr)] string fileName,
              [MarshalAs(UnmanagedType.Bool)] bool remember);
    void SaveCompleted([MarshalAs(UnmanagedType.LPWStr)] string fileName);
    void GetCurFile([MarshalAs(UnmanagedType.LPWStr)] out string fileName);
  }

  [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
  public class ShellLink { }

  // PKEY_AppUserModel_ID
  private static PropertyKey AppIdKey() {
    PropertyKey key = new PropertyKey();
    key.fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
    key.pid = 5;
    return key;
  }

  private const ushort VT_LPWSTR = 31;

  public static void Write(string linkPath, string appId) {
    object link = new ShellLink();
    ((IPersistFile)link).Load(linkPath, 2 /* STGM_READWRITE */);

    PropertyKey key = AppIdKey();
    PropVariant value = new PropVariant();
    value.vt = VT_LPWSTR;
    value.p = Marshal.StringToCoTaskMemUni(appId);

    IPropertyStore store = (IPropertyStore)link;
    store.SetValue(ref key, ref value);
    store.Commit();
    Marshal.FreeCoTaskMem(value.p);

    ((IPersistFile)link).Save(linkPath, true);
    Marshal.ReleaseComObject(link);
  }

  public static string Read(string linkPath) {
    object link = new ShellLink();
    ((IPersistFile)link).Load(linkPath, 0 /* STGM_READ */);

    PropertyKey key = AppIdKey();
    PropVariant value;
    ((IPropertyStore)link).GetValue(ref key, out value);

    string result = value.vt == VT_LPWSTR ? Marshal.PtrToStringUni(value.p) : null;
    Marshal.ReleaseComObject(link);
    return result;
  }
}
'@

$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($linkPath)
$link.TargetPath = ${exe}
$link.Arguments = '"' + ${root} + '"'
$link.WorkingDirectory = ${root}
$link.Description = 'Development build of Vision Workload'
$link.Save()

[AumidWriter]::Write($linkPath, ${id})

# An operation that can silently do nothing has to be checked, not assumed.
$written = [AumidWriter]::Read($linkPath)
if ($written -ne ${id}) {
  throw "The shortcut was created but its AppUserModelID is '$written' rather than " + ${id} + ". Windows will not deliver notifications."
}

Write-Output $linkPath
`;
}

/** Single-quoted PowerShell literal, with embedded quotes doubled. */
function quote(value) {
  return `'${value.replace(/'/g, "''")}'`;
}
