//go:build windows

package desktop

// Temporary: reproduces v1.0.42 (pkg/webview2 panics at init) to check the CI smoke test fails.
import _ "github.com/wailsapp/go-webview2/pkg/webview2"
