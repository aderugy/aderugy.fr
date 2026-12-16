//go:build windows

package desktop

import "testing"

// Runs on Windows in CI: the package initialises (an init-time panic would
// fail here first) and the popout callbacks can be made.
func TestPopoutCallbacks(t *testing.T) {
	if err := initHandlers(); err != nil {
		t.Fatal(err)
	}
	if popoutWndProcCallback == 0 || handlerVtbl[3] == 0 {
		t.Fatal("callbacks not made")
	}
}
