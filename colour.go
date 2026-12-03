package main

// Display colorimetry: which 8-bit green level gives the same luminance as
// full red on a given panel, from its EDID chromaticities (or an ICC
// profile), for the colour pipeline the picture goes through.

import (
	"encoding/binary"
	"errors"
	"math"
	"strings"
)

// XY is a CIE 1931 chromaticity.
type XY struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

// Primaries are the chromaticities of a display's red, green and blue and
// its white point.
type Primaries struct {
	R XY `json:"r"`
	G XY `json:"g"`
	B XY `json:"b"`
	W XY `json:"w"`
}

// SRGB primaries and D65 white (IEC 61966-2-1).
var SRGB = Primaries{R: XY{0.64, 0.33}, G: XY{0.30, 0.60}, B: XY{0.15, 0.06}, W: XY{0.3127, 0.3290}}

// EDIDInfo is what Telopos needs from an EDID.
type EDIDInfo struct {
	Name      string    // monitor name descriptor, or manufacturer and product code
	Primaries Primaries // colour characteristics, base block bytes 0x19 to 0x22
	Gamma     float64   // byte 0x17; 0 when the EDID leaves it undefined
}

// ParseEDID reads the base EDID block.
func ParseEDID(b []byte) (EDIDInfo, error) {
	var info EDIDInfo
	if len(b) < 128 || string(b[:8]) != "\x00\xff\xff\xff\xff\xff\xff\x00" {
		return info, errors.New("not an EDID")
	}
	var sum byte
	for _, c := range b[:128] {
		sum += c
	}
	if sum != 0 {
		return info, errors.New("EDID checksum mismatch")
	}
	// 10-bit chromaticities: 8 high bits in their own byte, 2 low bits packed
	// into bytes 0x19 (red, green) and 0x1A (blue, white).
	c := func(hi byte, lo byte, shift uint) float64 {
		return float64(int(hi)<<2|int(lo>>shift)&3) / 1024
	}
	lo1, lo2 := b[0x19], b[0x1a]
	info.Primaries = Primaries{
		R: XY{c(b[0x1b], lo1, 6), c(b[0x1c], lo1, 4)},
		G: XY{c(b[0x1d], lo1, 2), c(b[0x1e], lo1, 0)},
		B: XY{c(b[0x1f], lo2, 6), c(b[0x20], lo2, 4)},
		W: XY{c(b[0x21], lo2, 2), c(b[0x22], lo2, 0)},
	}
	if b[0x17] != 0xff {
		info.Gamma = (float64(b[0x17]) + 100) / 100
	}
	// Manufacturer: three 5-bit letters; product code little-endian.
	m := binary.BigEndian.Uint16(b[8:10])
	letters := []byte{byte('@' + (m>>10)&31), byte('@' + (m>>5)&31), byte('@' + m&31)}
	info.Name = string(letters) + " " + strings.ToUpper(hex4(binary.LittleEndian.Uint16(b[10:12])))
	for d := 0x36; d+18 <= 0x7e; d += 18 {
		if b[d] == 0 && b[d+1] == 0 && b[d+3] == 0xfc {
			info.Name = strings.TrimSpace(strings.SplitN(string(b[d+5:d+18]), "\n", 2)[0])
		}
	}
	return info, nil
}

func hex4(v uint16) string {
	const digits = "0123456789abcdef"
	return string([]byte{digits[v>>12&15], digits[v>>8&15], digits[v>>4&15], digits[v&15]})
}

// Luminances returns the relative luminance Y of full red, green and blue
// (Y of white = 1) for a set of primaries: the middle row of the RGB to
// XYZ matrix.
func Luminances(p Primaries) (yr, yg, yb float64, err error) {
	col := func(c XY) [3]float64 { return [3]float64{c.X / c.Y, 1, (1 - c.X - c.Y) / c.Y} }
	r, g, b := col(p.R), col(p.G), col(p.B)
	w := col(p.W)
	m := [3][3]float64{{r[0], g[0], b[0]}, {r[1], g[1], b[1]}, {r[2], g[2], b[2]}}
	s, ok := solve3(m, w)
	if !ok || p.R.Y <= 0 || p.G.Y <= 0 || p.B.Y <= 0 || p.W.Y <= 0 {
		return 0, 0, 0, errors.New("degenerate primaries")
	}
	return s[0], s[1], s[2], nil
}

// solve3 solves m x = v by Cramer's rule.
func solve3(m [3][3]float64, v [3]float64) ([3]float64, bool) {
	det := func(a [3][3]float64) float64 {
		return a[0][0]*(a[1][1]*a[2][2]-a[1][2]*a[2][1]) -
			a[0][1]*(a[1][0]*a[2][2]-a[1][2]*a[2][0]) +
			a[0][2]*(a[1][0]*a[2][1]-a[1][1]*a[2][0])
	}
	d := det(m)
	if math.Abs(d) < 1e-12 {
		return [3]float64{}, false
	}
	var x [3]float64
	for i := 0; i < 3; i++ {
		a := m
		for r := 0; r < 3; r++ {
			a[r][i] = v[r]
		}
		x[i] = det(a) / d
	}
	return x, true
}

// SRGBDecode is the sRGB EOTF: signal 0..1 to linear light 0..1.
func SRGBDecode(v float64) float64 {
	if v <= 0.04045 {
		return v / 12.92
	}
	return math.Pow((v+0.055)/1.055, 2.4)
}

// GreenLevel returns the 8-bit green level whose luminance on the panel,
// yg × decode(level/255), is closest to that of full red, yr. When even
// full green is darker than red, it returns 255 and false.
func GreenLevel(yr, yg float64, decode func(float64) float64) (int, bool) {
	if yg*decode(1) < yr {
		return 255, false
	}
	best, bestErr := 0, math.Inf(1)
	for v := 0; v <= 255; v++ {
		if e := math.Abs(yg*decode(float64(v)/255) - yr); e < bestErr {
			best, bestErr = v, e
		}
	}
	return best, true
}

// ParseICCColorants reads the red, green and blue colorant tags (rXYZ,
// gXYZ, bXYZ) of an ICC display profile and undoes the chromatic
// adaptation to the D50 connection space: with the profile's 'chad'
// matrix, or else the Bradford D50 to D65 matrix (a D65 display). The Y
// values are then the relative luminances of the primaries.
func ParseICCColorants(b []byte) (r, g, bl [3]float64, err error) {
	if len(b) < 132 || string(b[36:40]) != "acsp" {
		return r, g, bl, errors.New("not an ICC profile")
	}
	n := int(binary.BigEndian.Uint32(b[128:132]))
	s15 := func(off int) float64 { return float64(int32(binary.BigEndian.Uint32(b[off:]))) / 65536 }
	found := map[string][3]float64{}
	var chad *[3][3]float64
	for i := 0; i < n && 132+12*i+12 <= len(b); i++ {
		e := b[132+12*i:]
		sig := string(e[0:4])
		off := int(binary.BigEndian.Uint32(e[4:8]))
		switch {
		case (sig == "rXYZ" || sig == "gXYZ" || sig == "bXYZ") && off+20 <= len(b) && string(b[off:off+4]) == "XYZ ":
			found[sig] = [3]float64{s15(off + 8), s15(off + 12), s15(off + 16)}
		case sig == "chad" && off+44 <= len(b) && string(b[off:off+4]) == "sf32":
			var m [3][3]float64
			for k := 0; k < 9; k++ {
				m[k/3][k%3] = s15(off + 8 + 4*k)
			}
			chad = &m
		}
	}
	if len(found) != 3 {
		return r, g, bl, errors.New("ICC profile has no RGB colorant tags")
	}
	// Bradford, D50 to D65 (Lindbloom).
	back := [3][3]float64{{0.9555766, -0.0230393, 0.0631636}, {-0.0282895, 1.0099416, 0.0210077}, {0.0122982, -0.0204830, 1.3299098}}
	if chad != nil {
		inv, ok := invert3(*chad)
		if !ok {
			return r, g, bl, errors.New("ICC chad matrix is singular")
		}
		back = inv
	}
	apply := func(v [3]float64) [3]float64 {
		var o [3]float64
		for i := 0; i < 3; i++ {
			o[i] = back[i][0]*v[0] + back[i][1]*v[1] + back[i][2]*v[2]
		}
		return o
	}
	return apply(found["rXYZ"]), apply(found["gXYZ"]), apply(found["bXYZ"]), nil
}

// invert3 inverts a 3 x 3 matrix by solving for each unit vector.
func invert3(m [3][3]float64) ([3][3]float64, bool) {
	var inv [3][3]float64
	for c := 0; c < 3; c++ {
		var e [3]float64
		e[c] = 1
		x, ok := solve3(m, e)
		if !ok {
			return inv, false
		}
		for r := 0; r < 3; r++ {
			inv[r][c] = x[r]
		}
	}
	return inv, true
}
