package main

import "math"

// Session is one sitting at the projector, held by the server. A session
// has exactly one controller (the phone, which reads and changes it) and
// one projector (the PC page, which only renders it). It holds the Setup,
// which describes the room and the display, and the Presentation, which is
// what is shown. Clients send partial JSON patches that are merged into a
// copy, sanitised and then broadcast in full.
type Session struct {
	Version      int     `json:"version"`
	Setup        Setup   `json:"setup"`
	Presentation         // flattened: view, acuity, duochrome, dial, jcc
	Display      Display `json:"display"`

	// Filled in by the server, ignored in patches.
	Build         string `json:"build"` // hash of the embedded pages; a change makes open pages reload
	ControllerURL string `json:"controllerURL"`
	Projectors    int    `json:"projectors"`
	Controllers   int    `json:"controllers"`
}

// Setup describes the room and the display: the calibration, the test
// distance and the duochrome green level.
//
// Calibration: an ID-1 card (85.60 mm wide) is held against a rectangle
// whose top-left corner stays fixed while a slider sets its width, so the
// match gives device pixels per millimetre. With the eye-to-screen distance
// that gives device pixels per minute of arc, which every chart is drawn
// from. The match is in device pixels at the projector's devicePixelRatio,
// so a later change of DPR (display scaling, browser zoom, another monitor)
// asks for the match to be checked again.
//
// Green: the level at which full green has the luminance of full red on
// this display; see describeDisplay for how it is suggested.
type Setup struct {
	Calibration
	Green        int    `json:"green"`
	GreenDisplay string `json:"greenDisplay"` // connector the user says shows the charts; "" = automatic
	// Filled in by the server: the display used and its suggested green.
	Monitor   string `json:"monitor"`
	Suggested int    `json:"suggested"`
}

// Calibration is the part of the Setup saved to disk.
type Calibration struct {
	RectWidthPx    float64 `json:"rectWidthPx"` // device pixels matching the width of an ID-1 card
	DistanceMm     float64 `json:"distanceMm"`  // total optical path, eye to screen
	BrightnessNote string  `json:"brightnessNote"`
	DPR            float64 `json:"dpr"` // the projector's devicePixelRatio when the card was matched
}

// Display is reported by the projector page, in device pixels.
type Display struct {
	Width  int     `json:"width"`
	Height int     `json:"height"`
	DPR    float64 `json:"dpr"`
}

// Presentation is what the projector shows: the chart, its mode, its size
// and the random orientations or cluster. How each chart is drawn is
// described with its code in web/js/charts.js.
type Presentation struct {
	View      string    `json:"view"`
	Acuity    Acuity    `json:"acuity"`
	Duochrome Duochrome `json:"duochrome"`
	Dial      Dial      `json:"dial"`
	JCC       JCC       `json:"jcc"`
}

// Acuity is the Landolt C chart.
type Acuity struct {
	Mode  string  `json:"mode"`  // "chart", "line" or "single"
	Grade float64 `json:"grade"` // current grade in line and single modes
	Page  int     `json:"page"`  // chart page
	Item  int     `json:"item"`
	Seed  int     `json:"seed"` // orientations
}

// Duochrome is the red-green test.
type Duochrome struct {
	Grade float64 `json:"grade"`
	Swap  bool    `json:"swap"`
}

// Dial is the astigmatic clock dial.
type Dial struct {
	StrokeDecimal float64 `json:"strokeDecimal"` // stroke equals the stroke of a ring of this decimal grade
}

// JCC is the dot target for the Jackson cross-cylinder.
type JCC struct {
	Pattern string  `json:"pattern"` // dot layout: "hex" (hexagonal) or "random"
	Grade   float64 `json:"grade"`   // ISO grade whose stroke sets the dot width
	Seed    int     `json:"seed"`    // random cluster
}

var validViews = map[string]bool{
	"welcome": true, "calibrate": true, "acuity": true,
	"duochrome": true, "dial": true, "jcc": true, "blank": true,
}

// DefaultCalibration is used until the user calibrates: a 24-inch
// 1920 x 1080 monitor (0.277 mm pitch) at 5 m.
func DefaultCalibration() Calibration {
	return Calibration{RectWidthPx: math.Round(85.60 / 0.277), DistanceMm: 5000}
}

// DefaultSession is a new session. The sizes are chosen on optical
// grounds (see each chart); one this display cannot show moves to the
// nearest grade it can, in the controller.
func DefaultSession() Session {
	return Session{
		// Green 148 gives the same sRGB luminance as full red.
		Setup: Setup{Calibration: DefaultCalibration(), Green: 148, Suggested: 148},
		Presentation: Presentation{
			View:      "welcome",
			Acuity:    Acuity{Mode: "chart", Grade: 1.0, Seed: 1},
			Duochrome: Duochrome{Grade: 0.5},
			Dial:      Dial{StrokeDecimal: 0.5},
			JCC:       JCC{Pattern: "hex", Grade: 0.5, Seed: 1},
		},
	}
}

func finite(v float64) bool { return !math.IsNaN(v) && !math.IsInf(v, 0) }

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func validDecimal(v float64) bool { return finite(v) && v >= 0.04 && v <= 2.01 }

// sanitise returns next with every invalid field replaced by its value
// in prev, so a bad patch can never corrupt the session.
func sanitise(prev, next Session) Session {
	if !validViews[next.View] {
		next.View = prev.View
	}

	c := &next.Setup.Calibration
	pc := prev.Setup.Calibration
	if !finite(c.RectWidthPx) || c.RectWidthPx < 20 || c.RectWidthPx > 20000 {
		c.RectWidthPx = pc.RectWidthPx
	}
	if !finite(c.DistanceMm) || c.DistanceMm < 300 || c.DistanceMm > 20000 {
		c.DistanceMm = pc.DistanceMm
	}
	if !finite(c.DPR) || c.DPR < 0 || c.DPR > 8 {
		c.DPR = pc.DPR
	}
	if len(c.BrightnessNote) > 200 {
		c.BrightnessNote = c.BrightnessNote[:200]
	}

	d := &next.Display
	if d.Width < 0 || d.Width > 32768 || d.Height < 0 || d.Height > 32768 {
		*d = prev.Display
	}
	if !finite(d.DPR) || d.DPR < 0 || d.DPR > 8 {
		d.DPR = prev.Display.DPR
	}

	a := &next.Acuity
	if a.Mode != "chart" && a.Mode != "line" && a.Mode != "single" {
		a.Mode = prev.Acuity.Mode
	}
	if !validDecimal(a.Grade) {
		a.Grade = prev.Acuity.Grade
	}
	a.Page = clampInt(a.Page, 0, 1000)
	a.Item = clampInt(a.Item, 0, 1000)
	a.Seed = clampInt(a.Seed, 0, math.MaxInt32)

	du := &next.Duochrome
	if !validDecimal(du.Grade) {
		du.Grade = prev.Duochrome.Grade
	}
	next.Setup.Green = clampInt(next.Setup.Green, 0, 255)

	if !validDecimal(next.Dial.StrokeDecimal) {
		next.Dial.StrokeDecimal = prev.Dial.StrokeDecimal
	}

	j := &next.JCC
	if j.Pattern != "hex" && j.Pattern != "random" {
		j.Pattern = prev.JCC.Pattern
	}
	if !validDecimal(j.Grade) {
		j.Grade = prev.JCC.Grade
	}
	j.Seed = clampInt(j.Seed, 0, math.MaxInt32)

	// Server-owned fields are never taken from a patch.
	next.Version = prev.Version
	next.Build = prev.Build
	next.Setup.Monitor = prev.Setup.Monitor
	next.Setup.Suggested = prev.Setup.Suggested
	if len(next.Setup.GreenDisplay) > 64 {
		next.Setup.GreenDisplay = prev.Setup.GreenDisplay
	}
	next.ControllerURL = prev.ControllerURL
	next.Projectors = prev.Projectors
	next.Controllers = prev.Controllers
	return next
}
