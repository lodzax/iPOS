' Stops the Inventory POS server (only the node.exe that belongs to this installation).
Option Explicit
Dim sh, fso, appDir, wmi, procs, p, target, n
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
appDir = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
target = LCase(appDir & "\node\node.exe")
n = 0
Set wmi = GetObject("winmgmts:\\.\root\cimv2")
Set procs = wmi.ExecQuery("SELECT ProcessId, ExecutablePath FROM Win32_Process WHERE Name = 'node.exe'")
For Each p In procs
  If Not IsNull(p.ExecutablePath) Then
    If LCase(p.ExecutablePath) = target Then
      p.Terminate()
      n = n + 1
    End If
  End If
Next
If WScript.Arguments.Count = 0 Then
  If n > 0 Then MsgBox "Inventory POS has been stopped.", 64, "Inventory POS" Else MsgBox "Inventory POS was not running.", 64, "Inventory POS"
End If
