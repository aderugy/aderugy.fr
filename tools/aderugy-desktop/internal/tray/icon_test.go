package tray

import (
	"bytes"
	"encoding/binary"
	"testing"

	"aderugy.fr/aderugy-desktop/internal/bridge"
)

func TestIcon(t *testing.T) {
	b := Icon(StateColor(bridge.StateReady))
	if len(b) != 6+16+40+32*32*4+32*4 {
		t.Fatalf("size %d", len(b))
	}
	if binary.LittleEndian.Uint16(b[2:]) != 1 || binary.LittleEndian.Uint16(b[4:]) != 1 {
		t.Fatal("ICONDIR")
	}
	if binary.LittleEndian.Uint32(b[22:]) != 40 || int32(binary.LittleEndian.Uint32(b[30:])) != 64 {
		t.Fatal("BITMAPINFOHEADER")
	}
	// BGRA: the logo's dark indigo at the top left and its light "A", the
	// green dot bottom right, a transparent gap between the dot and the
	// logo, transparent corners.
	px := b[62:]
	at := func(x, y int) []byte { i := ((31-y)*32 + x) * 4; return px[i : i+4] }
	if c := at(6, 6); c[0] < c[2] || c[2] > 60 || c[3] < 250 {
		t.Errorf("logo background %v", c)
	}
	if c := at(13, 11); c[0] < 200 || c[2] < 120 || c[3] < 250 {
		t.Errorf("logo letter %v", c)
	}
	if c := at(25, 25); c[1] < 140 || c[0] > 120 || c[3] < 250 {
		t.Errorf("dot %v", c)
	}
	if c := at(25, 18); c[3] > 10 {
		t.Errorf("gap above the dot %v", c)
	}
	if c := at(0, 0); c[3] > 10 {
		t.Errorf("corner %v", c)
	}
	if bytes.Equal(b, Icon(StateColor(bridge.StateError))) {
		t.Error("the state doesn't show")
	}
}
