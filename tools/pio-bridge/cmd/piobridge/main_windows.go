//go:build windows

package main

import (
	"aderugy.fr/pio-bridge/internal/bridge"
	"aderugy.fr/pio-bridge/internal/desktop"
	"aderugy.fr/pio-bridge/internal/winutil"
)

func run(app *bridge.App, background bool) {
	if !winutil.SingleInstance("aderugy-PioBridge") {
		// Already running: bring its window to the front.
		if err := bridge.ShowRunning(app.Config().Port); err != nil {
			winutil.Alert("PioBridge", "PioBridge is already running (see the tray icon).")
		}
		return
	}
	if err := app.Listen(); err != nil {
		winutil.Alert("PioBridge", err.Error()+"\n\nChange the port in "+bridge.DefaultConfigPath()+" and start PioBridge again.")
		return
	}
	if err := desktop.Run(app, background); err != nil {
		app.Logf("window: %v", err)
		winutil.Alert("PioBridge", "The PioBridge window could not open: "+err.Error())
		app.Shutdown()
	}
}
