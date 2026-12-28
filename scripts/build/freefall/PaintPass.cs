// Foreground colour study. Fixed Paint commands, no keyboard injection, global
// pointer input, clipboard, desktop capture or model-controlled paths.
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using FilePath = System.IO.Path;
using UI = System.Windows.Automation.AutomationElement;

static class PaintPass {
    const int W = 728, H = 536;
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder s, int size);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder s, int size);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint kind);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr hwnd, int index);
    [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr hwnd, int index, int flags);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out Bounds value);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr hwnd);
    delegate bool Visit(IntPtr hwnd, IntPtr arg);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr hwnd, Visit cb, IntPtr arg);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h, int msg, IntPtr w, StringBuilder text, int flags, int timeout, out IntPtr result);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, int msg, IntPtr w, IntPtr l);
    struct Bounds { public int Left,Top,Right,Bottom; }

    static IntPtr paint;
    static int process;
    static UI root;
    static string title;
    static Bounds position;
    static int failure=1;
    static void Require(bool ok, [System.Runtime.CompilerServices.CallerLineNumber] int line=0) {
        if (!ok) { failure=line; throw new InvalidOperationException(); }
    }
    static int Pid(IntPtr h) { int p; GetWindowThreadProcessId(h, out p); return p; }
    static string Read(IntPtr h, bool cls=false) {
        var s = new StringBuilder(300);
        if (cls) GetClassName(h,s,300); else GetWindowText(h,s,300);
        return s.ToString();
    }
    static bool Bound() {
        Bounds now;
        return Pid(paint)==process && Read(paint).Contains(title) &&
            GetWindowRect(paint,out now) && position.Equals(now);
    }
    static bool Active() { return GetForegroundWindow()==paint && Bound(); }
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visit cb, IntPtr arg);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput info);
    struct LastInput { public uint size, time; }

    static bool IsDocument(IntPtr h) {
        return h!=IntPtr.Zero && Read(h,true)=="MSPaintApp" && Read(h).Contains(title);
    }
    static bool IsPaint(int id) {
        using (var p=Process.GetProcessById(id)) {
            var exe=p.MainModule.FileName;
            var prefix=FilePath.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"WindowsApps","Microsoft.Paint_");
            return exe.StartsWith(prefix,StringComparison.OrdinalIgnoreCase) &&
                exe.EndsWith(@"\mspaint.exe",StringComparison.OrdinalIgnoreCase);
        }
    }
    // Windows can open a new document behind the desktop after a long wait.
    // Request focus once for our fresh file only, never between passes.
    static void RequestNewDocument(IntPtr previous, uint inputTime) {
        IntPtr found=IntPtr.Zero;
        int matches=0;
        EnumWindows(delegate(IntPtr h,IntPtr _) {
            if(IsDocument(h) && IsWindowVisible(h) && !IsIconic(h)) { found=h; matches++; }
            return true;
        }, IntPtr.Zero);
        if(matches!=1) return;
        int id=Pid(found);
        if(!IsPaint(id)) return;
        LastInput input=new LastInput {size=8};
        if(GetLastInputInfo(ref input) && input.time==inputTime && unchecked((uint)Environment.TickCount-input.time)>1800 &&
            GetForegroundWindow()==previous && Pid(found)==id && IsDocument(found)) SetForegroundWindow(found);
    }
    static void Attach(bool opening) {
        IntPtr previous=GetForegroundWindow();
        LastInput initial=new LastInput {size=8};
        bool permit=opening && GetLastInputInfo(ref initial);
        for(int i=0; i<100; i++) {
            paint = GetForegroundWindow();
            if (IsDocument(paint)) break;
            if (paint!=previous) permit=false;
            if (i==5 && permit) RequestNewDocument(previous,initial.time);
            Thread.Sleep(100);
        }
        if(!IsDocument(paint)) { failure=601; throw new InvalidOperationException(); }
        process = Pid(paint);
        Require(IsPaint(process));
        Require(GetWindowRect(paint,out position));
        root = UI.FromHandle(paint);
        Require(Active());
    }
    static UI Find(ControlType type,string zh,string en) {
        var condition = new AndCondition(new PropertyCondition(UI.ControlTypeProperty,type),
            new OrCondition(new PropertyCondition(UI.NameProperty,zh),new PropertyCondition(UI.NameProperty,en)));
        for(int i=0;i<15;i++) {
            Require(Active());
            var list=root.FindAll(TreeScope.Descendants,condition);
            if(list.Count==1 && list[0].Current.IsEnabled && !list[0].Current.IsOffscreen) return list[0];
            Thread.Sleep(80);
        }
        throw new InvalidOperationException();
    }
    static void Press(UI el, AutomationPattern pat) {
        var p=el.GetCurrentPattern(pat);
        Require(Active() && el.Current.ProcessId==process);
        if(p is TogglePattern) ((TogglePattern)p).Toggle();
        else if(p is InvokePattern) ((InvokePattern)p).Invoke();
        else ((ExpandCollapsePattern)p).Expand();
        Thread.Sleep(240);
    }
    static void Pencil() {
        Press(Find(ControlType.Button,"铅笔","Pencil"),TogglePattern.Pattern);
    }
    static Rect CanvasArea() {
        var image=root.FindFirst(TreeScope.Descendants,new PropertyCondition(UI.AutomationIdProperty,"image"));
        Require(image!=null && !image.Current.IsOffscreen);
        var r=image.Current.BoundingRectangle;
        Require(r.Width==W && r.Height==H && r.Left>=position.Left && r.Top>=position.Top && r.Right<=position.Right && r.Bottom<=position.Bottom);
        return r;
    }
    // The dialog can block UI Automation's Invoke. Touch only Paint's owned
    // Paste From dialog and only its initially empty file name control.
    static void Choose(string file) {
        IntPtr dlg=IntPtr.Zero;
        for (int i=0;i<140;i++) {
            dlg=GetForegroundWindow();
            Require(dlg==IntPtr.Zero || Pid(dlg)==process);
            if(dlg!=paint && Read(dlg,true)=="#32770" && Regex.IsMatch(Read(dlg),@"^(粘贴来源|Paste [Ff]rom)$")) break;
            Thread.Sleep(60);
        }
        Require(dlg!=paint && GetAncestor(dlg,3)==paint && Pid(dlg)==process &&
            Read(dlg,true)=="#32770" && Regex.IsMatch(Read(dlg),@"^(粘贴来源|Paste [Ff]rom)$"));
        IntPtr field=IntPtr.Zero,button=IntPtr.Zero;
        for(int i=0;i<75;i++) {
            Require(Bound() && GetForegroundWindow()==dlg);
            EnumChildWindows(dlg,delegate(IntPtr h,IntPtr unused) {
                if(GetDlgCtrlID(h)==1148 && Read(h,true)=="Edit") field=h;
                if(GetDlgCtrlID(h)==1 && Read(h,true)=="Button") button=h;
                return true;
            }, IntPtr.Zero);
            if(field!=IntPtr.Zero && button!=IntPtr.Zero && Regex.IsMatch(Read(button),@"^(打开|&?Open)")) break;
            Thread.Sleep(60);
        }
        Thread.Sleep(450);
        Require(Bound() && Pid(field)==process && Pid(button)==process && GetForegroundWindow()==dlg &&
            Regex.IsMatch(Read(button),@"^(打开|&?Open)"));
        IntPtr ret;
        Require(SendMessageTimeout(field,14,IntPtr.Zero,null,2,500,out ret)!=IntPtr.Zero && ret==IntPtr.Zero);
        Require(SendMessageTimeout(field,12,IntPtr.Zero,new StringBuilder(file),2,500,out ret)!=IntPtr.Zero && ret!=IntPtr.Zero);
        Thread.Sleep(100);
        var s=new StringBuilder(1024);
        Require(SendMessageTimeout(field,13,(IntPtr)1024,s,2,500,out ret)!=IntPtr.Zero && s.ToString()==file);
        Require(Bound() && GetForegroundWindow()==dlg && GetAncestor(button,2)==dlg && Pid(button)==process);
        Require(PostMessage(button,0x00f5,IntPtr.Zero,IntPtr.Zero));
    }
    static void Commit(string file) {
        Press(Find(ControlType.MenuItem,"文件","File"),InvokePattern.Pattern);
        Press(Find(ControlType.MenuItem,"导入到画布","Import to canvas"),ExpandCollapsePattern.Pattern);
        var item=Find(ControlType.MenuItem,"来自文件","From file");
        var job=Task.Run(()=>Press(item,InvokePattern.Pattern));
        Choose(file);
        Require(job.Wait(8000));
        Thread.Sleep(300);
        Require(Active());
        Pencil();
        CanvasArea();
        Press(Find(ControlType.Button,"保存","Save"),InvokePattern.Pattern);
        Require(Active());
    }

    // Click-through preview. Only document pixels are passed to Paint.
    // No screen capture is taken and the cursor isn't baked into the PNG.
    static void Preview(BinaryReader input,string file) {
        Rect box=CanvasArea();
        var ink=new WriteableBitmap(W,H,96,96,PixelFormats.Bgra32,null);
        var sheet=new Canvas {Width=W,Height=H};
        sheet.Children.Add(new Image {Source=ink, Width=W, Height=H});
        var arrow=new Canvas {Width=42, Height=44};
        // Keep the same leading point as the desktop indicator (pointer-art.ts).
        var tip=Geometry.Parse("M5 3 L34 21.5 Q35.2 22.5 33.5 22.6 L18 22 L8.8 35 Q7.8 36.5 7.7 34.5 Z");
        arrow.Children.Add(new System.Windows.Shapes.Path {
            Data=tip, Stroke=Brushes.Snow, StrokeThickness=3.5, StrokeLineJoin=PenLineJoin.Round,
            Effect=new System.Windows.Media.Effects.DropShadowEffect {
                Color=Color.FromRgb(177,55,113), BlurRadius=6, ShadowDepth=1, Opacity=.6
            }
        });
        var pink=new SolidColorBrush(Color.FromRgb(169,61,121));
        arrow.Children.Add(new System.Windows.Shapes.Path {
            Data=tip, Stroke=pink, StrokeThickness=1, StrokeLineJoin=PenLineJoin.Round,
            Fill=new LinearGradientBrush(new GradientStopCollection {
                new GradientStop(Color.FromArgb(225,255,213,235),0),
                new GradientStop(Color.FromArgb(225,251,86,142),.65),
                new GradientStop(Color.FromArgb(225,146,79,202),1)
            },76)
        });
        arrow.Children.Add(new System.Windows.Shapes.Path {
            Data=Geometry.Parse("M6.8 5 L32.5 21.4 18.3 20.9 Z M7 7 L9.3 32.6 12.8 24.9 Z"),
            Fill=Brushes.LavenderBlush, Opacity=.8
        });
        arrow.Children.Add(new System.Windows.Shapes.Path {
            Data=Geometry.Parse("M18 15 Q19 20 23 21 Q19 22 18 27 Q17 22 13 21 Q17 20 18 15 Z"),
            Fill=Brushes.Cornsilk, Stroke=pink, StrokeThickness=.5
        });
        arrow.Children.Add(new System.Windows.Shapes.Path {
            Data=Geometry.Parse("M29 4 Q30 9 34 10 Q30 11 29 16 Q28 11 24 10 Q28 9 29 4 Z M22 4 L23.5 7 22 9 20.5 7 Z"),
            Fill=Brushes.LightBlue, Stroke=Brushes.Snow, StrokeThickness=1
        });
        sheet.Children.Add(arrow);
        var win=new Window {
            AllowsTransparency=true, WindowStyle=WindowStyle.None, ShowActivated=false, Topmost=true,
            ResizeMode=ResizeMode.NoResize, Background=Brushes.Transparent, ShowInTaskbar=false,
            Focusable=false, IsHitTestVisible=false, Content=new System.Windows.Controls.Viewbox { Child=sheet }
        };
        IntPtr h=new WindowInteropHelper(win).EnsureHandle();
        SetWindowLong(h,-20,GetWindowLong(h,-20)|0x8000000|0x80|0x20);
        var transform=HwndSource.FromHwnd(h).CompositionTarget.TransformFromDevice;
        var r=Rect.Transform(box,transform);
        win.Left=r.Left;win.Top=r.Top;win.Width=r.Width;win.Height=r.Height;
        var frame=new DispatcherFrame();
        var clock=new DispatcherTimer {Interval=TimeSpan.FromMilliseconds(18)};
        var bitmap=new byte[W*H*4];
        int n=0,total=0;
        bool done=false;
        clock.Tick+=delegate {
            try{
                Require(Active() && GetAsyncKeyState(1)>=0);
                if(n%24==0) Require(CanvasArea()==box);
                int x=input.ReadUInt16(), y=input.ReadUInt16(), length=input.ReadInt32();
                Require(x<W && y<H && length>=0 && length<=W*H && (total+=length)<=W*H*6);
                for(int k=0;k<length;k++){
                    int at=input.ReadInt32();
                    Require(at>=0 && at<W*H);
                    for(int j=0;j<4;j++) bitmap[at*4+j]=input.ReadByte();
                }
                ink.WritePixels(new Int32Rect(0,0,W,H),bitmap,W*4,0);
                Canvas.SetLeft(arrow,x-5); Canvas.SetTop(arrow,y-3);
                if(++n==240){done=true;frame.Continue=false;}
            }catch{frame.Continue=false;}
        };
        try{
            win.Show();
            Bounds b;
            Require(GetWindowRect(h,out b) && Math.Abs(b.Left-box.Left)<=1 && Math.Abs(b.Top-box.Top)<=1 &&
                Math.Abs(b.Right-box.Right)<=1 && Math.Abs(b.Bottom-box.Bottom)<=1);
            clock.Start();
            Dispatcher.PushFrame(frame);
        } finally {clock.Stop();win.Close();}
        Require(done && total>0 && Active() && box==CanvasArea());
        var encoder=new PngBitmapEncoder();
        encoder.Frames.Add(BitmapFrame.Create(ink));
        using(var f=new FileStream(file,FileMode.CreateNew,FileAccess.Write))encoder.Save(f);
    }

    [STAThread]
    static int Main(string[] args) {
        try{
            Require((args.Length==1 || (args.Length==2 && args[1]=="--new-document")) &&
                Regex.IsMatch(args[0],"^[a-f0-9]{32}$"));
            title="Cyrene-"+args[0];
            SetThreadDpiAwarenessContext((IntPtr)(-4));
            Attach(args.Length==2);
            Pencil();
            using(var input=new BinaryReader(new BufferedStream(Console.OpenStandardInput(),65536))){
                string file=FilePath.Combine(FilePath.GetTempPath(),title+".png");
                Preview(input,file);
                try {Commit(file);} finally {File.Delete(file);}
            }
            return 0;
        }catch{return failure;}
    }
}
