//go:build windows

package main

import (
	"path/filepath"

	"aderugy.fr/pio-bridge/internal/bridge"
	"aderugy.fr/pio-bridge/internal/tray"
	"aderugy.fr/pio-bridge/internal/winutil"
)

func run(app *bridge.App) {
	if !winutil.SingleInstance("aderugy-PioBridge") {
		// Already running: just show its status page.
		_ = winutil.OpenURL(app.URL())
		return
	}
	if err := app.Listen(); err != nil {
		winutil.Alert("PioBridge", err.Error()+"\n\nChange the port in "+bridge.DefaultConfigPath()+" and start PioBridge again.")
		return
	}
	app.SetInstaller(func(installer string) error {
		logPath := filepath.Join(bridge.DataDir(), "update-install.log")
		if err := winutil.RunInstaller(installer, logPath); err != nil {
			return err
		}
		// The installer waits for this process to exit (its mutex), replaces
		// the exe and starts it again.
		tray.Quit()
		return nil
	})
	app.StartUpdater()
	tray.Run(app)
}
