package main

import (
	"context"
	"encoding/json"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestSanitiseRejectsBadValues(t *testing.T) {
	prev := DefaultSession()
	next := prev
	next.View = "nonsense"
	next.Setup.RectWidthPx = -5
	next.Setup.DistanceMm = math.NaN()
	next.Acuity.Grade = 50
	next.Setup.Green = 999
	next.Dial.StrokeDecimal = 0
	next.JCC.Pattern = "grid"
	next.Version = 99
	next.Projectors = 5

	got := sanitise(prev, next)
	want := prev
	want.Setup.Green = 255
	if got != want {
		t.Fatalf("sanitise:\n got %+v\nwant %+v", got, want)
	}
}

func TestSanitiseKeepsGoodValues(t *testing.T) {
	prev := DefaultSession()
	next := prev
	next.View = "duochrome"
	next.Setup.RectWidthPx, next.Setup.DistanceMm, next.Setup.Green = 1100, 2500, 170
	next.Acuity.Grade = 0.5
	got := sanitise(prev, next)
	if got.View != "duochrome" || got.Setup.Calibration != next.Setup.Calibration || got.Acuity.Grade != 0.5 {
		t.Fatalf("good values changed: %+v", got)
	}
}

func TestStoreRoundTrip(t *testing.T) {
	dir := t.TempDir()
	s := &Store{Path: filepath.Join(dir, "sub", "calibration.json")}
	cal, err := s.Load()
	if err != nil || cal != DefaultCalibration() {
		t.Fatalf("missing file should give defaults, got %+v, %v", cal, err)
	}
	want := Calibration{RectWidthPx: 1234, DistanceMm: 6000, BrightnessNote: "PC mode, 60",
		Green: 170, GreenDisplay: "HDMI-A-1", Suggested: 160}
	if err := s.Save(want); err != nil {
		t.Fatal(err)
	}
	got, err := s.Load()
	if err != nil || got != want {
		t.Fatalf("round trip: got %+v, %v", got, err)
	}
	// A hand-edited bad value falls back to the default for that field.
	os.WriteFile(s.Path, []byte(`{"rectWidthPx":-1,"distanceMm":4000}`), 0o644)
	got, _ = s.Load()
	if got.RectWidthPx != DefaultCalibration().RectWidthPx || got.DistanceMm != 4000 {
		t.Fatalf("sanitised load: %+v", got)
	}
}

func TestHubApplyMergesPartialPatch(t *testing.T) {
	h := NewHub(DefaultSession(), nil)
	if err := h.Apply([]byte(`{"acuity":{"grade":0.5}}`)); err != nil {
		t.Fatal(err)
	}
	s := h.State()
	if s.Acuity.Grade != 0.5 || s.Acuity.Seed != 1 {
		t.Fatalf("partial patch should keep other fields: %+v", s.Acuity)
	}
	if s.Version != 1 {
		t.Fatalf("version = %d", s.Version)
	}
	if err := h.Apply([]byte(`not json`)); err == nil {
		t.Fatal("expected error for bad JSON")
	}
}

type testServer struct {
	*httptest.Server
	hub   *Hub
	store *Store
}

func newTestServer(t *testing.T) *testServer {
	t.Helper()
	store := &Store{Path: filepath.Join(t.TempDir(), "calibration.json")}
	st := DefaultSession()
	st.ControllerURL = "http://192.0.2.10:8080/c"
	hub := NewHub(st, store)
	srv := httptest.NewServer(NewHandler(hub))
	t.Cleanup(srv.Close)
	return &testServer{srv, hub, store}
}

func dial(t *testing.T, ctx context.Context, srv *testServer, role string) *websocket.Conn {
	t.Helper()
	url := "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws?role=" + role
	c, _, err := websocket.Dial(ctx, url, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.CloseNow() })
	return c
}

// readUntil reads state messages until cond holds.
func readUntil(t *testing.T, ctx context.Context, c *websocket.Conn, cond func(Session) bool) Session {
	t.Helper()
	for {
		_, data, err := c.Read(ctx)
		if err != nil {
			t.Fatalf("read: %v", err)
		}
		var m outMessage
		if err := json.Unmarshal(data, &m); err != nil {
			t.Fatal(err)
		}
		if m.Type == "state" && cond(m.State) {
			return m.State
		}
	}
}

func TestWebSocketBroadcastAndPersist(t *testing.T) {
	srv := newTestServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	proj := dial(t, ctx, srv, "projector")
	readUntil(t, ctx, proj, func(s Session) bool { return s.Projectors == 1 })
	phone := dial(t, ctx, srv, "controller")
	st := readUntil(t, ctx, phone, func(s Session) bool { return s.Projectors == 1 && s.Controllers == 1 })
	if st.ControllerURL != "http://192.0.2.10:8080/c" {
		t.Fatalf("controller URL %q", st.ControllerURL)
	}

	// The projector reports its size; the phone changes view and distance.
	proj.Write(ctx, websocket.MessageText, []byte(`{"type":"patch","patch":{"display":{"width":1920,"height":1080,"dpr":1}}}`))
	readUntil(t, ctx, phone, func(s Session) bool { return s.Display.Width == 1920 })
	phone.Write(ctx, websocket.MessageText, []byte(`{"type":"patch","patch":{"view":"acuity","setup":{"distanceMm":2500}}}`))
	got := readUntil(t, ctx, proj, func(s Session) bool { return s.View == "acuity" })
	if got.Setup.Calibration.DistanceMm != 2500 {
		t.Fatalf("calibration after patch: %+v", got.Setup.Calibration)
	}

	// The calibration was saved to disk.
	saved, err := srv.store.Load()
	if err != nil || saved != got.Setup.Calibration {
		t.Fatalf("saved calibration %+v, %v", saved, err)
	}

	// Invalid patches and junk messages change nothing harmful.
	phone.Write(ctx, websocket.MessageText, []byte(`garbage`))
	phone.Write(ctx, websocket.MessageText, []byte(`{"type":"patch","patch":{"view":"evil","setup":{"distanceMm":-1}}}`))
	bad := readUntil(t, ctx, proj, func(s Session) bool { return s.Version > got.Version })
	if bad.View != "acuity" || bad.Setup.DistanceMm != 2500 {
		t.Fatalf("invalid patch leaked: %+v", bad)
	}

	// A controller that reconnects gets the current state at once.
	phone.Close(websocket.StatusNormalClosure, "")
	readUntil(t, ctx, proj, func(s Session) bool { return s.Controllers == 0 })
	phone2 := dial(t, ctx, srv, "controller")
	again := readUntil(t, ctx, phone2, func(Session) bool { return true })
	if again.View != "acuity" || again.Setup.DistanceMm != 2500 {
		t.Fatalf("reconnect state: %+v", again)
	}
}

func TestPagesAndQR(t *testing.T) {
	srv := newTestServer(t)
	for path, want := range map[string]string{
		"/":                 "Telopos projector",
		"/c":                "Telopos controller",
		"/js/geometry.js":   "ISO_SERIES",
		"/js/charts.js":     "landoltPath",
		"/js/controller.js": "connect('controller'",
		"/style.css":        "body.projector",
		"/qr.svg":           "<svg",
	} {
		resp, err := http.Get(srv.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != 200 || !strings.Contains(string(body), want) {
			t.Errorf("%s: status %d, missing %q", path, resp.StatusCode, want)
		}
	}
	resp, _ := http.Get(srv.URL + "/js/geometry.test.mjs")
	if resp.StatusCode != 404 {
		t.Errorf("test files must not be embedded, got %d", resp.StatusCode)
	}
	resp.Body.Close()
}

func TestBuildIDTracksEmbeddedFiles(t *testing.T) {
	id := buildID(webFiles)
	if len(id) != 12 || id != buildID(webFiles) {
		t.Fatalf("build id %q not stable", id)
	}
	h := NewHub(Session{Build: id, View: "welcome"}, nil)
	h.Apply([]byte(`{"build":"evil"}`))
	if h.State().Build != id {
		t.Fatal("build id taken from a patch")
	}
}

func TestQRSVGIsSquareWithQuietZone(t *testing.T) {
	svg, err := qrSVG("http://192.0.2.10:8080/c")
	if err != nil {
		t.Fatal(err)
	}
	// Version 2 (25 modules) plus 4 modules of quiet zone each side.
	if !strings.Contains(svg, `viewBox="0 0 33 33"`) {
		t.Fatalf("unexpected QR size: %.80s", svg)
	}
}

func TestCardMatchRecordsProjectorDPR(t *testing.T) {
	h := NewHub(DefaultSession(), nil)
	h.Apply([]byte(`{"display":{"width":3456,"height":2160,"dpr":2}}`))
	if got := h.State().Setup.DPR; got != 0 {
		t.Fatalf("DPR recorded before any card match: %v", got)
	}
	h.Apply([]byte(`{"setup":{"rectWidthPx":1031}}`))
	if got := h.State().Setup.DPR; got != 2 {
		t.Fatalf("card match should record DPR 2, got %v", got)
	}
	// A later zoom changes the display DPR but not the recorded one.
	h.Apply([]byte(`{"display":{"dpr":1.5}}`))
	if s := h.State(); s.Setup.DPR != 2 || s.Display.DPR != 1.5 {
		t.Fatalf("after zoom: %+v %+v", s.Setup.Calibration, s.Display)
	}
}

func TestGreenSurvivesRestart(t *testing.T) {
	store := &Store{Path: filepath.Join(t.TempDir(), "calibration.json")}
	displays := func() []DisplayColour {
		return []DisplayColour{{Connector: "eDP-1", Green: 166}, {Connector: "HDMI-A-1", Green: 160}}
	}
	start := func() *Hub {
		s := DefaultSession()
		cal, err := store.Load()
		if err != nil {
			t.Fatal(err)
		}
		s.Setup.Calibration = cal
		h := NewHub(s, store)
		h.displays = displays
		return h
	}
	h := start()
	h.Apply([]byte(`{"setup":{"greenDisplay":"HDMI-A-1"}}`))
	h.Apply([]byte(`{"setup":{"green":170}}`))
	h = start()
	h.Apply([]byte(`{"display":{"width":1920,"height":1080}}`))
	if s := h.State().Setup; s.Green != 170 || s.GreenDisplay != "HDMI-A-1" || s.Monitor != "HDMI-A-1" {
		t.Fatalf("hand-set green after restart: %+v", s)
	}
	// Moved back to the suggestion, it follows the display again.
	h.Apply([]byte(`{"setup":{"green":160}}`))
	h = start()
	h.Apply([]byte(`{"setup":{"greenDisplay":"eDP-1"}}`))
	if s := h.State().Setup; s.Green != 166 {
		t.Fatalf("green should follow eDP-1 after restart: %+v", s)
	}
}

func TestScannedURLMarksTheQRCode(t *testing.T) {
	if got := scannedURL("http://192.0.2.10:8080/c"); got != "http://192.0.2.10:8080/c#/pair" {
		t.Fatal(got)
	}
	if got := scannedURL("https://x.example/c?k=1#/charts"); got != "https://x.example/c?k=1#/pair" {
		t.Fatal(got)
	}
}

func TestNewestControllerTakesOver(t *testing.T) {
	srv := newTestServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	old := dial(t, ctx, srv, "controller&id=a")
	readUntil(t, ctx, old, func(s Session) bool { return s.Controllers == 1 })
	phone := dial(t, ctx, srv, "controller&id=b")
	readUntil(t, ctx, phone, func(s Session) bool { return s.Controllers == 1 })
	// The old one is closed with the take-over code.
	for {
		if _, _, err := old.Read(ctx); err != nil {
			if websocket.CloseStatus(err) != TakenOver {
				t.Fatalf("old controller closed with %v", err)
			}
			break
		}
	}
	// The new one still controls the projector.
	phone.Write(ctx, websocket.MessageText, []byte(`{"type":"patch","patch":{"view":"dial"}}`))
	if s := readUntil(t, ctx, phone, func(s Session) bool { return s.View == "dial" }); s.Controllers != 1 {
		t.Fatalf("controllers = %d", s.Controllers)
	}
}
