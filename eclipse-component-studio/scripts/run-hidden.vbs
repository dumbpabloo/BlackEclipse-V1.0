' Runs a command with a hidden window (SW_HIDE) and exits immediately.
' Used by launch-window.mjs to start loopback services without a console window.
Set sh = CreateObject("WScript.Shell")
cmd = ""
For i = 0 To WScript.Arguments.Count - 1
  arg = WScript.Arguments(i)
  If Len(arg) = 0 Or InStr(arg, " ") > 0 Or InStr(arg, vbTab) > 0 Or InStr(arg, """") > 0 Then
    arg = """" & Replace(arg, """", """""") & """"
  End If
  If i > 0 Then cmd = cmd & " "
  cmd = cmd & arg
Next
If Len(cmd) > 0 Then sh.Run cmd, 0, False
