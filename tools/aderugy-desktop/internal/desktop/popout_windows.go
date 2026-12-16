//go:build windows

package desktop

// Second windows of the page (Groups, Spread) without WebView2's popup UI.
//
// The page opens them with window.open (frontend/src/popout.tsx): one React
// tree drawn into both windows. Left to itself, WebView2 shows such a popup
// in its own window, with a read-only address bar ("about:blank") under the
// title. Here the main webview's NewWindowRequested is handled: the popup gets
// a plain window of ours (title bar, app icon, dark title bar in dark mode)
// holding a WebView2 created from the main one's environment, handed back
// with PutNewWindow — so window.open still returns that window to the page.
//
// Wails v2 doesn't expose its webview: it is read from the frontend it puts
// in the context (fields "chromium" and "mainWindow" of the Windows
// frontend). If any of that is missing (another Wails version) or fails, the
// popup falls back to WebView2's own window, as before.

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"sync"
	"syscall"
	"unsafe"

	"github.com/wailsapp/go-webview2/pkg/edge"
	"github.com/wailsapp/go-webview2/pkg/webview2"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

var (
	user32                = windows.NewLazySystemDLL("user32.dll")
	dwmapi                = windows.NewLazySystemDLL("dwmapi.dll")
	procRegisterClassExW  = user32.NewProc("RegisterClassExW")
	procCreateWindowExW   = user32.NewProc("CreateWindowExW")
	procDefWindowProcW    = user32.NewProc("DefWindowProcW")
	procDestroyWindow     = user32.NewProc("DestroyWindow")
	procShowWindow        = user32.NewProc("ShowWindow")
	procSetForeground     = user32.NewProc("SetForegroundWindow")
	procGetClientRect     = user32.NewProc("GetClientRect")
	procSetWindowTextW    = user32.NewProc("SetWindowTextW")
	procLoadIconW         = user32.NewProc("LoadIconW")
	procLoadCursorW       = user32.NewProc("LoadCursorW")
	procGetDpiForWindow   = user32.NewProc("GetDpiForWindow")
	procAdjustWindowRect  = user32.NewProc("AdjustWindowRectEx")
	procDwmSetWindowAttr  = dwmapi.NewProc("DwmSetWindowAttribute")
	procGetModuleHandleW  = windows.NewLazySystemDLL("kernel32.dll").NewProc("GetModuleHandleW")
	popoutClass, _        = syscall.UTF16PtrFromString("aderugyDesktopPopout")
	popoutWndProcCallback = syscall.NewCallback(popoutWndProc)
)

const (
	wmDestroy       = 0x0002
	wmMove          = 0x0003
	wmSize          = 0x0005
	wmActivate      = 0x0006
	wmClose         = 0x0010
	wsOverlappedWin = 0x00CF0000
	cwUseDefault    = 0x80000000
	swShow          = 5
	idcArrow        = 32512
	appIconID       = 3 // cmd/aderugy-desktop/app.rc
	dwmaDarkMode    = 20
	defaultPopupW   = 900
	defaultPopupH   = 760
)

type wndClassExW struct {
	size       uint32
	style      uint32
	wndProc    uintptr
	clsExtra   int32
	wndExtra   int32
	instance   uintptr
	icon       uintptr
	cursor     uintptr
	background uintptr
	menuName   *uint16
	className  *uint16
	iconSm     uintptr
}

type rect struct{ Left, Top, Right, Bottom int32 }

// host: the main webview's side, and the windows open (UI thread only).
type host struct {
	env     *webview2.ICoreWebView2Environment
	parent  uintptr
	wins    map[uintptr]*popout
	keep    []any // COM handlers handed to WebView2: kept from the GC
	logf    func(string, ...any)
	opened  int
	classOK bool
}

var (
	popouts     *host
	installOnce sync.Once
)

// installPopouts hooks window.open of the main webview, once. Call it after
// the page is up (OnDomReady); any failure is logged and leaves WebView2's
// default popups.
func installPopouts(ctx context.Context, logf func(string, ...any)) {
	installOnce.Do(func() {
		chromium, invoke, parent, err := wailsWebview(ctx)
		if err != nil {
			logf("popout windows: %v (WebView2's own popups are used)", err)
			return
		}
		invoke(func() {
			defer func() {
				if r := recover(); r != nil {
					logf("popout windows: %v", r)
				}
			}()
			if err := install(chromium, parent, logf); err != nil {
				logf("popout windows: %v (WebView2's own popups are used)", err)
			}
		})
	})
}

// wailsWebview digs the WebView2 and the UI thread out of Wails v2's
// Windows frontend.
func wailsWebview(ctx context.Context) (*edge.Chromium, func(func()), uintptr, error) {
	fe := ctx.Value("frontend")
	if fe == nil {
		return nil, nil, 0, errors.New("no frontend in the context")
	}
	v := reflect.ValueOf(fe)
	if v.Kind() != reflect.Pointer || v.Elem().Kind() != reflect.Struct {
		return nil, nil, 0, fmt.Errorf("unexpected frontend %T", fe)
	}
	s := v.Elem()
	cf := s.FieldByName("chromium")
	if !cf.IsValid() || cf.Type() != reflect.TypeOf((*edge.Chromium)(nil)) || cf.IsNil() {
		return nil, nil, 0, fmt.Errorf("frontend %T has no chromium", fe)
	}
	chromium := (*edge.Chromium)(unsafe.Pointer(cf.Pointer()))
	mf := s.FieldByName("mainWindow")
	if !mf.IsValid() || mf.Kind() != reflect.Pointer || mf.IsNil() {
		return nil, nil, 0, fmt.Errorf("frontend %T has no mainWindow", fe)
	}
	mw := reflect.NewAt(mf.Type(), unsafe.Pointer(mf.UnsafeAddr())).Elem()
	inv := mw.MethodByName("Invoke")
	hnd := mw.MethodByName("Handle")
	if !inv.IsValid() || !hnd.IsValid() || inv.Type().NumIn() != 1 || inv.Type().In(0) != reflect.TypeOf(func() {}) {
		return nil, nil, 0, errors.New("main window has no Invoke / Handle")
	}
	hv := hnd.Call(nil)
	if len(hv) != 1 || (hv[0].Kind() != reflect.Uintptr && hv[0].Kind() != reflect.Uint64) {
		return nil, nil, 0, errors.New("unexpected main window handle")
	}
	invoke := func(f func()) { inv.Call([]reflect.Value{reflect.ValueOf(f)}) }
	return chromium, invoke, uintptr(hv[0].Uint()), nil
}

func install(chromium *edge.Chromium, parent uintptr, logf func(string, ...any)) error {
	ctrl := chromium.GetController()
	env := chromium.Environment()
	if ctrl == nil || env == nil {
		return errors.New("the webview isn't ready")
	}
	wv, err := (*webview2.ICoreWebView2Controller)(unsafe.Pointer(ctrl)).GetCoreWebView2()
	if err != nil || wv == nil {
		return fmt.Errorf("main webview: %v", err)
	}
	h := &host{env: (*webview2.ICoreWebView2Environment)(unsafe.Pointer(env)), parent: parent, wins: map[uintptr]*popout{}, logf: logf}
	if err := h.registerClass(); err != nil {
		return err
	}
	handler := webview2.NewICoreWebView2NewWindowRequestedEventHandler(&newWindowHandler{h: h})
	h.keep = append(h.keep, handler)
	if _, err := wv.AddNewWindowRequested(handler); err != nil {
		return fmt.Errorf("NewWindowRequested: %v", err)
	}
	popouts = h
	logf("popout windows: ready")
	return nil
}

func (h *host) registerClass() error {
	inst, _, _ := procGetModuleHandleW.Call(0)
	icon, _, _ := procLoadIconW.Call(inst, appIconID)
	cursor, _, _ := procLoadCursorW.Call(0, idcArrow)
	wc := wndClassExW{
		wndProc:    popoutWndProcCallback,
		instance:   inst,
		icon:       icon,
		iconSm:     icon,
		cursor:     cursor,
		background: 0,
		className:  popoutClass,
	}
	wc.size = uint32(unsafe.Sizeof(wc))
	if r, _, e := procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc))); r == 0 {
		return fmt.Errorf("RegisterClassEx: %v", e)
	}
	h.classOK = true
	return nil
}

func (h *host) dpiScale() float64 {
	if procGetDpiForWindow.Find() != nil {
		return 1
	}
	dpi, _, _ := procGetDpiForWindow.Call(h.parent)
	if dpi == 0 {
		return 1
	}
	return float64(dpi) / 96
}

// createWindow makes a hidden top-level window whose client area is
// w×h CSS px (scaled to the screen), at x, y when asked.
func (h *host) createWindow(x, y, w, ht int, at bool) (uintptr, error) {
	s := h.dpiScale()
	r := rect{0, 0, int32(float64(w) * s), int32(float64(ht) * s)}
	procAdjustWindowRect.Call(uintptr(unsafe.Pointer(&r)), wsOverlappedWin, 0, 0)
	px, py := uintptr(cwUseDefault), uintptr(cwUseDefault)
	if at {
		px, py = uintptr(int32(float64(x)*s)), uintptr(int32(float64(y)*s))
	}
	title, _ := syscall.UTF16PtrFromString("aderugy-desktop")
	hwnd, _, e := procCreateWindowExW.Call(0, uintptr(unsafe.Pointer(popoutClass)), uintptr(unsafe.Pointer(title)), wsOverlappedWin,
		px, py, uintptr(r.Right-r.Left), uintptr(r.Bottom-r.Top), 0, 0, 0, 0)
	if hwnd == 0 {
		return 0, fmt.Errorf("CreateWindowEx: %v", e)
	}
	if darkMode() && procDwmSetWindowAttr.Find() == nil {
		on := int32(1)
		procDwmSetWindowAttr.Call(hwnd, dwmaDarkMode, uintptr(unsafe.Pointer(&on)), 4)
	}
	return hwnd, nil
}

// darkMode: Windows apps in dark mode (Settings → Personalisation → Colours).
func darkMode() bool {
	k, err := registry.OpenKey(registry.CURRENT_USER, `Software\Microsoft\Windows\CurrentVersion\Themes\Personalize`, registry.QUERY_VALUE)
	if err != nil {
		return false
	}
	defer k.Close()
	v, _, err := k.GetIntegerValue("AppsUseLightTheme")
	return err == nil && v == 0
}

/* ------------------------------------------------------- new window */

type comObject struct{}

func (comObject) QueryInterface(_, _ uintptr) uintptr { return 0 }
func (comObject) AddRef() uintptr                     { return 1 }
func (comObject) Release() uintptr                    { return 1 }

type newWindowHandler struct {
	comObject
	h *host
}

// NewWindowRequested: a window of ours, its webview made asynchronously
// (deferral); the page's window.open waits for it.
func (n *newWindowHandler) NewWindowRequested(_ *webview2.ICoreWebView2, args *webview2.ICoreWebView2NewWindowRequestedEventArgs) uintptr {
	h := n.h
	defer func() {
		if r := recover(); r != nil {
			h.logf("popout window: %v", r)
		}
	}()
	w, ht, x, y, at := defaultPopupW, defaultPopupH, 0, 0, false
	if f, err := args.GetWindowFeatures(); err == nil && f != nil {
		if ok, _ := f.GetHasSize(); ok {
			fw, _ := f.GetWidth()
			fh, _ := f.GetHeight()
			if fw > 0 && fh > 0 {
				w, ht = int(fw), int(fh)
			}
		}
		if ok, _ := f.GetHasPosition(); ok {
			fx, _ := f.GetLeft()
			fy, _ := f.GetTop()
			x, y, at = int(fx), int(fy), true
		}
	}
	deferral, err := args.GetDeferral()
	if err != nil || deferral == nil {
		h.logf("popout window: no deferral (%v)", err)
		return 0
	}
	hwnd, err := h.createWindow(x, y, w, ht, at)
	if err != nil {
		h.logf("popout window: %v", err)
		_ = deferral.Complete()
		return 0
	}
	args.AddRef()
	p := &popout{h: h, hwnd: hwnd, args: args, deferral: deferral}
	h.wins[hwnd] = p
	done := webview2.NewICoreWebView2CreateCoreWebView2ControllerCompletedHandler(p)
	h.keep = append(h.keep, done)
	if err := h.env.CreateCoreWebView2Controller(webview2.HWND(hwnd), done); err != nil {
		h.logf("popout window: controller: %v", err)
		p.fallBack()
	}
	return 0
}

type popout struct {
	comObject
	h        *host
	hwnd     uintptr
	args     *webview2.ICoreWebView2NewWindowRequestedEventArgs
	deferral *webview2.ICoreWebView2Deferral
	ctrl     *webview2.ICoreWebView2Controller
	wv       *webview2.ICoreWebView2
	closing  bool
}

// fallBack: our window couldn't be made; WebView2 opens its own.
func (p *popout) fallBack() {
	if p.deferral != nil {
		_ = p.deferral.Complete()
		p.deferral = nil
	}
	if p.args != nil {
		p.args.Vtbl.Release.Call(uintptr(unsafe.Pointer(p.args)))
		p.args = nil
	}
	if p.hwnd != 0 {
		procDestroyWindow.Call(p.hwnd)
	}
}

func (p *popout) CreateCoreWebView2ControllerCompleted(code uintptr, ctrl *webview2.ICoreWebView2Controller) uintptr {
	h := p.h
	defer func() {
		if r := recover(); r != nil {
			h.logf("popout window: %v", r)
		}
	}()
	if int32(code) < 0 || ctrl == nil {
		h.logf("popout window: controller failed (%#x)", code)
		p.fallBack()
		return 0
	}
	ctrl.AddRef()
	wv, err := ctrl.GetCoreWebView2()
	if err != nil || wv == nil {
		h.logf("popout window: webview: %v", err)
		_ = ctrl.Close()
		p.fallBack()
		return 0
	}
	p.ctrl, p.wv = ctrl, wv
	if st, err := wv.GetSettings(); err == nil && st != nil {
		_ = st.PutAreDefaultContextMenusEnabled(false)
		_ = st.PutIsStatusBarEnabled(false)
	}
	title := webview2.NewICoreWebView2DocumentTitleChangedEventHandler(&titleHandler{p: p})
	closeReq := webview2.NewICoreWebView2WindowCloseRequestedEventHandler(&closeHandler{p: p})
	h.keep = append(h.keep, title, closeReq)
	_, _ = wv.AddDocumentTitleChanged(title)
	_, _ = wv.AddWindowCloseRequested(closeReq)
	p.resize()
	_ = ctrl.PutIsVisible(true)
	if err := p.args.PutNewWindow(wv); err != nil {
		h.logf("popout window: PutNewWindow: %v", err)
		_ = ctrl.Close()
		p.ctrl, p.wv = nil, nil
		p.fallBack()
		return 0
	}
	_ = p.args.PutHandled(true)
	_ = p.deferral.Complete()
	p.deferral = nil
	p.args.Vtbl.Release.Call(uintptr(unsafe.Pointer(p.args)))
	p.args = nil
	h.opened++
	procShowWindow.Call(p.hwnd, swShow)
	procSetForeground.Call(p.hwnd)
	_ = ctrl.MoveFocus(webview2.COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC)
	return 0
}

func (p *popout) resize() {
	if p.ctrl == nil {
		return
	}
	var r rect
	procGetClientRect.Call(p.hwnd, uintptr(unsafe.Pointer(&r)))
	_ = p.ctrl.PutBounds(webview2.RECT{Left: r.Left, Top: r.Top, Right: r.Right, Bottom: r.Bottom})
}

// close: the webview first (the page sees the window closed), then ours.
func (p *popout) close() {
	if p.closing {
		return
	}
	p.closing = true
	if p.ctrl != nil {
		_ = p.ctrl.Close()
		p.ctrl, p.wv = nil, nil
	}
	procDestroyWindow.Call(p.hwnd)
}

type titleHandler struct {
	comObject
	p *popout
}

func (t *titleHandler) DocumentTitleChanged(sender *webview2.ICoreWebView2, _ *webview2.IUnknown) uintptr {
	if s, err := sender.GetDocumentTitle(); err == nil {
		if u, err := syscall.UTF16PtrFromString(s); err == nil {
			procSetWindowTextW.Call(t.p.hwnd, uintptr(unsafe.Pointer(u)))
		}
	}
	return 0
}

// closeHandler: window.close() in the page (the page closing its window).
type closeHandler struct {
	comObject
	p *popout
}

func (c *closeHandler) WindowCloseRequested(_ *webview2.ICoreWebView2, _ *webview2.IUnknown) uintptr {
	c.p.close()
	return 0
}

func popoutWndProc(hwnd, msg, wParam, lParam uintptr) uintptr {
	var p *popout
	if popouts != nil {
		p = popouts.wins[hwnd]
	}
	if p != nil {
		switch msg {
		case wmSize:
			p.resize()
		case wmMove:
			if p.ctrl != nil {
				_ = p.ctrl.NotifyParentWindowPositionChanged()
			}
		case wmActivate:
			if wParam&0xFFFF != 0 && p.ctrl != nil {
				_ = p.ctrl.MoveFocus(webview2.COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC)
			}
		case wmClose:
			p.close()
			return 0
		case wmDestroy:
			delete(popouts.wins, hwnd)
		}
	}
	r, _, _ := procDefWindowProcW.Call(hwnd, msg, wParam, lParam)
	return r
}
