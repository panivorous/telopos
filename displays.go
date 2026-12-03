package main

// Finding the displays attached to this PC, their colorimetry and the
// colour pipeline between Chrome and the panel, to suggest the duochrome
// green level for the display that shows the charts.

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// DisplayColour describes one connected display.
type DisplayColour struct {
	Connector string    `json:"connector"` // e.g. eDP-1, HDMI-A-1
	Name      string    `json:"name"`
	Width     int       `json:"width"` // current mode, device pixels (0 if unknown)
	Height    int       `json:"height"`
	Source    string    `json:"source"` // where the primaries come from
	Primaries Primaries `json:"primaries"`
	Gamma     float64   `json:"gamma"` // panel gamma used (EDID, or 2.2 assumed)
	YR        float64   `json:"yr"`    // relative luminance of full red on this panel
	YG        float64   `json:"yg"`
	Pipeline  string    `json:"pipeline"` // how web colours reach the panel
	Green     int       `json:"green"`    // suggested green level
	Matched   bool      `json:"matched"`  // false: even full green is darker than red
	Notes     []string  `json:"notes"`
	Err       string    `json:"error,omitempty"`
}

// commandRunner runs a program and returns its standard output.
type commandRunner func(name string, args ...string) ([]byte, error)

func runCommand(name string, args ...string) ([]byte, error) {
	cmd := exec.Command(name, args...)
	done := make(chan struct{})
	var out []byte
	var err error
	go func() { out, err = cmd.Output(); close(done) }()
	select {
	case <-done:
		return out, err
	case <-time.After(3 * time.Second):
		if cmd.Process != nil {
			cmd.Process.Kill()
		}
		return nil, fmt.Errorf("%s timed out", name)
	}
}

// mutterMonitor is what GNOME's display configuration says about a monitor.
type mutterMonitor struct {
	Name          string
	Width, Height int
	ColorMode     int // 0 default, 1 BT.2100 (HDR), 2 SDR native
}

// mutterMonitors asks GNOME Shell (mutter) for its monitors over D-Bus.
// It returns nil when the desktop is not GNOME.
func mutterMonitors(run commandRunner) map[string]mutterMonitor {
	out, err := run("busctl", "--user", "--json=short", "call", "org.gnome.Mutter.DisplayConfig",
		"/org/gnome/Mutter/DisplayConfig", "org.gnome.Mutter.DisplayConfig", "GetCurrentState")
	if err != nil {
		return nil
	}
	return parseMutterState(out)
}

func parseMutterState(out []byte) map[string]mutterMonitor {
	var reply struct {
		Data []json.RawMessage `json:"data"`
	}
	if json.Unmarshal(out, &reply) != nil || len(reply.Data) < 2 {
		return nil
	}
	var monitors [][]json.RawMessage
	if json.Unmarshal(reply.Data[1], &monitors) != nil {
		return nil
	}
	type variant struct {
		Data json.RawMessage `json:"data"`
	}
	res := map[string]mutterMonitor{}
	for _, m := range monitors {
		if len(m) < 3 {
			continue
		}
		var spec []string
		var modes [][]json.RawMessage
		var props map[string]variant
		if json.Unmarshal(m[0], &spec) != nil || len(spec) == 0 {
			continue
		}
		json.Unmarshal(m[1], &modes)
		json.Unmarshal(m[2], &props)
		mm := mutterMonitor{Name: strings.TrimSpace(spec[1] + " " + spec[2])}
		if v, ok := props["display-name"]; ok {
			json.Unmarshal(v.Data, &mm.Name)
		}
		if v, ok := props["color-mode"]; ok {
			json.Unmarshal(v.Data, &mm.ColorMode)
		}
		for _, mode := range modes {
			if len(mode) < 7 {
				continue
			}
			var mp map[string]variant
			json.Unmarshal(mode[6], &mp)
			if cur, ok := mp["is-current"]; ok && string(cur.Data) == "true" {
				json.Unmarshal(mode[1], &mm.Width)
				json.Unmarshal(mode[2], &mm.Height)
			}
		}
		res[spec[0]] = mm
	}
	return res
}

// colordProfiles maps connector names to the default ICC profile colord
// assigned to them.
func colordProfiles(run commandRunner) map[string]string {
	out, err := run("colormgr", "get-devices-by-kind", "display")
	if err != nil {
		return nil
	}
	return parseColordDevices(string(out))
}

func parseColordDevices(out string) map[string]string {
	res := map[string]string{}
	for _, dev := range strings.Split(out, "Object Path:") {
		var conn, profile string
		lines := strings.Split(dev, "\n")
		for i, l := range lines {
			l = strings.TrimSpace(l)
			if strings.HasPrefix(l, "Metadata:") && strings.Contains(l, "XRANDR_name=") {
				conn = strings.TrimSpace(strings.SplitN(l, "XRANDR_name=", 2)[1])
			}
			if strings.HasPrefix(l, "Profile 1:") && profile == "" && i+1 < len(lines) {
				if p := strings.TrimSpace(lines[i+1]); strings.HasPrefix(p, "/") {
					profile = p
				}
			}
		}
		if conn != "" && profile != "" {
			res[conn] = profile
		}
	}
	return res
}

// DiscoverDisplays lists the connected displays under the DRM sysfs root
// (normally /sys/class/drm) with their colorimetry and suggested green.
func DiscoverDisplays(root string, run commandRunner) []DisplayColour {
	edids, _ := filepath.Glob(filepath.Join(root, "card*-*", "edid"))
	mutter := mutterMonitors(run)
	profiles := colordProfiles(run)
	var list []DisplayColour
	for _, path := range edids {
		dir := filepath.Dir(path)
		if st, _ := os.ReadFile(filepath.Join(dir, "status")); strings.TrimSpace(string(st)) != "connected" {
			continue
		}
		data, err := os.ReadFile(path)
		if err != nil || len(data) == 0 {
			continue
		}
		conn := filepath.Base(dir)
		if i := strings.Index(conn, "-"); i >= 0 {
			conn = conn[i+1:]
		}
		mon, isGnome := mutter[conn]
		list = append(list, describeDisplay(conn, data, profiles[conn], mon, isGnome || mutter != nil))
	}
	return list
}

// describeDisplay works out the suggested green for one display: the 8-bit
// level at which full green has the luminance of full red. The colorimetry
// is the EDID's chromaticities and gamma, or a colord ICC profile's
// colorants when that profile was measured or supplied by the vendor rather
// than generated from the EDID. The suggestion allows for the colour mode
// of GNOME's mutter: in its default mode, web content tagged sRGB reaches a
// wide-gamut panel unmapped, so the panel's own primaries apply with the
// sRGB decoding; in its SDR native and HDR modes, sRGB is mapped into the
// panel's gamut and the sRGB answer applies. Setup.Green holds the level.
func describeDisplay(conn string, edid []byte, profile string, mon mutterMonitor, gnome bool) DisplayColour {
	d := DisplayColour{Connector: conn, Width: mon.Width, Height: mon.Height}
	info, err := ParseEDID(edid)
	if err != nil {
		d.Err = err.Error()
		return d
	}
	d.Name = info.Name
	if mon.Name != "" {
		d.Name = mon.Name
	}
	d.Primaries = info.Primaries
	d.Source = "EDID chromaticities"
	yr, yg, _, err := Luminances(info.Primaries)
	if err != nil {
		d.Err = "EDID primaries: " + err.Error()
		return d
	}
	// A profile colord generated from the EDID adds nothing; a measured or
	// vendor profile has better primaries.
	if profile != "" && !strings.HasPrefix(filepath.Base(profile), "edid-") {
		if b, err := os.ReadFile(profile); err == nil {
			if r, g, b2, err := ParseICCColorants(b); err == nil && r[1]+g[1]+b2[1] > 0 {
				sum := r[1] + g[1] + b2[1]
				yr, yg = r[1]/sum, g[1]/sum
				d.Source = "ICC profile " + filepath.Base(profile)
			} else {
				d.Notes = append(d.Notes, "Could not read the colorants of the ICC profile "+filepath.Base(profile)+"; using the EDID.")
			}
		}
	}
	d.YR, d.YG = yr, yg
	d.Gamma = info.Gamma
	if d.Gamma == 0 {
		d.Gamma = 2.2
		d.Notes = append(d.Notes, "The EDID gives no gamma; 2.2 assumed.")
	}
	gamma := d.Gamma

	sr, sg, _, _ := Luminances(SRGB)
	switch {
	case gnome && (mon.ColorMode == 1 || mon.ColorMode == 2):
		// GNOME converts sRGB content to the panel's own colorimetry, so the
		// panel shows sRGB colours and the sRGB answer holds.
		d.Pipeline = "GNOME colour-manages this display (" + map[int]string{1: "HDR", 2: "SDR native"}[mon.ColorMode] + " mode): web colours are converted to the panel's gamut, so the sRGB level applies."
		d.Green, d.Matched = GreenLevel(sr, sg, SRGBDecode)
	case gnome:
		// Default mode: mutter treats the output as sRGB primaries with
		// gamma 2.2, so it only re-encodes Chrome's sRGB signal to gamma
		// 2.2; the panel shows it with its own primaries and gamma.
		d.Pipeline = "GNOME default colour mode: web colours reach the panel without gamut mapping (re-encoded to gamma 2.2), so the panel's own primaries decide the luminance."
		d.Green, d.Matched = GreenLevel(yr, yg, func(v float64) float64 { return math.Pow(SRGBDecode(v), gamma/2.2) })
	default:
		d.Pipeline = "Desktop not recognised: assuming web colours reach the panel unchanged."
		d.Green, d.Matched = GreenLevel(yr, yg, func(v float64) float64 { return math.Pow(v, gamma) })
	}
	if !d.Matched {
		d.Notes = append(d.Notes, "Even full green is darker than full red on this panel.")
	}
	if strings.HasPrefix(conn, "eDP") {
		d.Notes = append(d.Notes, "Built-in panel: a factory calibration, if any, is not taken into account.")
	}
	d.Notes = append(d.Notes, "EDID primaries are the maker's nominal values, not a measurement; the eye's own luminance balance also varies. Adjust by eye.")
	return d
}

// displayCache keeps the discovery result for a few seconds: it runs two
// external programs.
type displayCache struct {
	mu   sync.Mutex
	at   time.Time
	list []DisplayColour
	find func() []DisplayColour
}

func (c *displayCache) Get() []DisplayColour {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.list == nil || time.Since(c.at) > 5*time.Second {
		c.list = c.find()
		if c.list == nil {
			c.list = []DisplayColour{}
		}
		c.at = time.Now()
	}
	return c.list
}

// chooseDisplay picks the display that shows the charts: the one the user
// chose, else the only one whose current mode matches the projector page's
// size, else the only display.
func chooseDisplay(list []DisplayColour, chosen string, w, h int) (DisplayColour, bool) {
	usable := []DisplayColour{}
	for _, d := range list {
		if d.Err == "" {
			usable = append(usable, d)
		}
	}
	for _, d := range usable {
		if d.Connector == chosen {
			return d, true
		}
	}
	var match []DisplayColour
	for _, d := range usable {
		if w > 0 && d.Width == w && d.Height == h {
			match = append(match, d)
		}
	}
	if len(match) == 1 {
		return match[0], true
	}
	if len(usable) == 1 {
		return usable[0], true
	}
	return DisplayColour{}, false
}
