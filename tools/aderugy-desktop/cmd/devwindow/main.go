// devwindow serves the window's pages (internal/desktop/frontend/dist) and
// the window's API (bridge.AppHandler) on http://127.0.0.1:5180, to work on
// the pages in a browser on any OS. Build the frontend first (npm run build),
// or run Vite (npm run dev), which proxies the API here.
//
//	go run ./cmd/devwindow [-config path]
package main

import (
	"errors"
	"flag"
	"log"
	"net/http"
	"os"
	"path/filepath"

	"aderugy.fr/aderugy-desktop/internal/bridge"
)

func main() {
	cfgPath := flag.String("config", bridge.DefaultConfigPath(), "config file")
	addr := flag.String("addr", "127.0.0.1:5180", "listen address")
	dist := flag.String("dist", "internal/desktop/frontend/dist", "built frontend")
	flag.Parse()

	cfg, err := bridge.LoadConfig(*cfgPath)
	if err != nil {
		log.Printf("config: %v", err)
	}
	app := bridge.NewApp(cfg, *cfgPath, "dev")
	api := app.AppHandler()
	files := http.FileServer(http.Dir(*dist))
	log.Printf("window pages on http://%s", *addr)
	log.Fatal(http.ListenAndServe(*addr, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Like Wails's asset server: a file of dist/ if there is one, else the API.
		if r.Method == http.MethodGet {
			p := filepath.Join(*dist, filepath.FromSlash(r.URL.Path))
			if st, err := os.Stat(p); err == nil && (!st.IsDir() || r.URL.Path == "/") {
				files.ServeHTTP(w, r)
				return
			} else if err != nil && !errors.Is(err, os.ErrNotExist) {
				http.Error(w, err.Error(), 500)
				return
			}
		}
		api.ServeHTTP(w, r)
	})))
}
