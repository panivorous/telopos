# Telopos

> That which is seen from afar

A subjective refraction chart projector you build from a PC and a phone. The
PC's screen shows the charts, and the phone's browser is the remote. Every
target is drawn in minutes of arc and converted to pixels from a one-off
calibration, so it is correct at any test distance.

![The projector and the phone controller: scanning the QR code, matching the card, then the Landolt C, duochrome, dots and clock dial](docs/walkthrough.webp)

A home project, not a medical device.

## You'll need

- a PC with Chrome and a screen, and Go to build Telopos;
- a phone on the same Wi-Fi;
- a trial frame;
- a trial lens set of spherical and cylindrical lenses;
- Jackson cross-cylinders (for example ±0.25 D and ±0.50 D).

## Run

```sh
make    # builds and starts the server on :8080, and the projector in a Chrome kiosk window
```

`make ADDR=:9000 ARGS='-url …'` passes another address and flags. Closing
the kiosk window (Alt+F4) stops the server.

Scan the QR code on the screen with the phone (same Wi-Fi). The first time,
it opens the controller at Settings › Calibrate: hold an ID-1 card (a
payment card or driving licence) against the rectangle, match its size, and
enter the eye-to-screen distance. Once the card is matched, it opens the
chart list, unless display scaling has changed since. The calibration is kept in
`~/.config/telopos/calibration.json`.

| Flag           | Default                              | Purpose                                     |
| -------------- | ------------------------------------ | ------------------------------------------- |
| `-addr`        | `:8080`                              | listen address                              |
| `-calibration` | `~/.config/telopos/calibration.json` | calibration file                            |
| `-url`         | detected LAN address                 | controller URL in the QR code, if detection is wrong |

## How it works

A **session** lives on the server. It has exactly one **controller**, the
phone, which reads and changes it, and one **projector**, the PC page, which
only renders it. The session holds the **setup** (calibration, test distance
and duochrome green level) and the **presentation** (chart, sizes, dot layout
and orientations). Charts are SVG drawn in device pixels (CSS pixels ×
devicePixelRatio) from the setup, so a fine-pitch screen can show smaller
lines.

Every size on the phone is a decimal acuity grade. A line, bar or dot is as
wide as the stroke of a Landolt ring of that grade, and the sliders only
offer grades the screen can draw at the test distance. A grade is drawable
if its gap is at least 3 px and rounding to whole pixels keeps it within the
ISO tolerance (5%, or 10% at 2.0). Settings › Info lists every line with its
gap in pixels and its error, and says what each chart leaves out and why.

## Charts

Only the Landolt C follows a standard. Every other proportion is our own
judgement, and the reasoning is given.

| Chart | Specification | Default |
| --- | --- | --- |
| **Landolt C** | ISO 8596: decimal 0.05 to 2.0 in 0.1 logMAR steps, 8 orientations, a gap with parallel edges, edge-to-edge spacing and minimum presentations from the standard's tables, and a 0.5° clear field round the chart. One line at a time, up to 5 rings. *Ours:* grey labels drawn in the line's own optotype size, capped at the 0.8 size, at the left of the screen unless that would cost rings, then at the bottom; no orientation is repeated twice in a row. | — |
| **Duochrome** | A 6 on red, concentric rings on the border, a 9 on green. Ring stroke and gap equal the Landolt gap of the chosen grade. The numerals have the same stroke and are 5 strokes high, and the 9 is the 6 rotated, so both sides carry identical strokes. Red is full red, and the green is set for equal luminance (see below). | 0.5 |
| **Dots** | The target for the Jackson cross-cylinder: a hexagonal cluster of 19 dots one dot width apart, or a random cluster. | 0.5 |
| **Clock dial** | 36 bars every 10°, numbered 1 to 12. *Ours:* bars reach 38 bar widths, about four times the blur streak of 1 D of astigmatism; the centre is clear to where neighbouring bars are one width apart; numbers stand one numeral height beyond the bar tips. If the dial doesn't fit, the largest grade that does is used. | 0.5 |

A default the screen cannot draw moves to the nearest grade that it can. Each
size, the green level and the distance has a reset button, greyed out at the
default.

## Duochrome green

Equal luminance depends on the display, so Telopos works it out for each
one. It reads the display's EDID from `/sys/class/drm` (or uses its colord
profile, if that came from a measurement or the vendor rather than the EDID),
builds the RGB-to-XYZ matrix, and finds the 8-bit green whose luminance
matches full red.

The answer also depends on the colour pipeline. Chrome on Wayland tags web
content as sRGB. In GNOME's default colour mode, mutter treats every output
as sRGB with gamma 2.2 and does no gamut mapping, so a wide-gamut panel shows
web colours in its own primaries. Telopos then uses the panel's primaries
with sRGB decoding: 166 on a P3-like OLED panel, against 148 for sRGB. In
GNOME's SDR native or HDR modes, mutter maps sRGB into the panel's gamut, so
148 applies. Other desktops are assumed to pass values through unchanged.

Treat the suggestion as a starting point. EDID primaries are nominal,
factory panel calibration isn't read, and an eye's luminance balance is not
the standard observer's. Settings › Colour shows the data behind the
suggestion and lets you adjust the green by eye. If several displays are
connected, it also lets you pick the one showing the charts. Both are
saved in the calibration file; a green you haven't moved keeps following
the suggestion.

## Phone controller

The controller follows Material 3, in light and dark. **Charts** lists the
four charts, with the projector plain white while the list is shown. A
bottom bar switches between charts, and the Dots chart's two layouts are
selectable cards. **Settings** has Calibrate, Colour and Info.

The Dots page has a **crossed-cylinder calculator** for a cylinder the
trial lens set lacks. Two cylinders crossed in the trial frame act as one
cylinder of any power from the difference of theirs to the sum, so 0.25 D
steps reach every power between. Given the wanted cylinder and axis and
the two lenses, it gives each lens's axis, in both mirror-image pairs.

Every page and dot layout has its own address, such as
`#/charts/dots/random` or `#/settings/colour`, so the back gesture and
reload work. One phone controls the projector at a time: a newer one takes
over, and the older one offers to take control back. Taps are confirmed by the server within 1.5 s, and the
page pings every 5 s. If either goes unanswered, the page reconnects and
resends, so a connection that a sleeping phone silently dropped doesn't
swallow taps.

The projector shows the QR code at start-up, 5 s after the phone drops off,
and whenever Q is pressed.

## Troubleshooting

- **The phone can't open the page.** On Android 17 and later, the browser
  needs the *Nearby devices* permission to reach the local network
  (Settings › Apps › your browser › Permissions). Also check for a guest
  network or a VPN. The server logs every page load and connection with the
  client's address, so you can see whether the phone reaches the PC at all.
- **Sizes look wrong after changing display scaling or browser zoom, or
  moving to another monitor.** Telopos notices the change in
  devicePixelRatio and asks you to redo the card match.
- **A TV or projector.** Turn off picture processing (sharpening, motion
  smoothing) and keystone correction, since both resample the image.

## Development

One Go binary serves the pages, which are embedded in it, and relays the
session over a WebSocket hub. The pages are plain HTML, CSS and JavaScript
with no build step.

```sh
go test ./...                   # server, state, calibration file, EDID colour
node --test web/js/*.test.mjs   # geometry, chart drawing and crossed cylinders
node e2e/reset.mjs [dark]       # Chrome: every reset button and value label
node docs/walkthrough.mjs       # Chrome and ffmpeg: re-record docs/walkthrough.webp
```

| Path | Contents |
| --- | --- |
| `main.go`, `hub.go`, `state.go`, `store.go` | server, WebSocket hub, session (setup and presentation), calibration file |
| `colour.go`, `displays.go` | EDID and colord parsing, equal-luminance green |
| `web/js/geometry.js` | pure maths: arcmin to pixels, the ISO series, tolerance, layout |
| `web/js/charts.js` | pure SVG chart drawing |
| `web/js/cylinders.js` | crossed cylinders as power vectors |
| `web/index.html`, `web/js/projector.js` | projector page |
| `web/controller.html`, `web/js/controller.js` | phone controller |
