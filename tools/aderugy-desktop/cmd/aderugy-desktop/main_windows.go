//go:build windows

package main

import (
	"aderugy.fr/aderugy-desktop/internal/bridge"
	"aderugy.fr/aderugy-desktop/internal/desktop"
	"aderugy.fr/aderugy-desktop/internal/winutil"
)

func run(app *bridge.App, background bool) {
	if !winutil.SingleInstance("aderugy-desktop") {
		// Already running: bring its window to the front.
		if err := bridge.ShowRunning(app.Config().Port); err != nil {
			winutil.Alert("aderugy-desktop", "aderugy-desktop is already running (see the tray icon).")
		}
		return
	}
	if err := app.Listen(); err != nil {
		winutil.Alert("aderugy-desktop", err.Error()+"\n\nChange the port in "+bridge.DefaultConfigPath()+" and start aderugy-desktop again.")
		return
	}
	if err := desktop.Run(app, background); err != nil {
		app.Logf("window: %v", err)
		winutil.Alert("aderugy-desktop", "The aderugy-desktop window could not open: "+err.Error())
		app.Shutdown()
	}
}
