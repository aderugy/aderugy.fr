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
// popup falls back to WebView2's own window, as before. COM calls:
// popout_com_windows.go (nothing here may run at package init: a panic there
// stops the app before it logs anything).

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"sync"
	"syscall"
	"unsafe"

	"github.com/wailsapp/go-webview2/pkg/edge"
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
	popoutWndProcCallback uintptr // made by initHandlers, never at init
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
	env    com
	parent uintptr
	wins   map[uintptr]*popout
	logf   func(string, ...any)
}

var (
	popouts     *host
	installOnce sync.Once
)

// installPopouts hooks window.open of the main webview, once. Call it after
// the page is up (OnDomReady); any failure is logged and leaves WebView2's
// default popups.
func installPopouts(ctx context.Context, logf func(string, ...any)) {
	defer func() {
		if r := recover(); r != nil {
			logf("popout windows: %v (WebView2's own popups are used)", r)
		}
	}()
	installOnce.Do(func() {
		chromium, invoke, parent, err := wailsWebview(ctx)
		if err != nil {
			logf("popout windows: %v (WebView2's own popups are used)", err)
			return
		}
		invoke(func() {
			defer func() {
				if r := recover(); r != nil {
					logf("popout windows: %v (WebView2's own popups are used)", r)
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
	if err := initHandlers(); err != nil {
		return err
	}
	ctrl := chromium.GetController()
	env := chromium.Environment()
	if ctrl == nil || env == nil {
		return errors.New("the webview isn't ready")
	}
	wv, err := asCom(unsafe.Pointer(ctrl)).get(ctrlGetCoreWebView2)
	if err != nil {
		return fmt.Errorf("main webview: %v", err)
	}
	h := &host{env: asCom(unsafe.Pointer(env)), parent: parent, wins: map[uintptr]*popout{}, logf: logf}
	if err := h.registerClass(); err != nil {
		return err
	}
	if err := wv.addHandler(wvAddNewWindowRequested, newHandler(h.newWindowRequested)); err != nil {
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
		wndProc:   popoutWndProcCallback,
		instance:  inst,
		icon:      icon,
		iconSm:    icon,
		cursor:    cursor,
		className: popoutClass,
	}
	wc.size = uint32(unsafe.Sizeof(wc))
	if r, _, e := procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc))); r == 0 {
		return fmt.Errorf("RegisterClassEx: %v", e)
	}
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

// newWindowRequested (sender, args): a window of ours, its webview made
// asynchronously (deferral); the page's window.open waits for it.
func (h *host) newWindowRequested(_, argsPtr uintptr) uintptr {
	defer func() {
		if r := recover(); r != nil {
			h.logf("popout window: %v", r)
		}
	}()
	args := fromUintptr(argsPtr)
	w, ht, x, y, at := defaultPopupW, defaultPopupH, 0, 0, false
	if f, err := args.get(nwGetWindowFeatures); err == nil {
		if ok, _ := f.getU32(wfGetHasSize); ok != 0 {
			fw, _ := f.getU32(wfGetWidth)
			fh, _ := f.getU32(wfGetHeight)
			if fw > 0 && fh > 0 {
				w, ht = int(fw), int(fh)
			}
		}
		if ok, _ := f.getU32(wfGetHasPosition); ok != 0 {
			fx, _ := f.getU32(wfGetLeft)
			fy, _ := f.getU32(wfGetTop)
			x, y, at = int(int32(fx)), int(int32(fy)), true
		}
		f.release()
	}
	deferral, err := args.get(nwGetDeferral)
	if err != nil {
		h.logf("popout window: no deferral (%v)", err)
		return 0
	}
	hwnd, err := h.createWindow(x, y, w, ht, at)
	if err != nil {
		h.logf("popout window: %v", err)
		_ = deferral.call(defComplete)
		deferral.release()
		return 0
	}
	args.addRef()
	p := &popout{h: h, hwnd: hwnd, args: args, deferral: deferral}
	h.wins[hwnd] = p
	p.created = newHandler(p.controllerCreated)
	if err := h.env.call(envCreateController, hwnd, uintptr(unsafe.Pointer(p.created))); err != nil {
		h.logf("popout window: controller: %v", err)
		p.fallBack()
	}
	return 0
}

type popout struct {
	h        *host
	hwnd     uintptr
	args     com // ICoreWebView2NewWindowRequestedEventArgs, until answered
	deferral com
	ctrl     com
	wv       com
	created  *comHandler
	title    *comHandler
	closeReq *comHandler
	closing  bool
}

// fallBack: our window couldn't be made; WebView2 opens its own.
func (p *popout) fallBack() {
	p.answer()
	if p.hwnd != 0 {
		procDestroyWindow.Call(p.hwnd)
	}
}

// answer lets the page's window.open go on, and lets go of its request.
func (p *popout) answer() {
	if p.deferral != nil {
		_ = p.deferral.call(defComplete)
		p.deferral.release()
		p.deferral = nil
	}
	if p.args != nil {
		p.args.release()
		p.args = nil
	}
}

// controllerCreated (HRESULT, ICoreWebView2Controller*).
func (p *popout) controllerCreated(code, ctrlPtr uintptr) uintptr {
	h := p.h
	defer func() {
		if r := recover(); r != nil {
			h.logf("popout window: %v", r)
		}
	}()
	dropHandler(p.created)
	p.created = nil
	if int32(code) < 0 || ctrlPtr == 0 || p.closing {
		h.logf("popout window: controller failed (%#x)", uint32(code))
		p.fallBack()
		return 0
	}
	ctrl := fromUintptr(ctrlPtr)
	ctrl.addRef()
	wv, err := ctrl.get(ctrlGetCoreWebView2)
	if err != nil {
		h.logf("popout window: webview: %v", err)
		_ = ctrl.call(ctrlClose)
		ctrl.release()
		p.fallBack()
		return 0
	}
	p.ctrl, p.wv = ctrl, wv
	if st, err := wv.get(wvGetSettings); err == nil {
		_ = st.call(setPutAreDefaultContextMenusEnabled, 0)
		_ = st.call(setPutIsStatusBarEnabled, 0)
		st.release()
	}
	p.title = newHandler(p.titleChanged)
	p.closeReq = newHandler(p.closeRequested)
	_ = wv.addHandler(wvAddDocumentTitleChanged, p.title)
	_ = wv.addHandler(wvAddWindowCloseRequested, p.closeReq)
	p.resize()
	_ = ctrl.call(ctrlPutIsVisible, 1)
	if err := p.args.call(nwPutNewWindow, uintptr(unsafe.Pointer(wv))); err != nil {
		h.logf("popout window: PutNewWindow: %v", err)
		p.dropWebview()
		p.fallBack()
		return 0
	}
	_ = p.args.call(nwPutHandled, boolArg(true))
	p.answer()
	procShowWindow.Call(p.hwnd, swShow)
	procSetForeground.Call(p.hwnd)
	_ = ctrl.call(ctrlMoveFocus, moveFocusProgrammatic)
	return 0
}

func (p *popout) resize() {
	if p.ctrl == nil {
		return
	}
	var r rect
	procGetClientRect.Call(p.hwnd, uintptr(unsafe.Pointer(&r)))
	// put_Bounds takes a RECT by value: 16 bytes, passed by reference on x64.
	_ = p.ctrl.call(ctrlPutBounds, uintptr(unsafe.Pointer(&r)))
}

// dropWebview closes our webview and lets go of it and its handlers.
func (p *popout) dropWebview() {
	if p.ctrl != nil {
		_ = p.ctrl.call(ctrlClose)
		p.wv.release()
		p.ctrl.release()
		p.ctrl, p.wv = nil, nil
	}
	dropHandler(p.title)
	dropHandler(p.closeReq)
	p.title, p.closeReq = nil, nil
}

// close: the webview first (the page sees the window closed), then ours.
func (p *popout) close() {
	if p.closing {
		return
	}
	p.closing = true
	p.dropWebview()
	procDestroyWindow.Call(p.hwnd)
}

// titleChanged (sender, args): the page's title in our title bar.
func (p *popout) titleChanged(sender, _ uintptr) uintptr {
	var t *uint16
	if err := fromUintptr(sender).call(wvGetDocumentTitle, uintptr(unsafe.Pointer(&t))); err == nil {
		if u, err := syscall.UTF16PtrFromString(utf16Out(t)); err == nil {
			procSetWindowTextW.Call(p.hwnd, uintptr(unsafe.Pointer(u)))
		}
	}
	return 0
}

// closeRequested: window.close() in the page (the page closing its window).
func (p *popout) closeRequested(_, _ uintptr) uintptr {
	p.close()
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
				_ = p.ctrl.call(ctrlNotifyParentMove)
			}
		case wmActivate:
			if wParam&0xFFFF != 0 && p.ctrl != nil {
				_ = p.ctrl.call(ctrlMoveFocus, moveFocusProgrammatic)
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
