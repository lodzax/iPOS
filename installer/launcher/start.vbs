' Starts the Inventory POS server (hidden) if it is not already running, then opens it in the browser.
' Run with /background to start the server only (used for "start with Windows").
Option Explicit
Dim sh, fso, appDir, dataRoot, port
Dim silent, env, cmd, log, i, first, fh, msg

Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
appDir = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
dataRoot = sh.ExpandEnvironmentStrings("%ProgramData%") & "\InventoryPOS"

Function ReadPort()
  Dim p, f, line, parts
  p = 3000
  If fso.FileExists(dataRoot & "\config.env") Then
    Set f = fso.OpenTextFile(dataRoot & "\config.env", 1)
    Do While Not f.AtEndOfStream
      line = Trim(f.ReadLine())
      If Left(line, 1) <> "#" And InStr(line, "=") > 0 Then
        parts = Split(line, "=", 2)
        If UCase(Trim(parts(0))) = "PORT" And IsNumeric(Trim(parts(1))) Then p = CLng(Trim(parts(1)))
      End If
    Loop
    f.Close
  End If
  ReadPort = p
End Function

Function ServerIsUp(thePort)
  Dim http
  ServerIsUp = False
  On Error Resume Next
  Set http = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  http.setTimeouts 1000, 1000, 1500, 1500
  http.open "GET", "http://127.0.0.1:" & thePort & "/api/auth/me", False
  http.send
  If Err.Number = 0 Then ServerIsUp = (http.status = 200)
  On Error GoTo 0
End Function

' VBScript's And does not short-circuit, so test the argument count in its own statement first
silent = False
If WScript.Arguments.Count > 0 Then
  If LCase(WScript.Arguments(0)) = "/background" Then silent = True
End If
port = ReadPort()

If Not ServerIsUp(port) Then
  If Not fso.FolderExists(dataRoot & "\data") Then
    On Error Resume Next
    fso.CreateFolder dataRoot
    fso.CreateFolder dataRoot & "\data"
    On Error GoTo 0
  End If
  Set env = sh.Environment("Process")
  env("INVENTORY_CONFIG") = dataRoot & "\config.env"
  env("DATA_DIR") = dataRoot & "\data"
  env("INITIAL_PASSWORD_FILE") = dataRoot & "\FIRST-RUN-LOGIN.txt"
  log = dataRoot & "\server.log"
  If fso.FileExists(log) Then
    If fso.GetFile(log).Size > 5242880 Then fso.DeleteFile log, True
  End If
  cmd = "cmd.exe /c """"" & appDir & "\node\node.exe"" """ & appDir & "\app\server.js"" >> """ & log & """ 2>&1"""
  sh.CurrentDirectory = appDir & "\app"
  sh.Run cmd, 0, False
  For i = 1 To 40
    WScript.Sleep 500
    If ServerIsUp(port) Then Exit For
  Next
  If Not ServerIsUp(port) Then
    MsgBox "Inventory POS could not start." & vbCrLf & vbCrLf & "Details are in:" & vbCrLf & log & vbCrLf & vbCrLf & _
           "A common cause is another program using port " & port & ". You can change the port in:" & vbCrLf & dataRoot & "\config.env", 48, "Inventory POS"
    WScript.Quit 1
  End If
End If

If Not silent Then
  sh.Run "http://localhost:" & port & "/"
  first = dataRoot & "\FIRST-RUN-LOGIN.txt"
  If fso.FileExists(first) Then
    Set fh = fso.OpenTextFile(first, 1)
    msg = fh.ReadAll
    fh.Close
    MsgBox "Welcome to Inventory POS!" & vbCrLf & vbCrLf & "Sign in with these details:" & vbCrLf & vbCrLf & msg & vbCrLf & _
           "You will be asked to choose your own password straight after signing in." & vbCrLf & _
           "(This file is deleted automatically once you do.)", 64, "Inventory POS - first sign-in"
  End If
End If
