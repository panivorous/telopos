package main

import (
	"encoding/binary"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// makeEDID builds a valid base EDID block with the given primaries, gamma
// (0: undefined) and monitor name.
func makeEDID(p Primaries, gamma float64, name string) []byte {
	b := make([]byte, 128)
	copy(b, "\x00\xff\xff\xff\xff\xff\xff\x00")
	binary.BigEndian.PutUint16(b[8:], ('T'-'@')<<10|('S'-'@')<<5|('T'-'@')) // "TST"
	binary.LittleEndian.PutUint16(b[10:], 0x1234)
	b[0x12], b[0x13] = 1, 4
	if gamma > 0 {
		b[0x17] = byte(math.Round(gamma*100 - 100))
	} else {
		b[0x17] = 0xff
	}
	q := func(v float64) int { return int(math.Round(v * 1024)) }
	vals := []int{q(p.R.X), q(p.R.Y), q(p.G.X), q(p.G.Y), q(p.B.X), q(p.B.Y), q(p.W.X), q(p.W.Y)}
	b[0x19] = byte(vals[0]&3<<6 | vals[1]&3<<4 | vals[2]&3<<2 | vals[3]&3)
	b[0x1a] = byte(vals[4]&3<<6 | vals[5]&3<<4 | vals[6]&3<<2 | vals[7]&3)
	for i, v := range vals {
		b[0x1b+i] = byte(v >> 2)
	}
	if name != "" {
		d := b[0x36:]
		d[3] = 0xfc
		copy(d[5:18], name+"\n             ")
	}
	var sum byte
	for _, c := range b[:127] {
		sum += c
	}
	b[127] = -sum
	return b
}

var displayP3 = Primaries{R: XY{0.680, 0.320}, G: XY{0.265, 0.690}, B: XY{0.150, 0.060}, W: XY{0.3127, 0.3290}}

func TestParseEDIDRoundTrip(t *testing.T) {
	info, err := ParseEDID(makeEDID(displayP3, 2.2, "Projector"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Name != "Projector" || math.Abs(info.Gamma-2.2) > 1e-9 {
		t.Fatalf("name %q gamma %v", info.Name, info.Gamma)
	}
	if math.Abs(info.Primaries.G.X-0.265) > 1.0/1024 || math.Abs(info.Primaries.W.Y-0.329) > 1.0/1024 {
		t.Fatalf("primaries %+v", info.Primaries)
	}
	info, _ = ParseEDID(makeEDID(SRGB, 0, ""))
	if info.Gamma != 0 || info.Name != "TST 1234" {
		t.Fatalf("undefined gamma / no name: %+v", info)
	}
	bad := makeEDID(SRGB, 2.2, "")
	bad[0x20]++
	if _, err := ParseEDID(bad); err == nil {
		t.Fatal("checksum error not caught")
	}
}

// A real panel: the EDID of a 13-inch 3456 x 2160 OLED laptop panel.
func TestParseEDIDRealPanel(t *testing.T) {
	b := make([]byte, 128)
	copy(b, []byte{0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x00, 0x4c, 0x83, 0x63, 0x41, 0, 0, 0, 0,
		0x08, 0x1f, 0x01, 0x04, 0xb5, 0x1d, 0x12, 0x78, 0x02, 0x0c, 0xf1, 0xae, 0x52, 0x3c, 0xb9, 0x23, 0x0c, 0x50, 0x54})
	var sum byte
	for _, c := range b[:127] {
		sum += c
	}
	b[127] = -sum
	info, err := ParseEDID(b)
	if err != nil {
		t.Fatal(err)
	}
	want := Primaries{R: XY{0.6797, 0.3203}, G: XY{0.2373, 0.7227}, B: XY{0.1396, 0.0498}, W: XY{0.3125, 0.3291}}
	for _, pair := range [][2]XY{{info.Primaries.R, want.R}, {info.Primaries.G, want.G}, {info.Primaries.B, want.B}, {info.Primaries.W, want.W}} {
		if math.Abs(pair[0].X-pair[1].X) > 1e-3 || math.Abs(pair[0].Y-pair[1].Y) > 1e-3 {
			t.Fatalf("primaries %+v, want %+v", info.Primaries, want)
		}
	}
	if info.Name != "SDC 4163" || info.Gamma != 2.2 {
		t.Fatalf("%+v", info)
	}
}

func TestLuminancesSRGB(t *testing.T) {
	yr, yg, yb, err := Luminances(SRGB)
	if err != nil {
		t.Fatal(err)
	}
	// The Rec. 709 luma coefficients.
	if math.Abs(yr-0.2126) > 2e-4 || math.Abs(yg-0.7152) > 2e-4 || math.Abs(yb-0.0722) > 2e-4 {
		t.Fatalf("%v %v %v", yr, yg, yb)
	}
}

func TestGreenLevel(t *testing.T) {
	yr, yg, _, _ := Luminances(SRGB)
	if g, ok := GreenLevel(yr, yg, SRGBDecode); g != 148 || !ok {
		t.Fatalf("sRGB green = %d", g)
	}
	// Display P3: red carries more of the luminance (0.229 against 0.692).
	yr, yg, _, _ = Luminances(displayP3)
	if g, _ := GreenLevel(yr, yg, SRGBDecode); g != 156 {
		t.Fatalf("P3 green = %d", g)
	}
	if g, ok := GreenLevel(0.5, 0.4, SRGBDecode); ok || g != 255 {
		t.Fatalf("unreachable: %d %v", g, ok)
	}
}

func TestDescribeDisplayPipelines(t *testing.T) {
	p3 := makeEDID(displayP3, 2.2, "OLED")
	srgb := makeEDID(SRGB, 0, "Office")
	// GNOME default colour mode: panel primaries with Chrome's sRGB decode.
	if d := describeDisplay("eDP-1", p3, "", mutterMonitor{}, true); d.Green != 156 || !strings.Contains(d.Pipeline, "default") {
		t.Fatalf("%+v", d)
	}
	// GNOME colour-managed (SDR native): the sRGB answer.
	if d := describeDisplay("DP-1", p3, "", mutterMonitor{ColorMode: 2}, true); d.Green != 148 {
		t.Fatalf("%+v", d)
	}
	// Unknown desktop: values reach the panel as they are, gamma 2.2 assumed.
	d := describeDisplay("HDMI-A-1", srgb, "", mutterMonitor{}, false)
	if d.Green != 147 || !strings.Contains(strings.Join(d.Notes, " "), "2.2 assumed") {
		t.Fatalf("%+v", d)
	}
}

// makeICC builds a minimal ICC display profile with rXYZ, gXYZ and bXYZ.
func makeICC(r, g, b [3]float64) []byte {
	out := make([]byte, 132+3*12+3*20)
	copy(out[36:], "acsp")
	binary.BigEndian.PutUint32(out[128:], 3)
	for i, tag := range []struct {
		sig string
		xyz [3]float64
	}{{"rXYZ", r}, {"gXYZ", g}, {"bXYZ", b}} {
		off := 132 + 36 + 20*i
		e := out[132+12*i:]
		copy(e, tag.sig)
		binary.BigEndian.PutUint32(e[4:], uint32(off))
		binary.BigEndian.PutUint32(e[8:], 20)
		copy(out[off:], "XYZ ")
		for k, v := range tag.xyz {
			binary.BigEndian.PutUint32(out[off+8+4*k:], uint32(int32(math.Round(v*65536))))
		}
	}
	return out
}

func TestICCProfileOverridesEDID(t *testing.T) {
	dir := t.TempDir()
	// sRGB colorants adapted to D50, as in the standard sRGB profile.
	icc := makeICC([3]float64{0.4361, 0.2225, 0.0139}, [3]float64{0.3851, 0.7169, 0.0971}, [3]float64{0.1431, 0.0606, 0.7141})
	measured := filepath.Join(dir, "measured.icc")
	os.WriteFile(measured, icc, 0o644)
	p3 := makeEDID(displayP3, 2.2, "OLED")
	d := describeDisplay("DP-1", p3, measured, mutterMonitor{}, true)
	if !strings.Contains(d.Source, "measured.icc") || d.Green != 148 {
		t.Fatalf("%+v", d)
	}
	// colord's own profile made from the EDID is ignored.
	generated := filepath.Join(dir, "edid-0123.icc")
	os.WriteFile(generated, icc, 0o644)
	if d := describeDisplay("DP-1", p3, generated, mutterMonitor{}, true); d.Source != "EDID chromaticities" {
		t.Fatalf("%+v", d)
	}
}

func TestDiscoverDisplaysAndChoose(t *testing.T) {
	root := t.TempDir()
	add := func(name, status string, edid []byte) {
		dir := filepath.Join(root, "card1-"+name)
		os.MkdirAll(dir, 0o755)
		os.WriteFile(filepath.Join(dir, "status"), []byte(status+"\n"), 0o644)
		os.WriteFile(filepath.Join(dir, "edid"), edid, 0o644)
	}
	add("eDP-1", "connected", makeEDID(displayP3, 2.2, "Laptop"))
	add("HDMI-A-1", "connected", makeEDID(SRGB, 2.2, "Projector"))
	add("DP-1", "disconnected", nil)
	mutter := `{"type":"x","data":[1,[` +
		`[["eDP-1","SDC","0x4163","0"],[["a",3456,2160,60,2,[1],{"is-current":{"type":"b","data":true}}]],{"color-mode":{"type":"u","data":0},"display-name":{"type":"s","data":"Built-in display"}}],` +
		`[["HDMI-A-1","EPS","0x1","0"],[["b",1920,1080,60,1,[1],{"is-current":{"type":"b","data":true}}],["c",1280,720,60,1,[1],{}]],{"color-mode":{"type":"u","data":0}}]` +
		`],[],{}]}`
	run := func(name string, args ...string) ([]byte, error) {
		if name == "busctl" {
			return []byte(mutter), nil
		}
		return nil, os.ErrNotExist
	}
	list := DiscoverDisplays(root, run)
	if len(list) != 2 {
		t.Fatalf("%+v", list)
	}
	byConn := map[string]DisplayColour{}
	for _, d := range list {
		byConn[d.Connector] = d
	}
	if d := byConn["HDMI-A-1"]; d.Width != 1920 || d.Height != 1080 || d.Name != "EPS 0x1" || d.Green != 148 {
		t.Fatalf("%+v", d)
	}
	if d := byConn["eDP-1"]; d.Name != "Built-in display" || d.Green != 156 {
		t.Fatalf("%+v", d)
	}
	// The projector page is 1920 x 1080: the HDMI display.
	if d, ok := chooseDisplay(list, "", 1920, 1080); !ok || d.Connector != "HDMI-A-1" {
		t.Fatalf("by size: %+v", d)
	}
	// Two displays and no size: the user must choose.
	if _, ok := chooseDisplay(list, "", 0, 0); ok {
		t.Fatal("should not guess between two displays")
	}
	if d, ok := chooseDisplay(list, "eDP-1", 1920, 1080); !ok || d.Connector != "eDP-1" {
		t.Fatalf("user choice: %+v", d)
	}
}

func TestHubGreenFollowsSuggestionUntilMoved(t *testing.T) {
	list := []DisplayColour{
		{Connector: "eDP-1", Width: 3456, Height: 2160, Green: 166},
		{Connector: "HDMI-A-1", Width: 1920, Height: 1080, Green: 148},
	}
	h := NewHub(DefaultSession(), nil)
	h.displays = func() []DisplayColour { return list }
	h.Apply([]byte(`{"display":{"width":3456,"height":2160,"dpr":2}}`))
	if s := h.State().Setup; s.Monitor != "eDP-1" || s.Green != 166 || s.Suggested != 166 {
		t.Fatalf("laptop: %+v", s)
	}
	// The projector page moves to the HDMI display: green follows.
	h.Apply([]byte(`{"display":{"width":1920,"height":1080,"dpr":1}}`))
	if s := h.State().Setup; s.Monitor != "HDMI-A-1" || s.Green != 148 {
		t.Fatalf("hdmi: %+v", s)
	}
	// Once the user moves the green, it stays.
	h.Apply([]byte(`{"setup":{"green":160}}`))
	h.Apply([]byte(`{"setup":{"greenDisplay":"eDP-1"}}`))
	if s := h.State().Setup; s.Monitor != "eDP-1" || s.Green != 160 || s.Suggested != 166 {
		t.Fatalf("user green: %+v", s)
	}
	// Server-owned fields cannot be patched.
	h.Apply([]byte(`{"setup":{"suggested":1,"monitor":"x"}}`))
	if s := h.State().Setup; s.Suggested != 166 || s.Monitor != "eDP-1" {
		t.Fatalf("patched server fields: %+v", s)
	}
}

func TestParseColordDevices(t *testing.T) {
	out := `Object Path:   /org/freedesktop/ColorManager/devices/xrandr_x
Type:          display
Profile 1:     icc-46f8
               /home/u/.local/share/icc/edid-53d6.icc
Metadata:      OutputEdidMd5=53d6
Metadata:      XRANDR_name=eDP-1
`
	if got := parseColordDevices(out); got["eDP-1"] != "/home/u/.local/share/icc/edid-53d6.icc" {
		t.Fatalf("%v", got)
	}
}
