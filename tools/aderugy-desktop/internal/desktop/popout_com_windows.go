//go:build windows

package desktop

// The few WebView2 COM calls the popout windows need, made by vtable slot.
//
// Not github.com/wailsapp/go-webview2/pkg/webview2: that package makes a
// callback for every handler it declares while it initialises, and some of
// them take a Go string, which Go refuses ("compileCallback: argument size is
// larger than uintptr") — a panic before main, so the app didn't start at all
// (v1.0.42). Here nothing runs at init: the callbacks are made on first use,
// under a recover, and every one takes and returns uintptrs only.
//
// Slots are the method's position in its interface's vtable in WebView2.h
// (IUnknown's QueryInterface, AddRef, Release are 0, 1, 2).

import (
	"errors"
	"fmt"
	"sync"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	// ICoreWebView2Controller
	ctrlPutIsVisible     = 4
	ctrlPutBounds        = 6
	ctrlMoveFocus        = 12
	ctrlNotifyParentMove = 23
	ctrlClose            = 24
	ctrlGetCoreWebView2  = 25
	// ICoreWebView2
	wvGetSettings             = 3
	wvAddNewWindowRequested   = 44
	wvAddDocumentTitleChanged = 46
	wvGetDocumentTitle        = 48
	wvAddWindowCloseRequested = 59
	// ICoreWebView2Settings
	setPutIsStatusBarEnabled            = 10
	setPutAreDefaultContextMenusEnabled = 14
	// ICoreWebView2Environment
	envCreateController = 3
	// ICoreWebView2NewWindowRequestedEventArgs
	nwPutNewWindow      = 4
	nwPutHandled        = 6
	nwGetDeferral       = 9
	nwGetWindowFeatures = 10
	// ICoreWebView2WindowFeatures
	wfGetHasPosition = 3
	wfGetHasSize     = 4
	wfGetLeft        = 5
	wfGetTop         = 6
	wfGetHeight      = 7
	wfGetWidth       = 8
	// ICoreWebView2Deferral
	defComplete = 3

	moveFocusProgrammatic = 0 // COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC
)

// iface is a COM object as seen from outside: its vtable pointer. A *iface
// is an interface pointer (memory owned by WebView2, not by Go).
type iface struct{ vtbl unsafe.Pointer }

type com = *iface

// fromUintptr turns a pointer WebView2 handed over as a uintptr (callback
// argument) back into one.
func fromUintptr(u uintptr) com { return *(*com)(unsafe.Pointer(&u)) }

func asCom(p unsafe.Pointer) com { return (*iface)(p) }

// call runs method slot of c's vtable with c as this; the HRESULT, as an error.
func (c *iface) call(slot int, args ...uintptr) error {
	if c == nil {
		return errors.New("nil COM pointer")
	}
	fn := *(*uintptr)(unsafe.Add(c.vtbl, uintptr(slot)*unsafe.Sizeof(uintptr(0))))
	hr, _, _ := syscall.SyscallN(fn, append([]uintptr{uintptr(unsafe.Pointer(c))}, args...)...)
	if int32(hr) < 0 {
		return fmt.Errorf("HRESULT %#x", uint32(hr))
	}
	return nil
}

func (c *iface) addRef()  { _ = c.call(1) }
func (c *iface) release() { _ = c.call(2) }

// get calls a method whose only argument is an out interface pointer.
func (c *iface) get(slot int) (com, error) {
	var out unsafe.Pointer
	if err := c.call(slot, uintptr(unsafe.Pointer(&out))); err != nil {
		return nil, err
	}
	if out == nil {
		return nil, fmt.Errorf("slot %d gave nothing", slot)
	}
	return asCom(out), nil
}

// getU32 calls a method whose only argument is an out UINT32 or BOOL.
func (c *iface) getU32(slot int) (uint32, error) {
	var v uint32
	err := c.call(slot, uintptr(unsafe.Pointer(&v)))
	return v, err
}

func boolArg(b bool) uintptr {
	if b {
		return 1
	}
	return 0
}

// addHandler registers h on an add_* event (the token is not kept: the
// handlers live as long as their webview).
func (c *iface) addHandler(slot int, h *comHandler) error {
	var token int64
	return c.call(slot, uintptr(unsafe.Pointer(h)), uintptr(unsafe.Pointer(&token)))
}

/* ------------------------------------------------------- our handlers */

// comHandler is a COM object of ours: every WebView2 handler interface is
// IUnknown + Invoke(this, a, b), so one vtable serves them all and Invoke
// finds the Go function by this. The objects are kept in handlers, so the GC
// leaves them (Go's heap doesn't move objects).
type comHandler struct {
	vtbl   *[4]uintptr
	invoke func(a, b uintptr) uintptr
}

var (
	handlerVtbl [4]uintptr
	handlerErr  error
	handlerOnce sync.Once
	handlersMu  sync.Mutex
	handlers    = map[uintptr]*comHandler{}
)

// initHandlers makes the callbacks, once. Every function has uintptr-only
// arguments and one uintptr result, as windows.NewCallback requires.
func initHandlers() error {
	handlerOnce.Do(func() {
		defer func() {
			if r := recover(); r != nil {
				handlerErr = fmt.Errorf("callbacks: %v", r)
			}
		}()
		handlerVtbl = [4]uintptr{
			windows.NewCallback(func(this, iid, out uintptr) uintptr { return 0 }), // as go-webview2/pkg/edge does
			windows.NewCallback(func(this uintptr) uintptr { return 1 }),
			windows.NewCallback(func(this uintptr) uintptr { return 1 }),
			windows.NewCallback(handlerInvoke),
		}
		popoutWndProcCallback = windows.NewCallback(popoutWndProc)
	})
	return handlerErr
}

func handlerInvoke(this, a, b uintptr) uintptr {
	handlersMu.Lock()
	h := handlers[this]
	handlersMu.Unlock()
	if h == nil || h.invoke == nil {
		return 0
	}
	return h.invoke(a, b)
}

func newHandler(f func(a, b uintptr) uintptr) *comHandler {
	h := &comHandler{vtbl: &handlerVtbl, invoke: f}
	handlersMu.Lock()
	handlers[uintptr(unsafe.Pointer(h))] = h
	handlersMu.Unlock()
	return h
}

// dropHandler forgets h once WebView2 no longer calls it (its webview closed).
func dropHandler(h *comHandler) {
	if h == nil {
		return
	}
	handlersMu.Lock()
	delete(handlers, uintptr(unsafe.Pointer(h)))
	handlersMu.Unlock()
}

// utf16Out reads and frees a string WebView2 returned (LPWSTR, CoTaskMemFree).
func utf16Out(p *uint16) string {
	if p == nil {
		return ""
	}
	s := windows.UTF16PtrToString(p)
	windows.CoTaskMemFree(unsafe.Pointer(p))
	return s
}
