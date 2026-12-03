# make: build Telopos, start it and open the projector page full screen in
# Chrome. Closing that window (Alt+F4) or Ctrl+C here stops the server.
#
# Chrome gets a profile of its own: with the usual one already open, Chrome
# would hand the window to that process and return at once, stopping the
# server.
ADDR ?= :8080
ARGS ?=
CHROME ?= google-chrome

.PHONY: run
run:
	go build -o telopos .
	./telopos -addr $(ADDR) $(ARGS) & trap 'kill $$!' EXIT; \
	until curl -sf -o /dev/null http://localhost$(ADDR)/; do sleep 0.2; done; \
	$(CHROME) --kiosk --user-data-dir=$$HOME/.config/telopos/chrome \
	  --no-first-run --no-default-browser-check http://localhost$(ADDR)/
