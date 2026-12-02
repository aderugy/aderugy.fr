//go:build !windows

package main

import (
	"os"
	"os/signal"
	"syscall"

	"aderugy.fr/aderugy-desktop/internal/bridge"
)

func run(app *bridge.App, _ bool) {
	if err := app.Listen(); err != nil {
		app.Logf("%v", err)
		os.Exit(1)
	}
	app.StartUpdater() // downloads only: installing is Windows-only
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
	<-sig
	app.Shutdown()
}
