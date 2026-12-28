// Cyrene extension for standalone RPaint. LGPL-2.0-or-later.
// Runs on the RPaint UI thread. The only accepted input is a bounded vector
// of points for the current new document. Never send OS mouse or key events.
static const int InkW = 728, InkH = 536;
static const UINT_PTR InkTimer = 0x7250;
static POINT inkTip = {-1, -1};
static HANDLE inkIn, inkOut;
static unsigned inkCount;

void DrawInkTip(HDC dc) {
    if (inkTip.x < 0) return;
    POINT p = inkTip;
    canvasWindow.ImageToCanvas(p);
    // The tip is the precise ink location. Draw only into the preview DC.
    int saved = SaveDC(dc);
    if (!saved) return;
    OffsetViewportOrgEx(dc, p.x, p.y, nullptr);
    SelectObject(dc, GetStockObject(DC_BRUSH));
    SelectObject(dc, GetStockObject(DC_PEN));
    POINT tip[] = {{0,0},{23,15},{10,15},{2,25}};
    POINT facet[] = {{2,2},{20,14},{10,14}};
    POINT edge[] = {{2,4},{3,22},{6,17}};
    POINT shine[] = {{10,9},{11,13},{14,14},{11,15},{10,19},{9,15},{6,14},{9,13}};
    POINT glint[] = {{19,1},{20,5},{23,6},{20,7},{19,11},{18,7},{15,6},{18,5}};
    SetDCPenColor(dc, RGB(157,56,122));
    SetDCBrushColor(dc, RGB(248,109,155));
    Polygon(dc, tip, ARRAYSIZE(tip));
    SetDCPenColor(dc, RGB(255,247,253));
    SetDCBrushColor(dc, RGB(255,206,229));
    Polygon(dc, facet, ARRAYSIZE(facet));
    SetDCBrushColor(dc, RGB(221,209,255));
    Polygon(dc, edge, ARRAYSIZE(edge));
    SetDCBrushColor(dc, RGB(255,239,187));
    Polygon(dc, shine, ARRAYSIZE(shine));
    SetDCBrushColor(dc, RGB(181,216,255));
    Polygon(dc, glint, ARRAYSIZE(glint));
    RestoreDC(dc, saved);
}

static void ReleaseInk(HWND h) {
    KillTimer(h, InkTimer);
    inkTip.x = -1;
    canvasWindow.Invalidate();
    SetWindowLongPtrW(h, GWL_EXSTYLE, GetWindowLongPtrW(h,GWL_EXSTYLE) & ~WS_EX_NOACTIVATE);
    EnableWindow(h, TRUE);
    SetWindowTextW(h, L"独立画图 · RPaint  —  未命名");
}
static bool SnapshotInk() {
    // The document, including real pen history, is authoritative. Exclude
    // the cursor, toolbars and every other window from the result.
    HDC src = imageModel.GetDC();
    BITMAPINFO bi = {};
    bi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    bi.bmiHeader.biWidth = InkW;
    bi.bmiHeader.biHeight = -InkH;
    bi.bmiHeader.biPlanes = 1;
    bi.bmiHeader.biBitCount = 32;
    void *data = nullptr;
    auto bm = CreateDIBSection(src, &bi, DIB_RGB_COLORS, &data, nullptr, 0);
    if (!bm) return false;
    auto dc = CreateCompatibleDC(src);
    auto old = SelectObject(dc, bm);
    bool ok = !!BitBlt(dc, 0,0, InkW, InkH, src, 0,0, SRCCOPY);
    GdiFlush();
    const DWORD size = InkW*InkH*4;
    for (DWORD off=0, n=0; ok && off<size; off+=n) {
        if (!WriteFile(inkOut, (BYTE*)data+off, size-off, &n, nullptr) || !n) ok=false;
    }
    SelectObject(dc, old);
    DeleteDC(dc);
    DeleteObject(bm);
    return ok;
}

static void CALLBACK InkTick(HWND h, UINT, UINT_PTR, DWORD) {
    if (!IsWindow(h) || IsWindowEnabled(h)) return;
    if (imageModel.GetWidth()!=InkW || imageModel.GetHeight()!=InkH ||
        toolsModel.GetActiveTool()!=TOOL_PEN) {ReleaseInk(h);return;}
    for (int step=0; step<6; ++step) {
        // Record: uint16 point count, uint16 shade, repeated uint16 x,y.
        // Zero points = return document. EOF = allow manual editing.
        WORD buf[2+2*1024];
        DWORD avail=0, n=0;
        if (!PeekNamedPipe(inkIn,buf,4,&n,&avail,nullptr)) {ReleaseInk(h);return;}
        if (n<4) break;
        unsigned count=buf[0], gray=buf[1];
        if (count==1 || count>1024 || gray>220 || inkCount>16000) {ReleaseInk(h);return;}
        DWORD bytes=4+4*count;
        if (avail<bytes) break;
        if (!ReadFile(inkIn,buf,bytes,&n,nullptr) || n!=bytes) {ReleaseInk(h);return;}
        if (!count) {
            inkTip.x=-1;
            canvasWindow.Invalidate();
            if (!SnapshotInk()) ReleaseInk(h);
            return;
        }
        for (unsigned i=2;i<2+2*count;i+=2) {
            if (buf[i]>=InkW || buf[i+1]>=InkH) {ReleaseInk(h);return;}
        }
        const COLORREF color=RGB(gray,gray,gray);
        if (paletteModel.GetFgColor()!=color) paletteModel.SetFgColor(color);
        toolsModel.OnButtonDown(TRUE, buf[2], buf[3], FALSE);
        for (unsigned i=4;i<2+2*count;i+=2) toolsModel.OnMouseMove(TRUE,buf[i],buf[i+1]);
        inkTip = {buf[2*count],buf[2*count+1]};
        toolsModel.OnButtonUp(TRUE,inkTip.x,inkTip.y);
        ++inkCount;
    }
    if (inkTip.x>=0) canvasWindow.Invalidate();
}

static bool StartInk(HWND h) {
    inkIn=GetStdHandle(STD_INPUT_HANDLE);
    inkOut=GetStdHandle(STD_OUTPUT_HANDLE);
    if (GetFileType(inkIn)!=FILE_TYPE_PIPE || GetFileType(inkOut)!=FILE_TYPE_PIPE) return false;
    SetWindowTextW(h,L"独立画图 · RPaint  —  正在绘制");
    EnableWindow(h,FALSE);
    toolsModel.SetActiveTool(TOOL_PEN);
    toolsModel.SetPenWidth(1);
    return !!SetTimer(h,InkTimer,16,InkTick);
}
