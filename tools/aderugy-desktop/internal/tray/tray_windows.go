//go:build windows

package tray

import (
	"fmt"
	"path/filepath"
	"runtime"
	"strings"

	"fyne.io/systray"

	"aderugy.fr/aderugy-desktop/internal/bridge"
	"aderugy.fr/aderugy-desktop/internal/winutil"
)

const AppName = "aderugy-desktop"

var labels = map[bridge.State]string{
	bridge.StateIdle:       "Ready — solver starts on demand",
	bridge.StateReady:      "Ready",
	bridge.StateBusy:       "Working…",
	bridge.StateStarting:   "Starting…",
	bridge.StateError:      "Error",
	bridge.StatePioMissing: "PioSOLVER not found",
	bridge.StateGameMode:   "Game mode — PioSOLVER is off",
}

// Window is what the tray drives in the aderugy-desktop window (internal/desktop).
type Window struct {
	Show func() // bring the window to the front
	Quit func() // close the window and the app
}

// Quit removes the tray icon; Run returns.
func Quit() { systray.Quit() }

// Run shows the tray icon and blocks until Quit. It runs its own Win32
// message loop, so it must be called on a goroutine of its own (the window
// has the main thread); the goroutine is locked to its OS thread here.
func Run(app *bridge.App, win Window) {
	runtime.LockOSThread()
	systray.Run(func() { onReady(app, win) }, nil)
}

func describe(st bridge.Status) (title, tip string) {
	title = labels[st.State]
	if title == "" {
		title = string(st.State)
	}
	tip = AppName + " — " + title
	if st.File != "" {
		tip += "\n" + filepath.Base(filepath.FromSlash(st.File))
		if len(st.Board) > 0 {
			tip += " (" + strings.Join(st.Board, " ") + ")"
		}
	}
	if st.Message != "" && (st.State == bridge.StateError || st.State == bridge.StatePioMissing) {
		tip += "\n" + st.Message
	}
	if len(tip) > 120 { // tooltip limit is 128 UTF-16 units
		tip = tip[:117] + "…"
	}
	return title, tip
}

func onReady(app *bridge.App, win Window) {
	icons := map[bridge.State][]byte{}
	iconFor := func(s bridge.State) []byte {
		if b, ok := icons[s]; ok {
			return b
		}
		b := Icon(StateColor(s))
		icons[s] = b
		return b
	}

	systray.SetTitle(AppName)
	mStatus := systray.AddMenuItem(AppName, "")
	mStatus.Disable()
	systray.AddSeparator()
	mOpen := systray.AddMenuItem("Open aderugy-desktop", "HUD, odds, ranges, settings")
	mFolder := systray.AddMenuItem("Open solves folder", "")
	mRestart := systray.AddMenuItem("Restart solver", "Stop PioSOLVER; it restarts on the next request")
	mGame := systray.AddMenuItemCheckbox("Game mode", "PioSOLVER off while you play: every solver request is refused", app.Config().GameMode)
	systray.AddSeparator()
	mUpdate := systray.AddMenuItem("Check for updates", "Install a newer version now, if there is one")
	mAuto := systray.AddMenuItemCheckbox("Start with Windows", "", winutil.AutostartEnabled(AppName))
	systray.AddSeparator()
	mQuit := systray.AddMenuItem("Quit", "")

	var last bridge.State = "-"
	apply := func(st bridge.Status) {
		title, tip := describe(st)
		if st.State != last {
			systray.SetIcon(iconFor(st.State))
			last = st.State
		}
		systray.SetTooltip(tip)
		mStatus.SetTitle(title)
		if app.Config().GameMode {
			mGame.Check()
		} else {
			mGame.Uncheck()
		}
	}
	apply(app.Manager().Status())
	app.Manager().OnStatus(apply)

	go func() {
		for {
			select {
			case <-mOpen.ClickedCh:
				win.Show()
			case <-mFolder.ClickedCh:
				_ = winutil.OpenFolder(app.Config().SolvesDir)
			case <-mRestart.ClickedCh:
				go app.Manager().Stop("restart from the tray")
			case <-mGame.ClickedCh:
				go func(on bool) {
					if err := app.SetGameMode(on); err != nil {
						app.Logf("game mode: %v", err)
					}
				}(!app.Config().GameMode)
			case <-mUpdate.ClickedCh:
				if app.CheckNow() {
					app.Logf("update: check requested from the tray")
				}
				win.Show() // the settings page shows the update's progress
			case <-mAuto.ClickedCh:
				on := !mAuto.Checked()
				if err := winutil.SetAutostart(AppName, on); err != nil {
					app.Logf("start with Windows: %v", err)
					continue
				}
				if on {
					mAuto.Check()
				} else {
					mAuto.Uncheck()
				}
				app.Logf("start with Windows: %v", fmt.Sprint(on))
			case <-mQuit.ClickedCh:
				win.Quit()
				return
			}
		}
	}()
}
