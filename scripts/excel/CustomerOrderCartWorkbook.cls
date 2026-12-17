Attribute VB_Name = "ThisWorkbook"
Attribute VB_Base = "0{00020819-0000-0000-C000-000000000046}"
Attribute VB_GlobalNameSpace = False
Attribute VB_Creatable = False
Attribute VB_PredeclaredId = True
Attribute VB_Exposed = True
Attribute VB_TemplateDerived = False
Attribute VB_Customizable = True
Option Explicit

Private Sub Workbook_Open()
    Application.EnableEvents = True
    RecalculateOrder
End Sub

Private Sub RecalculateOrder()
    ThisWorkbook.Worksheets("PEDIDO CLIENTE").Calculate
    ThisWorkbook.Worksheets("REMITO").Calculate
End Sub

Private Sub SyncRemito(ByVal Sh As Worksheet)
    Dim totalRow As Long, manualRow As Long, currentRows As Long, wantedRows As Long, rowNumber As Long, position As Long, lastSourceRow As Long
    Dim source As Worksheet, indices As Range
    Set source = ThisWorkbook.Worksheets("PEDIDO CLIENTE")
    Set indices = ThisWorkbook.Names("PedidoIndice").RefersToRange
    totalRow = FindTotalRow(Sh)
    For rowNumber = 6 To totalRow - 1
        If Sh.Cells(rowNumber, 6).Value2 = "" And Sh.Cells(rowNumber, 1).Value2 <> "" Then manualRow = rowNumber: Exit For
    Next rowNumber
    If manualRow = 0 Then manualRow = totalRow
    currentRows = manualRow - 6
    wantedRows = Application.WorksheetFunction.Count(indices)
    If wantedRows > currentRows Then Sh.Rows(manualRow).Resize(wantedRows - currentRows).Insert Shift:=xlDown, CopyOrigin:=xlFormatFromLeftOrAbove
    If wantedRows < currentRows Then Sh.Rows(6 + wantedRows).Resize(currentRows - wantedRows).Delete
    lastSourceRow = indices.Row + indices.Rows.Count - 1
    For position = 1 To wantedRows
        rowNumber = 5 + position
        Sh.Cells(rowNumber, 6).Formula = "=IFERROR(MATCH(" & position & ",PedidoIndice,0),0)"
        Sh.Cells(rowNumber, 1).Formula = "=IF(F" & rowNumber & ">0,INDEX('PEDIDO CLIENTE'!$C$15:$C$" & lastSourceRow & ",F" & rowNumber & "),\"\")"
        Sh.Cells(rowNumber, 2).Formula = "=IF(F" & rowNumber & ">0,INDEX('PEDIDO CLIENTE'!$A$15:$A$" & lastSourceRow & ",F" & rowNumber & "),\"\")"
        Sh.Cells(rowNumber, 3).Formula = "=IF(F" & rowNumber & ">0,INDEX('PEDIDO CLIENTE'!$E$15:$E$" & lastSourceRow & ",F" & rowNumber & "),\"\")"
        Sh.Cells(rowNumber, 4).Formula = "=IF(F" & rowNumber & ">0,B" & rowNumber & "*C" & rowNumber & ",\"\")"
        Sh.Cells(rowNumber, 5).Formula = "=IF(F" & rowNumber & ">0,\"X\",\"\")"
    Next position
    UpdateManualTotal Sh
End Sub

Private Sub Workbook_SheetChange(ByVal Sh As Object, ByVal Target As Range)
    On Error GoTo Finished
    If Sh.Name <> "PEDIDO CLIENTE" Then Exit Sub
    Application.EnableEvents = False
    SyncRemito ThisWorkbook.Worksheets("REMITO")
    RecalculateOrder
Finished:
    Application.EnableEvents = True
End Sub

Private Function FindTotalRow(ByVal Sh As Worksheet) As Long
    Dim rowNumber As Long
    For rowNumber = 6 To Sh.Cells(Sh.Rows.Count, 1).End(xlUp).Row
        If CStr(Sh.Cells(rowNumber, 1).Value2) = "TOTAL" Then
            FindTotalRow = rowNumber
            Exit Function
        End If
    Next rowNumber
    On Error Resume Next
    FindTotalRow = Sh.Range("RemitoTotal").Row
    On Error GoTo 0
End Function

Private Sub UpdateManualTotal(ByVal Sh As Worksheet)
    Dim totalRow As Long
    totalRow = FindTotalRow(Sh)
    If totalRow = 0 Then Exit Sub
    Sh.Cells(totalRow, 1).Value = "TOTAL"
    Sh.Cells(totalRow, 4).Formula = "=SUM(D5:D" & totalRow - 1 & ")"
End Sub

Private Sub AddManualProductRow(ByVal Sh As Worksheet)
    Dim totalRow As Long
    Dim newRow As Long
    totalRow = FindTotalRow(Sh)
    If totalRow = 0 Then Exit Sub
    Sh.Rows(totalRow).Insert Shift:=xlDown, CopyOrigin:=xlFormatFromLeftOrAbove
    newRow = totalRow
    Sh.Range(Sh.Cells(newRow, 1), Sh.Cells(newRow, 4)).ClearContents
    Sh.Cells(newRow, 4).Formula = "=IFERROR(B" & newRow & "*C" & newRow & ",0)"
    Sh.Cells(newRow, 5).Value = "X"
    Sh.Cells(newRow, 5).HorizontalAlignment = xlCenter
    Sh.Hyperlinks.Add Anchor:=Sh.Cells(newRow, 5), Address:="", SubAddress:="'REMITO'!A" & newRow, ScreenTip:="Quitar este producto"
    UpdateManualTotal Sh
End Sub

Private Sub Workbook_SheetFollowHyperlink(ByVal Sh As Object, ByVal Target As Hyperlink)
    Dim clicked As Range
    Dim eventsWereOn As Boolean
    eventsWereOn = Application.EnableEvents
    On Error GoTo Failed
    If Sh.Name <> "REMITO" Then Exit Sub
    Set clicked = Target.Range
    If clicked.Cells.CountLarge <> 1 Then Exit Sub

    If clicked.Address = Sh.Range("E4").Address Then
        Application.EnableEvents = False
        AddManualProductRow Sh
        GoTo CleanUp
    End If

    If clicked.Column <> Sh.Range("PedidoQuitar").Column Then Exit Sub
    If clicked.Row < 6 Or CStr(clicked.Value2) <> "X" Then Exit Sub
    Application.EnableEvents = False
    If IsNumeric(Sh.Cells(clicked.Row, 6).Value2) And Sh.Cells(clicked.Row, 6).Value2 > 0 Then
        ThisWorkbook.Names("PedidoIndice").RefersToRange.Cells(CLng(Sh.Cells(clicked.Row, 6).Value2), 1).Offset(0, -6).ClearContents
        SyncRemito Sh
    Else
        Sh.Rows(clicked.Row).Delete
        UpdateManualTotal Sh
    End If
CleanUp:
    Application.EnableEvents = eventsWereOn
    Exit Sub
Failed:
    MsgBox "No se pudo modificar la fila. Verifique que el archivo permita edicion.", vbExclamation, "Remito"
    Resume CleanUp
End Sub
