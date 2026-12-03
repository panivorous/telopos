package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"
)

// Hub holds the session and the connected clients.
type Hub struct {
	mu      sync.Mutex
	state   Session
	clients map[*client]struct{}
	store   *Store
	// displays lists the PC's displays for the duochrome green suggestion;
	// nil turns the suggestion off.
	displays func() []DisplayColour
}

type client struct {
	role string
	id   string
	send chan []byte
	// kick is closed when a newer controller takes over.
	kick     chan struct{}
	kickOnce sync.Once
}

// TakenOver is the close code a controller gets when a newer one connects:
// only one phone controls the projector at a time.
const TakenOver websocket.StatusCode = 4001

type inMessage struct {
	Type  string          `json:"type"`
	Patch json.RawMessage `json:"patch"`
}

type outMessage struct {
	Type  string  `json:"type"`
	State Session `json:"state"`
}

func NewHub(initial Session, store *Store) *Hub {
	return &Hub{state: initial, clients: map[*client]struct{}{}, store: store}
}

// State returns a copy of the session.
func (h *Hub) State() Session {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.state
}

// Apply merges a JSON patch into the session, sanitises it, saves the
// calibration if it changed and broadcasts the result.
func (h *Hub) Apply(patch []byte) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	next := h.state
	if err := json.Unmarshal(patch, &next); err != nil {
		return err
	}
	next = sanitise(h.state, next)
	h.suggestGreenLocked(&next)
	// The card match is in device pixels at the projector's current DPR.
	if (next.Setup.RectWidthPx != h.state.Setup.RectWidthPx) && next.Display.DPR > 0 {
		next.Setup.DPR = next.Display.DPR
	}
	if next.Setup.Calibration != h.state.Setup.Calibration && h.store != nil {
		if err := h.store.Save(next.Setup.Calibration); err != nil {
			log.Printf("saving calibration: %v", err)
		}
	}
	next.Version = h.state.Version + 1
	h.state = next
	h.broadcastLocked()
	return nil
}

// suggestGreenLocked finds the display that shows the charts and its
// equal-luminance green. The green follows the suggestion until the user
// moves it.
func (h *Hub) suggestGreenLocked(next *Session) {
	if h.displays == nil {
		return
	}
	prev := h.state
	if next.Setup.Monitor != "" && next.Display.Width == prev.Display.Width &&
		next.Display.Height == prev.Display.Height && next.Setup.GreenDisplay == prev.Setup.GreenDisplay {
		return
	}
	d, ok := chooseDisplay(h.displays(), next.Setup.GreenDisplay, next.Display.Width, next.Display.Height)
	if !ok {
		next.Setup.Monitor = ""
		return
	}
	next.Setup.Monitor = d.Connector
	if next.Setup.Green == prev.Setup.Suggested {
		next.Setup.Green = d.Green
	}
	next.Setup.Suggested = d.Green
}

func (h *Hub) broadcastLocked() {
	data, err := json.Marshal(outMessage{Type: "state", State: h.state})
	if err != nil {
		log.Printf("marshal state: %v", err)
		return
	}
	for c := range h.clients {
		select {
		case c.send <- data:
		default:
			// A client that cannot keep up only needs the latest state:
			// drop the oldest queued message and enqueue this one.
			select {
			case <-c.send:
			default:
			}
			select {
			case c.send <- data:
			default:
			}
		}
	}
}

func (h *Hub) countLocked() {
	h.state.Projectors, h.state.Controllers = 0, 0
	for c := range h.clients {
		if c.role == "projector" {
			h.state.Projectors++
		} else {
			h.state.Controllers++
		}
	}
}

func (h *Hub) register(c *client) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if c.role == "controller" {
		// The newest controller takes over; any other is closed. A phone
		// reconnecting after sleep replaces its own stale connection the
		// same way, and its page has already let go of that socket.
		for o := range h.clients {
			if o.role == "controller" {
				o.kickOnce.Do(func() { close(o.kick) })
				delete(h.clients, o)
			}
		}
	}
	h.clients[c] = struct{}{}
	h.countLocked()
	h.state.Version++
	h.broadcastLocked()
}

func (h *Hub) unregister(c *client) {
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.clients, c)
	h.countLocked()
	h.state.Version++
	h.broadcastLocked()
}

// ServeWS upgrades the request to a WebSocket. The query parameter
// role=projector marks the projector page; anything else is a controller.
func (h *Hub) ServeWS(w http.ResponseWriter, r *http.Request) {
	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(64 << 10)

	role := "controller"
	if r.URL.Query().Get("role") == "projector" {
		role = "projector"
	}
	c := &client{role: role, id: r.URL.Query().Get("id"), send: make(chan []byte, 16), kick: make(chan struct{})}
	log.Printf("%s connected from %s (%s)", role, r.RemoteAddr, c.id)
	h.register(c)
	defer h.unregister(c)

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()

	go func() {
		defer cancel()
		ping := time.NewTicker(10 * time.Second)
		defer ping.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-c.kick:
				log.Printf("controller from %s replaced by a newer one", r.RemoteAddr)
				conn.Close(TakenOver, "controlled from another device")
				return
			case data := <-c.send:
				wctx, wcancel := context.WithTimeout(ctx, 5*time.Second)
				err := conn.Write(wctx, websocket.MessageText, data)
				wcancel()
				if err != nil {
					return
				}
			case <-ping.C:
				pctx, pcancel := context.WithTimeout(ctx, 10*time.Second)
				err := conn.Ping(pctx)
				pcancel()
				if err != nil {
					return
				}
			}
		}
	}()

	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			if !errors.Is(err, context.Canceled) && websocket.CloseStatus(err) == -1 {
				log.Printf("%s from %s disconnected: %v", role, r.RemoteAddr, err)
			} else {
				log.Printf("%s from %s disconnected", role, r.RemoteAddr)
			}
			return
		}
		var msg inMessage
		if err := json.Unmarshal(data, &msg); err != nil {
			continue
		}
		if msg.Type == "ping" {
			// The page's own heartbeat: it reconnects at once when no
			// answer comes, instead of waiting for TCP to give up on a
			// connection a sleeping phone or Wi-Fi dropped.
			select {
			case c.send <- []byte(`{"type":"pong"}`):
			default:
			}
			continue
		}
		if msg.Type != "patch" || len(msg.Patch) == 0 {
			continue
		}
		select {
		case <-c.kick: // replaced: its taps no longer count
			continue
		default:
		}
		if err := h.Apply(msg.Patch); err != nil {
			log.Printf("bad patch from %s: %v", role, err)
		}
	}
}
