// Command telopos serves a DIY subjective refraction chart projector: a
// full-screen projector page on the PC and a controller page on a phone,
// kept in step through a WebSocket hub.
package main

import (
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"rsc.io/qr"
)

//go:embed web/*.html web/*.css web/js/*.js
var webFiles embed.FS

func main() {
	addr := flag.String("addr", ":8080", "address to listen on")
	dataPath := flag.String("calibration", defaultCalibrationPath(), "calibration JSON file")
	publicURL := flag.String("url", "", "controller URL to show in the QR code (default: detected LAN address)")
	flag.Parse()

	store := &Store{Path: *dataPath}
	cal, err := store.Load()
	if err != nil {
		log.Printf("could not read %s, using defaults: %v", *dataPath, err)
	}

	ln, err := net.Listen("tcp", *addr)
	if err != nil {
		log.Fatal(err)
	}
	port := ln.Addr().(*net.TCPAddr).Port

	state := DefaultSession()
	state.Setup.Calibration = cal
	state.Build = buildID(webFiles)
	state.ControllerURL = *publicURL
	if state.ControllerURL == "" {
		state.ControllerURL = fmt.Sprintf("http://%s/c", net.JoinHostPort(lanIP(), strconv.Itoa(port)))
	}

	hub := NewHub(state, store)
	displays := &displayCache{find: func() []DisplayColour { return DiscoverDisplays("/sys/class/drm", runCommand) }}
	hub.displays = displays.Get
	hub.Apply([]byte(`{}`))
	for _, d := range displays.Get() {
		log.Printf("display %s (%s): green %d for equal luminance; %s", d.Connector, d.Name, d.Green, d.Source)
	}
	log.Printf("projector:  http://localhost:%d/", port)
	log.Printf("controller: %s", state.ControllerURL)
	log.Printf("calibration file: %s", *dataPath)
	log.Fatal(http.Serve(ln, NewHandler(hub)))
}

// buildID hashes the embedded pages and scripts. Pages that stay open
// across a restart compare it with the one they were loaded with and
// reload when it differs, so they never run old chart code.
func buildID(fsys fs.FS) string {
	h := sha256.New()
	fs.WalkDir(fsys, ".", func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		data, err := fs.ReadFile(fsys, path)
		if err != nil {
			return err
		}
		fmt.Fprintf(h, "%s %d\n", path, len(data))
		h.Write(data)
		return nil
	})
	return hex.EncodeToString(h.Sum(nil))[:12]
}

func defaultCalibrationPath() string {
	dir, err := os.UserConfigDir()
	if err != nil {
		return "telopos-calibration.json"
	}
	return filepath.Join(dir, "telopos", "calibration.json")
}

func NewHandler(hub *Hub) http.Handler {
	web, err := fs.Sub(webFiles, "web")
	if err != nil {
		panic(err)
	}
	mux := http.NewServeMux()
	page := func(name string) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			data, err := fs.ReadFile(web, name)
			if err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
				return
			}
			log.Printf("%s page requested by %s", r.URL.Path, r.RemoteAddr)
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Cache-Control", "no-cache")
			w.Write(data)
		}
	}
	mux.HandleFunc("GET /{$}", page("index.html"))
	mux.HandleFunc("GET /c", page("controller.html"))
	static := http.FileServerFS(web)
	mux.Handle("GET /js/", noCache(static))
	mux.Handle("GET /style.css", noCache(static))
	mux.HandleFunc("GET /ws", hub.ServeWS)
	mux.HandleFunc("GET /defaults.json", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(DefaultSession())
	})
	mux.HandleFunc("GET /displays.json", func(w http.ResponseWriter, r *http.Request) {
		list := []DisplayColour{}
		if hub.displays != nil {
			list = hub.displays()
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-cache")
		json.NewEncoder(w).Encode(list)
	})
	mux.HandleFunc("GET /qr.svg", func(w http.ResponseWriter, r *http.Request) {
		svg, err := qrSVG(scannedURL(hub.State().ControllerURL))
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "image/svg+xml")
		w.Header().Set("Cache-Control", "no-cache")
		w.Write([]byte(svg))
	})
	return mux
}

func noCache(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		h.ServeHTTP(w, r)
	})
}

// qrSVG renders text as a QR code with a four-module quiet zone.
func qrSVG(text string) (string, error) {
	code, err := qr.Encode(text, qr.M)
	if err != nil {
		return "", err
	}
	n := code.Size + 8
	var b strings.Builder
	fmt.Fprintf(&b, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d" shape-rendering="crispEdges">`, n, n)
	fmt.Fprintf(&b, `<rect width="%d" height="%d" fill="#fff"/><path fill="#000" d="`, n, n)
	for y := 0; y < code.Size; y++ {
		for x := 0; x < code.Size; x++ {
			if code.Black(x, y) {
				fmt.Fprintf(&b, "M%d %dh1v1h-1z", x+4, y+4)
			}
		}
	}
	b.WriteString(`"/></svg>`)
	return b.String(), nil
}

// lanIP returns the first private IPv4 address of an interface that is up,
// falling back to localhost.
func lanIP() string {
	ifaces, err := net.Interfaces()
	if err != nil {
		return "localhost"
	}
	var fallback string
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		// Skip container and VPN bridges, which phones cannot reach.
		name := iface.Name
		if strings.HasPrefix(name, "docker") || strings.HasPrefix(name, "br-") ||
			strings.HasPrefix(name, "veth") || strings.HasPrefix(name, "virbr") ||
			strings.HasPrefix(name, "podman") || strings.HasPrefix(name, "tun") ||
			strings.HasPrefix(name, "wg") || strings.HasPrefix(name, "tailscale") {
			continue
		}
		addrs, _ := iface.Addrs()
		for _, a := range addrs {
			ipnet, ok := a.(*net.IPNet)
			if !ok {
				continue
			}
			ip := ipnet.IP.To4()
			if ip == nil {
				continue
			}
			if ip.IsPrivate() {
				return ip.String()
			}
			if fallback == "" && !ip.IsLinkLocalUnicast() {
				fallback = ip.String()
			}
		}
	}
	if fallback != "" {
		return fallback
	}
	return "localhost"
}

// scannedURL is the address in the QR code. Its #/pair is no page: the
// controller replaces it with Calibrate, or with the chart list once the
// card has been matched, so a reload keeps whichever page it went to.
func scannedURL(u string) string {
	if i := strings.Index(u, "#"); i >= 0 {
		u = u[:i]
	}
	return u + "#/pair"
}
